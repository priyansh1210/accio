import { getToolName, type DynamicToolUIPart, type ToolUIPart } from 'ai'
import { wordsOf, type Order, type Placed, type Preview } from '@/lib/types'
import { Pin } from './art'
import { Bill, OrderStatus } from './summary'

const LABELS: Record<string, [doing: string, done: string]> = {
  search_restaurants: ['Looking for dishes', 'Looked for dishes'],
  get_menu: ['Reading the menu', 'Read the menu'],
  add_to_cart: ['Adding to your cart', 'Added to your cart'],
  update_cart_item: ['Changing your cart', 'Changed your cart'],
  clear_cart: ['Emptying your cart', 'Emptied your cart'],
  view_cart: ['Checking your cart', 'Checked your cart'],
  preview_order: ['Writing the bill', 'Wrote the bill'],
  place_order: ['Taking your yes', 'Took your yes'],
  track_order: ['Finding your order', 'Found your order'],
  cancel_order: ['Cancelling the order', 'Cancelled the order'],
}

type Props = { part: ToolUIPart | DynamicToolUIPart; orders: Order[]; onConfirm?: () => void }

/** One tool call: a line that opens to show the details, and a card for previews and orders. */
export function ToolCall({ part, orders, onConfirm }: Props) {
  const name = getToolName(part)
  const failed = part.state === 'output-error'
  const done = part.state === 'output-available'
  if (name === 'ask_user' || name === 'offer_dishes') return done && <p className="bubble">{wordsOf(name, part.output)}</p>
  const [doingLabel, doneLabel] = LABELS[name] ?? [name, name]
  return (
    <>
      <details className={`tool ${failed ? 'failed' : done ? 'done' : 'doing'}`}>
        <summary>
          {done ? doneLabel : doingLabel}{failed && ' did not work'}
          <Arguments input={part.input} />
        </summary>
        <pre tabIndex={0}>{failed ? part.errorText : done ? JSON.stringify(part.output, null, 2) : 'Working…'}</pre>
      </details>
      {done && name === 'preview_order' && <PreviewCard preview={part.output as Preview} onConfirm={onConfirm} />}
      {done && name === 'place_order' && <PlacedCard result={part.output as Placed} orders={orders} onConfirm={onConfirm} />}
    </>
  )
}

function Arguments({ input }: { input: unknown }) {
  const used = Object.entries(input ?? {}).filter(([name, value]) => !name.endsWith('_id') && name !== 'more_to_change' && value !== null && value !== '' && value !== false)
  if (used.length === 0) return null
  return <span className="muted"> {used.map(([name, value]) => `${name.replaceAll('_', ' ')}: ${value}`).join(', ')}</span>
}

function PreviewCard({ preview, onConfirm }: { preview: Preview; onConfirm?: () => void }) {
  return (
    <section className="ticket" aria-label="Order preview">
      <Pin />
      <Bill cart={preview} />
      <Confirm question={`Shall I place this order for ₹${preview.total}?`} onConfirm={onConfirm} />
    </section>
  )
}

function PlacedCard({ result, orders, onConfirm }: { result: Placed; orders: Order[]; onConfirm?: () => void }) {
  if (result.status !== 'NEEDS_SECOND_CONFIRMATION') {
    return (
      <section className="ticket placed" aria-label="Order placed">
        <span className="stamp">Ordered!</span>
        <OrderStatus order={orders.find((order) => order.order_id === result.order_id) ?? result} />
      </section>
    )
  }
  return (
    <section className="ticket" aria-label="Confirm again">
      <Pin />
      <p className="warning">{result.message.replace(' Ask the user to confirm once more.', '')}</p>
      <Confirm question={`Nothing is ordered yet. Do you really want to pay ₹${result.total}?`} onConfirm={onConfirm} />
    </section>
  )
}

function Confirm({ question, onConfirm }: { question: string; onConfirm?: () => void }) {
  return (
    <div className="confirm">
      <p><strong>{question}</strong></p>
      {onConfirm && (
        <>
          <button className="primary" onClick={onConfirm}>Yes, place the order</button>
          <p className="muted">Or type yes, or tell me what to change.</p>
        </>
      )}
    </div>
  )
}
