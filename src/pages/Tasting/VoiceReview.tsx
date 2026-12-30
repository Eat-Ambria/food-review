// Mic next to the dish search: speak dish reviews and the matching Base / Venue ticks are set for this function.
import { useEffect, useRef, useState } from 'react'
import { Icon } from '../../components/Icon'
import { RECORDER_ERROR_TEXT, useRecorder } from '../../hooks/useRecorder'
import { transcribe } from '../../services/sarvamService'
import { readVoiceReview, type Rating, type Stage, type TastingFunction } from '../../services/tastingService'
import { quickRead } from '../../utils/voiceTasting'

const RATING_WORD: Record<Rating, string> = { great: 'Great', average: 'Average', issue: 'Issue' }

export type VoiceStatus = { tone: 'ok' | 'error'; text: string; heard?: string } | null

export function VoiceStatusBox({ status }: { status: VoiceStatus }) {
  if (!status || status.tone === 'ok') return null
  return (
    <div role="status" className={`mb-2 rounded-lg px-3 py-2 text-xs leading-relaxed bg-danger-soft text-danger`}>
      <p className="font-semibold">{status.text}</p>
      {status.heard && <p className="mt-0.5 opacity-80">Heard: &ldquo;{status.heard}&rdquo;</p>}
    </div>
  )
}

export function VoiceReview({ fn, onRate, onStatus }: {
  fn: TastingFunction
  onStatus: (s: VoiceStatus) => void
  onRate: (fn: TastingFunction, dish: string, stage: Stage, rating: Rating | null, note?: string | null) => Promise<void>
}) {
  const rec = useRecorder(60, undefined, 30_000)
  const [busy, setBusy] = useState(false)
  const statusRef = useRef(onStatus)
  statusRef.current = onStatus
  const setResult = (s: VoiceStatus) => statusRef.current(s)
  const handled = useRef<Blob | null>(null)
  const fnRef = useRef(fn)
  fnRef.current = fn
  const rateRef = useRef(onRate)
  rateRef.current = onRate

  useEffect(() => {
    const r = rec.recording
    if (!r || handled.current === r.blob) return
    handled.current = r.blob
    setBusy(true)
    setResult(null)
    void (async () => {
      try {
        setResult({ tone: 'ok', text: 'Turning your voice into text…' })
        const { text } = await transcribe(r.blob, crypto.randomUUID(), () => {})
        const quick = quickRead(text, fnRef.current.dishes, fnRef.current.venue)
        if (!quick) setResult({ tone: 'ok', text: 'Matching the dishes…', heard: text })
        const found = quick ? quick.map((q) => ({ ...q, note: null })) : await readVoiceReview(fnRef.current, text)
        if (!found.length) { setResult({ tone: 'error', text: 'No dish from this menu was reviewed. Say the dish name and Great, Average or Issue.', heard: text }); return }
        void Promise.all(found.map((v) => rateRef.current(fnRef.current, v.dish, v.stage, v.rating, v.note)))
        setResult({ tone: 'ok', heard: text, text: found.map((v) => `${v.dish}: ${RATING_WORD[v.rating]} (${v.stage === 'base' ? 'Base' : 'Venue'})`).join(', ') })
      } catch (e) {
        setResult({ tone: 'error', text: (e as Error).message })
      } finally {
        setBusy(false)
      }
    })()
  }, [rec.recording])

  useEffect(() => { if (rec.error) statusRef.current({ tone: 'error', text: RECORDER_ERROR_TEXT[rec.error] }) }, [rec.error])

  const recording = rec.status === 'recording' || rec.status === 'requesting'
  const toggle = () => { if (busy) return; if (recording) rec.stop(); else { setResult(null); void rec.start() } }
  const label = busy ? 'Reading the review' : recording ? 'Stop and mark the dishes' : 'Speak a review'

  return (
    <>
      <button type="button" onClick={toggle} disabled={busy} aria-label={label} title={label}
        className={`flex h-10 shrink-0 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold transition-colors disabled:opacity-70
          ${recording ? 'bg-danger text-white' : 'border border-line-strong bg-surface text-ink hover:bg-ink/[0.03]'}`}>
        {busy ? <span aria-hidden="true" className="size-4 animate-spin rounded-full border-2 border-current border-r-transparent" />
          : <Icon name={recording ? 'stop' : 'mic'} className="size-4" />}
        <span className="max-sm:hidden">{busy ? 'Reading' : rec.status === 'requesting' ? 'Starting' : recording ? `Stop ${Math.floor(rec.elapsed)}s` : 'Speak'}</span>
        {recording && <span className="sm:hidden tabular-nums">{Math.floor(rec.elapsed)}s</span>}
      </button>
    </>
  )
}
