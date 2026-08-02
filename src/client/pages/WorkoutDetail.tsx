import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import type { Me, WorkoutDetail as WD } from '../../shared/api-types'
import { api } from '../api'
import { fmtDate, fmtDuration, fmtTime, fmtVolume } from '../format'

export default function WorkoutDetail({ me }: { me: Me }) {
  const { id } = useParams()
  const workoutId = Number(id)
  const navigate = useNavigate()
  const [detail, setDetail] = useState<WD | null>(null)
  const [error, setError] = useState<string | null>(null)

  const reload = async () => {
    try { setDetail(await api.workout(workoutId)) }
    catch { setError('Could not load workout.') }
  }
  useEffect(() => { void reload() }, [workoutId]) // eslint-disable-line react-hooks/exhaustive-deps

  const editSet = async (setId: number, reps: number, weight: number) => {
    // Cancel aborts the whole edit; blank/garbage input must never reach the
    // server, which accepts weight 0 as a legitimate value (bodyweight sets).
    const rawReps = window.prompt('Reps', String(reps))
    if (rawReps === null) return
    const rawWeight = window.prompt(`Weight (${me.unit})`, String(weight))
    if (rawWeight === null) return
    const nextReps = Number(rawReps)
    const nextWeight = Number(rawWeight)
    if (rawReps.trim() === '' || rawWeight.trim() === '' || Number.isNaN(nextReps) || Number.isNaN(nextWeight)) {
      setError('Set not changed — enter plain numbers for reps and weight.')
      return
    }
    setError(null)
    try { await api.updateSet(setId, { reps: nextReps, weight: nextWeight }); await reload() }
    catch { setError('Could not update set.') }
  }

  const removeSet = async (setId: number) => {
    setError(null)
    try { await api.deleteSet(setId); await reload() }
    catch { setError('Could not delete set.') }
  }

  const removeWorkout = async () => {
    if (!window.confirm('Delete this whole workout?')) return
    setError(null)
    try { await api.deleteWorkout(workoutId); navigate('/') }
    catch { setError('Could not delete workout.') }
  }

  if (!detail) return <main className="page"><p>{error ?? 'Loading…'}</p></main>

  return (
    <main className="page">
      <h1>{fmtDate(detail.startedAt)}</h1>
      <p className="muted">
        {fmtTime(detail.startedAt)} · {fmtDuration(detail.startedAt, detail.endedAt)}
      </p>
      <p className="volume-big">{fmtVolume(detail.totalVolume, me.unit)}</p>
      {error && <div className="error-banner">{error}</div>}
      {detail.note && <p className="card">{detail.note}</p>}

      {detail.exercises.map((g) => (
        <section key={g.exerciseId} className="card">
          <div className="row">
            <strong>{g.exerciseName}</strong>
            <span className="muted">{fmtVolume(g.volume, me.unit)}</span>
          </div>
          <ul className="list-plain">
            {g.sets.map((s) => (
              <li key={s.id} className="row" style={{ padding: '4px 0' }}>
                <button className="btn" style={{ flex: 1, textAlign: 'left' }}
                  onClick={() => void editSet(s.id, s.reps, s.weight)}>
                  #{s.setNumber} — {s.reps} × {s.weight} {me.unit}
                </button>
                <button className="btn btn-danger" onClick={() => void removeSet(s.id)}>✕</button>
              </li>
            ))}
          </ul>
        </section>
      ))}

      <button className="btn btn-danger btn-block" onClick={() => void removeWorkout()}>Delete workout</button>
    </main>
  )
}
