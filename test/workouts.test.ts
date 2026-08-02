import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { WorkoutDetail, WorkoutListResponse, WorkoutSummary } from '../src/shared/api-types'
import { OTHER_USER, TEST_USER, authedApp, seedSet, seedUser, seedWorkout } from './helpers'

const json = { 'Content-Type': 'application/json' }

describe('/api/workouts', () => {
  // D1 storage persists across tests in a file (vitest-pool-workers dropped
  // isolatedStorage), and these tests assert on absolute counts and ordering.
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM sets'),
      env.DB.prepare('DELETE FROM workouts'),
    ])
  })

  it('starts a workout with a server timestamp and no end', async () => {
    await seedUser()
    const res = await authedApp().request('/api/workouts', { method: 'POST' }, env)
    expect(res.status).toBe(201)
    const { workout } = await res.json<{ workout: WorkoutSummary }>()
    expect(workout.startedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(workout.endedAt).toBeNull()
    expect(workout.totalVolume).toBe(0)
  })

  it('409s starting a second active workout, returning the active one', async () => {
    await seedUser()
    const first = await authedApp().request('/api/workouts', { method: 'POST' }, env)
    const { workout: active } = await first.json<{ workout: WorkoutSummary }>()
    const res = await authedApp().request('/api/workouts', { method: 'POST' }, env)
    expect(res.status).toBe(409)
    const body = await res.json<{ error: string; workout: WorkoutSummary }>()
    expect(body.workout.id).toBe(active.id)
  })

  it('rejects a second unfinished workout at the database level', async () => {
    await seedUser()
    await seedWorkout(TEST_USER.id)
    await expect(
      env.DB.prepare('INSERT INTO workouts (user_id) VALUES (?)').bind(TEST_USER.id).run(),
    ).rejects.toThrow(/UNIQUE/)
  })

  it('409s a racing start but still allows unlimited finished workouts', async () => {
    await seedUser()
    const activeId = await seedWorkout(TEST_USER.id)
    const res = await authedApp().request('/api/workouts', { method: 'POST' }, env)
    expect(res.status).toBe(409)
    expect((await res.json<{ workout: WorkoutSummary }>()).workout.id).toBe(activeId)

    await seedWorkout(TEST_USER.id, { endedAt: '2026-07-28T11:00:00.000Z' })
    await seedWorkout(TEST_USER.id, { endedAt: '2026-07-29T11:00:00.000Z' })
    await expect(seedWorkout(TEST_USER.id, { endedAt: '2026-07-30T11:00:00.000Z' }))
      .resolves.toBeGreaterThan(0)
  })

  it('lists workouts newest-first with computed totals, 20/page', async () => {
    await seedUser()
    for (let i = 0; i < 25; i++) {
      await seedWorkout(TEST_USER.id, {
        startedAt: `2026-07-${String(i % 28 + 1).padStart(2, '0')}T10:00:00.000Z`,
        endedAt: `2026-07-${String(i % 28 + 1).padStart(2, '0')}T11:00:00.000Z`,
      })
    }
    const w = await seedWorkout(TEST_USER.id, {
      startedAt: '2026-07-30T10:00:00.000Z', endedAt: '2026-07-30T11:00:00.000Z',
    })
    await seedSet(w, 1, 1, 10, 100)
    await seedSet(w, 1, 2, 8, 100)
    await seedSet(w, 2, 1, 5, 200)

    const res = await authedApp().request('/api/workouts?page=1', {}, env)
    const body = await res.json<WorkoutListResponse>()
    expect(body.workouts).toHaveLength(20)
    expect(body.hasMore).toBe(true)
    expect(body.workouts[0].id).toBe(w)
    expect(body.workouts[0]).toMatchObject({ exerciseCount: 2, setCount: 3, totalVolume: 10 * 100 + 8 * 100 + 5 * 200 })

    const page2 = await authedApp().request('/api/workouts?page=2', {}, env)
    expect((await page2.json<WorkoutListResponse>()).hasMore).toBe(false)
  })

  it('?active=true returns only the unfinished workout', async () => {
    await seedUser()
    await seedWorkout(TEST_USER.id, { endedAt: '2026-07-30T11:00:00.000Z' })
    const empty = await authedApp().request('/api/workouts?active=true', {}, env)
    expect((await empty.json<WorkoutListResponse>()).workouts).toHaveLength(0)
    const activeId = await seedWorkout(TEST_USER.id)
    const res = await authedApp().request('/api/workouts?active=true', {}, env)
    const body = await res.json<WorkoutListResponse>()
    expect(body.workouts).toHaveLength(1)
    expect(body.workouts[0].id).toBe(activeId)
  })

  it('detail groups sets by exercise in first-logged order with volumes', async () => {
    await seedUser()
    const w = await seedWorkout(TEST_USER.id)
    await seedSet(w, 2, 1, 5, 200)   // exercise 2 logged first
    await seedSet(w, 1, 1, 10, 100)
    await seedSet(w, 2, 2, 5, 210)
    const res = await authedApp().request(`/api/workouts/${w}`, {}, env)
    expect(res.status).toBe(200)
    const detail = await res.json<WorkoutDetail>()
    expect(detail.exercises).toHaveLength(2)
    expect(detail.exercises[0].exerciseId).toBe(2)
    expect(detail.exercises[0].volume).toBe(5 * 200 + 5 * 210)
    expect(detail.exercises[0].sets.map((s) => s.setNumber)).toEqual([1, 2])
    expect(detail.totalVolume).toBe(5 * 200 + 10 * 100 + 5 * 210)
    expect(detail.exercises[0].sets[0].exerciseName).toBeTruthy()
  })

  it('403s another user’s workout and 404s a missing one', async () => {
    await seedUser(); await seedUser(OTHER_USER)
    const w = await seedWorkout(OTHER_USER.id)
    expect((await authedApp().request(`/api/workouts/${w}`, {}, env)).status).toBe(403)
    expect((await authedApp().request('/api/workouts/999999', {}, env)).status).toBe(404)
  })

  it('finishes a workout once (409 on second finish), edits note', async () => {
    await seedUser()
    const w = await seedWorkout(TEST_USER.id)
    const fin = await authedApp().request(`/api/workouts/${w}`, {
      method: 'PATCH', headers: json, body: JSON.stringify({ finish: true }),
    }, env)
    expect(fin.status).toBe(200)
    expect((await fin.json<{ workout: WorkoutSummary }>()).workout.endedAt).toMatch(/Z$/)
    const again = await authedApp().request(`/api/workouts/${w}`, {
      method: 'PATCH', headers: json, body: JSON.stringify({ finish: true }),
    }, env)
    expect(again.status).toBe(409)
    const note = await authedApp().request(`/api/workouts/${w}`, {
      method: 'PATCH', headers: json, body: JSON.stringify({ note: 'good session' }),
    }, env)
    expect((await note.json<{ workout: WorkoutSummary }>()).workout.note).toBe('good session')
  })

  it('deletes a workout and its sets', async () => {
    await seedUser()
    const w = await seedWorkout(TEST_USER.id)
    await seedSet(w, 1, 1, 5, 100)
    const res = await authedApp().request(`/api/workouts/${w}`, { method: 'DELETE' }, env)
    expect(res.status).toBe(204)
    expect((await authedApp().request(`/api/workouts/${w}`, {}, env)).status).toBe(404)
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM sets WHERE workout_id = ?').bind(w).first<{ n: number }>()
    expect(n!.n).toBe(0)
  })
})
