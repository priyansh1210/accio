import { createMCPClient, type MCPClient } from '@ai-sdk/mcp'
import { createUIMessageStreamResponse, toUIMessageStream } from 'ai'
import { cookies } from 'next/headers'
import { answer, Refused, type Usage } from '@/lib/agent'
import { BACKEND } from '@/lib/backend'
import { Busy, genieModel } from '@/lib/models'
import { readMessages } from '@/lib/request'
import type { ChatTurn } from '@/lib/types'

export const maxDuration = 120
const UNREACHABLE = 'Twiggy is not reachable right now. Please try again.'

/** One turn of the chat. Signed in with the web app's cookie, or with a bearer token as the evals do. */
export async function POST(request: Request): Promise<Response> {
  const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1] ?? (await cookies()).get('twiggy_token')?.value
  if (!token) return problem(401, 'Please log in.')
  const messages = await readMessages(request)
  if (!messages) return problem(400, 'That message could not be read. Keep it under 1000 characters.')

  const headers = { Authorization: `Bearer ${token}` }
  let mcp: MCPClient | undefined
  const close = () => mcp?.close().catch(() => {})
  try {
    const response = await fetch(`${BACKEND}/api/chat/turn`, { method: 'POST', headers, signal: request.signal })
    if (response.status === 401) return problem(401, 'Please log in again.')
    if (response.status === 429) return problem(429, 'You have sent a lot of messages. Please try again in a while.')
    if (!response.ok) return problem(502, UNREACHABLE)
    const turn: ChatTurn = await response.json()

    mcp = await createMCPClient({ transport: { type: 'http', url: `${BACKEND}/mcp`, headers, redirect: 'error' } })
    const usage: Usage = { steps: [] }
    const result = await answer({ model: genieModel(), tools: await mcp.tools(), messages, turn, abortSignal: request.signal })
    const stream = toUIMessageStream({
      stream: result.stream,
      originalMessages: messages,
      sendReasoning: false,
      onError: explain,
      messageMetadata: ({ part }) => {
        if (part.type === 'finish-step') {
          usage.steps.push({ model: part.response.modelId, inputTokens: part.usage.inputTokens ?? 0, outputTokens: part.usage.outputTokens ?? 0 })
        }
        return part.type === 'finish' ? usage : undefined
      },
    })
    request.signal.addEventListener('abort', close)
    return createUIMessageStreamResponse({ stream: stream.pipeThrough(new TransformStream({ flush: close })) })
  } catch (error) {
    await close()
    console.error(error)
    return problem(502, UNREACHABLE)
  }
}

function problem(status: number, message: string): Response {
  return new Response(message, { status })
}

/** What the user sees when the chat or one of its tools fails. */
function explain(error: unknown): string {
  if (error instanceof Refused) return error.message
  if (error instanceof Busy) {
    const wait = error.seconds < 90 ? 'a minute' : `${Math.ceil(error.seconds / 60)} minutes`
    return `Genie has used up its AI allowance for now. Your cart is saved. Please try again in ${wait}.`
  }
  console.error(error)
  return 'Something went wrong. Please try again.'
}
