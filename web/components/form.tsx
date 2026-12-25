import { useState, type FormEvent, type ReactNode } from 'react'

/** A form that shows its error and cannot be sent twice. */
export function Form({ action, submit, children }: { action: (form: FormData) => Promise<unknown>; submit: string; children: ReactNode }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      await action(form)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={send}>
      {children}
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" disabled={busy}>{busy ? 'Please wait…' : submit}</button>
    </form>
  )
}
