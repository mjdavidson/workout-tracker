import { WorkOS } from '@workos-inc/node'
import type { User } from '@workos-inc/node'
import type { SessionUser, SessionVerifier } from './types'

let cached: { apiKey: string; workos: WorkOS } | undefined

export function getWorkOS(env: Env): WorkOS {
  if (cached?.apiKey !== env.WORKOS_API_KEY) {
    cached = {
      apiKey: env.WORKOS_API_KEY,
      // clientId in options is REQUIRED for CookieSession (workos-node#1258).
      workos: new WorkOS({ apiKey: env.WORKOS_API_KEY, clientId: env.WORKOS_CLIENT_ID }),
    }
  }
  return cached.workos
}

export function toSessionUser(user: User): SessionUser {
  const name = user.name ?? [user.firstName, user.lastName].filter(Boolean).join(' ')
  return { id: user.id, email: user.email, name: name || null }
}

export const verifyWorkOSSession: SessionVerifier = async (sessionCookie, env) => {
  if (!sessionCookie) return null
  const workos = getWorkOS(env)
  const session = workos.userManagement.loadSealedSession({
    sessionData: sessionCookie,
    cookiePassword: env.WORKOS_COOKIE_PASSWORD,
  })

  let auth = await session.authenticate()
  let refreshedCookie: string | undefined

  if (!auth.authenticated && auth.reason === 'invalid_jwt') {
    // Hobby-app simplification: retryable refresh failures also fall through to
    // re-login rather than a 503 + keep-cookie dance.
    const refreshed = await session.refresh()
    if (!refreshed.authenticated || !refreshed.sealedSession) return null
    refreshedCookie = refreshed.sealedSession
    auth = await session.authenticate() // instance now holds the refreshed session
  }

  if (!auth.authenticated) return null
  return { user: toSessionUser(auth.user), refreshedCookie }
}
