// Records from the microphone: start/stop, timer, voice level and the 2-minute limit.
import { useCallback, useEffect, useRef, useState } from 'react'

export type RecorderStatus = 'idle' | 'requesting' | 'recording' | 'stopped'
export type RecorderError = 'denied' | 'no-mic' | 'unsupported' | 'insecure' | 'busy' | 'failed'

export const RECORDER_ERROR_TEXT: Record<RecorderError, string> = {
  denied: 'Microphone permission was blocked. Allow the microphone for this site in your browser settings, then try again.',
  'no-mic': 'No microphone was found on this device.',
  unsupported: 'This browser cannot record audio. Please use the latest Chrome, Safari or Edge.',
  insecure: 'Recording needs a secure (https) connection. Open the app from its https:// address.',
  busy: 'The microphone is being used by another app (e.g. a call). Close it and try again.',
  failed: 'Recording failed to start. Please try again.',
}

const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']

function pickMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return undefined
  return MIME_CANDIDATES.find((t) => MediaRecorder.isTypeSupported(t))
}

export interface Recording { blob: Blob; mimeType: string; durationSec: number }

export function useRecorder(maxSeconds: number, onLeftBehind?: (r: Recording) => void, warmMs = 0) {
  const leftBehindRef = useRef(onLeftBehind)
  leftBehindRef.current = onLeftBehind
  const mountedRef = useRef(true)
  const stopTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [status, setStatus] = useState<RecorderStatus>('idle')
  const [error, setError] = useState<RecorderError | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const [level, setLevel] = useState(0)
  const [recording, setRecording] = useState<Recording | null>(null)

  const recorderRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const startedAtRef = useRef(0)
  const rafRef = useRef(0)
  const audioCtxRef = useRef<AudioContext | null>(null)
  const warmTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const cleanup = useCallback((keep = false) => {
    cancelAnimationFrame(rafRef.current)
    clearTimeout(warmTimerRef.current)
    const stream = streamRef.current
    const release = () => { stream?.getTracks().forEach((t) => t.stop()); if (streamRef.current === stream) streamRef.current = null }
    if (keep && warmMs > 0 && stream) warmTimerRef.current = setTimeout(release, warmMs)
    else release()
    void audioCtxRef.current?.close().catch(() => {})
    audioCtxRef.current = null
    setLevel(0)
  }, [warmMs])

  const stop = useCallback(() => {
    const rec = recorderRef.current
    if (rec && rec.state !== 'inactive') rec.stop()
  }, [])

  const start = useCallback(async () => {
    setError(null)
    if (!window.isSecureContext) { setError('insecure'); return }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') { setError('unsupported'); return }

    clearTimeout(warmTimerRef.current)
    const warm = streamRef.current?.getAudioTracks().some((t) => t.readyState === 'live') ? streamRef.current : null
    if (!warm) setStatus('requesting')
    let stream: MediaStream
    try {
      stream = warm ?? await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
      if (!mountedRef.current) { stream.getTracks().forEach((t) => t.stop()); return }
    } catch (e) {
      const name = (e as DOMException)?.name
      setError(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied'
        : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'no-mic'
        : name === 'NotReadableError' || name === 'AbortError' ? 'busy'
        : 'failed')
      setStatus('idle')
      return
    }
    streamRef.current = stream

    const mimeType = pickMimeType()
    let rec: MediaRecorder
    try {
      rec = mimeType ? new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64000 }) : new MediaRecorder(stream)
    } catch {
      cleanup(); setError('unsupported'); setStatus('idle'); return
    }
    recorderRef.current = rec
    chunksRef.current = []

    rec.ondataavailable = (ev) => { if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data) }
    rec.onstop = () => {
      clearTimeout(stopTimerRef.current)
      const durationSec = Math.min((performance.now() - startedAtRef.current) / 1000, maxSeconds)
      const type = rec.mimeType || mimeType || 'audio/webm'
      const blob = new Blob(chunksRef.current, { type })
      cleanup(true)
      if (blob.size === 0) { setError('failed'); setStatus('idle'); return }
      setRecording({ blob, mimeType: type, durationSec })
      setElapsed(durationSec)
      setStatus('stopped')
    }

    if (!warm) stream.getAudioTracks()[0]?.addEventListener('ended', () => stop())

    startedAtRef.current = performance.now()
    setElapsed(0)
    setRecording(null)
    rec.start(1000)
    clearTimeout(stopTimerRef.current)
    stopTimerRef.current = setTimeout(() => stop(), maxSeconds * 1000 + 250)
    setStatus('recording')

    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      const ctx = new Ctx()
      audioCtxRef.current = ctx
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 512
      ctx.createMediaStreamSource(stream).connect(analyser)
      const buf = new Uint8Array(analyser.fftSize)
      const tick = () => {
        analyser.getByteTimeDomainData(buf)
        let sum = 0
        for (const v of buf) { const x = (v - 128) / 128; sum += x * x }
        setLevel(Math.min(1, Math.sqrt(sum / buf.length) * 4))
        const secs = (performance.now() - startedAtRef.current) / 1000
        setElapsed(secs)
        if (secs >= maxSeconds) { stop(); return }
        rafRef.current = requestAnimationFrame(tick)
      }
      rafRef.current = requestAnimationFrame(tick)
    } catch {

      const tick = () => {
        const secs = (performance.now() - startedAtRef.current) / 1000
        setElapsed(secs)
        if (secs >= maxSeconds) { stop(); return }
        rafRef.current = requestAnimationFrame(tick)
      }
      rafRef.current = requestAnimationFrame(tick)
    }
  }, [cleanup, maxSeconds, stop])

  const discard = useCallback(() => {
    setRecording(null)
    setElapsed(0)
    setError(null)
    setStatus('idle')
  }, [])

  const restore = useCallback((r: Recording) => {
    setRecording(r)
    setElapsed(r.durationSec)
    setStatus('stopped')
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      clearTimeout(stopTimerRef.current)
      const rec = recorderRef.current
      if (rec && rec.state !== 'inactive') {
        const started = startedAtRef.current
        rec.onstop = () => {
          const type = rec.mimeType || 'audio/webm'
          const blob = new Blob(chunksRef.current, { type })
          if (blob.size > 0) leftBehindRef.current?.({ blob, mimeType: type, durationSec: Math.min((performance.now() - started) / 1000, maxSeconds) })
        }
        rec.stop()
      }
      cleanup()
    }
  }, [cleanup, maxSeconds])

  return { status, error, elapsed, level, recording, start, stop, discard, restore }
}
