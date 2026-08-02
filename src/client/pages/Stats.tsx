import { useEffect, useState } from 'react'
import type { ExerciseHistoryResponse, ExerciseStat, Me } from '../../shared/api-types'
import { api } from '../api'
import { fmtDate, fmtVolume } from '../format'

export default function Stats({ me }: { me: Me }) {
  const [stats, setStats] = useState<ExerciseStat[]>([])
  const [open, setOpen] = useState<number | null>(null)
  const [history, setHistory] = useState<ExerciseHistoryResponse | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void api.stats().then((s) => setStats(s.stats)).catch(() => setError('Could not load stats.'))
  }, [])

  const toggle = async (exerciseId: number) => {
    if (open === exerciseId) { setOpen(null); setHistory(null); return }
    setError(null)
    setOpen(exerciseId); setHistory(null)
    try { setHistory(await api.exerciseHistory(exerciseId)) }
    // Collapse the row too: leaving it open would strand a permanent "Loading…".
    catch { setOpen(null); setError('Could not load history.') }
  }

  const changeUnit = async (unit: 'lb' | 'kg') => {
    setError(null)
    try { await api.setUnit(unit); window.location.reload() }
    catch { setError('Could not change unit.') }
  }

  return (
    <main className="page">
      <div className="row">
        <h1>Lifetime tonnage</h1>
        <select
          aria-label="Display unit"
          value={me.unit}
          onChange={(e) => void changeUnit(e.target.value as 'lb' | 'kg')}
          style={{ width: 'auto' }}
        >
          <option value="lb">lb</option>
          <option value="kg">kg</option>
        </select>
      </div>
      {error && <div className="error-banner">{error}</div>}
      {stats.length === 0 && <p className="muted">Log some sets first.</p>}
      {stats.map((s) => (
        <section key={s.exerciseId} className="card">
          <button className="row" style={{ width: '100%', background: 'none', border: 'none', color: 'inherit', padding: 0, cursor: 'pointer' }}
            onClick={() => void toggle(s.exerciseId)}>
            <span style={{ textAlign: 'left' }}>
              <strong>{s.exerciseName}</strong>
              <br />
              <span className="muted">{s.totalSets} sets{s.lastPerformedAt ? ` · last ${fmtDate(s.lastPerformedAt)}` : ''}</span>
            </span>
            <span className="volume-big">{fmtVolume(s.totalVolume, me.unit)}</span>
          </button>
          {open === s.exerciseId && (
            <ul className="list-plain" style={{ marginTop: 8 }}>
              {!history && <li className="muted">Loading…</li>}
              {history?.history.map((h) => (
                <li key={h.workoutId} className="row" style={{ padding: '4px 0' }}>
                  <span>{fmtDate(h.startedAt)} · {h.sets.map((x) => `${x.reps}×${x.weight}`).join(', ')}</span>
                  <span className="muted">{fmtVolume(h.volume, me.unit)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </main>
  )
}
