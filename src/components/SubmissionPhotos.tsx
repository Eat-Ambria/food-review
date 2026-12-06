// Photos of a recording: thumbnails, a larger view, and adding or removing them.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuth } from '../contexts/AuthContext'
import { MAX_PHOTOS, addPhoto, listPhotos, removePhoto, type SubmissionPhoto } from '../services/photoService'
import { Icon } from './Icon'
import { Button } from './ui/Button'
import { Modal } from './ui/Modal'
import { Spinner } from './ui/Spinner'

export function SubmissionPhotos({ submissionId, canAdd = false }: { submissionId: string; canAdd?: boolean }) {
  const { user } = useAuth()
  const [photos, setPhotos] = useState<SubmissionPhoto[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [viewing, setViewing] = useState<SubmissionPhoto | null>(null)
  const [removing, setRemoving] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const isAdmin = Boolean(user?.roles?.includes('admin'))

  const load = useCallback(async () => {
    try { setPhotos(await listPhotos(submissionId)) } catch (e) { setErr((e as Error).message); setPhotos([]) }
  }, [submissionId])
  useEffect(() => { void load() }, [load])
  const lastRenew = useRef(0)
  const renew = () => {
    if (Date.now() - lastRenew.current < 60_000) return
    lastRenew.current = Date.now()
    void load()
  }
  useEffect(() => {
    if (!viewing || !photos) return
    const fresh = photos.find((p) => p.id === viewing.id)
    if (fresh && fresh.url !== viewing.url) setViewing(fresh)
  }, [photos, viewing])

  const pick = async (files: FileList | null) => {
    if (!files?.length || !user) return
    setErr(null)
    setBusy(true)
    const room = MAX_PHOTOS - (photos?.length ?? 0)
    try {
      for (const f of Array.from(files).slice(0, room)) await addPhoto(user.id, submissionId, f)
      if (files.length > room) setErr(`Only ${MAX_PHOTOS} photos per recording. The extra ones were not added.`)
    } catch (e) { setErr((e as Error).message) }
    if (inputRef.current) inputRef.current.value = ''
    await load()
    setBusy(false)
  }

  const remove = async () => {
    if (!viewing) return
    setRemoving(true)
    try { await removePhoto(viewing); setViewing(null); await load() } catch (e) { setErr((e as Error).message) }
    setRemoving(false)
  }

  if (photos === null) return <p className="flex items-center gap-2 text-xs text-muted"><Spinner className="size-3" />Loading photos…</p>
  if (!photos.length && !canAdd) return null
  const full = photos.length >= MAX_PHOTOS

  return (
    <div>
      <p className="flex items-center gap-1.5 text-xs font-semibold text-muted"><Icon name="image" className="size-3.5" />Photos{photos.length > 0 && ` (${photos.length})`}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {photos.map((p) => (
          <button key={p.id} type="button" onClick={() => setViewing(p)} aria-label="Open photo"
            className="size-20 overflow-hidden rounded-lg border border-line bg-subtle focus-visible:outline-2 focus-visible:outline-accent">
            {p.url ? <img src={p.url} alt="" loading="lazy" onError={renew} className="size-full object-cover" /> : <Icon name="image" className="m-auto size-5 text-faint" />}
          </button>
        ))}
        {canAdd && !full && (
          <label className={`flex size-20 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-line-strong text-xs font-semibold text-ink/70 transition-colors hover:border-accent hover:text-accent ${busy ? 'pointer-events-none opacity-60' : ''}`}>
            {busy ? <Spinner className="size-4" /> : <Icon name="imagePlus" className="size-5" />}
            {busy ? 'Adding…' : 'Add photo'}
            <input ref={inputRef} type="file" accept="image/*" multiple className="sr-only" disabled={busy}
              onChange={(e) => void pick(e.currentTarget.files)} />
          </label>
        )}
      </div>
      {err && <p className="mt-2 text-xs font-semibold text-danger">{err}</p>}
      <Modal open={viewing !== null} title="Photo" size="lg" onClose={() => setViewing(null)}
        footer={viewing && (viewing.uploaded_by === user?.id || isAdmin) ? <>
          <Button variant="secondary" onClick={() => setViewing(null)}>Close</Button>
          <Button variant="danger" loading={removing} onClick={() => void remove()}><Icon name="trash" />Remove photo</Button>
        </> : undefined}>
        {viewing?.url && <>
          <img src={viewing.url} alt="Photo added to this recording" onError={renew} className="max-h-[70vh] w-full rounded-lg object-contain" />
          <a href={viewing.url} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold text-ink underline-offset-2 hover:underline">
            <Icon name="search" className="size-4" />Open full size to zoom
          </a>
        </>}
      </Modal>
    </div>
  )
}
