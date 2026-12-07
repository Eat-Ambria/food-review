// Delete button for one issue: asks for a reason, then removes it for everyone.
import { useEffect, useState } from 'react'
import { deleteIssue } from '../services/issueService'
import { Button } from './ui/Button'
import { Modal } from './ui/Modal'
import { Icon } from './Icon'
import { DeleteReasonField } from './DeleteReasonField'
import { buildDeleteReason, isValidDeleteReason, type DeleteReasonChip } from '../utils/deleteReason'

export function DeleteIssueButton({ issueId, title, summary, onDeleted }: {
  issueId: string; title: string; summary: string | null; onDeleted: () => void
}) {
  const [ask, setAsk] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [chip, setChip] = useState<DeleteReasonChip | null>(null)
  const [note, setNote] = useState('')
  const reason = buildDeleteReason(chip, note)
  useEffect(() => { setChip(null); setNote(''); setErr(null) }, [ask])

  const remove = async () => {
    setBusy(true)
    setErr(null)
    try { await deleteIssue(issueId, reason); setAsk(false); onDeleted() } catch (e) { setErr((e as Error).message) }
    setBusy(false)
  }

  return (
    <>
      <Button variant="ghost" size="sm" className="hover:bg-danger-soft! hover:text-danger!" onClick={() => setAsk(true)}>
        <Icon name="trash" />Delete issue
      </Button>
      <Modal open={ask} title="Delete this issue?" onClose={() => { if (!busy) setAsk(false) }}
        footer={<>
          <Button variant="secondary" onClick={() => setAsk(false)} disabled={busy}>Cancel</Button>
          <Button variant="danger" loading={busy} disabled={!isValidDeleteReason(reason)} onClick={() => void remove()}>Delete</Button>
        </>}>
        <DeleteReasonField chip={chip} note={note} onChip={setChip} onNote={setNote} disabled={busy} />
        <p className="text-sm leading-relaxed text-muted"><b className="text-ink">{title}</b>{summary ? <>: {summary}</> : null}</p>
        <p className="mt-3 text-sm leading-relaxed text-muted">It will be removed for everyone and cannot be undone. If it is the last issue of this recording, the whole recording is deleted too, with any good feedback from it. The reason is saved in the deletion log.</p>
        {err && <p className="mt-3 text-sm font-semibold text-danger">{err}</p>}
      </Modal>
    </>
  )
}
