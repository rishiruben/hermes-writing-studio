import { useCallback, useEffect, useRef, useState } from 'react';
import { host, resolveSiblingWsUrl } from '@hermes/plugin-sdk';
import { transcribeAudioRelay } from '../api/studio-api.ts';

export type VoiceEngine = 'hermes-stream' | 'hermes-native' | 'hermes-relay' | 'unavailable';

const ROLLING_CHUNK_MS = 4000;
const MIN_SEGMENT_BYTES = 1200;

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

async function transcribeViaHermesNative(dataUrl: string, mimeType: string): Promise<string> {
  const wsUrl = await resolveSiblingWsUrl(
    {
      connectionId: host.state.connectionId.get(),
      profile: host.state.profile.get(),
    },
    '/api/audio/transcribe'
  );
  const httpUrl = wsUrl.replace(/^ws(s?):/i, 'http$1:');
  const resp = await fetch(httpUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data_url: dataUrl, mime_type: mimeType }),
  });
  if (!resp.ok) {
    let detail = `HTTP ${resp.status}`;
    try {
      const payload = (await resp.json()) as { detail?: string; error?: string };
      detail = payload.detail || payload.error || detail;
    } catch {}
    throw new Error(detail);
  }
  const data = (await resp.json()) as { transcript?: string };
  return (data.transcript || '').trim();
}

async function transcribeSegment(blob: Blob, mimeType: string): Promise<{ text: string; engine: VoiceEngine }> {
  const dataUrl = await blobToDataUrl(blob);
  try {
    const text = await transcribeViaHermesNative(dataUrl, mimeType);
    return { text, engine: 'hermes-native' };
  } catch (nativeErr) {
    try {
      const res = await transcribeAudioRelay(dataUrl, mimeType);
      return { text: (res.transcript || '').trim(), engine: 'hermes-relay' };
    } catch {
      throw nativeErr;
    }
  }
}

interface UseStudioVoiceOptions {
  onFinalTranscript: (text: string, engine: VoiceEngine) => void;
  lang?: string;
}

export function useStudioVoice({ onFinalTranscript }: UseStudioVoiceOptions) {
  const [isListening, setIsListening] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [engine, setEngine] = useState<VoiceEngine>('hermes-native');

  const callbackRef = useRef(onFinalTranscript);
  callbackRef.current = onFinalTranscript;

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const streamFinalPromiseRef = useRef<Promise<string | null> | null>(null);
  const streamUnavailableRef = useRef(false);
  const rollingTimerRef = useRef<number | null>(null);
  const stoppingRef = useRef(false);
  const inflightRef = useRef(0);
  const activeRef = useRef(false);

  const isSupported =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== 'undefined';

  const clearRollingTimer = useCallback(() => {
    if (rollingTimerRef.current !== null) {
      window.clearTimeout(rollingTimerRef.current);
      rollingTimerRef.current = null;
    }
  }, []);

  const teardownMedia = useCallback(() => {
    clearRollingTimer();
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
  }, [clearRollingTimer]);

  const startRollingRecorder = useCallback(
    (stream: MediaStream, mimeType: string) => {
      setEngine('hermes-native');
      setInterimTranscript('Listening live via Hermes STT — speak now...');

      const startSegment = () => {
        if (!activeRef.current || stoppingRef.current || !streamRef.current) return;

        const chunks: Blob[] = [];
        const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
        mediaRecorderRef.current = recorder;

        recorder.ondataavailable = (ev) => {
          if (ev.data.size > 0) chunks.push(ev.data);
        };

        recorder.onstop = async () => {
          const recordedMime = recorder.mimeType || mimeType || 'audio/webm';
          const isFinalStop = stoppingRef.current;

          // Immediately spin up the next segment while this one transcribes so no speech is missed
          if (!isFinalStop && activeRef.current) {
            startSegment();
          }

          const blob = new Blob(chunks, { type: recordedMime });
          if (blob.size < MIN_SEGMENT_BYTES) {
            if (isFinalStop && inflightRef.current === 0) {
              setIsTranscribing(false);
              setIsListening(false);
              setInterimTranscript('');
              activeRef.current = false;
              stoppingRef.current = false;
              teardownMedia();
            }
            return;
          }

          inflightRef.current += 1;
          if (isFinalStop) setIsTranscribing(true);
          try {
            const { text, engine: usedEngine } = await transcribeSegment(blob, recordedMime);
            setEngine(usedEngine);
            if (text) {
              setInterimTranscript(text);
              callbackRef.current(text, usedEngine);
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Transcription failed';
            setError(msg);
            // Stop rolling loop on hard config/auth error so user sees it right away
            stoppingRef.current = true;
            activeRef.current = false;
            clearRollingTimer();
            try {
              if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
                mediaRecorderRef.current.onstop = null;
                mediaRecorderRef.current.stop();
              }
            } catch {}
            setIsListening(false);
            setInterimTranscript('');
            teardownMedia();
          } finally {
            inflightRef.current = Math.max(0, inflightRef.current - 1);
            if (stoppingRef.current && inflightRef.current === 0) {
              setIsTranscribing(false);
              setIsListening(false);
              setInterimTranscript('');
              activeRef.current = false;
              stoppingRef.current = false;
              teardownMedia();
            }
          }
        };

        recorder.start();
        clearRollingTimer();
        rollingTimerRef.current = window.setTimeout(() => {
          rollingTimerRef.current = null;
          if (activeRef.current && !stoppingRef.current && recorder.state === 'recording') {
            recorder.stop();
          }
        }, ROLLING_CHUNK_MS);
      };

      startSegment();
      setIsListening(true);
    },
    [clearRollingTimer, teardownMedia]
  );

  const startHermesCapture = useCallback(async () => {
    setError(null);
    stoppingRef.current = false;
    activeRef.current = true;

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
    } catch (err) {
      activeRef.current = false;
      setError(err instanceof Error ? err.message : 'Microphone access failed.');
      return;
    }

    const mimeType =
      ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/ogg'].find((t) =>
        MediaRecorder.isTypeSupported(t)
      ) ?? '';

    streamRef.current = stream;

    // Fast-path: if live streaming WS already reported unavailable in this session, go straight to rolling native STT
    if (streamUnavailableRef.current) {
      startRollingRecorder(stream, mimeType);
      return;
    }

    // Try Hermes native live streaming WebSocket first
    let wsOpened = false;
    let receivedPartial = false;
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

    const fallbackToRolling = () => {
      streamUnavailableRef.current = true;
      try {
        processorRef.current?.disconnect();
      } catch {}
      processorRef.current = null;
      try {
        void audioCtxRef.current?.close();
      } catch {}
      audioCtxRef.current = null;
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {}
        wsRef.current = null;
      }
      streamFinalPromiseRef.current = null;
      if (activeRef.current && !stoppingRef.current && streamRef.current) {
        startRollingRecorder(streamRef.current, mimeType);
      }
    };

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
            if (!receivedPartial && activeRef.current && !stoppingRef.current) {
              fallbackToRolling();
            } else {
              ws.close();
            }
          }
        } catch {}
      };

      ws.onerror = () => settleStreamFinal(null);
      ws.onclose = () => settleStreamFinal(null);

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
        setIsListening(true);
        return;
      }
    } catch {
      // Fall through to rolling native STT
    }

    fallbackToRolling();
  }, [startRollingRecorder]);

  const start = useCallback(() => {
    if (isListening || isTranscribing) return;
    if (!isSupported) {
      setEngine('unavailable');
      setError('Microphone dictation is unavailable in this environment.');
      return;
    }
    void startHermesCapture();
  }, [isListening, isSupported, isTranscribing, startHermesCapture]);

  const stop = useCallback(async () => {
    if (!activeRef.current) return;
    stoppingRef.current = true;
    clearRollingTimer();

    // Streaming WS stop path
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN && streamFinalPromiseRef.current) {
      setIsListening(false);
      setIsTranscribing(true);
      let finalText: string | null = null;
      try {
        wsRef.current.send(JSON.stringify({ eos: true }));
        finalText = await Promise.race([
          streamFinalPromiseRef.current,
          new Promise<null>((r) => window.setTimeout(() => r(null), 6000)),
        ]);
      } catch {
        finalText = null;
      }
      setIsTranscribing(false);
      setInterimTranscript('');
      activeRef.current = false;
      stoppingRef.current = false;
      teardownMedia();
      if (finalText && finalText.trim()) {
        callbackRef.current(finalText.trim(), 'hermes-stream');
      }
      return;
    }

    // Rolling MediaRecorder stop path
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    } else if (inflightRef.current === 0) {
      setIsListening(false);
      setIsTranscribing(false);
      setInterimTranscript('');
      activeRef.current = false;
      stoppingRef.current = false;
      teardownMedia();
    }
  }, [clearRollingTimer, teardownMedia]);

  const toggle = useCallback(() => {
    if (isListening) void stop();
    else start();
  }, [isListening, start, stop]);

  useEffect(() => {
    return () => {
      activeRef.current = false;
      stoppingRef.current = true;
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.onstop = null;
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
