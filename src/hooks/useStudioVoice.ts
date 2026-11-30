import { useCallback, useEffect, useRef, useState } from 'react';
import { host, resolveSiblingWsUrl } from '@hermes/plugin-sdk';
import { transcribeAudioRelay } from '../api/studio-api.ts';

export type VoiceEngine = 'hermes-stream' | 'hermes-relay' | 'web-speech' | 'unavailable';

interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onresult: ((event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  start: () => void;
  stop: () => void;
}

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionInstance) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as Record<string, unknown>;
  return (w.SpeechRecognition || w.webkitSpeechRecognition || null) as (new () => SpeechRecognitionInstance) | null;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Failed to encode audio recording'));
    };
    reader.onerror = () => reject(new Error('Failed to read audio recording'));
    reader.readAsDataURL(blob);
  });
}

interface UseStudioVoiceOptions {
  onFinalTranscript: (text: string, engine: VoiceEngine) => void;
  lang?: string;
}

export function useStudioVoice({ onFinalTranscript, lang = 'en-US' }: UseStudioVoiceOptions) {
  const [isListening, setIsListening] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [engine, setEngine] = useState<VoiceEngine>('hermes-stream');

  const callbackRef = useRef(onFinalTranscript);
  callbackRef.current = onFinalTranscript;

  const speechRef = useRef<SpeechRecognitionInstance | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamFinalPromiseRef = useRef<Promise<string | null> | null>(null);
  const activeModeRef = useRef<'none' | 'media' | 'speech'>('none');
  const streamUnavailableRef = useRef(false);

  const hasMedia = typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia) && typeof MediaRecorder !== 'undefined';
  const hasSpeech = Boolean(getSpeechRecognitionCtor());
  const isSupported = hasMedia || hasSpeech;

  const teardownMedia = useCallback(() => {
    try {
      processorRef.current?.disconnect();
    } catch {}
    processorRef.current = null;
    try {
      void audioCtxRef.current?.close();
    } catch {}
    audioCtxRef.current = null;
    try {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    } catch {}
    streamRef.current = null;
    mediaRecorderRef.current = null;
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {}
      wsRef.current = null;
    }
    streamFinalPromiseRef.current = null;
  }, []);

  const startWebSpeech = useCallback(() => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setError('Microphone dictation is unavailable in this environment.');
      setEngine('unavailable');
      return;
    }
    setError(null);
    setEngine('web-speech');
    activeModeRef.current = 'speech';

    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = lang;

    recognition.onstart = () => {
      setIsListening(true);
      setError(null);
    };

    recognition.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = result[0]?.transcript ?? '';
        if (result.isFinal) {
          const cleaned = transcript.trim();
          if (cleaned) {
            callbackRef.current(cleaned, 'web-speech');
          }
        } else {
          interim += transcript;
        }
      }
      setInterimTranscript(interim.trim());
    };

    recognition.onerror = (event) => {
      const code = event?.error || 'unknown';
      if (code === 'no-speech' || code === 'aborted') return;
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        setError('Microphone permission was denied.');
      } else {
        setError(`Speech recognition error: ${code}`);
      }
      setIsListening(false);
      setInterimTranscript('');
      activeModeRef.current = 'none';
    };

    recognition.onend = () => {
      setIsListening(false);
      setInterimTranscript('');
      speechRef.current = null;
      activeModeRef.current = 'none';
    };

    speechRef.current = recognition;
    try {
      recognition.start();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start microphone dictation.');
      setIsListening(false);
      activeModeRef.current = 'none';
    }
  }, [lang]);

  const startHermesCapture = useCallback(async () => {
    setError(null);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
    } catch (err) {
      if (hasSpeech) {
        startWebSpeech();
        return;
      }
      setError(err instanceof Error ? err.message : 'Microphone access failed.');
      return;
    }

    const mimeType =
      ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/ogg'].find((t) =>
        MediaRecorder.isTypeSupported(t)
      ) ?? '';

    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    chunksRef.current = [];
    streamRef.current = stream;
    mediaRecorderRef.current = recorder;
    activeModeRef.current = 'media';

    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunksRef.current.push(ev.data);
    };

    // Attempt Hermes Desktop streaming STT WebSocket first
    let wsOpened = false;
    let settleStreamFinal: (val: string | null) => void = () => undefined;
    streamFinalPromiseRef.current = new Promise<string | null>((resolve) => {
      let resolved = false;
      settleStreamFinal = (val) => {
        if (!resolved) {
          resolved = true;
          resolve(val);
        }
      };
    });

    try {
      const wsUrl = await resolveSiblingWsUrl(
        {
          connectionId: host.state.connectionId.get(),
          profile: host.state.profile.get(),
        },
        '/api/audio/transcribe-stream'
      );
      const ws = new WebSocket(wsUrl);
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;

      let receivedPartial = false;
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as { type?: string; text?: string; transcript?: string };
          if (msg.type === 'partial' && typeof msg.text === 'string') {
            receivedPartial = true;
            setInterimTranscript(msg.text);
          } else if (msg.type === 'final') {
            settleStreamFinal((msg.transcript ?? '').trim());
            ws.close();
          } else if (msg.type === 'error') {
            settleStreamFinal(null);
            ws.close();
            if (!receivedPartial && hasSpeech && activeModeRef.current === 'media') {
              streamUnavailableRef.current = true;
              recorder.onstop = null;
              try {
                if (recorder.state !== 'inactive') recorder.stop();
              } catch {}
              activeModeRef.current = 'none';
              teardownMedia();
              startWebSpeech();
            }
          }
        } catch {}
      };

      ws.onerror = () => {
        settleStreamFinal(null);
      };

      ws.onclose = () => {
        settleStreamFinal(null);
      };

      wsOpened = await new Promise<boolean>((resolve) => {
        const timer = window.setTimeout(() => resolve(false), 1000);
        ws.onopen = () => {
          window.clearTimeout(timer);
          resolve(true);
        };
        ws.addEventListener('error', () => {
          window.clearTimeout(timer);
          resolve(false);
        });
      });

      if (wsOpened && typeof AudioContext !== 'undefined') {
        const ctx = new AudioContext();
        audioCtxRef.current = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const proc = ctx.createScriptProcessor(4096, 1, 1);
        processorRef.current = proc;
        ws.send(JSON.stringify({ sample_rate: ctx.sampleRate }));
        proc.onaudioprocess = (event) => {
          if (ws.readyState !== WebSocket.OPEN) return;
          const input = event.inputBuffer.getChannelData(0);
          const pcm = new Int16Array(input.length);
          for (let i = 0; i < input.length; i += 1) {
            const s = Math.max(-1, Math.min(1, input[i]));
            pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
          }
          ws.send(pcm.buffer);
        };
        source.connect(proc);
        proc.connect(ctx.destination);
        setEngine('hermes-stream');
      } else {
        streamUnavailableRef.current = true;
        ws.close();
        wsRef.current = null;
        settleStreamFinal(null);
        if (hasSpeech) {
          activeModeRef.current = 'none';
          teardownMedia();
          startWebSpeech();
          return;
        }
        setEngine('hermes-relay');
      }
    } catch {
      streamUnavailableRef.current = true;
      settleStreamFinal(null);
      if (hasSpeech) {
        activeModeRef.current = 'none';
        teardownMedia();
        startWebSpeech();
        return;
      }
      setEngine('hermes-relay');
    }

    recorder.onstop = async () => {
      const chunks = chunksRef.current;
      const recordedMime = recorder.mimeType || mimeType || 'audio/webm';
      chunksRef.current = [];
      setIsListening(false);
      setInterimTranscript('');

      let finalText: string | null = null;
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN && streamFinalPromiseRef.current) {
        setIsTranscribing(true);
        try {
          wsRef.current.send(JSON.stringify({ eos: true }));
          finalText = await Promise.race([
            streamFinalPromiseRef.current,
            new Promise<null>((r) => window.setTimeout(() => r(null), 6000)),
          ]);
        } catch {
          finalText = null;
        }
      }

      if (!finalText && chunks.length > 0) {
        setIsTranscribing(true);
        try {
          const blob = new Blob(chunks, { type: recordedMime });
          const dataUrl = await blobToDataUrl(blob);
          const res = await transcribeAudioRelay(dataUrl, recordedMime);
          if (res.transcript) {
            finalText = res.transcript;
            setEngine('hermes-relay');
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Transcription failed';
          if (hasSpeech) {
            setError('Hermes STT not configured; switch to Web Speech by clicking Dictate again.');
          } else {
            setError(msg);
          }
        }
      }

      setIsTranscribing(false);
      activeModeRef.current = 'none';
      teardownMedia();

      if (finalText && finalText.trim()) {
        callbackRef.current(finalText.trim(), wsOpened ? 'hermes-stream' : 'hermes-relay');
      }
    };

    recorder.start(250);
    setIsListening(true);
  }, [hasSpeech, startWebSpeech, teardownMedia]);

  const start = useCallback(() => {
    if (isListening || isTranscribing) return;
    if (hasSpeech && streamUnavailableRef.current) {
      startWebSpeech();
    } else if (hasMedia) {
      void startHermesCapture();
    } else if (hasSpeech) {
      startWebSpeech();
    } else {
      setEngine('unavailable');
      setError('Microphone dictation is unavailable in this environment.');
    }
  }, [hasMedia, hasSpeech, isListening, isTranscribing, startHermesCapture, startWebSpeech]);

  const stop = useCallback(() => {
    if (activeModeRef.current === 'speech' && speechRef.current) {
      try {
        speechRef.current.stop();
      } catch {}
      setIsListening(false);
      setInterimTranscript('');
      activeModeRef.current = 'none';
      return;
    }
    if (activeModeRef.current === 'media' && mediaRecorderRef.current) {
      if (mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      } else {
        teardownMedia();
        setIsListening(false);
        activeModeRef.current = 'none';
      }
    }
  }, [teardownMedia]);

  const toggle = useCallback(() => {
    if (isListening) stop();
    else start();
  }, [isListening, start, stop]);

  useEffect(() => {
    return () => {
      try {
        speechRef.current?.stop();
      } catch {}
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {}
      }
      teardownMedia();
    };
  }, [teardownMedia]);

  return {
    isSupported,
    isListening,
    isTranscribing,
    interimTranscript,
    error,
    engine,
    start,
    stop,
    toggle,
    clearError: () => setError(null),
  };
}
