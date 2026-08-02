import { describe, expect, it } from 'vitest'
import { env } from 'cloudflare:workers'
import type { Me } from '../src/shared/api-types'
import { TEST_USER, authedApp, seedUser } from './helpers'

describe('/api/me', () => {
  it('returns the profile with default unit', async () => {
    await seedUser()
    const res = await authedApp().request('/api/me', {}, env)
    expect(res.status).toBe(200)
    expect(await res.json<Me>()).toEqual({
      id: TEST_USER.id, email: TEST_USER.email, name: TEST_USER.name, unit: 'lb',
    })
  })

  it('401s when the session user has no row (forces re-login)', async () => {
    const ghost = { id: 'user_ghost', email: 'g@x.com', name: null }
    const res = await authedApp(ghost).request('/api/me', {}, env)
    expect(res.status).toBe(401)
  })

  it('updates unit preference', async () => {
    await seedUser()
    const res = await authedApp().request('/api/me', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unit: 'kg' }),
    }, env)
    expect(res.status).toBe(200)
    expect((await res.json<Me>()).unit).toBe('kg')
  })

  it('rejects an invalid unit', async () => {
    await seedUser()
    const res = await authedApp().request('/api/me', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unit: 'stone' }),
    }, env)
    expect(res.status).toBe(400)
  })
})
