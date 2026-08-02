import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type {
  Exercise, ExerciseHistoryResponse, ExerciseStat, Me, WorkoutDetail, WorkoutListResponse,
} from '../src/shared/api-types'
import {
  OTHER_USER, TEST_USER, authedApp, bearerApp, mcpCall, mcpRpc,
  resetWorkoutData, seedSet, seedUser, seedWorkout, toolJson,
} from './helpers'

const READ_TOOLS = [
  'get_profile', 'list_exercises', 'list_workouts',
  'get_workout', 'get_lifetime_stats', 'get_exercise_history',
]

/** Tool errors are in-band: HTTP 200 + isError, never a transport-level failure. */
function expectToolError(
  { status, rpc }: Awaited<ReturnType<typeof mcpCall>>, message: string,
) {
  expect(status).toBe(200)
  expect(rpc.error).toBeUndefined()
  expect(rpc.result?.isError).toBe(true)
  expect(rpc.result?.content?.[0]?.text).toContain(message)
}

describe('MCP read tools', () => {
  beforeEach(resetWorkoutData)

  it('advertises every read tool via tools/list', async () => {
    const { status, rpc } = await mcpRpc(bearerApp(), 'tools/list')
    expect(status).toBe(200)
    const names = (rpc.result?.tools ?? []).map((t) => t.name)
    for (const name of READ_TOOLS) expect(names).toContain(name)
  })

  it('get_profile returns the Me shape the HTTP API serves', async () => {
    await seedUser()
    const { status, rpc } = await mcpCall(bearerApp(), 'get_profile')
    expect(status).toBe(200)
    const profile = toolJson<Me>(rpc)
    expect(profile).toEqual({
      id: TEST_USER.id, email: TEST_USER.email, name: TEST_USER.name, unit: 'lb',
    })

    const http = await authedApp().request('/api/me', {}, env)
    expect(profile).toEqual(await http.json<Me>())
  })

  it('get_profile reports not found for a user with no row', async () => {
    expectToolError(await mcpCall(bearerApp('user_never_seeded'), 'get_profile'), 'not found')
  })

  it('list_exercises matches GET /api/exercises byte for byte', async () => {
    await seedUser()
    const w = await seedWorkout(TEST_USER.id, { startedAt: '2026-07-05T10:00:00.000Z' })
    await seedSet(w, 1, 1, 10, 135)

    const { rpc } = await mcpCall(bearerApp(), 'list_exercises')
    const body = toolJson<{ exercises: Exercise[] }>(rpc)
    const http = await (await authedApp().request('/api/exercises', {}, env))
      .json<{ exercises: Exercise[] }>()
    expect(body).toEqual(http)
    expect(body.exercises.find((e) => e.id === 1)?.lastSet).toEqual({ reps: 10, weight: 135 })
  })

  it('list_workouts returns the paginated summary list', async () => {
    await seedUser()
    const w1 = await seedWorkout(TEST_USER.id, { startedAt: '2026-07-01T10:00:00.000Z', endedAt: '2026-07-01T11:00:00.000Z' })
    await seedWorkout(TEST_USER.id, { startedAt: '2026-07-02T10:00:00.000Z', endedAt: '2026-07-02T11:00:00.000Z' })
    await seedSet(w1, 1, 1, 10, 100)

    const { rpc } = await mcpCall(bearerApp(), 'list_workouts')
    const body = toolJson<WorkoutListResponse>(rpc)
    expect(body.page).toBe(1)
    expect(body.hasMore).toBe(false)
    expect(body.workouts).toHaveLength(2)
    expect(body.workouts[0].startedAt).toBe('2026-07-02T10:00:00.000Z')
    expect(body.workouts[1]).toMatchObject({ id: w1, exerciseCount: 1, setCount: 1, totalVolume: 1000 })

    const http = await (await authedApp().request('/api/workouts', {}, env)).json<WorkoutListResponse>()
    expect(body).toEqual(http)
  })

  it('list_workouts honours the page argument', async () => {
    await seedUser()
    for (let i = 1; i <= 21; i++) {
      await seedWorkout(TEST_USER.id, {
        startedAt: `2026-06-${String(i).padStart(2, '0')}T10:00:00.000Z`,
        endedAt: `2026-06-${String(i).padStart(2, '0')}T11:00:00.000Z`,
      })
    }
    const first = toolJson<WorkoutListResponse>((await mcpCall(bearerApp(), 'list_workouts')).rpc)
    expect(first.workouts).toHaveLength(20)
    expect(first.hasMore).toBe(true)

    const second = toolJson<WorkoutListResponse>(
      (await mcpCall(bearerApp(), 'list_workouts', { page: 2 })).rpc,
    )
    expect(second.page).toBe(2)
    expect(second.hasMore).toBe(false)
    expect(second.workouts).toHaveLength(1)
  })

  it('get_workout returns the grouped detail the HTTP API serves', async () => {
    await seedUser()
    const w = await seedWorkout(TEST_USER.id, { startedAt: '2026-07-04T10:00:00.000Z' })
    await seedSet(w, 1, 1, 10, 100)
    await seedSet(w, 1, 2, 8, 100)
    await seedSet(w, 2, 1, 5, 200)

    const { rpc } = await mcpCall(bearerApp(), 'get_workout', { workoutId: w })
    const detail = toolJson<WorkoutDetail>(rpc)
    expect(detail.id).toBe(w)
    expect(detail.totalVolume).toBe(2800)
    expect(detail.exercises).toHaveLength(2)
    expect(detail.exercises[0]).toMatchObject({ exerciseId: 1, volume: 1800 })
    expect(detail.exercises[0].sets.map((s) => s.setNumber)).toEqual([1, 2])

    const http = await (await authedApp().request(`/api/workouts/${w}`, {}, env)).json<WorkoutDetail>()
    expect(detail).toEqual(http)
  })

  it('get_workout on another user\'s workout is forbidden, in-band', async () => {
    await seedUser(); await seedUser(OTHER_USER)
    const theirs = await seedWorkout(OTHER_USER.id)
    expectToolError(await mcpCall(bearerApp(), 'get_workout', { workoutId: theirs }), 'forbidden')
  })

  it('get_workout on a missing workout is not found, in-band', async () => {
    await seedUser()
    expectToolError(await mcpCall(bearerApp(), 'get_workout', { workoutId: 999999 }), 'not found')
  })

  it('get_lifetime_stats ranks tonnage per exercise, excluding other users', async () => {
    await seedUser(); await seedUser(OTHER_USER)
    const w1 = await seedWorkout(TEST_USER.id, { startedAt: '2026-07-01T10:00:00.000Z', endedAt: '2026-07-01T11:00:00.000Z' })
    const w2 = await seedWorkout(TEST_USER.id, { startedAt: '2026-07-03T10:00:00.000Z', endedAt: '2026-07-03T11:00:00.000Z' })
    // exercise 1: 10*100 + 8*100 = 1800 ; exercise 2: 5*200 = 1000
    await seedSet(w1, 1, 1, 10, 100)
    await seedSet(w2, 1, 1, 8, 100)
    await seedSet(w2, 2, 1, 5, 200)
    const theirs = await seedWorkout(OTHER_USER.id)
    await seedSet(theirs, 2, 1, 100, 1000) // must not leak into TEST_USER stats

    const { rpc } = await mcpCall(bearerApp(), 'get_lifetime_stats')
    const { stats } = toolJson<{ stats: ExerciseStat[] }>(rpc)
    expect(stats).toHaveLength(2)
    expect(stats[0]).toMatchObject({
      exerciseId: 1, totalVolume: 1800, totalSets: 2, lastPerformedAt: '2026-07-03T10:00:00.000Z',
    })
    expect(stats[1]).toMatchObject({ exerciseId: 2, totalVolume: 1000, totalSets: 1 })

    const http = await (await authedApp().request('/api/stats/exercises', {}, env))
      .json<{ stats: ExerciseStat[] }>()
    expect({ stats }).toEqual(http)
  })

  it('get_lifetime_stats for the other user sees only their own tonnage', async () => {
    await seedUser(); await seedUser(OTHER_USER)
    const mine = await seedWorkout(TEST_USER.id, { endedAt: '2026-07-01T11:00:00.000Z' })
    await seedSet(mine, 1, 1, 10, 100)
    const theirs = await seedWorkout(OTHER_USER.id)
    await seedSet(theirs, 2, 1, 5, 200)

    const { stats } = toolJson<{ stats: ExerciseStat[] }>(
      (await mcpCall(bearerApp(OTHER_USER.id), 'get_lifetime_stats')).rpc,
    )
    expect(stats).toHaveLength(1)
    expect(stats[0]).toMatchObject({ exerciseId: 2, totalVolume: 1000 })
  })

  it('get_exercise_history returns per-workout history, newest first', async () => {
    await seedUser()
    for (let i = 1; i <= 3; i++) {
      const w = await seedWorkout(TEST_USER.id, {
        startedAt: `2026-06-0${i}T10:00:00.000Z`, endedAt: `2026-06-0${i}T11:00:00.000Z`,
      })
      await seedSet(w, 3, 1, 10, 50 + i)
      await seedSet(w, 3, 2, 8, 50 + i)
    }
    const { rpc } = await mcpCall(bearerApp(), 'get_exercise_history', { exerciseId: 3 })
    const body = toolJson<ExerciseHistoryResponse>(rpc)
    expect(body.exerciseId).toBe(3)
    expect(body.history).toHaveLength(3)
    expect(body.history[0].startedAt).toBe('2026-06-03T10:00:00.000Z')
    expect(body.history[0].sets).toEqual([
      { setNumber: 1, reps: 10, weight: 53 },
      { setNumber: 2, reps: 8, weight: 53 },
    ])

    const http = await (await authedApp().request('/api/stats/exercises/3', {}, env))
      .json<ExerciseHistoryResponse>()
    expect(body).toEqual(http)
  })

  it('get_exercise_history on an invisible exercise is not found, in-band', async () => {
    await seedUser()
    expectToolError(
      await mcpCall(bearerApp(), 'get_exercise_history', { exerciseId: 999999 }), 'not found',
    )
  })
})
