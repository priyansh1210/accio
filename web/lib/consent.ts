import { getToolName, isToolUIPart, type UIMessage } from 'ai'

/** What the Confirm button sends. It goes through the same check as typed text. */
export const CONFIRM_TEXT = 'Yes, place the order'

const YES =
  /^((place|confirm|order) it|(place|confirm) (the |my )?order|yes|yeah|yep|yup|sure|confirm|confirmed|go ahead|do it|(haan?|han)( ji)?|ji haan|(order )?kar do|हाँ|हां|जी हाँ|जी हां)( |$)/
const FILLER = /^(ok|okay|and|please|pls|thanks|thank you|genie)( |$)/

/**
 * True only if the whole message is a yes. "yes but make it two", "yes?" and "ok" are not:
 * a wrong "no" costs one more message, a wrong "yes" costs money.
 */
export function isClearYes(text: string): boolean {
  if (text.includes('?')) return false
  let rest = text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()
  let saidYes = false
  while (rest) {
    const yes = YES.exec(rest)
    const match = yes ?? FILLER.exec(rest)
    if (!match) return false
    saidYes ||= yes !== null
    rest = rest.slice(match[0].length)
  }
  return saidYes
}

export function textOf(message: UIMessage | undefined): string {
  return message?.parts.map((part) => (part.type === 'text' ? part.text : '')).join('') ?? ''
}

/**
 * The confirmation id the user has just agreed to, if any.
 * The reply right before their message must have ended by showing them a preview.
 */
export function approvedConfirmation(messages: UIMessage[]): string | undefined {
  const [reply, answer] = messages.slice(-2)
  if (reply?.role !== 'assistant' || answer?.role !== 'user' || !isClearYes(textOf(answer))) return undefined
  const last = reply.parts.filter(isToolUIPart).at(-1)
  if (last?.state !== 'output-available' || !['preview_order', 'place_order'].includes(getToolName(last))) return undefined
  const id = (last.output as { confirmation_id?: unknown } | null)?.confirmation_id
  return typeof id === 'string' ? id : undefined
}
