import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { anonApp, authedApp } from './helpers'

describe('GET /api/health', () => {
  it('returns ok for an authenticated session', async () => {
    const res = await authedApp().request('/api/health', {}, env)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
  })

  it('401s without a session', async () => {
    const res = await anonApp().request('/api/health', {}, env)
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthorized' })
  })

  it('404s unknown API routes as JSON', async () => {
    const res = await authedApp().request('/api/nope', {}, env)
    expect(res.status).toBe(404)
  })
})
