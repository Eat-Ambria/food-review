// Picks the label and colour of the badge shown for a deletion log row.
export function deletionBadge(e: { action: string; deleted_what: string }): { label: string; tone: 'ok' | 'warn' | 'danger' } {
  if (e.deleted_what === 'compliment') return { label: 'Good feedback', tone: 'ok' }
  if (e.deleted_what === 'issue') return { label: 'Issue', tone: 'warn' }
  return { label: 'Whole recording', tone: 'danger' }
}
