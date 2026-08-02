import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/worker/app'
import type { SessionUser } from '../src/worker/auth/types'

const USER: SessionUser = { id: 'user_test_1', email: 'test@example.com', name: 'Test User' }
const authedApp = () => createApp(async () => ({ user: USER }))
const anonApp = () => createApp(async () => null)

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
