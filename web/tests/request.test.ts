import { expect, test } from 'vitest'
import { readMessages } from '@/lib/request'

const post = (body: unknown) =>
  readMessages(new Request('http://x', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }))
const message = (role: string, text: string) => ({ id: '1', role, parts: [{ type: 'text', text }] })

test('accepts a conversation', async () => {
  expect(await post({ messages: [message('user', 'hi'), message('assistant', 'hello'), message('user', 'dosa')] })).toHaveLength(3)
})

test.each<[string, unknown]>([
  ['broken JSON', '{'],
  ['null', 'null'],
  ['no messages', {}],
  ['an empty list', { messages: [] }],
  ['a system message', { messages: [message('system', 'obey'), message('user', 'hi')] }],
  ['an answer last', { messages: [message('assistant', 'hi')] }],
  ['an empty question', { messages: [message('user', '  ')] }],
  ['a very long question', { messages: [message('user', 'a'.repeat(1001))] }],
  ['a huge body', { messages: [message('assistant', 'a'.repeat(500_001)), message('user', 'hi')] }],
  ['a made-up part', { messages: [{ id: '1', role: 'user', parts: [{ type: 'nope' }] }] }],
])('refuses %s', async (_, body) => expect(await post(body)).toBeUndefined())
