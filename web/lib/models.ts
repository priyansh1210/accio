import { createGroq, type GroqLanguageModelChatOptions } from '@ai-sdk/groq'
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { APICallError } from 'ai'
import { NO_MODEL } from './types'

type Candidate = { model: LanguageModelV4; options?: GroqLanguageModelChatOptions }

/**
 * Longer than this in one answer, over all its steps, and we tell the user instead of keeping them waiting.
 * Limits per minute are always over by then. Only a used up day is not.
 */
const MAX_WAIT_SECONDS = 60

/** Every model is out of requests or tokens for now. */
export class Busy extends Error {
  constructor(readonly seconds: number) {
    super(`all models are rate limited for ${seconds}s`)
  }
}

/** Groq's free plan limits each model separately, so the next one can answer when the first is used up. */
export function genieModel(): LanguageModelV4 {
  const groq = createGroq()
  return withFallback([
    { model: groq('openai/gpt-oss-120b'), options: { reasoningEffort: 'low' } },
    { model: groq('qwen/qwen3.8-27b'), options: { reasoningEffort: 'none' } },
    { model: groq('openai/gpt-oss-20b'), options: { reasoningEffort: 'low' } },
  ])
}

/** Make a new one for each answer: it adds up the waiting. */
export function withFallback(candidates: Candidate[], sleep = wait): LanguageModelV4 {
  let waited = 0
  return {
    specificationVersion: 'v4',
    provider: 'genie',
    modelId: 'fallback',
    supportedUrls: {},
    doGenerate: () => Promise.reject(new Error('Genie always streams')),
    async doStream(options) {
      for (;;) {
        const errors: unknown[] = []
        for (const candidate of candidates) {
          try {
            return await firstOutput(candidate, options)
          } catch (error) {
            if (options.abortSignal?.aborted) throw error
            errors.push(error)
          }
        }
        const seconds = Math.min(...errors.map(secondsUntilFree))
        if (seconds === Infinity) throw errors[0]
        waited += seconds
        if (waited > MAX_WAIT_SECONDS) throw new Busy(seconds)
        await sleep(seconds * 1000, options.abortSignal)
      }
    },
  }
}

/**
 * Start a model and hold its output back until it says something useful, so that a model that
 * fails or answers with nothing can still be replaced without the user noticing.
 */
async function firstOutput({ model, options: groq }: Candidate, options: LanguageModelV4CallOptions) {
  const result = await model.doStream({
    ...options,
    providerOptions: { ...options.providerOptions, ...(groq && { groq }) },
  })
  // Told to call a tool, a model may still write text first. It is noise at best, and it may fail after it.
  const needsTool = options.toolChoice?.type === 'required' || options.toolChoice?.type === 'tool'
  const reader = result.stream.getReader()
  const held: LanguageModelV4StreamPart[] = []
  for (;;) {
    const { done, value } = await reader.read()
    if (done) throw new Error(`${model.modelId} stopped early`)
    if (value.type === 'error') {
      await reader.cancel()
      throw value.error
    }
    if (needsTool && value.type.startsWith('text-')) continue
    held.push(value)
    if (value.type === 'text-delta' && value.delta.trim()) break
    if (value.type === 'finish') {
      if (!held.some((part) => part.type === 'tool-call')) throw new Error(`${model.modelId} did not give a usable answer`)
      break
    }
  }
  const stream = new ReadableStream<LanguageModelV4StreamPart>({
    start: (controller) => held.forEach((part) => controller.enqueue(part)),
    async pull(controller) {
      const { done, value } = await reader.read()
      if (done) controller.close()
      else controller.enqueue(value)
    },
    cancel: (reason) => reader.cancel(reason),
  })
  return { ...result, stream }
}

/** Stands in for a model when there is nothing to decide: it always calls this tool. Free, instant and never rate limited. */
export function always(toolName: string, input: object = {}): LanguageModelV4 {
  return {
    specificationVersion: 'v4',
    provider: 'genie',
    modelId: NO_MODEL,
    supportedUrls: {},
    doGenerate: () => Promise.reject(new Error('Genie always streams')),
    async doStream() {
      const none = { total: 0, noCache: 0, cacheRead: undefined, cacheWrite: undefined }
      const parts: LanguageModelV4StreamPart[] = [
        { type: 'tool-call', toolCallId: crypto.randomUUID(), toolName, input: JSON.stringify(input) },
        { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage: { inputTokens: none, outputTokens: { total: 0, text: 0, reasoning: undefined } } },
      ]
      return { stream: new ReadableStream({ start(controller) { parts.forEach((part) => controller.enqueue(part)); controller.close() } }) }
    },
  }
}

function secondsUntilFree(error: unknown): number {
  if (!APICallError.isInstance(error) || error.statusCode !== 429) return Infinity
  const seconds = Number(error.responseHeaders?.['retry-after'])
  return seconds > 0 ? Math.ceil(seconds) : 10
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(signal.reason)
    })
  })
}
