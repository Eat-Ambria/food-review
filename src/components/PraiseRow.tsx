// One good-feedback line on the Issues page; opens to show what was said and play the recording.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { audioUrl, deleteCompliment, type Compliment } from '../services/issueService'
import { playingNow } from '../lib/singleAudio'
import { Icon } from './Icon'
import { Spinner } from './ui/Spinner'
import { Button } from './ui/Button'
import { Modal } from './ui/Modal'
import { EditTranscriptModal } from './EditTranscriptModal'
import { DeleteReasonField } from './DeleteReasonField'
import { PRAISE_DELETE_REASONS, buildDeleteReason, isValidDeleteReason, type DeleteReasonChip } from '../utils/deleteReason'

export function PraiseRow({ p, meta, onDeleted, onEdited }: { p: Compliment; meta: ReactNode; onDeleted?: () => void; onEdited?: (submissionId: string) => void }) {
  const [editing, setEditing] = useState(false)
  const [askDelete, setAskDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteErr, setDeleteErr] = useState<string | null>(null)
  const [chip, setChip] = useState<DeleteReasonChip | null>(null)
  const [note, setNote] = useState('')
  const reason = buildDeleteReason(chip, note)
  useEffect(() => { setChip(null); setNote(''); setDeleteErr(null) }, [askDelete])
  const remove = async () => {
    setDeleting(true)
    setDeleteErr(null)
    try { await deleteCompliment(p.id, reason); setAskDelete(false); onDeleted?.() } catch (e) { setDeleteErr((e as Error).message) }
    setDeleting(false)
  }
  const [open, setOpen] = useState(false)
  const [src, setSrc] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const retried = useRef(false)

  const toggle = async () => {
    const next = !open
    setOpen(next)
    if (next && p.audio_path && !src) {
      try { setSrc(await audioUrl(p.audio_path)) } catch (e) { setErr((e as Error).message) }
    }
  }

  return (
    <li>
      <button type="button" onClick={() => void toggle()} aria-expanded={open}
        className="flex w-full items-start gap-2 px-4 py-2.5 text-left transition-colors hover:bg-subtle/70">
        <span className="min-w-0 flex-1">
          <span className="block text-sm leading-relaxed">
            {p.item && <span className="font-semibold">{p.item}: </span>}
            <span className="text-ink/85">{p.summary}</span>
          </span>
          <span className="mt-0.5 block text-xs text-muted">{meta}</span>
        </span>
        <Icon name="chevron" className={`mt-1 size-4 shrink-0 text-ink/60 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="fade-in space-y-3 px-4 pb-4">
          {(p.transcript || p.original_text) && (
            <div className="rounded-lg border border-line bg-surface px-3.5 py-3">
              <p className="text-xs font-semibold text-muted">What was said
                {(p.edit_count ?? 0) > 0 && p.last_edited_at && <span className="ml-2 font-normal">Edited · {new Date(p.last_edited_at).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })}</span>}
              </p>
              <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed">{p.transcript ?? p.original_text}</p>
            </div>
          )}
          {p.audio_path ? (
            src ? (
              <audio controls preload="none" src={src} className="h-10 w-full" onPlay={(e) => playingNow(e.currentTarget)}
                onError={() => {
                  if (!p.audio_path || retried.current) { setSrc(null); setErr('This recording could not be played.'); return }
                  retried.current = true
                  void audioUrl(p.audio_path).then(setSrc).catch(() => setErr('This recording could not be played.'))
                }} />
            ) : err ? <p className="text-xs text-danger">{err}</p>
              : <p className="flex items-center gap-2 text-xs text-muted"><Spinner className="size-3" />Loading recording…</p>
          ) : (
            <p className="text-xs text-muted">Recording no longer available.</p>
          )}
          {((onEdited && p.can_edit && p.transcript) || (onDeleted && p.can_delete)) && (
            <div className="flex flex-wrap justify-end gap-1">
              {onEdited && p.can_edit && p.transcript && (
                <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
                  <Icon name="pencil" />Edit what was said
                </Button>
              )}
              {onDeleted && p.can_delete && (
                <Button variant="ghost" size="sm" className="hover:bg-danger-soft! hover:text-danger!" onClick={() => setAskDelete(true)}>
                  <Icon name="trash" />Delete feedback
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      {onEdited && p.can_edit && p.transcript && (
        <EditTranscriptModal open={editing} submissionId={p.submission_id} transcript={p.transcript} editCount={p.edit_count}
          onClose={() => setEditing(false)} onSaved={() => onEdited(p.submission_id)} />
      )}
      <Modal open={askDelete} title="Delete this good feedback?" onClose={() => setAskDelete(false)}
        footer={<>
          <Button variant="secondary" onClick={() => setAskDelete(false)}>Cancel</Button>
          <Button variant="danger" loading={deleting} disabled={!isValidDeleteReason(reason)} onClick={() => void remove()}>Delete</Button>
        </>}>
        <DeleteReasonField chip={chip} note={note} onChip={setChip} onNote={setNote} disabled={deleting} options={PRAISE_DELETE_REASONS} />
        <p className="text-sm leading-relaxed text-muted">
          {p.item && <b className="text-ink">{p.item}: </b>}{p.summary}
        </p>
        <p className="mt-3 text-sm leading-relaxed text-muted">It will be removed for everyone and cannot be undone. If the recording has no issues and no other good feedback, the whole recording is deleted too. The reason is saved in the deletion log.</p>
        {deleteErr && <p className="mt-3 text-sm font-semibold text-danger">{deleteErr}</p>}
      </Modal>
    </li>
  )
}
