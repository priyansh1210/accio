import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '@/lib/api'
import type { Cart, Group, Order, User } from '@/lib/types'
import { Lamp, Logo } from './art'
import { Chat } from './chat'
import { Form } from './form'
import { GroupOrder, JoinGroup } from './group-order'
import { History } from './history'
import { AddressFields, DietFields, readProfile } from './profile-fields'
import { Bill, OrderStatus } from './summary'

/** How often to look for what friends have added. */
const LOOK_EVERY_MS = 5000

export function Shop({ user, onProfileChange, onSignedOut }: { user: User; onProfileChange: () => Promise<unknown>; onSignedOut: () => void }) {
  const [cart, setCart] = useState<Cart>()
  const [orders, setOrders] = useState<Order[]>([])
  const [error, setError] = useState('')
  const [chat, setChat] = useState(0)
  const [group, setGroup] = useState<Group | null>(null)
  const [groupOver, setGroupOver] = useState(false)
  const isGuest = useRef(false)
  const [invite, setInvite] = useState(() => new URLSearchParams(location.search).get('group'))

  const refresh = useCallback(async () => {
    try {
      const [newCart, newOrders, newGroup] = await Promise.all([api<Cart>('GET', '/cart'), api<Order[]>('GET', '/orders'), api<Group | null>('GET', '/group')])
      setCart(newCart)
      setOrders(newOrders)
      setGroup(newGroup)
      if (newGroup || isGuest.current) setGroupOver(!newGroup)
      isGuest.current = newGroup !== null && !newGroup.is_host
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not refresh.')
    }
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh, user])

  const together = group !== null
  useEffect(() => {
    if (!together) return
    const timer = setInterval(() => document.hidden || refresh(), LOOK_EVERY_MS)
    return () => clearInterval(timer)
  }, [together, refresh])

  async function leaveGroup() {
    await api('DELETE', '/group')
    isGuest.current = false // they know why it is over
    await refresh()
  }

  async function closeInvite() {
    history.replaceState(null, '', location.pathname)
    setInvite(null)
    await refresh()
  }

  const isOver = (order: Order) => order.status === 'DELIVERED' || order.status === 'CANCELLED'
  const active = orders.filter((order) => !isOver(order))
  const onTheWay = active.length > 0
  // The backend pushes every change of an order, to the panel and to the cards in the chat.
  useEffect(() => {
    if (!onTheWay) return
    let source: EventSource | undefined
    const follow = () => {
      source?.close()
      source = document.hidden ? undefined : new EventSource('/api/orders/events')
      source?.addEventListener('message', (event) => setOrders(JSON.parse(event.data)))
    }
    follow()
    document.addEventListener('visibilitychange', follow)
    return () => {
      document.removeEventListener('visibilitychange', follow)
      source?.close()
    }
  }, [onTheWay])

  async function saveProfile(form: FormData) {
    // This page may be old. Saving an address must not bring back allergies from before they were changed elsewhere.
    await api('PUT', '/me', readProfile(form, await api<User>('GET', '/me')))
    document.querySelector<HTMLElement>('aside:popover-open')?.hidePopover()
    await onProfileChange()
  }

  async function logOut() {
    try {
      await api('POST', '/auth/logout')
      onSignedOut()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not log out.')
    }
  }

  const allergens = [...user.allergens, ...user.untracked_allergens].join(', ').replaceAll('_', ' ')
  const count = cart?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0
  return (
    <div className="shop">
      <header className="bar">
        <Logo />
        <ul className="tags" aria-label="Your profile">
          <li>{user.city}</li>
          <li>{user.diet}</li>
          {allergens && <li className="no" title={`no ${allergens}`}>no {allergens}</li>}
          {user.budget !== null && <li>₹{user.budget} budget</li>}
        </ul>
        <div className="buttons">
          <button popoverTarget="diet">Diet <span>and allergies</span></button>
          <button popoverTarget="address">Address</button>
          <button popoverTarget="group">Group <span>order</span>{group && <b key={group.people.length} className="pop">{group.people.length}</b>}</button>
          <button className="cart-button" popoverTarget="panel">Cart <b key={count} className="pop">{count}</b></button>
        </div>
        <button onClick={logOut}>Log out</button>
      </header>
      {error && <p className="error" role="alert">{error}</p>}
      {groupOver && <p className="notice" role="status">The group order is over. Your host has placed or ended it.</p>}
      {/* A new key is a new, empty conversation. */}
      <Chat key={chat} orders={orders} onChange={refresh} onNew={() => { setChat(chat + 1); refresh() }} />
      {/* All closed until their button is pressed. The new keys fill the forms again, and forget that the link of another group was copied. */}
      <aside id="diet" popover="auto" aria-label="Diet and allergies">
        <h2>Diet and allergies</h2>
        <div className="ticket"><Form key={JSON.stringify(user)} action={saveProfile} submit="Save"><DietFields user={user} /></Form></div>
      </aside>
      <aside id="address" popover="auto" aria-label="Address">
        <h2>Address</h2>
        <div className="ticket"><Form key={JSON.stringify(user)} action={saveProfile} submit="Save"><AddressFields user={user} /></Form></div>
      </aside>
      <aside id="group" popover="auto" aria-label="Group order">
        <GroupOrder key={group?.invite} group={group} onChange={refresh} onLeave={leaveGroup} />
      </aside>
      <aside id="panel" popover="auto" aria-label="Cart and orders">
        <section aria-live="polite">
          <h2>{group ? 'Everyone’s cart' : 'Your cart'}</h2>
          {cart?.items.length ? <div className="ticket"><Bill cart={cart} /></div> : (
            <div className="empty"><Lamp /><p>Nothing here yet. Your wish is Genie’s command.</p></div>
          )}
        </section>
        {onTheWay && (
          <section aria-live="polite">
            <h2>Active orders</h2>
            {active.map((order) => <div key={order.order_id} className="ticket"><OrderStatus order={order} /></div>)}
          </section>
        )}
        <History orders={orders.filter(isOver)} onRated={refresh} />
      </aside>
      {invite && <JoinGroup invite={invite} onDone={closeInvite} />}
    </div>
  )
}
