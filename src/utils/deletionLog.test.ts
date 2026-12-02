import { describe, expect, it } from 'vitest'
import { deletionBadge } from './deletionLog'

describe('deletionBadge', () => {
  it('compliment', () => expect(deletionBadge({ action: 'delete_compliment', deleted_what: 'compliment' })).toEqual({ label: 'Good feedback', tone: 'ok' }))
  it('issue', () => expect(deletionBadge({ action: 'delete_issue', deleted_what: 'issue' })).toEqual({ label: 'Issue', tone: 'warn' }))
  it('compliment that removed the whole recording', () =>
    expect(deletionBadge({ action: 'delete_compliment', deleted_what: 'recording' })).toEqual({ label: 'Whole recording', tone: 'danger' }))
  it('submission', () => expect(deletionBadge({ action: 'delete_submission', deleted_what: 'recording' })).toEqual({ label: 'Whole recording', tone: 'danger' }))
})
