// Lets a recorder or admin fix the words of a recording; the issues are then checked again from the new text.
import { useEffect, useMemo, useState } from 'react'
import { editTranscript, type EditResult } from '../services/issueService'
import { Button } from './ui/Button'
import { Modal } from './ui/Modal'
import { inputClass, Label } from './ui/Field'
import { CategoryChip } from './CategoryChip'
import { DiffText } from './DiffText'
import { wordDiff } from '../utils/transcriptFix'

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim()

export function EditTranscriptModal({ open, submissionId, transcript, editCount = 0, onClose, onSaved }: {
  open: boolean; submissionId: string; transcript: string; editCount?: number; onClose: () => void; onSaved: (r: EditResult) => void
}) {
  const [text, setText] = useState(transcript)
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [done, setDone] = useState<EditResult | null>(null)
  useEffect(() => { if (open) { setText(transcript); setNote(''); setErr(null); setDone(null); setSaving(false) } }, [open, transcript])

  const unchanged = collapse(text) === collapse(transcript)
  const empty = collapse(text) === ''
  const diff = useMemo(() => (unchanged ? [] : wordDiff(transcript, text)), [unchanged, transcript, text])

  const save = async () => {
    setSaving(true)
    setErr(null)
    try { setDone(await editTranscript({ submissionId, expected: transcript, transcript: text, note: note.trim() })) } catch (e) { setErr((e as Error).message) }
    setSaving(false)
  }
  const finish = () => { const r = done; onClose(); if (r) onSaved(r) }

  if (done) {
    return (
      <Modal open={open} title="Saved" onClose={finish} size="lg"
        footer={<Button onClick={finish}>Done</Button>}>
        {done.status === 'processing' ? (
          <p className="text-sm text-muted">The text is saved. The recording is being checked right now and the issues will update in a moment.</p>
        ) : done.error ? (
          <p className="text-sm font-semibold text-warn">The text is saved but the check did not finish{done.will_retry ? '; it will be retried automatically' : ''}.</p>
        ) : (
          <div>
            <p className="text-xs font-semibold text-muted">Issues found from the new text</p>
            {done.issues.length === 0 ? <p className="mt-1.5 text-sm text-muted">No issues.</p> : (
              <ul className="mt-1.5 space-y-1.5">
                {done.issues.map((i, n) => (
                  <li key={n} className="flex flex-wrap items-center gap-2 text-sm">
                    <CategoryChip name={i.category ?? i.category_raw} />
                    {i.item && <span className="font-semibold">{i.item}</span>}
                    <span className="text-ink/80">{i.summary ?? i.ai_summary}</span>
                  </li>
                ))}
              </ul>
            )}
            {done.compliments.length > 0 && <p className="mt-2 text-sm text-muted">{done.compliments.length} good feedback item{done.compliments.length === 1 ? '' : 's'} found.</p>}
          </div>
        )}
        {done.suggestions.length > 0 && (
          <p className="mt-3 text-sm text-muted">Suggested word fixes sent to admin: {done.suggestions.map((s) => `${s.from} → ${s.to}`).join(', ')}</p>
        )}
        {done.previously_deleted > 0 && (
          <p className="mt-3 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">
            {done.previously_deleted} item{done.previously_deleted === 1 ? '' : 's'} from this recording {done.previously_deleted === 1 ? 'was' : 'were'} deleted earlier and may have reappeared.
          </p>
        )}
      </Modal>
    )
  }

  return (
    <Modal open={open} title="Edit what was said" onClose={saving ? () => {} : onClose} size="lg"
      footer={<>
        <Button variant="secondary" disabled={saving} onClick={onClose}>Cancel</Button>
        <Button loading={saving} disabled={unchanged || empty} onClick={() => void save()}>{saving ? 'Re-checking… (up to 30 s)' : 'Save and re-check'}</Button>
      </>}>
      <Label htmlFor="edit-transcript-text">What was said</Label>
      <textarea id="edit-transcript-text" value={text} onChange={(e) => setText(e.target.value)} maxLength={5000} rows={8} disabled={saving}
        className={inputClass('md', 'h-auto py-2.5 leading-relaxed')} />
      {!unchanged && !empty && (
        <div className="mt-3 rounded-lg border border-line bg-subtle/50 px-3.5 py-3">
          <p className="mb-1.5 text-xs font-semibold text-muted">Changes</p>
          {diff.length > 0 && <DiffText before={transcript} after={text} />}
        </div>
      )}
      <div className="mt-3">
        <Label htmlFor="edit-transcript-note">Why (optional)</Label>
        <textarea id="edit-transcript-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} rows={2} disabled={saving}
          className={inputClass('md', 'h-auto py-2.5')} />
      </div>
      <p className="mt-3 text-sm leading-relaxed text-muted">
        All issues and good feedback from this recording will be checked again from the new text and may move to a different department. The original text is kept in the edit history.
        {editCount > 0 && <> Edited {editCount} time{editCount === 1 ? '' : 's'}.</>}
      </p>
      {err && <p className="mt-3 text-sm font-semibold text-danger">{err}</p>}
    </Modal>
  )
}
