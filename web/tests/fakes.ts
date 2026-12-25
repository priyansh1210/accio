import type { LanguageModelV4, LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { convertArrayToReadableStream, MockLanguageModelV4 } from 'ai/test'

const finish = (reason: 'stop' | 'tool-calls'): LanguageModelV4StreamPart => ({
  type: 'finish',
  finishReason: { unified: reason, raw: undefined },
  usage: {
    inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 1, text: 1, reasoning: undefined },
  },
})

export const says = (text: string): LanguageModelV4StreamPart[] => [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: text },
  { type: 'text-end', id: 't' },
  finish('stop'),
]

export const calls = (toolName: string, input: object = {}): LanguageModelV4StreamPart[] => [
  { type: 'tool-call', toolCallId: `${toolName}-${Math.random()}`, toolName, input: JSON.stringify(input) },
  finish('tool-calls'),
]

/** A model that gives these answers in order. An Error is thrown instead of answering. */
export function scripted(...answers: (LanguageModelV4StreamPart[] | Error)[]) {
  let next = 0
  return new MockLanguageModelV4({
    modelId: 'scripted',
    doStream: async () => {
      const parts = answers[next++]
      if (!parts) throw new Error('the script has no more answers')
      if (parts instanceof Error) throw parts
      return { stream: convertArrayToReadableStream(parts) }
    },
  })
}

export async function read(model: LanguageModelV4) {
  const { stream } = await model.doStream({ prompt: [] })
  let text = ''
  for await (const part of stream) if (part.type === 'text-delta') text += part.delta
  return text
}
