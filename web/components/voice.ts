import { useEffect, useRef, useState } from 'react'
import { listen, type Recogniser } from '@/lib/listen'

const PROBLEMS: Record<string, string> = {
  'not-allowed': 'Allow the microphone for this page to talk to Genie.',
  'audio-capture': 'No microphone was found.',
  'no-speech': 'I did not hear anything. Tap the microphone and try again.',
  network: 'Speech recognition is not reachable right now. You can still type.',
}

/** Speech in and out, with what the browser has built in. onText gets the words so far, onDone the whole sentence. */
export function useVoice({ onText, onDone }: { onText: (text: string) => void; onDone: (text: string) => void }) {
  const current = useRef<ReturnType<typeof listen>>(undefined)
  const [listening, setListening] = useState(false)
  const [problem, setProblem] = useState('')
  const speech = window as { SpeechRecognition?: Recogniser; webkitSpeechRecognition?: Recogniser }
  const Recogniser = speech.SpeechRecognition ?? speech.webkitSpeechRecognition

  function stop() {
    current.current?.cancel()
    setListening(false)
    window.speechSynthesis?.cancel()
  }
  useEffect(() => stop, [])

  function start(typed: string) {
    if (!Recogniser) return
    stop() // or Genie would hear itself
    setProblem('')
    setListening(true)
    current.current = listen(Recogniser, typed, {
      onText,
      onProblem: (error) => setProblem(PROBLEMS[error] ?? 'I could not hear that. You can still type.'),
      onEnd: (text, send) => {
        setListening(false)
        if (send && text) onDone(text)
      },
    })
  }

  /** They are done speaking. Waits for the last words, then sends all of it or leaves it in the box. */
  const finish = (send: boolean) => current.current?.finish(send)

  function say(text: string) {
    if (!text || !window.speechSynthesis) return
    const words = new SpeechSynthesisUtterance(text)
    words.lang = /\p{Script=Devanagari}/u.test(text) ? 'hi-IN' : 'en-IN'
    window.speechSynthesis.cancel()
    window.speechSynthesis.speak(words)
  }

  return { supported: Recogniser !== undefined, listening, problem, start, finish, stop, say }
}
