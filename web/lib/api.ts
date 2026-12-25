/** Call the backend from the browser. The login cookie goes along by itself. */
export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    ...(body !== undefined && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  if (!response.ok) throw new ApiError(response.status, await reason(response))
  return response.status === 204 ? (undefined as T) : ((await response.json()) as T)
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

async function reason(response: Response): Promise<string> {
  const detail = await response.json().then((body) => body.detail, () => undefined)
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail)) return detail.map((d: { loc: string[]; msg: string }) => `${d.loc.at(-1)}: ${d.msg}`).join('. ')
  return 'Twiggy is not reachable right now. Please try again.'
}
