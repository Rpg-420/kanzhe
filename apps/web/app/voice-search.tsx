'use client';

/**
 * Persian voice search — a microphone beside the home search box.
 *
 * The Web Speech API is Chrome-only and typed nowhere in `lib.dom`, so the shape
 * it is used through is declared here rather than cast to `any`. Support is a
 * browser fact: it is read in an effect, never during render, so the server and
 * the first client paint agree (both render nothing) and hydration cannot
 * mismatch. When the API is missing the button does not exist at all — a dead
 * microphone is worse than no microphone.
 *
 * The listening flag is cleared from `onend`, `onerror` AND `onabort`: any of
 * those can be the last event a browser sends, and a button stuck "on" would
 * swallow the next press.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale } from './i18n';
import { IconMic } from './components/Icons';

interface SpeechAlternative {
  transcript: string;
}
interface SpeechResult {
  readonly length: number;
  readonly 0: SpeechAlternative;
}
interface SpeechResultList {
  readonly length: number;
  readonly [index: number]: SpeechResult;
}
interface SpeechResultEvent {
  readonly results: SpeechResultList;
}
interface SpeechErrorEvent {
  readonly error?: string;
}
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechResultEvent) => void) | null;
  onerror: ((event: SpeechErrorEvent) => void) | null;
  onend: (() => void) | null;
  onabort: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

/** The constructor this browser offers, or null where speech input does not exist. */
function recognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const scope = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
}

interface VoiceSearchButtonProps {
  /** The recognised sentence — the page puts it in the box and searches. */
  onTranscript: (text: string) => void;
  /** User-facing failure text for the page's status line. */
  onError: (message: string) => void;
  style?: React.CSSProperties;
}

export function VoiceSearchButton({ onTranscript, onError, style }: VoiceSearchButtonProps) {
  const { t } = useLocale();
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  /** Listeners outlive renders, so they read the latest callbacks through a ref. */
  const callbacks = useRef({ onTranscript, onError, t });
  callbacks.current = { onTranscript, onError, t };

  useEffect(() => {
    setSupported(recognitionCtor() !== null);
    return () => {
      // Leaving the page mid-listen must release the microphone.
      recognitionRef.current?.abort();
      recognitionRef.current = null;
    };
  }, []);

  const stop = useCallback(() => {
    recognitionRef.current?.stop();
    setListening(false);
  }, []);

  const begin = useCallback(() => {
    const Ctor = recognitionCtor();
    if (!Ctor) return;
    recognitionRef.current?.abort();

    const recognition = new Ctor();
    recognition.lang = 'fa-IR';
    recognition.interimResults = false; // one finished sentence, not a stream of guesses
    recognition.continuous = false;
    recognition.maxAlternatives = 1;

    const reset = () => {
      if (recognitionRef.current === recognition) recognitionRef.current = null;
      setListening(false);
    };

    recognition.onresult = (event) => {
      const transcript = event.results[0]?.[0]?.transcript?.trim() ?? '';
      if (transcript) callbacks.current.onTranscript(transcript);
      setListening(false);
    };
    recognition.onerror = (event) => {
      const code = event.error ?? '';
      const { onError: report, t: translate } = callbacks.current;
      if (code === 'aborted') { /* the listener cancelled: stay quiet */ }
      else if (code === 'no-speech') report(translate('voiceNoSpeech'));
      else if (code === 'not-allowed' || code === 'service-not-allowed') report(translate('voiceDenied'));
      else report(translate('voiceFailed'));
      setListening(false);
    };
    recognition.onend = reset;
    recognition.onabort = reset;

    try {
      recognition.start();
      recognitionRef.current = recognition;
      setListening(true);
    } catch {
      // `start()` throws when a previous session is still open.
      reset();
      callbacks.current.onError(callbacks.current.t('voiceFailed'));
    }
  }, []);

  if (!supported) return null;

  return (
    <button
      type="button"
      onClick={listening ? stop : begin}
      aria-pressed={listening}
      aria-label={t('voiceSearch')}
      title={listening ? t('voiceListening') : t('voiceSearch')}
      style={{ ...mic, ...(listening ? micLive : null), ...style }}
    >
      <IconMic size={16} />
    </button>
  );
}

const mic: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  background: 'transparent',
  color: 'var(--fg)',
  border: '1px solid var(--border)',
  borderRadius: 8,
  padding: '8px 12px',
  minWidth: 44,
  minHeight: 44,
  cursor: 'pointer',
  fontFamily: 'inherit',
  lineHeight: 1,
};
const micLive: React.CSSProperties = {
  color: 'var(--accent)',
  borderColor: 'var(--accent)',
};
