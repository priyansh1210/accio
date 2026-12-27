import { useEffect, useRef, useState } from 'react'
import { api } from '@/lib/api'
import type { Group } from '@/lib/types'
import { Form } from './form'

const Name = () => (
  <label>
    Your first name, for the others to see
    <input name="name" required maxLength={20} pattern="\p{L}[\p{L}\p{M} .'\-]*" title="Letters only, please" autoComplete="given-name" />
  </label>
)

type Props = { group: Group | null; onChange: () => Promise<unknown>; onLeave: () => Promise<unknown> }

/** Start a group order, or see who is in it and share the link. */
export function GroupOrder({ group, onChange, onLeave }: Props) {
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  if (!group) {
    return (
      <section>
        <h2>Order together</h2>
        <div className="ticket">
          <Form submit="Start a group order" action={async (form) => { await api('POST', '/group', { name: form.get('name') }); await onChange() }}>
            <p>You get a link to share. Everyone adds their own dishes, checked for their own diet and allergies. You order and pay for all.</p>
            <Name />
          </Form>
        </div>
      </section>
    )
  }
  const link = `${location.origin}/?group=${group.invite}`
  return (
    <section>
      <h2>Group order</h2>
      <ul className="tags people" aria-label="People in this group order">
        {group.people.map((name) => <li key={name}>{name}{name === group.host && ' (host)'}</li>)}
      </ul>
      <label>
        Link for your friends
        <input readOnly value={link} onFocus={(event) => event.target.select()} />
      </label>
      <button onClick={() => navigator.clipboard.writeText(link).then(() => setCopied(true), () => setError('Copy it from the box above.'))}>{copied ? 'Copied' : 'Copy the link'}</button>
      <p>{group.is_host ? 'When everyone is done, ask Genie to place the order. It comes to your address.' : `${group.host} places the order for everyone.`}</p>
      <button onClick={() => onLeave().catch((e: Error) => setError(e.message))}>{group.is_host ? 'End the group order' : 'Leave the group order'}</button>
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  )
}

/** Opens for who comes with a link from a friend. */
export function JoinGroup({ invite, onDone }: { invite: string; onDone: () => Promise<unknown> }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  return (
    <dialog ref={dialog} aria-labelledby="join" onClose={onDone}>
      <h2 id="join">Join the group order</h2>
      <p>Add your own dishes. They are checked for your diet and allergies, and your friend orders for everyone.</p>
      <p className="muted">The others see your name, your dishes, and why a dish does not fit you.</p>
      <Form submit="Join" action={async (form) => { await api('POST', '/group/join', { invite, name: form.get('name') }); dialog.current?.close() }}>
        <Name />
      </Form>
      <button onClick={() => dialog.current?.close()}>Not now</button>
    </dialog>
  )
}
