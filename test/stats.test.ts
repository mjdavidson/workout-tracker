import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { ExerciseHistoryResponse, ExerciseStat } from '../src/shared/api-types'
import { OTHER_USER, TEST_USER, authedApp, resetWorkoutData, seedSet, seedUser, seedWorkout } from './helpers'

describe('/api/stats', () => {
  beforeEach(resetWorkoutData)

  it('ranks lifetime tonnage per exercise, excluding other users', async () => {
    await seedUser(); await seedUser(OTHER_USER)
    const w1 = await seedWorkout(TEST_USER.id, { startedAt: '2026-07-01T10:00:00.000Z', endedAt: '2026-07-01T11:00:00.000Z' })
    const w2 = await seedWorkout(TEST_USER.id, { startedAt: '2026-07-03T10:00:00.000Z', endedAt: '2026-07-03T11:00:00.000Z' })
    // exercise 1: 10*100 + 8*100 = 1800 ; exercise 2: 5*200 = 1000
    await seedSet(w1, 1, 1, 10, 100)
    await seedSet(w2, 1, 1, 8, 100)
    await seedSet(w2, 2, 1, 5, 200)
    const theirs = await seedWorkout(OTHER_USER.id)
    await seedSet(theirs, 2, 1, 100, 1000) // must not leak into TEST_USER stats

    const res = await authedApp().request('/api/stats/exercises', {}, env)
    expect(res.status).toBe(200)
    const { stats } = await res.json<{ stats: ExerciseStat[] }>()
    expect(stats).toHaveLength(2)
    expect(stats[0]).toMatchObject({ exerciseId: 1, totalVolume: 1800, totalSets: 2, lastPerformedAt: '2026-07-03T10:00:00.000Z' })
    expect(stats[1]).toMatchObject({ exerciseId: 2, totalVolume: 1000, totalSets: 1 })
  })

  it('returns per-exercise history for the last 10 workouts, newest first', async () => {
    await seedUser()
    for (let i = 1; i <= 12; i++) {
      const w = await seedWorkout(TEST_USER.id, {
        startedAt: `2026-06-${String(i).padStart(2, '0')}T10:00:00.000Z`,
        endedAt: `2026-06-${String(i).padStart(2, '0')}T11:00:00.000Z`,
      })
      await seedSet(w, 3, 1, 10, 50 + i)
      await seedSet(w, 3, 2, 8, 50 + i)
    }
    const res = await authedApp().request('/api/stats/exercises/3', {}, env)
    const body = await res.json<ExerciseHistoryResponse>()
    expect(body.exerciseId).toBe(3)
    expect(body.exerciseName).toBeTruthy()
    expect(body.history).toHaveLength(10)
    expect(body.history[0].startedAt).toBe('2026-06-12T10:00:00.000Z')
    expect(body.history[0].volume).toBe(10 * 62 + 8 * 62)
    expect(body.history[0].sets).toEqual([
      { setNumber: 1, reps: 10, weight: 62 },
      { setNumber: 2, reps: 8, weight: 62 },
    ])
  })

  it('404s stats for an exercise the user cannot see', async () => {
    await seedUser()
    expect((await authedApp().request('/api/stats/exercises/999999', {}, env)).status).toBe(404)
  })
})
