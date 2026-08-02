import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import type { Exercise, Me, WorkoutDetail } from '../../shared/api-types'
import { api } from '../api'
import { fmtVolume } from '../format'

function Stepper({ label, value, step, min, onChange }: {
  label: string; value: number; step: number; min: number; onChange: (v: number) => void
}) {
  return (
    <div>
      <div className="muted">{label}</div>
      <div className="stepper">
        <button type="button" onClick={() => onChange(Math.max(min, value - step))}>−</button>
        <input
          inputMode="decimal"
          value={String(value)}
          onChange={(e) => {
            const n = Number(e.target.value)
            if (!Number.isNaN(n)) onChange(n)
          }}
        />
        <button type="button" onClick={() => onChange(value + step)}>+</button>
      </div>
    </div>
  )
}

export default function ActiveWorkout({ me }: { me: Me }) {
  const { id } = useParams()
  const workoutId = Number(id)
  const navigate = useNavigate()

  const [detail, setDetail] = useState<WorkoutDetail | null>(null)
  const [exercises, setExercises] = useState<Exercise[]>([])
  const [query, setQuery] = useState('')
  const [current, setCurrent] = useState<Exercise | null>(null)
  const [reps, setReps] = useState(10)
  const [weight, setWeight] = useState(45)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void (async () => {
      try {
        const [d, ex] = await Promise.all([api.workout(workoutId), api.exercises()])
        if (d.endedAt) return navigate(`/history/${workoutId}`, { replace: true })
        setDetail(d)
        setExercises(ex.exercises)
      } catch { setError('Could not load workout.') }
    })()
  }, [workoutId, navigate])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return exercises
    return exercises.filter((e) => e.name.toLowerCase().includes(q) || (e.muscleGroup ?? '').includes(q))
  }, [exercises, query])

  const pick = (e: Exercise) => {
    setCurrent(e)
    setQuery('')
    const inWorkout = detail?.exercises.find((g) => g.exerciseId === e.id)
    const last = inWorkout?.sets.at(-1) ?? e.lastSet
    if (last) { setReps(last.reps); setWeight(last.weight) }
    else { setReps(10); setWeight(45) }
  }

  const logSet = async () => {
    if (!current || !detail) return
    setBusy(true); setError(null)
    let logged = false
    try {
      const set = await api.logSet(workoutId, current.id, reps, weight)
      logged = true
      setReps(set.reps); setWeight(set.weight) // keep values for the next set
      // refresh detail so groups/volume stay server-accurate
      setDetail(await api.workout(workoutId))
    } catch (err) {
      const suffix = err instanceof Error && err.message ? ` (${err.message})` : ''
      setError(logged
        ? `Set saved — the list just didn't refresh. It will appear when the screen reloads; do NOT log it again.${suffix}`
        : `Could not log set — your numbers are kept, try again.${suffix}`)
    } finally { setBusy(false) }
  }

  const removeSet = async (setId: number) => {
    try {
      await api.deleteSet(setId)
      setDetail(await api.workout(workoutId))
    } catch { setError('Could not delete set.') }
  }

  const finish = async () => {
    if (!detail) return
    setBusy(true); setError(null)
    try {
      await api.finishWorkout(workoutId)
      navigate(`/history/${workoutId}`)
    } catch { setError('Could not finish workout.'); setBusy(false) }
  }

  if (!detail) return <main className="page"><p>{error ?? 'Loading…'}</p></main>

  return (
    <main className="page">
      <div className="row">
        <h1>Workout</h1>
        <span className="volume-big">{fmtVolume(detail.totalVolume, me.unit)}</span>
      </div>
      {error && <div className="error-banner">{error}</div>}

      {current ? (
        <section className="card">
          <div className="row">
            <h2 style={{ margin: 0 }}>{current.name}</h2>
            <button className="btn" onClick={() => setCurrent(null)}>Change</button>
          </div>
          <Stepper label="Reps" value={reps} step={1} min={1} onChange={setReps} />
          <Stepper label={`Weight (${me.unit})`} value={weight} step={5} min={0} onChange={setWeight} />
          <button className="btn btn-primary btn-block" style={{ marginTop: 10 }}
            onClick={() => void logSet()} disabled={busy || reps < 1 || weight < 0}>
            Log set
          </button>
        </section>
      ) : (
        <section>
          <input placeholder="Find an exercise…" value={query} onChange={(e) => setQuery(e.target.value)} />
          <ul className="list-plain" style={{ maxHeight: '40vh', overflowY: 'auto', marginTop: 8 }}>
            {filtered.map((e) => (
              <li key={e.id}>
                <button className="btn btn-block" style={{ marginBottom: 6, textAlign: 'left' }} onClick={() => pick(e)}>
                  {e.name}
                  {e.lastSet && <span className="muted"> · last {e.lastSet.reps}×{e.lastSet.weight}</span>}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {detail.exercises.map((g) => (
        <section key={g.exerciseId} className="card">
          <div className="row">
            <strong>{g.exerciseName}</strong>
            <span className="muted">{fmtVolume(g.volume, me.unit)}</span>
          </div>
          <ul className="list-plain">
            {g.sets.map((s) => (
              <li key={s.id} className="row" style={{ padding: '4px 0' }}>
                <span>#{s.setNumber} — {s.reps} × {s.weight} {me.unit}</span>
                <button className="btn btn-danger" onClick={() => void removeSet(s.id)}>✕</button>
              </li>
            ))}
          </ul>
        </section>
      ))}

      <button className="btn btn-block" onClick={() => void finish()} disabled={busy || detail.setCount === 0}>
        Finish workout
      </button>
    </main>
  )
}
