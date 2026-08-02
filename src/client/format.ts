//   (non-breaking space) keeps a number and its unit on one line —
// text may wrap between stats, never inside one.
export function fmtVolume(n: number, unit: 'lb' | 'kg'): string {
  return `${Math.round(n).toLocaleString()} ${unit}`
}

export function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    weekday: 'short', month: 'short', day: 'numeric',
  })
}

export function fmtTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

export function fmtDuration(startIso: string, endIso: string | null): string {
  if (!endIso) return 'in progress'
  const mins = Math.max(1, Math.round((Date.parse(endIso) - Date.parse(startIso)) / 60000))
  return mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)}h ${mins % 60}m`
}
