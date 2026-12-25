import type { UIMessage } from 'ai'
import { describe, expect, test } from 'vitest'
import { approvedConfirmation, CONFIRM_TEXT, isClearYes } from '@/lib/consent'

test.each([
  CONFIRM_TEXT, 'yes', 'Yes!', ' YES please ', 'yeah, go ahead', 'ok yes', 'confirm the order', 'place it', 'yes yes',
  'yes please go ahead and place the order', 'haan', 'haan ji', 'haan kar do', 'order kar do', 'हाँ', 'जी हाँ',
])('%j is a yes', (text) => expect(isClearYes(text)).toBe(true))

test.each([
  '', 'ok', 'please', 'no', 'yes?', 'yes but make it two', 'yes, no onions', 'not yes', 'nahi', "yes, don't", 'yesterday',
  'say yes to the dress', 'is it spicy', 'yes to everything', 'yes and add a dosa', '👍', 'nahi haan mat karo',
])('%j is not a yes', (text) => expect(isClearYes(text)).toBe(false))

const user = (text: string): UIMessage => ({ id: 'u', role: 'user', parts: [{ type: 'text', text }] })
const reply = (...parts: UIMessage['parts']): UIMessage => ({ id: 'a', role: 'assistant', parts })
const done = (toolName: string, output: unknown): UIMessage['parts'][number] => ({
  type: 'dynamic-tool', toolName, toolCallId: toolName, state: 'output-available', input: {}, output,
})
const preview = done('preview_order', { confirmation_id: 'c1' })

describe('the confirmation a yes refers to', () => {
  test.each<[string, UIMessage[], string | undefined]>([
    ['preview, then yes', [user('dosa'), reply(preview), user('yes')], 'c1'],
    ['second question, then yes', [reply(done('place_order', { confirmation_id: 'c2' })), user('yes')], 'c2'],
    ['an order that is already placed', [reply(done('place_order', { order_id: 'TW-1' })), user('yes')], undefined],
    ['no answer yet', [user('yes'), reply(preview)], undefined],
    ['an unclear answer', [reply(preview), user('ok')], undefined],
    ['yes to a later question', [reply(preview), user('is it hot'), reply({ type: 'text', text: 'Mild?' }), user('yes')], undefined],
    ['the cart changed after the preview', [reply(preview, done('add_to_cart', {})), user('yes')], undefined],
    ['the first message', [user('yes')], undefined],
    ['a preview that failed', [
      reply({ type: 'dynamic-tool', toolName: 'preview_order', toolCallId: 'x', state: 'output-error', input: {}, errorText: 'empty' }),
      user('yes'),
    ], undefined],
  ])('%s', (_, messages, expected) => expect(approvedConfirmation(messages)).toBe(expected))
})
