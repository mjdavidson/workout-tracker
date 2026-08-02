import { Hono } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import { HTTPException } from 'hono/http-exception'
import type { BearerVerifier } from './auth/bearer'
import authRoutes from './auth/routes'
import type { SessionUser, SessionVerifier } from './auth/types'
import { createMcpRoutes } from './mcp/routes'
import exercises from './routes/exercises'
import me from './routes/me'
import sets from './routes/sets'
import stats from './routes/stats'
import workouts from './routes/workouts'

export type AppEnv = {
  Bindings: Env
  Variables: { user: SessionUser }
}

export function createApp(verify: SessionVerifier, verifyBearer: BearerVerifier) {
  const app = new Hono<AppEnv>()

  // Mounted before the /api/* middleware: auth routes must not require a session.
  app.route('/', authRoutes)
  // Likewise MCP: /mcp carries its own bearer gate and the well-known metadata
  // must stay publicly readable.
  app.route('/', createMcpRoutes(verifyBearer))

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
  app.route('/api', exercises)
  app.route('/api', workouts)
  app.route('/api', sets)
  app.route('/api', stats)

  // Only unmatched /api/*, /auth/*, /mcp, and /.well-known/* requests reach the
  // Worker (run_worker_first); everything else is served by static assets with
  // SPA fallback.
  app.notFound((c) => c.json({ error: 'not_found' }, 404))
  app.onError((err, c) => {
    // Hono throws HTTPException for malformed request bodies (and similar client
    // errors); surface those as-is instead of masking them as a 500.
    if (err instanceof HTTPException) return c.json({ error: err.message || 'bad request' }, err.status)
    console.error('unhandled error', err)
    return c.json({ error: 'internal error' }, 500)
  })

  return app
}
