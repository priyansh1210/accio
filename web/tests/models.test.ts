import { APICallError } from 'ai'
import { expect, test, vi } from 'vitest'
import { Busy, withFallback } from '@/lib/models'
import { calls, read, says, scripted } from './fakes'

const limited = (retryAfter?: string) =>
  new APICallError({
    message: 'limit', url: '', requestBodyValues: {}, statusCode: 429,
    responseHeaders: retryAfter ? { 'retry-after': retryAfter } : {},
  })
const broken = new Error('broken')
const fallback = (sleep: () => Promise<void>, ...models: ReturnType<typeof scripted>[]) =>
  withFallback(models.map((model) => ({ model })), sleep)

test('the next model answers when one is limited, broken, empty or fails half way', async () => {
  const failsHalfWay = scripted([{ type: 'reasoning-start', id: 'r' }, { type: 'error', error: broken }])
  const empty = scripted(says(' '))
  const sleep = vi.fn()
  const model = fallback(sleep, scripted(limited('900')), scripted(broken), failsHalfWay, empty, scripted(says('hello')))
  expect(await read(model)).toBe('hello')
  expect(sleep).not.toHaveBeenCalled()
})

test('a tool call counts as an answer', async () => {
  const second = scripted(says('unused'))
  await read(fallback(vi.fn(), scripted(calls('view_cart')), second))
  expect(second.doStreamCalls).toHaveLength(0)
})

test('text instead of a required tool call never reaches the user', async () => {
  const chatty = [...says('Try our curry').slice(0, 3), { type: 'error' as const, error: broken }]
  const model = fallback(vi.fn(), scripted(chatty), scripted(says('Try our curry')), scripted([...says('preview_order').slice(0, 3), ...calls('view_cart')]))
  const types = []
  const { stream } = await model.doStream({ prompt: [], toolChoice: { type: 'required' } })
  for await (const part of stream) types.push(part.type)
  expect(types).toEqual(['tool-call', 'finish'])
})

test('waits once for the model that is free soonest', async () => {
  const sleep = vi.fn(async () => {})
  expect(await read(fallback(sleep, scripted(limited('900'), limited('900')), scripted(limited('4.2'), says('hi'))))).toBe('hi')
  expect(sleep).toHaveBeenCalledExactlyOnceWith(5000, undefined)
})

test('does not keep the user waiting for minutes', async () => {
  const sleep = vi.fn()
  await expect(read(fallback(sleep, scripted(limited('900')), scripted(limited('300'))))).rejects.toEqual(new Busy(300))
  expect(sleep).not.toHaveBeenCalled()
})

test('waits again when a little was missing, but 30 seconds in all, also over several steps', async () => {
  const sleep = vi.fn(async () => {})
  const model = fallback(sleep, scripted(limited('12'), limited('3'), says('hi'), limited('10'), says('there'), limited('6')))
  expect(await read(model)).toBe('hi')
  expect(await read(model)).toBe('there')
  await expect(read(model)).rejects.toEqual(new Busy(6))
  expect(sleep.mock.calls).toEqual([[12000, undefined], [3000, undefined], [10000, undefined]])
})

test('an error that waiting cannot fix is reported as it is', async () => {
  await expect(read(fallback(vi.fn(), scripted(broken), scripted(new Error('other'))))).rejects.toBe(broken)
})
