import { useEffect, useState } from 'react'
import { NavLink, Route, Routes } from 'react-router-dom'
import type { Me } from '../shared/api-types'
import { ApiRequestError, api } from './api'
import ActiveWorkout from './pages/ActiveWorkout'
import Home from './pages/Home'
import Login from './pages/Login'

function Placeholder({ name }: { name: string }) {
  return <main className="page"><p>{name} coming soon</p></main>
}

export default function App() {
  const [me, setMe] = useState<Me | null>(null)
  const [status, setStatus] = useState<'loading' | 'anon' | 'ready' | 'error'>('loading')

  const load = async () => {
    try {
      setMe(await api.me())
      setStatus('ready')
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401) setStatus('anon')
      else setStatus('error')
    }
  }
  useEffect(() => { void load() }, [])

  if (status === 'loading') return <main className="page"><p>Loading…</p></main>
  if (status === 'anon') return <Login />
  if (status === 'error' || !me) {
    return (
      <main className="page">
        <p>Something went wrong.</p>
        <button className="btn" onClick={() => { setStatus('loading'); void load() }}>Retry</button>
      </main>
    )
  }

  return (
    <div className="shell">
      <Routes>
        <Route path="/" element={<Home me={me} />} />
        <Route path="/workout/:id" element={<ActiveWorkout me={me} />} />
        <Route path="/history/:id" element={<Placeholder name="Workout detail" />} />
        <Route path="/stats" element={<Placeholder name="Stats" />} />
      </Routes>
      <nav className="tabbar">
        <NavLink to="/" end>Home</NavLink>
        <NavLink to="/stats">Stats</NavLink>
        <form method="post" action="/auth/logout"><button type="submit">Sign out</button></form>
      </nav>
    </div>
  )
}
