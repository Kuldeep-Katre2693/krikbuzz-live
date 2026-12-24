import { useCallback, useEffect, useRef, useState } from 'react';

interface RecognitionResult {
  isFinal: boolean;
  0: { transcript: string };
}

interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onnomatch: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onresult: ((event: { resultIndex: number; results: ArrayLike<RecognitionResult> }) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

const errors: Record<string, string> = {
  'not-allowed': 'Microphone permission was denied. You can allow it in your browser settings or type your question.',
  'service-not-allowed': 'Speech recognition is blocked by your browser. You can still type your question.',
  'audio-capture': 'No microphone is available. Check your audio input or type your question.',
  'no-speech': 'No speech was detected. Try again or type your question.',
  'network': 'The browser speech service could not be reached. Try again or type your question.',
  'language-not-supported': 'The browser speech service does not support this language. You can still type your question.',
  'aborted': 'Voice input was interrupted. You can still type your question.',
};

type Stage = 'idle' | 'starting' | 'listening' | 'stopping';
interface Session {
  engine: Recognition;
  timer?: ReturnType<typeof setTimeout>;
  stopping: boolean;
}

export function useSpeechRecognition(enabled: boolean, maxLength: number, onTranscript: (text: string) => void) {
  const platform = window as SpeechWindow;
  const Engine = platform.SpeechRecognition ?? platform.webkitSpeechRecognition;
  const session = useRef<Session | undefined>(undefined);
  const [stage, setStage] = useState<Stage>('idle');
  const [message, setMessage] = useState('');

  const release = useCallback((abort: boolean) => {
    const current = session.current;
    if (!current) return false;
    session.current = undefined;
    clearTimeout(current.timer);
    const { engine } = current;
    engine.onstart = engine.onend = engine.onnomatch = engine.onerror = engine.onresult = null;
    if (abort) {
      try { engine.abort(); } catch { /* The browser may already have released the microphone. */ }
    }
    return true;
  }, []);

  const cancel = useCallback((reason = 'Voice input cancelled.') => {
    if (!release(true)) return;
    setStage('idle');
    setMessage(reason);
  }, [release]);

  useEffect(() => {
    if (!enabled) cancel('Voice input ended because the live connection or Ask panel closed.');
  }, [enabled, cancel]);

  useEffect(() => {
    const offline = () => cancel('Voice input is unavailable offline.');
    const leaving = () => cancel('Voice input was interrupted.');
    window.addEventListener('offline', offline);
    window.addEventListener('pagehide', leaving);
    return () => {
      window.removeEventListener('offline', offline);
      window.removeEventListener('pagehide', leaving);
      release(true);
    };
  }, [cancel, release]);

  function start() {
    if (!Engine || !enabled || !navigator.onLine || session.current) return;
    setMessage('');
    setStage('starting');
    try {
      const engine = new Engine();
      const active: Session = { engine, stopping: false };
      session.current = active;
      let spoken = '';
      engine.lang = navigator.languages.find(language => /^en(?:-|$)/i.test(language)) ?? 'en-IN';
      engine.continuous = false;
      engine.interimResults = false;
      engine.onstart = () => { if (session.current === active && !active.stopping) setStage('listening'); };
      engine.onresult = ({ resultIndex, results }) => {
        if (session.current !== active) return;
        for (let index = resultIndex; index < results.length; index++) {
          const result = results[index];
          if (result?.isFinal) spoken = `${spoken} ${result[0].transcript.trim()}`.trim().slice(0, maxLength);
        }
      };
      engine.onerror = ({ error }) => {
        if (session.current === active) cancel(Object.hasOwn(errors, error) ? errors[error] : errors.aborted);
      };
      engine.onnomatch = () => { if (session.current === active) cancel(errors['no-speech']); };
      engine.onend = () => {
        if (session.current !== active) return;
        release(false);
        setStage('idle');
        if (spoken && navigator.onLine) {
          onTranscript(spoken);
          setMessage('Review the question before asking.');
        } else setMessage(navigator.onLine ? errors['no-speech']! : 'Voice input is unavailable offline.');
      };
      active.timer = setTimeout(() => cancel('Voice input timed out. Try again or type your question.'), 45_000);
      engine.start();
    } catch (failure) {
      release(true);
      setStage('idle');
      setMessage(failure instanceof DOMException && (failure.name === 'NotAllowedError' || failure.name === 'SecurityError')
        ? errors['not-allowed']! : 'Voice input could not start. Check your microphone or type your question.');
    }
  }

  function stop() {
    const active = session.current;
    if (!active || active.stopping) return;
    active.stopping = true;
    setStage('stopping');
    clearTimeout(active.timer);
    active.timer = setTimeout(() => cancel('Voice input could not finish. Try again or type your question.'), 5000);
    try { active.engine.stop(); } catch { cancel(errors.aborted); }
  }

  return { supported: Boolean(Engine), stage, message, start, stop, cancel };
}
