import { env, exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { verifyWorkOSSession } from '../src/worker/auth/workos'
import { authedApp } from './helpers'

// `exports.default.fetch` goes through the WIRED worker (src/worker/index.ts).
// Redirects must be manual: global fetch follows a 302 by default, and miniflare
// loops the outbound request back into the worker under test, so a followed
// redirect to AuthKit comes back as this app's own 404 and looks like a broken mount.
const wired = (path: string, init: RequestInit = {}) =>
  exports.default.fetch(new Request(`https://example.com${path}`, { redirect: 'manual', ...init }))

describe('auth routes', () => {
  it('login redirects to AuthKit with a state cookie', async () => {
    const res = await authedApp().request('/auth/login', {}, env)
    expect(res.status).toBe(302)
    const loc = res.headers.get('Location')!
    expect(loc).toContain('api.workos.com/user_management/authorize')
    expect(loc).toContain('client_test_dummy')
    expect(loc).toContain('redirect_uri=')
    expect(res.headers.get('Set-Cookie')).toContain('wos-state=')
  })

  it('callback rejects a state mismatch', async () => {
    const res = await authedApp().request('/auth/callback?code=abc&state=forged', {
      headers: { Cookie: 'wos-state=real' },
    }, env)
    expect(res.status).toBe(400)
  })

  it('callback rejects a missing code', async () => {
    const res = await authedApp().request('/auth/callback?state=s', {
      headers: { Cookie: 'wos-state=s' },
    }, env)
    expect(res.status).toBe(400)
  })

  it('real verifier 401s a garbage session cookie (via the wired worker)', async () => {
    const res = await exports.default.fetch(
      new Request('https://example.com/api/me', { headers: { Cookie: 'wos-session=garbage' } }),
    )
    expect(res.status).toBe(401)
  })

  it('logout without a cookie redirects home and clears the cookie', async () => {
    const res = await authedApp().request('/auth/logout', { method: 'POST' }, env)
    expect(res.status).toBe(302)
    expect(res.headers.get('Location')).toMatch(/\/$/) // origin + '/'
    expect(res.headers.get('Set-Cookie')).toContain('wos-session=;')
  })
})

describe('wired worker (src/worker/index.ts)', () => {
  it('serves /auth/login and builds a real AuthKit URL from the bindings', async () => {
    const res = await wired('/auth/login')
    expect(res.status).toBe(302)
    const loc = res.headers.get('Location')!
    expect(loc).toContain('api.workos.com/user_management/authorize')
    expect(loc).toContain('client_test_dummy')
    expect(res.headers.get('Set-Cookie')).toContain('wos-state=')
  })

  it('serves /auth/callback and rejects a state mismatch', async () => {
    const res = await wired('/auth/callback?code=a&state=b')
    expect(res.status).toBe(400)
  })
})

describe('verifyWorkOSSession (the real verifier)', () => {
  it('returns null for an unsealable cookie rather than throwing', async () => {
    // A throw would surface as app.onError's 500, not the 401 the /api/me test sees.
    expect(await verifyWorkOSSession('garbage', env)).toBeNull()
  })

  it('returns null when no cookie is present', async () => {
    expect(await verifyWorkOSSession(undefined, env)).toBeNull()
  })
})
