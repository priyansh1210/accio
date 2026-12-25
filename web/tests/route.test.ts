import { afterEach, expect, test, vi } from 'vitest'
import { POST } from '@/app/chat/route'

const ask = () =>
  POST(new Request('http://x/chat', {
    method: 'POST',
    headers: { Authorization: 'Bearer token' },
    body: JSON.stringify({ messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'dosa' }] }] }),
  }))
const down = () => Promise.reject(new TypeError('fetch failed'))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test.each<[string, (url: string) => Promise<Response>]>([
  ['the backend is down', down],
  ['the backend fails', async () => new Response('', { status: 500 })],
  ['only the MCP server is down', async (url) => (url.endsWith('/api/chat/turn') ? Response.json({}) : down())],
])('says so in words when %s', async (_, backend) => {
  vi.stubGlobal('fetch', vi.fn((url: string | URL) => backend(String(url))))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const response = await ask()
  expect(response.status).toBe(502)
  expect(await response.text()).toContain('not reachable')
})

test('passes on that the login has expired', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 401 })))
  expect((await ask()).status).toBe(401)
})
