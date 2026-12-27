import { useChat } from '@ai-sdk/react'
import { DefaultChatTransport, isToolUIPart, type UIMessage } from 'ai'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { CONFIRM_TEXT } from '@/lib/consent'
import { mealAt, usual, type Meal } from '@/lib/ideas'
import { spoken } from '@/lib/speech'
import type { Order } from '@/lib/types'
import { Biryani, Chilli, Dosa, Lamp, Lime, Mic, Samosa } from './art'
import { ToolCall } from './tool-call'
import { useVoice } from './voice'

type Idea = { text: string; art: ReactNode }

const SPICY = { text: 'Something spicy under ₹300 in 30 minutes', art: <Chilli /> }
const BIRYANI = { text: 'Biryani for two', art: <Biryani /> }
const SNACK = { text: 'A street food snack under ₹150', art: <Samosa /> }
const IDEAS: Record<Meal, [Idea, Idea, Idea]> = {
  breakfast: [{ text: 'A dosa for breakfast', art: <Dosa /> }, { text: 'Something light and mild', art: <Lime /> }, { text: 'Aloo paratha', art: <Samosa /> }],
  lunch: [SPICY, BIRYANI, { text: 'A healthy lunch under ₹300', art: <Lime /> }],
  'evening snack': [SPICY, { text: 'Pav bhaji in 30 minutes', art: <Biryani /> }, SNACK],
  dinner: [SPICY, BIRYANI, { text: 'A light dinner under ₹350', art: <Lime /> }],
  'late night': [{ text: 'A dessert under ₹200', art: <Lime /> }, { text: 'Fried rice in 30 minutes', art: <Biryani /> }, SNACK],
}

/** Fitting for the time of day, starting with what this user orders most. */
function ideas(orders: Order[]): Idea[] {
  const [first, ...others] = IDEAS[mealAt(new Date())]
  const favourite = usual(orders)
  return [favourite ? { text: `My usual: ${favourite.name}`, art: <Dosa /> } : first, ...others]
}

const transport = new DefaultChatTransport<UIMessage>({ api: '/chat' })

type Props = { orders: Order[]; onChange: () => void; onNew: () => void }

export function Chat({ orders, onChange, onNew }: Props) {
  const [text, setText] = useState('')
  const aloud = useRef(false) // answer out loud only if the question was
  const voice = useVoice({ onText: setText, onDone: (heard) => send(heard, true) })
  const { messages, sendMessage, status, error, stop } = useChat({
    transport,
    onFinish: ({ message, isAbort }) => {
      if (aloud.current && !isAbort) voice.say(spoken(message))
    },
  })
  const end = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLInputElement>(null)
  const busy = status === 'submitted' || status === 'streaming'

  // Refresh the cart as soon as a tool finishes, not only when the whole answer is there.
  const finishedTools = messages.flatMap((m) => m.parts).filter((p) => isToolUIPart(p) && p.state === 'output-available').length
  useEffect(() => {
    if (finishedTools) onChange()
  }, [finishedTools, onChange])

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' })
  }, [messages, status])

  // While they speak, the newest words matter, and a phone shows only a few.
  useEffect(() => {
    if (voice.listening && box.current) box.current.scrollLeft = box.current.scrollWidth
  }, [text, voice.listening])

  function send(message: string, wasSpoken = false) {
    if (busy || !message.trim()) return
    voice.stop()
    aloud.current = wasSpoken
    sendMessage({ text: message })
    setText('')
  }

  return (
    <main className="chat">
      {messages.length > 0 && (
        <div className="chat-top"><button onClick={() => { stop(); onNew() }}>+ New chat</button></div>
      )}
      <div className="messages" role="log" aria-live="polite" aria-busy={busy}>
        {messages.length === 0 && (
          <div className="ideas">
            <Lamp className="lamp" />
            <h1>What’s your <em>wish</em>?</h1>
            <div>
              {ideas(orders).map(({ text, art }) => <button key={text} onClick={() => send(text)}>{art}{text}</button>)}
            </div>
          </div>
        )}
        {messages.map((message) => (
          <article key={message.id} className={message.role} aria-label={message.role === 'user' ? 'You' : 'Genie'}>
            {message.parts.map((part, index) => {
              if (part.type === 'text') return part.text.trim() && <p key={index} className="bubble">{part.text}</p>
              if (!isToolUIPart(part)) return null
              const canConfirm = !busy && message === messages.at(-1) && index === message.parts.length - 1
              return <ToolCall key={part.toolCallId} part={part} orders={orders} onConfirm={canConfirm ? () => send(CONFIRM_TEXT) : undefined} />
            })}
          </article>
        ))}
        {busy && <p className="working"><Lamp className="rubbing" />Genie is on it…</p>}
        {error && <p className="error" role="alert">{error.message || 'Something went wrong. Please try again.'}</p>}
        {voice.problem && <p className="error" role="alert">{voice.problem}</p>}
        <div ref={end} />
      </div>
      <form
        className="composer"
        onSubmit={(event: FormEvent) => {
          event.preventDefault()
          if (voice.listening) voice.finish(true)
          else send(text)
        }}
      >
        {voice.supported && (
          <button type="button" className="mic" aria-label={voice.listening ? 'Stop listening' : 'Speak to Genie'} aria-pressed={voice.listening} disabled={busy} onClick={() => (voice.listening ? voice.finish(false) : voice.start(text))}><Mic /></button>
        )}
        <input
          ref={box}
          value={text}
          onPointerDown={voice.listening ? voice.stop : undefined}
          onChange={(event) => {
            if (voice.listening) voice.stop() // they correct it by hand
            setText(event.target.value)
          }}
          maxLength={1000}
          placeholder={voice.listening ? 'Listening…' : 'I wish for…'}
          aria-label="Message Genie"
          autoFocus
        />
        {busy ? <button type="button" onClick={stop}>Stop</button> : <button className="primary" disabled={!text.trim()}>Send</button>}
      </form>
    </main>
  )
}
