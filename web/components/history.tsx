import { useState } from 'react'
import { api } from '@/lib/api'
import type { Order } from '@/lib/types'

const SHOWN = 3

/** Delivered and cancelled orders. Orders on their way have their own cards. */
export function History({ orders, onRated }: { orders: Order[]; onRated: () => Promise<unknown> }) {
  const [all, setAll] = useState(false)
  return (
    <section>
      <h2>Order history</h2>
      {orders.length === 0 && <p>Your past orders will show up here.</p>}
      {(all ? orders : orders.slice(0, SHOWN)).map((order) => (
        <div key={order.order_id} className="ticket order">
          <p className="from"><strong>{order.restaurant_name}</strong> <span>{day(order.placed_at)}</span></p>
          <p>{order.items.map((item) => `${item.quantity} × ${item.name}`).join(', ')}</p>
          <p className="muted">₹{order.total} · {order.status === 'DELIVERED' ? 'Delivered' : 'Cancelled'} · {order.order_id}</p>
          {order.status === 'DELIVERED' && <Stars order={order} onRated={onRated} />}
        </div>
      ))}
      {orders.length > SHOWN && <button onClick={() => setAll(!all)}>{all ? 'Show less' : `Show all ${orders.length}`}</button>}
    </section>
  )
}

function Stars({ order, onRated }: { order: Order; onRated: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function rate(stars: number) {
    setBusy(true)
    setError('')
    try {
      await api('PUT', `/orders/${order.order_id}/rating`, { stars })
      await onRated()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save your rating.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="rate" role="group" aria-label={`Rate your order from ${order.restaurant_name}`}>
      <p><strong>{order.rating ? 'Your rating' : 'How was it?'}</strong></p>
      <div className="stars">
        {[1, 2, 3, 4, 5].map((stars) => (
          <button key={stars} aria-label={stars === 1 ? '1 star' : `${stars} stars`} aria-pressed={stars === order.rating} disabled={busy} onClick={() => rate(stars)}>{stars <= (order.rating ?? 0) ? '★' : '☆'}</button>
        ))}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  )
}

const day = (date: string) => new Date(date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
