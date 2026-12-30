// Mic button that turns a spoken issue into text for the dish issue note.
import { useEffect, useRef, useState } from 'react'
import { Icon } from '../../components/Icon'
import { RECORDER_ERROR_TEXT, useRecorder } from '../../hooks/useRecorder'
import { transcribe } from '../../services/sarvamService'

export function NoteMic({ onText, onError }: { onText: (text: string) => void; onError: (message: string) => void }) {
  const rec = useRecorder(60, undefined, 30_000)
  const [busy, setBusy] = useState(false)
  const handled = useRef<Blob | null>(null)
  const textRef = useRef(onText)
  textRef.current = onText
  const errorRef = useRef(onError)
  errorRef.current = onError

  useEffect(() => {
    const r = rec.recording
    if (!r || handled.current === r.blob) return
    handled.current = r.blob
    setBusy(true)
    void (async () => {
      try {
        const { text } = await transcribe(r.blob, crypto.randomUUID(), () => {})
        if (text.trim()) textRef.current(text.trim())
        else errorRef.current('Nothing was heard. Please speak again.')
      } catch (e) {
        errorRef.current((e as Error).message)
      } finally {
        setBusy(false)
      }
    })()
  }, [rec.recording])

  useEffect(() => { if (rec.error) errorRef.current(RECORDER_ERROR_TEXT[rec.error]) }, [rec.error])

  const recording = rec.status === 'recording' || rec.status === 'requesting'
  const toggle = () => { if (busy) return; if (recording) rec.stop(); else void rec.start() }
  const label = busy ? 'Writing what you said' : recording ? 'Stop and write it' : 'Speak the issue'

  return (
    <button type="button" onClick={toggle} disabled={busy} aria-label={label} title={label}
      className={`flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-semibold transition-colors disabled:opacity-70
        ${recording ? 'bg-danger text-white' : 'border border-danger/30 bg-surface text-danger hover:bg-danger-soft'}`}>
      {busy ? <span aria-hidden="true" className="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" />
        : <Icon name={recording ? 'stop' : 'mic'} className="size-3.5" />}
      {busy ? 'Writing…' : rec.status === 'requesting' ? 'Starting' : recording ? `Stop ${Math.floor(rec.elapsed)}s` : 'Speak'}
    </button>
  )
}
