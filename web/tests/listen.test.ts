import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { isClearYes } from '@/lib/consent'
import { listen, QUIET_MS } from '@/lib/listen'

/** Behaves as Chrome does: without continuous it ends at the first pause, stop() still delivers the last words, abort() does not. */
class Mic {
  static all: Mic[] = []
  static get now() {
    return Mic.all.at(-1)!
  }
  lang = ''
  interimResults = false
  continuous = false
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null = null
  onerror: ((event: { error: string }) => void) | null = null
  onend: (() => void) | null = null
  on = false
  finals: string[] = []
  hearing = ''
  constructor() {
    Mic.all.push(this)
  }
  start() {
    this.on = true
  }
  stop() {
    setTimeout(() => {
      if (this.hearing) this.pause()
      this.end()
    }, 200)
  }
  abort() {
    this.end()
  }
  /** Words that it may still change. With late, it has not told anybody yet. */
  say(words: string, late = false) {
    this.hearing = `${this.hearing} ${words}`.trim()
    if (!late) this.tell()
  }
  pause() {
    this.finals.push(this.hearing)
    this.hearing = ''
    this.tell()
    if (!this.continuous) this.end()
  }
  end() {
    if (this.on) this.onend?.()
    this.on = false
  }
  tell() {
    const results = [...this.finals.map((words) => [words, true] as const), ...(this.hearing ? [[this.hearing, false] as const] : [])]
    this.onresult?.({ results: results.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal })) })
  }
}

function start(typed = '') {
  const heard = { onText: vi.fn(), onProblem: vi.fn(), onEnd: vi.fn() }
  return { ...heard, ...listen(Mic, typed, heard) }
}

beforeEach(() => {
  vi.useFakeTimers()
  Mic.all = []
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/159.0.0.0'
const ANDROID = 'Mozilla/5.0 (Linux; Android 16) Chrome/159.0.0.0 Mobile'

test.each([['a computer', DESKTOP], ['Android, which ends at every pause', ANDROID]])('a wish with pauses is sent whole and once on %s', (_, userAgent) => {
  vi.stubGlobal('navigator', { userAgent })
  const { onText, onEnd } = start()
  for (const words of ['something spicy', 'under 300 rupees', 'in 30 minutes']) {
    vi.advanceTimersByTime(QUIET_MS - 300)
    Mic.now.say(words)
    Mic.now.pause()
  }
  expect(onEnd).not.toHaveBeenCalled()
  expect(onText).toHaveBeenLastCalledWith('something spicy under 300 rupees in 30 minutes')
  vi.advanceTimersByTime(60_000)
  expect(onEnd.mock.calls).toEqual([['something spicy under 300 rupees in 30 minutes', true]])
  expect(Mic.all.filter((mic) => mic.on)).toEqual([])
})

test('a yes that goes on after a pause is never sent as a yes', () => {
  const { onEnd } = start()
  Mic.now.say('yes')
  Mic.now.pause()
  vi.advanceTimersByTime(QUIET_MS - 100)
  Mic.now.say('but make it two')
  vi.advanceTimersByTime(60_000)
  expect(onEnd.mock.calls).toEqual([['yes but make it two', true]])
  expect(isClearYes(onEnd.mock.calls[0]![0])).toBe(false)
})

test('nor if they press Send before the last words have arrived', () => {
  const { finish, onEnd } = start()
  Mic.now.say('yes')
  Mic.now.say('but make it two', true)
  finish(true)
  vi.advanceTimersByTime(60_000)
  expect(onEnd.mock.calls).toEqual([['yes but make it two', true]])
})

test('words that the recogniser never settled on wait in the box', () => {
  const { finish, onEnd } = start()
  Mic.now.stop = () => {} // as Safari, which does not always end
  Mic.now.say('yes')
  finish(true)
  vi.advanceTimersByTime(60_000)
  expect(onEnd.mock.calls).toEqual([['yes', false]])
})

test('the same if it breaks off in the middle of a word or an error comes', () => {
  const first = start()
  Mic.now.say('yes')
  Mic.now.end()
  expect(first.onEnd.mock.calls).toEqual([['yes', false]])

  const second = start()
  Mic.now.say('yes')
  Mic.now.pause()
  Mic.now.onerror?.({ error: 'network' })
  vi.advanceTimersByTime(60_000)
  expect(second.onProblem.mock.calls).toEqual([['network']])
  expect(second.onEnd.mock.calls).toEqual([['yes', false]])
})

test('tapping the microphone keeps the last words, but leaves them to be checked', () => {
  const { finish, onEnd } = start()
  Mic.now.say('masala dosa')
  Mic.now.say('and chai', true)
  finish(false)
  vi.advanceTimersByTime(60_000)
  expect(onEnd.mock.calls).toEqual([['masala dosa and chai', false]])
})

test('what they typed stays in front of what they say', () => {
  const { finish, onText, onEnd } = start('for two people ')
  Mic.now.say('masala dosa')
  expect(onText).toHaveBeenLastCalledWith('for two people masala dosa')
  finish(true)
  vi.advanceTimersByTime(60_000)
  expect(onEnd.mock.calls).toEqual([['for two people masala dosa', true]])
})

test('once they correct it by hand, nothing they said comes back', () => {
  const { cancel, onText, onEnd } = start()
  const mic = Mic.now
  mic.say('masala dose')
  cancel()
  mic.say('please')
  vi.advanceTimersByTime(60_000)
  expect(onText).toHaveBeenCalledOnce()
  expect(onEnd).not.toHaveBeenCalled()
  expect(mic.on).toBe(false)
})

test('hearing nothing is reported, also if the browser just ends', () => {
  const first = start()
  Mic.now.end()
  expect(first.onProblem.mock.calls).toEqual([['no-speech']])
  expect(first.onEnd.mock.calls).toEqual([['', false]])

  const second = start()
  Mic.now.onerror?.({ error: 'no-speech' })
  Mic.now.end()
  expect(second.onProblem.mock.calls).toEqual([['no-speech']])
  expect(second.onEnd).toHaveBeenCalledOnce()
})

test('silence after their words is no problem', () => {
  vi.stubGlobal('navigator', { userAgent: ANDROID })
  const { onProblem, onEnd } = start()
  Mic.now.say('masala dosa')
  Mic.now.pause()
  Mic.now.onerror?.({ error: 'no-speech' })
  Mic.now.end()
  vi.advanceTimersByTime(60_000)
  expect(onProblem).not.toHaveBeenCalled()
  expect(onEnd.mock.calls).toEqual([['masala dosa', true]])
})

test('a television that never stops does not keep the microphone on, and is not sent', () => {
  const { onEnd } = start()
  for (let i = 0; i < 300 && Mic.now.on; i++) {
    Mic.now.say('and now the news')
    vi.advanceTimersByTime(1000)
  }
  expect(Mic.now.on).toBe(false)
  expect(onEnd.mock.calls).toEqual([[expect.stringContaining('the news'), false]])
})
