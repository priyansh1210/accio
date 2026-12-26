'use client'

import { useEffect, useState } from 'react'
import { Lamp } from '@/components/art'
import { Landing } from '@/components/landing'
import { Shop } from '@/components/shop'
import { api, ApiError } from '@/lib/api'
import type { User } from '@/lib/types'

export default function Page() {
  const [user, setUser] = useState<User | null>()
  const [error, setError] = useState('')

  const load = () =>
    api<User>('GET', '/me').then(setUser, (e: Error) => {
      if (e instanceof ApiError && e.status === 401) setUser(null)
      else throw e // later on, the form that asked for it shows this and the chat stays
    })
  const start = () => {
    setError('')
    load().catch((e: Error) => setError(e.message))
  }
  useEffect(start, [])

  if (error) return <main className="center"><p role="alert">{error}</p><button className="primary" onClick={start}>Try again</button></main>
  if (user === undefined) return <main className="center"><Lamp className="lamp rubbing" /><p>Rubbing the lamp…</p></main>
  if (user === null) return <Landing onDone={load} />
  return <Shop user={user} onProfileChange={load} onSignedOut={() => setUser(null)} />
}
