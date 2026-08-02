import { Hono } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import authRoutes from './auth/routes'
import type { SessionUser, SessionVerifier } from './auth/types'
import me from './routes/me'

export type AppEnv = {
  Bindings: Env
  Variables: { user: SessionUser }
}

export function createApp(verify: SessionVerifier) {
  const app = new Hono<AppEnv>()

  // Mounted before the /api/* middleware: auth routes must not require a session.
  app.route('/', authRoutes)

  app.use('/api/*', async (c, next) => {
    const result = await verify(getCookie(c, 'wos-session'), c.env)
    if (!result) return c.json({ error: 'unauthorized' }, 401)
    if (result.refreshedCookie) {
      setCookie(c, 'wos-session', result.refreshedCookie, {
        path: '/', httpOnly: true, secure: true, sameSite: 'Lax',
        maxAge: 60 * 60 * 24 * 30,
      })
    }
    c.set('user', result.user)
    await next()
  })

  app.get('/api/health', (c) => c.json({ ok: true }))

  app.route('/api', me)

  // Only unmatched /api/* and /auth/* ever reach the Worker (run_worker_first);
  // everything else is served by static assets with SPA fallback.
  app.notFound((c) => c.json({ error: 'not_found' }, 404))
  app.onError((err, c) => {
    console.error('unhandled error', err)
    return c.json({ error: 'internal error' }, 500)
  })

  return app
}
