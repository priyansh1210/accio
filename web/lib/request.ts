import { safeValidateUIMessages, type UIMessage } from 'ai'

const MAX_BYTES = 500_000
const MAX_TEXT = 1000

/** The conversation from the browser, or undefined if it is not one. */
export async function readMessages(request: Request): Promise<UIMessage[] | undefined> {
  const text = await readLimited(request.body)
  if (text === undefined) return undefined
  let body: { messages?: unknown }
  try {
    body = JSON.parse(text)
  } catch {
    return undefined
  }
  const result = await safeValidateUIMessages({ messages: body?.messages })
  if (!result.success) return undefined
  const messages = result.data
  const last = messages.at(-1)
  // "system" messages would let the browser rewrite Genie's instructions.
  if (last?.role !== 'user' || messages.some((message) => message.role === 'system')) return undefined
  const question = last.parts.map((part) => (part.type === 'text' ? part.text : '')).join('')
  return question.trim() && question.length <= MAX_TEXT ? messages : undefined
}

async function readLimited(body: ReadableStream<Uint8Array> | null): Promise<string | undefined> {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of body ?? []) {
    size += chunk.length
    if (size > MAX_BYTES) return undefined
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}
