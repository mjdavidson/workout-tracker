import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import type { ApiError, Exercise } from '../src/shared/api-types'
import { OTHER_USER, TEST_USER, authedApp, seedSet, seedUser, seedWorkout } from './helpers'

async function exerciseIdByName(name: string): Promise<number> {
  const row = await env.DB.prepare('SELECT id FROM exercises WHERE name = ? AND created_by IS NULL')
    .bind(name).first<{ id: number }>()
  return row!.id
}

describe('/api/exercises', () => {
  it('lists global exercises with null lastSet for a fresh user', async () => {
    await seedUser()
    const res = await authedApp().request('/api/exercises', {}, env)
    expect(res.status).toBe(200)
    const { exercises } = await res.json<{ exercises: Exercise[] }>()
    expect(exercises.length).toBeGreaterThanOrEqual(50)
    expect(exercises.every((e) => e.lastSet === null)).toBe(true)
    const names = exercises.map((e) => e.name)
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)))
  })

  it('returns my most recent set as lastSet, not another user’s', async () => {
    await seedUser(); await seedUser(OTHER_USER)
    const benchId = await exerciseIdByName('Barbell Bench Press')
    const mine = await seedWorkout(TEST_USER.id)
    await seedSet(mine, benchId, 1, 8, 135)
    await seedSet(mine, benchId, 2, 6, 155)          // most recent by id
    const theirs = await seedWorkout(OTHER_USER.id)
    await seedSet(theirs, benchId, 1, 10, 225)
    const res = await authedApp().request('/api/exercises', {}, env)
    const { exercises } = await res.json<{ exercises: Exercise[] }>()
    const bench = exercises.find((e) => e.id === benchId)!
    expect(bench.lastSet).toEqual({ reps: 6, weight: 155 })
  })

  it('creates a custom exercise visible only to its creator', async () => {
    await seedUser(); await seedUser(OTHER_USER)
    const res = await authedApp().request('/api/exercises', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Meadows Row', muscleGroup: 'back' }),
    }, env)
    expect(res.status).toBe(201)
    const created = await res.json<Exercise>()
    expect(created).toMatchObject({ name: 'Meadows Row', muscleGroup: 'back', custom: true, lastSet: null })

    const mine = await authedApp().request('/api/exercises', {}, env)
    expect((await mine.json<{ exercises: Exercise[] }>()).exercises.some((e) => e.name === 'Meadows Row')).toBe(true)
    const others = await authedApp(OTHER_USER).request('/api/exercises', {}, env)
    expect((await others.json<{ exercises: Exercise[] }>()).exercises.some((e) => e.name === 'Meadows Row')).toBe(false)
  })

  it('400s on duplicate custom name and blank name', async () => {
    await seedUser()
    const mk = () => authedApp().request('/api/exercises', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Zercher Squat' }),
    }, env)
    expect((await mk()).status).toBe(201)
    expect((await mk()).status).toBe(400)
    const blank = await authedApp().request('/api/exercises', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '   ' }),
    }, env)
    expect(blank.status).toBe(400)
  })

  it('400s (not 500s) on malformed JSON in the request body', async () => {
    await seedUser()
    const res = await authedApp().request('/api/exercises', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: '{bad',
    }, env)
    expect(res.status).toBe(400)
    expect(typeof (await res.json<ApiError>()).error).toBe('string')
  })
})
