import { useState } from 'react'
import { Account } from './account'
import { Biryani, Chilli, CurlyArrow, Dosa, Lamp, Lime, Logo, Pin, Samosa, Scooter } from './art'

const DISHES = ['Masala Dosa', 'Chilli Paneer', 'Hyderabadi Chicken Biryani', 'Pav Bhaji', 'Gulab Jamun', 'Kung Pao Chicken', 'Pani Puri', 'Prawn Curry']
const FACTS = [['6', 'cities'], ['120', 'restaurants'], ['3,000', 'dishes']]
const ROUTE = 'M-20 70C180 0 320 150 520 80S860 10 1020 90 1180 90 1240 60'

export function Landing({ onDone }: { onDone: () => Promise<unknown> }) {
  const [isNew, setIsNew] = useState(false)
  const [invited] = useState(() => new URLSearchParams(location.search).has('group'))
  return (
    <div className="landing">
      <header className="bar">
        <Logo />
        <a className="button" href="#start" onClick={() => setIsNew(false)}>Log in</a>
      </header>

      <main>
        <div className="first-screen">
        <section className="hero">
          <div className="pitch">
            <h1>Hungry?<br />Just make<br />a <em>wish</em></h1>
            {invited && <p><strong>A friend invited you to a group order. Log in or create an account to join.</strong></p>}
            <p>Tell Genie what you feel like. It finds the dish, checks it against your diet and allergies, and always asks before ordering.</p>
          </div>
          <div className="scene"><div>
            <span className="food f1"><i><Dosa /></i></span>
            <span className="food f2"><i><Chilli /></i></span>
            <span className="food f3"><i><Biryani /></i></span>
            <span className="food f4"><i><Samosa /></i></span>
            <span className="food f5"><i><Lime /></i></span>
            <Lamp className="lamp" />
          </div></div>
          <Account isNew={isNew} setIsNew={setIsNew} onDone={onDone} />
        </section>

        <div className="marquee" aria-hidden="true">
          <div>{[...DISHES, ...DISHES].map((dish, i) => <span key={i}>{dish}</span>)}</div>
        </div>
        </div>

        <section className="how">
          <h2>From wish to doorstep</h2>
          <svg className="route" viewBox="0 0 1200 150" aria-hidden="true">
            <path d={ROUTE} />
            <g className="rider"><g transform="scale(1.7)"><Scooter /></g></g>
          </svg>
          <ol>
            <li className="frame">
              <Pin />
              <div>
                <h3>Say it your way</h3>
                <p>In English or Hinglish, with a budget or a deadline.</p>
                <p className="bubble mine">Something spicy under ₹300, in 30 minutes</p>
              </div>
            </li>
            <li className="frame">
              <Pin />
              <div>
                <h3>Genie checks it</h3>
                <p>Anything that breaks your diet or allergies never reaches the cart.</p>
                <p className="check yes">Mysore Masala Dosa</p>
                <p className="check no">Peanut Chikki <small>contains peanut</small></p>
              </div>
            </li>
            <li className="frame">
              <Pin />
              <div>
                <h3>You say yes</h3>
                <p>See the full bill first. No yes, no order.</p>
                <span className="stamp">Ordered!</span>
              </div>
            </li>
          </ol>
        </section>

        <section className="promise">
          <div>
            <h2>Allergies are no place for <em>guesswork</em></h2>
            <p>The AI suggests. Plain, tested code decides what is safe for you, and nothing in a chat can switch it off.</p>
          </div>
          <dl>
            {FACTS.map(([number, label]) => <div key={label}><dt>{label}</dt><dd>{number}</dd></div>)}
          </dl>
        </section>

        <section className="last">
          <CurlyArrow />
          <a className="button primary" href="#start" onClick={() => setIsNew(true)}>Make your first wish</a>
        </section>
      </main>

      <footer>
        <Logo />
      </footer>
    </div>
  )
}
