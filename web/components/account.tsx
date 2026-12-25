import { api } from '@/lib/api'
import { Pin } from './art'
import { Form } from './form'
import { ProfileFields, readProfile } from './profile-fields'

type Props = { isNew: boolean; setIsNew: (isNew: boolean) => void; onDone: () => Promise<unknown> }

export function Account({ isNew, setIsNew, onDone }: Props) {
  async function submit(form: FormData) {
    const login = { email: form.get('email'), password: form.get('password') }
    if (isNew) await api('POST', '/auth/signup', { ...login, profile: readProfile(form) })
    else await api('POST', '/auth/login', login)
    await onDone()
  }

  return (
    <section id="start" className="frame account" aria-label="Log in or create an account">
      <Pin />
      <div>
        <div className="tabs">
          <button aria-pressed={!isNew} onClick={() => setIsNew(false)}>Log in</button>
          <button aria-pressed={isNew} onClick={() => setIsNew(true)}>Create account</button>
        </div>
        <Form key={String(isNew)} action={submit} submit={isNew ? 'Create my account' : 'Log in'}>
          <label>
            Email
            <input name="email" type="email" required autoComplete="email" />
          </label>
          <label>
            Password{isNew && ', at least 8 characters'}
            <input
              name="password"
              type="password"
              required
              minLength={isNew ? 8 : undefined}
              maxLength={128}
              autoComplete={isNew ? 'new-password' : 'current-password'}
            />
          </label>
          {isNew && <ProfileFields />}
        </Form>
      </div>
    </section>
  )
}
