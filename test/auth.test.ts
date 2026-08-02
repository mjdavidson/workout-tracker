import { env, exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { authedApp } from './helpers'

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
