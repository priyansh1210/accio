// TypeScript does not know the speech recognition API yet. Only what is used here.
type Recognition = {
  lang: string
  interimResults: boolean
  continuous: boolean
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
  abort: () => void
}
export type Recogniser = new () => Recognition

/** Nothing new for this long means that they are done. A shorter pause is somebody thinking, as in "yes … but make it two". */
export const QUIET_MS = 2000
/** How long the last words may take once the microphone is off. */
const LAST_WORDS_MS = 1500
const MAX_LENGTH = 1000 // of a message. Also ends it when a television keeps talking.

type Handlers = {
  onText: (text: string) => void
  onProblem: (error: string) => void
  /** Once. Without send, the words wait in the box for the user to look at. */
  onEnd: (text: string, send: boolean) => void
}

/** Listens until they are done, and adds what they say to what they typed. Only whole sentences are ever sent. */
export function listen(Recogniser: Recogniser, typed: string, { onText, onProblem, onEnd }: Handlers) {
  let recognition: Recognition
  let earlier = '' // from recognitions that have ended
  let latest = ''
  let isFinal = true // false while the recogniser may still change the latest words
  let closing = false
  let send = false
  let timer: ReturnType<typeof setTimeout>
  // Safari leaves out the spaces between results, Chrome does not.
  const text = () => `${typed} ${earlier} ${latest}`.replace(/\s+/g, ' ').trim()

  function open() {
    recognition = new Recogniser()
    recognition.lang = 'en-IN' // also copes with Hinglish, and writes it in Latin letters
    recognition.interimResults = true
    // Otherwise Chrome ends after half a second of silence. Older Chrome on Android repeats words with it, so there we start again instead.
    recognition.continuous = !/android/i.test(navigator.userAgent)
    recognition.onresult = ({ results }) => {
      const all = Array.from(results)
      latest = all.map((result) => result[0]?.transcript ?? '').join(' ')
      isFinal = all.every((result) => result.isFinal)
      onText(text())
      if (closing) return
      clearTimeout(timer)
      if (text().length > MAX_LENGTH) finish(false)
      else timer = setTimeout(finish, QUIET_MS, true)
    }
    recognition.onerror = ({ error }) => {
      if (error === 'no-speech' && (closing || earlier || latest)) return // they were just done
      if (error !== 'aborted') onProblem(error)
      send = false
      end()
    }
    recognition.onend = () => {
      if (closing || !isFinal) return end()
      earlier += ` ${latest}`
      latest = ''
      if (earlier.trim()) return open()
      onProblem('no-speech')
      end()
    }
    recognition.start()
  }

  /** Turns the microphone off, but waits for the last words. */
  function finish(andSend: boolean) {
    send = andSend
    if (closing) return
    closing = true
    clearTimeout(timer)
    timer = setTimeout(end, LAST_WORDS_MS) // Safari does not always say that it has ended
    recognition.stop()
  }

  /** Turns the microphone off at once. What is in the box stays. */
  function cancel() {
    closing = true
    clearTimeout(timer)
    recognition.onresult = recognition.onerror = recognition.onend = null
    recognition.abort()
  }

  function end() {
    cancel()
    onEnd(text(), send && isFinal)
  }

  open()
  return { finish, cancel }
}
