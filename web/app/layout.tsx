import type { Metadata, Viewport } from 'next'
import { Gabarito, Yellowtail } from 'next/font/google'
import type { ReactNode } from 'react'
import './globals.css'

const gabarito = Gabarito({ subsets: ['latin', 'latin-ext'], variable: '--sans' })
const yellowtail = Yellowtail({ weight: '400', subsets: ['latin'], variable: '--script' })

export const metadata: Metadata = {
  title: 'Twiggy Genie',
  description: 'Order food by chatting. Your diet and allergies are always respected.',
}

// On phones the keyboard shrinks the page instead of covering the message box.
export const viewport: Viewport = { interactiveWidget: 'resizes-content' }

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-IN" className={`${gabarito.variable} ${yellowtail.variable}`}>
      <body>{children}</body>
    </html>
  )
}
