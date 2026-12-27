import type { Cart, Order } from '@/lib/types'
import { Scooter } from './art'

const STAGES = {
  PLACED: 'Order placed',
  ACCEPTED: 'Accepted by the kitchen',
  PREPARING: 'Being cooked',
  OUT_FOR_DELIVERY: 'On its way',
  DELIVERED: 'Delivered',
}

export function Bill({ cart }: { cart: Cart }) {
  return (
    <div className="bill">
      <p className="from"><strong>{cart.restaurant_name}</strong> <span>{cart.eta_minutes} min</span></p>
      <table>
        <tbody>
          {cart.items.map((item) => (
            <tr key={item.dish_id}><td>{item.quantity} × {item.name}{item.ordered_by && <small>{item.ordered_by}</small>}</td><td>₹{item.line_total}</td></tr>
          ))}
          <tr><td>Delivery</td><td>₹{cart.delivery_fee}</td></tr>
        </tbody>
        <tfoot>
          <tr><td>Total</td><td key={cart.total} className="pop">₹{cart.total}</td></tr>
        </tfoot>
      </table>
      <p className="muted">To {cart.address}</p>
      {[...cart.problems, ...cart.warnings].map((text) => <p key={text} className="warning">{text}</p>)}
    </div>
  )
}

/** The scooter's place on the route is the real status of the order. */
export function OrderStatus({ order }: { order: Order }) {
  const stage = Object.keys(STAGES).indexOf(order.status)
  const cancelled = stage < 0
  const label = cancelled ? 'Cancelled' : STAGES[order.status as keyof typeof STAGES]
  return (
    <div className="order">
      <p className="from"><strong>{label}</strong> {order.minutes_left > 0 && <span>{order.minutes_left} min left</span>}</p>
      {!cancelled && (
        <svg className="track" viewBox="0 0 320 96" role="img" aria-label={`Step ${stage + 1} of 5: ${label}`}>
          <path d="M34 74C80 20 118 92 164 62S236 40 282 74" />
          <path className="shop-front" d="M6 58H30V82H6ZM3 58 7 46H29L33 58Z" />
          <path className="home" d="M288 62 302 48 316 62V82H288Z" />
          <g className="rider" style={{ offsetDistance: `${14 + stage * 19.5}%` }}><Scooter /></g>
        </svg>
      )}
      <p className="muted">{order.items.map((item) => `${item.quantity} × ${item.name}${item.ordered_by ? ` (${item.ordered_by})` : ''}`).join(', ')}</p>
      <p className="muted">{order.restaurant_name} · ₹{order.total} · {order.order_id}</p>
    </div>
  )
}
