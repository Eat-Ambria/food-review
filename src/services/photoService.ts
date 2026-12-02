// Photos that recorders add to a recording: shrink, upload, list and remove.
import { supabase } from '../lib/supabase'

export interface SubmissionPhoto { id: string; submission_id: string; path: string; uploaded_by: string; created_at: string; url: string | null }

export const MAX_PHOTOS = 5
const MAX_SIDE = 1600

async function shrink(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/')) throw new Error('Choose a photo.')
  let bitmap: ImageBitmap
  try { bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }) } catch { throw new Error('This photo could not be opened. Try another one.') }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, 'image/jpeg', 0.82))
  if (!blob) throw new Error('This photo could not be prepared. Try another one.')
  return blob
}

export async function listPhotos(submissionId: string): Promise<SubmissionPhoto[]> {
  const { data, error } = await supabase.from('submission_photos')
    .select('id, submission_id, path, uploaded_by, created_at').eq('submission_id', submissionId).order('created_at')
  if (error) throw new Error('Photos could not be loaded.')
  const rows = data ?? []
  if (!rows.length) return []
  const { data: signed } = await supabase.storage.from('photos').createSignedUrls(rows.map((r) => r.path), 60 * 30)
  const urlOf = new Map((signed ?? []).map((s) => [s.path, s.signedUrl]))
  return rows.map((r) => ({ ...r, url: urlOf.get(r.path) ?? null }))
}

export async function addPhoto(userId: string, submissionId: string, file: File): Promise<void> {
  const blob = await shrink(file)
  const path = `${userId}/${submissionId}/${crypto.randomUUID()}.jpg`
  const up = await supabase.storage.from('photos').upload(path, blob, { contentType: 'image/jpeg', upsert: false })
  if (up.error) throw new Error('The photo could not be uploaded. Check the internet and try again.')
  const { error } = await supabase.from('submission_photos').insert({ submission_id: submissionId, path, uploaded_by: userId })
  if (error) {
    void supabase.storage.from('photos').remove([path])
    if (error.message.includes('photo_limit')) throw new Error(`A recording can have up to ${MAX_PHOTOS} photos.`)
    if (error.message.includes('not_your_recording')) throw new Error('You can only add photos to your own recordings.')
    throw new Error('The photo could not be saved. Try again.')
  }
}

export async function removePhoto(photo: SubmissionPhoto): Promise<void> {
  const { data, error } = await supabase.from('submission_photos').delete().eq('id', photo.id).select('id')
  if (error || !data?.length) throw new Error('The photo could not be removed.')
  void supabase.storage.from('photos').remove([photo.path])
}
