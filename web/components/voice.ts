import { useEffect, useRef, useState } from 'react'

// TypeScript does not know the speech recognition API yet. Only what is used here.
type Recognition = {
  lang: string
  interimResults: boolean
  onresult: (event: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void
  onerror: (event: { error: string }) => void
  onend: () => void
  start: () => void
  abort: () => void
}
type Recogniser = new () => Recognition

const PROBLEMS: Record<string, string> = {
  'not-allowed': 'Allow the microphone for this page to talk to Genie.',
  'audio-capture': 'No microphone was found.',
  'no-speech': 'I did not hear anything. Tap the microphone and try again.',
  network: 'Speech recognition is not reachable right now. You can still type.',
}

/** Speech in and out, with what the browser has built in. onText gets the words so far, onDone the whole sentence. */
export function useVoice({ onText, onDone }: { onText: (text: string) => void; onDone: (text: string) => void }) {
  const current = useRef<Recognition>(undefined)
  const [listening, setListening] = useState(false)
  const [problem, setProblem] = useState('')
  const speech = window as { SpeechRecognition?: Recogniser; webkitSpeechRecognition?: Recogniser }
  const Recogniser = speech.SpeechRecognition ?? speech.webkitSpeechRecognition

  function stop() {
    current.current?.abort()
    window.speechSynthesis?.cancel()
  }
  useEffect(() => stop, [])

  function listen() {
    if (!Recogniser) return
    stop() // or Genie would hear itself
    const recognition = new Recogniser()
    recognition.lang = 'en-IN' // also copes with Hinglish, and writes it in Latin letters
    recognition.interimResults = true
    recognition.onresult = ({ results }) => {
      const all = Array.from(results)
      const text = all.map((result) => result[0]?.transcript ?? '').join('').trim()
      onText(text)
      if (text && all.every((result) => result.isFinal)) onDone(text)
    }
    recognition.onerror = ({ error }) => {
      if (error !== 'aborted') setProblem(PROBLEMS[error] ?? 'I could not hear that. You can still type.')
    }
    recognition.onend = () => {
      if (current.current === recognition) setListening(false)
    }
    current.current = recognition
    setProblem('')
    setListening(true)
    recognition.start()
  }

  function say(text: string) {
    if (!text || !window.speechSynthesis) return
    const words = new SpeechSynthesisUtterance(text)
    words.lang = /\p{Script=Devanagari}/u.test(text) ? 'hi-IN' : 'en-IN'
    window.speechSynthesis.cancel()
    window.speechSynthesis.speak(words)
  }

  return { supported: Recogniser !== undefined, listening, problem, listen, stop, say }
}
