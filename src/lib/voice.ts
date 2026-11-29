import { useCallback, useState } from 'react';

interface SpeechRecEvent {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}

interface SpeechRecInstance {
  lang: string;
  start: () => void;
  onresult: ((e: SpeechRecEvent) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
}

export function isVoiceSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecInstance;
    webkitSpeechRecognition?: new () => SpeechRecInstance;
  };
  return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
}

export function useVoiceInput(onResult: (text: string) => void) {
  const [listening, setListening] = useState(false);

  const start = useCallback(() => {
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecInstance;
      webkitSpeechRecognition?: new () => SpeechRecInstance;
    };
    const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SR) return;
    try {
      const recog = new SR();
      recog.lang = 'en-IN';
      recog.onresult = (e) => {
        const txt = e.results[0]?.[0]?.transcript?.replace(/\.$/, '').trim() || '';
        if (txt) onResult(txt);
      };
      recog.onend = () => setListening(false);
      recog.onerror = () => setListening(false);
      setListening(true);
      recog.start();
    } catch {
      setListening(false);
    }
  }, [onResult]);

  return { listening, start, supported: isVoiceSupported() };
}
