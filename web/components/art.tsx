import type { ReactNode } from 'react'

/** Original artwork, drawn as die-cut stickers: a thick cream edge with a flat shadow under it. */

const RED = '#cf1b2b'
const GREEN = '#1d4a33'
const LEAF = '#6fae3c'
const YELLOW = '#ffc61a'
const GOLD = '#ee9d17'
const CREAM = '#fff4e0'
const SHADOW = '#1d4a3326'

function Sticker({ outline, children }: { outline: string; children: ReactNode }) {
  return (
    <svg viewBox="0 0 120 120" aria-hidden="true">
      <path d={outline} transform="translate(3 5)" fill={SHADOW} stroke={SHADOW} strokeWidth="14" strokeLinejoin="round" />
      <path d={outline} fill={CREAM} stroke={CREAM} strokeWidth="14" strokeLinejoin="round" />
      {children}
    </svg>
  )
}

const chilli = 'M32 34C32 74 58 100 100 100 84 86 70 66 64 32 56 22 38 22 32 34Z'
export const Chilli = () => (
  <Sticker outline={chilli}>
    <path d={chilli} fill={RED} />
    <path d="M42 42C44 66 56 82 72 90" fill="none" stroke={CREAM} strokeWidth="4" strokeLinecap="round" opacity=".7" />
    <path d="M28 36C34 28 42 34 48 30 54 34 62 28 68 34 64 20 34 18 28 36Z" fill={LEAF} />
    <path d="M47 26C46 18 50 12 57 11" fill="none" stroke={GREEN} strokeWidth="6" strokeLinecap="round" />
  </Sticker>
)

const samosa = 'M60 20C66 20 69 26 73 33L102 88C106 97 101 102 93 101 71 97 49 97 27 101 19 102 14 97 18 88L47 33C51 26 54 20 60 20Z'
export const Samosa = () => (
  <Sticker outline={samosa}>
    <path d={samosa} fill={YELLOW} />
    <path d="M60 20C66 20 69 26 73 33L102 88C106 97 101 102 93 101 84 99 75 98 66 98 76 74 72 44 60 20Z" fill={GOLD} />
    <path d="M27 92C48 87 72 87 93 92" fill="none" stroke={GREEN} strokeWidth="4" strokeLinecap="round" strokeDasharray="1 9" />
    <path d="M52 42 38 70" stroke={CREAM} strokeWidth="5" strokeLinecap="round" />
  </Sticker>
)

const round = 'M60 16A44 44 0 1 1 59.9 16Z'
export const Lime = () => (
  <Sticker outline={round}>
    <circle cx="60" cy="60" r="44" fill={GREEN} />
    <circle cx="60" cy="60" r="37" fill={CREAM} />
    {[0, 60, 120, 180, 240, 300].map((turn) => (
      <path key={turn} d="M60 56 44 32C52 25 68 25 76 32Z" fill={LEAF} transform={`rotate(${turn} 60 60)`} />
    ))}
  </Sticker>
)

const handi = 'M24 48C14 74 28 102 60 102 92 102 106 74 96 48 92 26 74 20 60 20 46 20 28 26 24 48Z'
export const Biryani = () => (
  <Sticker outline={handi}>
    <path d="M28 50C30 28 46 22 60 22 74 22 90 28 92 50Z" fill={YELLOW} />
    <path d="M40 40l8-5M56 32l8 4M74 40l7 3M62 44l8-3M48 46l5 1" stroke={RED} strokeWidth="4" strokeLinecap="round" />
    <path d="M68 28c6-4 12-2 14 3-6 3-11 2-14-3Z" fill={LEAF} />
    <path d="M24 52C16 76 30 101 60 101 90 101 104 76 96 52Z" fill={RED} />
    <path d="M36 66C36 80 44 90 54 92" fill="none" stroke={CREAM} strokeWidth="5" strokeLinecap="round" opacity=".7" />
    <rect x="18" y="46" width="84" height="11" rx="5.5" fill={GREEN} />
  </Sticker>
)

const dosa = 'M18 74C14 62 22 54 32 50L86 26C98 22 107 30 106 42 105 50 100 54 92 58L40 86C30 91 21 86 18 74Z'
export const Dosa = () => (
  <Sticker outline={dosa}>
    <path d={dosa} fill={YELLOW} />
    <path d="M22 80C34 78 84 52 105 44 104 51 99 54 92 58L40 86C33 90 26 88 22 80Z" fill={GOLD} />
    <ellipse cx="29" cy="69" rx="10" ry="15" transform="rotate(-24 29 69)" fill={CREAM} />
    <path d="M31 77C24 78 22 66 29 62 35 60 37 69 31 71" fill="none" stroke={GOLD} strokeWidth="4" strokeLinecap="round" />
    <path d="M54 50 64 45M74 41 84 37" stroke={CREAM} strokeWidth="5" strokeLinecap="round" />
  </Sticker>
)

/** The lamp every wish comes out of. */
export const Lamp = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 400 260" className={className} aria-hidden="true">
    <ellipse cx="196" cy="246" rx="130" ry="10" fill={SHADOW} />
    <path d="M92 118C36 72 6 134 40 164 58 180 84 176 100 168" fill="none" stroke={GREEN} strokeWidth="28" strokeLinecap="round" />
    <path d="M92 118C36 72 6 134 40 164 58 180 84 176 100 168" fill="none" stroke={GOLD} strokeWidth="15" strokeLinecap="round" />
    <g stroke={GREEN} strokeWidth="7" strokeLinejoin="round">
      <path d="M156 204H236L262 238H130Z" fill={GOLD} />
      <path d="M72 132C78 180 130 208 196 208 262 208 298 176 318 142 332 118 352 98 386 78 344 74 316 90 296 112 266 104 228 102 196 102 142 102 88 106 72 132Z" fill={YELLOW} />
      <path d="M136 102C142 66 246 66 252 102Z" fill={RED} />
      <circle cx="194" cy="62" r="13" fill={YELLOW} />
    </g>
    <path d="M96 150C112 184 160 199 202 198 254 196 284 172 302 146 268 164 150 176 96 150Z" fill={GOLD} />
    <path d="M104 130C130 118 168 116 198 116" fill="none" stroke={CREAM} strokeWidth="9" strokeLinecap="round" />
    <path d="M194 136 200 149 214 151 204 161 206 175 194 168 182 175 184 161 174 151 188 149Z" fill={RED} />
  </svg>
)

export const Pin = () => (
  <svg viewBox="0 0 48 56" className="pin" aria-hidden="true">
    <path d="M20 36 10 54" stroke="#8d8d8d" strokeWidth="3" strokeLinecap="round" />
    <path d="M10 26 32 40 36 32 34 24 40 16 26 6 20 14 14 18Z" fill="#a51320" />
    <ellipse cx="33" cy="11" rx="12" ry="9" transform="rotate(34 33 11)" fill={RED} />
    <ellipse cx="30" cy="8" rx="4" ry="2.5" transform="rotate(34 30 8)" fill={CREAM} opacity=".7" />
  </svg>
)

export const CurlyArrow = () => (
  <svg viewBox="0 0 150 90" className="curl" aria-hidden="true" fill="none" stroke={GREEN} strokeWidth="5" strokeLinecap="round" strokeLinejoin="round">
    <path pathLength="1" d="M6 20C46 4 88 20 82 48 78 66 54 62 58 44 64 22 112 26 132 70" />
    <path pathLength="1" d="M112 64 134 74 140 50" />
  </svg>
)

/** The rider, drawn around 0,0 so that it can sit on a route. Faces right. */
export const Scooter = () => (
  <g>
    <circle cx="-15" cy="5" r="7" fill={GREEN} /><circle cx="-15" cy="5" r="2.5" fill={CREAM} />
    <circle cx="17" cy="5" r="7" fill={GREEN} /><circle cx="17" cy="5" r="2.5" fill={CREAM} />
    <path d="M-23 1C-23-9-15-11-6-10L-3-2H6L10-19H15L19-1" fill="none" stroke={RED} strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
    <rect x="-27" y="-27" width="17" height="15" rx="2" fill={YELLOW} stroke={GREEN} strokeWidth="2" />
    <path d="M-4-11-1-24 9-17" fill="none" stroke={GREEN} strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
    <circle cx="0" cy="-32" r="6.5" fill={RED} /><path d="M1-31H8" stroke={GREEN} strokeWidth="3" strokeLinecap="round" />
  </g>
)

export function Logo() {
  return (
    <span className="logo">
      <Lamp />
      <span>Twiggy <em>Genie</em></span>
    </span>
  )
}

export function Mic() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" aria-hidden="true">
      <rect x="9" y="2.5" width="6" height="11.5" rx="3" fill="currentColor" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3.5" />
    </svg>
  )
}
