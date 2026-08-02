import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import type { Me, WorkoutSummary } from '../../shared/api-types'
import { api } from '../api'
import { fmtDate, fmtDuration, fmtVolume } from '../format'

export default function Home({ me }: { me: Me }) {
  const navigate = useNavigate()
  const [active, setActive] = useState<WorkoutSummary | null>(null)
  const [workouts, setWorkouts] = useState<WorkoutSummary[]>([])
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)

  useEffect(() => {
    void (async () => {
      try {
        const [act, list] = await Promise.all([api.activeWorkout(), api.workouts(1)])
        setActive(act.workouts[0] ?? null)
        setWorkouts(list.workouts)
        setHasMore(list.hasMore)
      } catch { setError('Could not load workouts.') }
    })()
  }, [])

  const start = async () => {
    setBusy(true); setError(null)
    try {
      if (active) return navigate(`/workout/${active.id}`)
      const { workout } = await api.startWorkout()
      navigate(`/workout/${workout.id}`)
    } catch {
      // 409 race or network problem: re-check for an active workout.
      try {
        const act = await api.activeWorkout()
        if (act.workouts[0]) return navigate(`/workout/${act.workouts[0].id}`)
      } catch { /* fall through */ }
      setError('Could not start a workout.')
    } finally { setBusy(false) }
  }

  const loadMore = async () => {
    if (loadingMore) return
    setLoadingMore(true); setError(null)
    try {
      const next = await api.workouts(page + 1)
      setWorkouts((w) => [...w, ...next.workouts])
      setPage(next.page)
      setHasMore(next.hasMore)
    } catch { setError('Could not load more.') }
    finally { setLoadingMore(false) }
  }

  return (
    <main className="page">
      <h1>Hi{me.name ? `, ${me.name.split(' ')[0]}` : ''}</h1>
      {error && <div className="error-banner">{error}</div>}
      <button className="btn btn-primary btn-block" onClick={() => void start()} disabled={busy}>
        {active ? 'Resume workout' : 'Start workout'}
      </button>
      <h2>History</h2>
      {workouts.filter((w) => w.endedAt).length === 0 && <p className="muted">No finished workouts yet.</p>}
      <ul className="list-plain">
        {workouts.filter((w) => w.endedAt).map((w) => (
          <li key={w.id}>
            <Link to={`/history/${w.id}`} className="card row" style={{ display: 'flex', textDecoration: 'none', color: 'inherit' }}>
              <span>
                <strong>{fmtDate(w.startedAt)}</strong>
                <br />
                <span className="muted">
                  {`${w.exerciseCount} exercises · ${w.setCount} sets · `}
                  {fmtDuration(w.startedAt, w.endedAt)}
                </span>
              </span>
              <span className="volume-big">{fmtVolume(w.totalVolume, me.unit)}</span>
            </Link>
          </li>
        ))}
      </ul>
      {hasMore && <button className="btn btn-block" onClick={() => void loadMore()} disabled={loadingMore}>Load more</button>}
    </main>
  )
}
