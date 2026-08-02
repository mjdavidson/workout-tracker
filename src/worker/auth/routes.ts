import { Hono } from 'hono'
import { getCookie } from 'hono/cookie'
import type { AppEnv } from '../app'
import { SESSION_COOKIE, STATE_COOKIE, clearSessionCookie, setSessionCookie, setStateCookie } from './cookies'
import { getWorkOS } from './workos'

const auth = new Hono<AppEnv>()

auth.get('/auth/login', (c) => {
  const state = crypto.randomUUID()
  const url = getWorkOS(c.env).userManagement.getAuthorizationUrl({
    provider: 'authkit',
    clientId: c.env.WORKOS_CLIENT_ID,
    redirectUri: `${new URL(c.req.url).origin}/auth/callback`,
    state,
  })
  setStateCookie(c, state)
  return c.redirect(url, 302)
})

auth.get('/auth/callback', async (c) => {
  const code = c.req.query('code')
  const state = c.req.query('state')
  if (!code) return c.json({ error: 'missing code' }, 400)
  // The SDK does not verify state — we must.
  if (!state || state !== getCookie(c, STATE_COOKIE)) {
    return c.json({ error: 'state mismatch' }, 400)
  }

  const { user, sealedSession } = await getWorkOS(c.env).userManagement.authenticateWithCode({
    clientId: c.env.WORKOS_CLIENT_ID,
    code,
    session: { sealSession: true, cookiePassword: c.env.WORKOS_COOKIE_PASSWORD },
  })

  // Parens required: `??` and `||` cannot be mixed unparenthesised.
  const name = (user.name ?? [user.firstName, user.lastName].filter(Boolean).join(' ')) || null
  await c.env.DB.prepare(
    `INSERT INTO users (id, email, name) VALUES (?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET email = excluded.email, name = COALESCE(excluded.name, users.name)`,
  ).bind(user.id, user.email, name).run()

  setSessionCookie(c, sealedSession!) // always present with sealSession: true
  return c.redirect('/', 302)
})

auth.post('/auth/logout', async (c) => {
  const sessionData = getCookie(c, SESSION_COOKIE)
  const origin = new URL(c.req.url).origin
  clearSessionCookie(c)
  if (!sessionData) return c.redirect('/', 302)

  const workos = getWorkOS(c.env)
  const session = workos.userManagement.loadSealedSession({
    sessionData,
    cookiePassword: c.env.WORKOS_COOKIE_PASSWORD,
  })
  let logoutUrl = origin
  try {
    logoutUrl = await session.getLogoutUrl({ returnTo: origin })
  } catch {
    // Expired access token: refresh, then build the URL from the session id.
    try {
      const refreshed = await session.refresh()
      if (refreshed.authenticated) {
        logoutUrl = workos.userManagement.getLogoutUrl({ sessionId: refreshed.sessionId, returnTo: origin })
      }
    } catch { /* fall through to plain origin redirect */ }
  }
  return c.redirect(logoutUrl, 302)
})

export default auth
