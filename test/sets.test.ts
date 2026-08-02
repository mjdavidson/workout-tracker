import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { SetRow } from '../src/shared/api-types'
import { OTHER_USER, TEST_USER, authedApp, resetWorkoutData, seedSet, seedUser, seedWorkout } from './helpers'

const json = { 'Content-Type': 'application/json' }
const logSet = (w: number, body: object) =>
  authedApp().request(`/api/workouts/${w}/sets`, {
    method: 'POST', headers: json, body: JSON.stringify(body),
  }, env)

describe('sets', () => {
  beforeEach(resetWorkoutData)

  it('logs sets with auto-incrementing per-exercise set numbers', async () => {
    await seedUser()
    const w = await seedWorkout(TEST_USER.id)
    const s1 = await (await logSet(w, { exerciseId: 1, reps: 10, weight: 100 })).json<SetRow>()
    const s2 = await (await logSet(w, { exerciseId: 1, reps: 8, weight: 105 })).json<SetRow>()
    const s3 = await (await logSet(w, { exerciseId: 2, reps: 5, weight: 200 })).json<SetRow>()
    expect([s1.setNumber, s2.setNumber, s3.setNumber]).toEqual([1, 2, 1])
    expect(s1.createdAt).toMatch(/Z$/)
    expect(s2.exerciseName).toBeTruthy()
  })

  it('409s logging to a finished workout, 400s an invalid exercise', async () => {
    await seedUser()
    const done = await seedWorkout(TEST_USER.id, { endedAt: '2026-07-30T11:00:00.000Z' })
    expect((await logSet(done, { exerciseId: 1, reps: 5, weight: 100 })).status).toBe(409)
    const w = await seedWorkout(TEST_USER.id)
    expect((await logSet(w, { exerciseId: 999999, reps: 5, weight: 100 })).status).toBe(400)
    expect((await logSet(w, { exerciseId: 1, reps: 0, weight: 100 })).status).toBe(400)
    expect((await logSet(w, { exerciseId: 1, reps: 5, weight: -1 })).status).toBe(400)
  })

  it('cannot log into another user’s workout', async () => {
    await seedUser(); await seedUser(OTHER_USER)
    const theirs = await seedWorkout(OTHER_USER.id)
    expect((await logSet(theirs, { exerciseId: 1, reps: 5, weight: 100 })).status).toBe(403)
  })

  it('edits own set, 403s someone else’s', async () => {
    await seedUser(); await seedUser(OTHER_USER)
    const w = await seedWorkout(TEST_USER.id)
    const sid = await seedSet(w, 1, 1, 10, 100)
    const res = await authedApp().request(`/api/sets/${sid}`, {
      method: 'PATCH', headers: json, body: JSON.stringify({ reps: 12 }),
    }, env)
    expect(res.status).toBe(200)
    expect((await res.json<SetRow>()).reps).toBe(12)

    const theirs = await seedWorkout(OTHER_USER.id)
    const theirSet = await seedSet(theirs, 1, 1, 5, 50)
    const forbidden = await authedApp().request(`/api/sets/${theirSet}`, {
      method: 'PATCH', headers: json, body: JSON.stringify({ reps: 1 }),
    }, env)
    expect(forbidden.status).toBe(403)
  })

  it('deletes a set; 404s unknown set', async () => {
    await seedUser()
    const w = await seedWorkout(TEST_USER.id)
    const sid = await seedSet(w, 1, 1, 10, 100)
    expect((await authedApp().request(`/api/sets/${sid}`, { method: 'DELETE' }, env)).status).toBe(204)
    expect((await authedApp().request(`/api/sets/${sid}`, { method: 'DELETE' }, env)).status).toBe(404)
  })
})
