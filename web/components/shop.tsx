import { useCallback, useEffect, useState } from 'react'
import { api } from '@/lib/api'
import type { Cart, Order, User } from '@/lib/types'
import { Lamp, Logo } from './art'
import { Chat } from './chat'
import { Form } from './form'
import { History } from './history'
import { ProfileFields, readProfile } from './profile-fields'
import { Bill, OrderStatus } from './summary'

export function Shop({ user, onProfileChange, onSignedOut }: { user: User; onProfileChange: () => Promise<unknown>; onSignedOut: () => void }) {
  const [cart, setCart] = useState<Cart>()
  const [orders, setOrders] = useState<Order[]>([])
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState('')
  const [chat, setChat] = useState(0)

  const refresh = useCallback(async () => {
    try {
      const [newCart, newOrders] = await Promise.all([api<Cart>('GET', '/cart'), api<Order[]>('GET', '/orders')])
      setCart(newCart)
      setOrders(newOrders)
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not refresh.')
    }
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh, user])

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
    await api('PUT', '/me', readProfile(form, user))
    await onProfileChange()
    setEditing(false)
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
        <button className="cart-button" popoverTarget="panel">Cart <b key={count} className="pop">{count}</b></button>
        <button onClick={logOut}>Log out</button>
      </header>
      {/* A new key is a new, empty conversation. */}
      <Chat key={chat} orders={orders} onChange={refresh} onNew={() => { setChat(chat + 1); refresh() }} />
      {/* Beside the chat on wide screens, a sheet opened by the cart button on small ones. */}
      <aside id="panel" popover="auto" aria-label="Cart, orders and profile">
        {error && <p className="error" role="alert">{error}</p>}
        <section aria-live="polite">
          <h2>Your cart</h2>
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
        <details className="profile" open={editing} onToggle={(event) => setEditing(event.currentTarget.open)}>
          <summary>Diet, allergies and address</summary>
          <Form action={saveProfile} submit="Save"><ProfileFields user={user} /></Form>
        </details>
      </aside>
    </div>
  )
}
