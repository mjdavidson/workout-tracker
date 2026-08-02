import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type {
  Exercise, ExerciseHistoryResponse, ExerciseStat, Me, SetRow,
  WorkoutDetail, WorkoutListResponse, WorkoutSummary,
} from '../src/shared/api-types'
import type { McpRpcResponse } from './helpers'
import {
  OTHER_USER, TEST_USER, authedApp, bearerApp, mcpCall, mcpRpc,
  resetWorkoutData, seedSet, seedUser, seedWorkout, toolJson,
} from './helpers'

const READ_TOOLS = [
  'get_profile', 'list_exercises', 'list_workouts', 'get_workout',
  'get_lifetime_stats', 'get_exercise_history', 'get_active_workout',
]

const WRITE_TOOLS = [
  'start_workout', 'log_set', 'finish_workout', 'update_set',
  'create_exercise', 'delete_set', 'delete_workout',
]

/** Exact advertised surface: a stray tool must break the build, not ship silently. */
const ALL_TOOLS = [...READ_TOOLS, ...WRITE_TOOLS].sort()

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

  it('advertises exactly the read and write tools via tools/list', async () => {
    const { status, rpc } = await mcpRpc(bearerApp(), 'tools/list')
    expect(status).toBe(200)
    const names = (rpc.result?.tools ?? []).map((t) => t.name).sort()
    expect(names).toEqual(ALL_TOOLS)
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

  it('get_active_workout mirrors GET /api/workouts?active=true', async () => {
    await seedUser()
    const w = await seedWorkout(TEST_USER.id, { startedAt: '2026-07-31T10:00:00.000Z' })
    await seedSet(w, 1, 1, 10, 100)

    const active = toolJson<WorkoutSummary>((await mcpCall(bearerApp(), 'get_active_workout')).rpc)
    expect(active).toMatchObject({ id: w, endedAt: null, setCount: 1, totalVolume: 1000 })

    const http = await (await authedApp().request('/api/workouts?active=true', {}, env))
      .json<WorkoutListResponse>()
    expect(active).toEqual(http.workouts[0])
  })

  it('get_active_workout says so plainly when nothing is open — not an error', async () => {
    await seedUser()
    await seedWorkout(TEST_USER.id, { endedAt: '2026-07-30T11:00:00.000Z' })
    const { status, rpc } = await mcpCall(bearerApp(), 'get_active_workout')
    expect(status).toBe(200)
    expect(rpc.result?.isError).toBeFalsy()
    expect(rpc.result?.content?.[0]?.text).toBe('no active workout')
  })

  it('get_active_workout ignores another lifter\'s open workout', async () => {
    await seedUser(); await seedUser(OTHER_USER)
    await seedWorkout(OTHER_USER.id)
    const { rpc } = await mcpCall(bearerApp(), 'get_active_workout')
    expect(rpc.result?.content?.[0]?.text).toBe('no active workout')
  })

  it('the workout listings show mine and only mine', async () => {
    await seedUser(); await seedUser(OTHER_USER)
    const mine = await seedWorkout(TEST_USER.id, {
      startedAt: '2026-07-20T10:00:00.000Z', endedAt: '2026-07-20T11:00:00.000Z',
    })
    await seedSet(mine, 1, 1, 5, 100)
    // Theirs bracket mine in time, so an unscoped query would interleave them.
    const theirsFinished = await seedWorkout(OTHER_USER.id, {
      startedAt: '2026-07-21T10:00:00.000Z', endedAt: '2026-07-21T11:00:00.000Z',
    })
    await seedSet(theirsFinished, 1, 1, 20, 400)
    const theirsActive = await seedWorkout(OTHER_USER.id, { startedAt: '2026-07-19T10:00:00.000Z' })

    const list = toolJson<WorkoutListResponse>((await mcpCall(bearerApp(), 'list_workouts')).rpc)
    expect(list.workouts.map((w) => w.id)).toEqual([mine])
    expect(list.workouts.map((w) => w.totalVolume)).toEqual([500])

    // Their open workout is not mine to see, even though I have none of my own.
    const active = await mcpCall(bearerApp(), 'get_active_workout')
    expect(active.rpc.result?.content?.[0]?.text).toBe('no active workout')

    // The reverse view, so the assertion can't pass by both users seeing nothing.
    const theirList = toolJson<WorkoutListResponse>(
      (await mcpCall(bearerApp(OTHER_USER.id), 'list_workouts')).rpc,
    )
    expect(theirList.workouts.map((w) => w.id).sort()).toEqual([theirsFinished, theirsActive].sort())
  })
})

const textOf = (rpc: McpRpcResponse) => rpc.result?.content?.[0]?.text ?? ''

const countRows = async (sql: string, ...binds: unknown[]) =>
  (await env.DB.prepare(sql).bind(...binds).first<{ n: number }>())!.n

const setExists = (id: number) => countRows('SELECT COUNT(*) AS n FROM sets WHERE id = ?', id)
const workoutExists = (id: number) => countRows('SELECT COUNT(*) AS n FROM workouts WHERE id = ?', id)
const setsInWorkout = (id: number) =>
  countRows('SELECT COUNT(*) AS n FROM sets WHERE workout_id = ?', id)

/** Custom exercises survive resetWorkoutData; clear them so UNIQUE(name, created_by) is fresh. */
async function resetAll(): Promise<void> {
  await resetWorkoutData()
  await env.DB.prepare('DELETE FROM exercises WHERE created_by IS NOT NULL').run()
}

const startWorkout = async (app = bearerApp()) =>
  toolJson<{ workout: WorkoutSummary }>((await mcpCall(app, 'start_workout')).rpc).workout

const logSet = async (app: ReturnType<typeof bearerApp>, args: object) =>
  toolJson<SetRow>((await mcpCall(app, 'log_set', args)).rpc)

describe('MCP write tools', () => {
  beforeEach(resetAll)

  it('runs a whole workout through the tools: start → log → finish → edit → delete', async () => {
    await seedUser()
    const app = bearerApp()

    const workout = await startWorkout(app)
    expect(workout).toMatchObject({ endedAt: null, setCount: 0, totalVolume: 0 })
    expect(await workoutExists(workout.id)).toBe(1)

    const s1 = await logSet(app, { workoutId: workout.id, exerciseId: 1, reps: 10, weight: 100 })
    const s2 = await logSet(app, { workoutId: workout.id, exerciseId: 1, reps: 8, weight: 100 })
    expect([s1.setNumber, s2.setNumber]).toEqual([1, 2])
    expect(s1.exerciseName).toBeTruthy()
    expect(s1.createdAt).toMatch(/Z$/)

    const detail = toolJson<WorkoutDetail>(
      (await mcpCall(app, 'get_workout', { workoutId: workout.id })).rpc,
    )
    expect(detail).toMatchObject({ setCount: 2, exerciseCount: 1, totalVolume: 1800 })

    const finished = toolJson<{ workout: WorkoutSummary }>(
      (await mcpCall(app, 'finish_workout', { workoutId: workout.id })).rpc,
    ).workout
    expect(finished.endedAt).toMatch(/Z$/)
    expect(finished).toMatchObject({ id: workout.id, setCount: 2, totalVolume: 1800 })

    const edited = toolJson<SetRow>(
      (await mcpCall(app, 'update_set', { setId: s2.id, reps: 6, weight: 110 })).rpc,
    )
    expect(edited).toMatchObject({ id: s2.id, setNumber: 2, reps: 6, weight: 110 })

    // delete_set: preview must not touch D1.
    const setPreview = await mcpCall(app, 'delete_set', { setId: s2.id })
    expect(setPreview.status).toBe(200)
    expect(setPreview.rpc.result?.isError).toBeFalsy()
    expect(textOf(setPreview.rpc).startsWith('PREVIEW — would delete:')).toBe(true)
    expect(textOf(setPreview.rpc)).toContain(`"id":${s2.id}`)
    expect(textOf(setPreview.rpc)).toContain('"reps":6')
    expect(textOf(setPreview.rpc)).toContain('confirm: true')
    expect(await setExists(s2.id)).toBe(1)

    const setDeleted = toolJson<{ deleted: SetRow }>(
      (await mcpCall(app, 'delete_set', { setId: s2.id, confirm: true })).rpc,
    )
    expect(setDeleted.deleted).toMatchObject({ id: s2.id, reps: 6, weight: 110 })
    expect(await setExists(s2.id)).toBe(0)
    expect(await setExists(s1.id)).toBe(1)

    // delete_workout: preview shows the summary (set count + volume) and mutates nothing.
    const wPreview = await mcpCall(app, 'delete_workout', { workoutId: workout.id })
    expect(wPreview.rpc.result?.isError).toBeFalsy()
    expect(textOf(wPreview.rpc).startsWith('PREVIEW — would delete:')).toBe(true)
    expect(textOf(wPreview.rpc)).toContain('"setCount":1')
    expect(textOf(wPreview.rpc)).toContain('"totalVolume":1000')
    expect(textOf(wPreview.rpc)).toContain('confirm: true')
    expect(await workoutExists(workout.id)).toBe(1)
    expect(await setsInWorkout(workout.id)).toBe(1)

    const wDeleted = toolJson<{ deleted: WorkoutSummary }>(
      (await mcpCall(app, 'delete_workout', { workoutId: workout.id, confirm: true })).rpc,
    )
    expect(wDeleted.deleted).toMatchObject({ id: workout.id, setCount: 1, totalVolume: 1000 })
    expect(await workoutExists(workout.id)).toBe(0)
    expect(await setsInWorkout(workout.id)).toBe(0)   // cascade
  })

  it('start_workout conflicts with an already-open workout and names it', async () => {
    await seedUser()
    const app = bearerApp()
    const first = await startWorkout(app)
    const second = await mcpCall(app, 'start_workout')
    expectToolError(second, 'a workout is already in progress')
    expect(textOf(second.rpc)).toContain(`"id":${first.id}`)
    expect(await countRows('SELECT COUNT(*) AS n FROM workouts WHERE user_id = ?', TEST_USER.id))
      .toBe(1)
  })

  it('start_workout matches POST /api/workouts and shows up as the active workout', async () => {
    await seedUser()
    const workout = await startWorkout()
    const http = await (await authedApp().request('/api/workouts?active=true', {}, env))
      .json<WorkoutListResponse>()
    expect(http.workouts[0]).toEqual(workout)
  })

  it('log_set refuses a finished workout, an unknown exercise, and out-of-range reps', async () => {
    await seedUser()
    const app = bearerApp()
    const done = await seedWorkout(TEST_USER.id, { endedAt: '2026-07-30T11:00:00.000Z' })
    expectToolError(
      await mcpCall(app, 'log_set', { workoutId: done, exerciseId: 1, reps: 5, weight: 100 }),
      'workout is finished',
    )

    const open = await seedWorkout(TEST_USER.id)
    expectToolError(
      await mcpCall(app, 'log_set', { workoutId: open, exerciseId: 999999, reps: 5, weight: 100 }),
      'unknown exercise',
    )
    expectToolError(
      await mcpCall(app, 'log_set', { workoutId: 999999, exerciseId: 1, reps: 5, weight: 100 }),
      'not found',
    )

    // zod bounds are the HTTP route's: reps >= 1, weight >= 0.
    const zero = await mcpCall(app, 'log_set', { workoutId: open, exerciseId: 1, reps: 0, weight: 100 })
    expect(zero.status).toBe(200)
    expect(zero.rpc.error).toBeUndefined()
    expect(zero.rpc.result?.isError).toBe(true)
    expect(textOf(zero.rpc)).toContain('reps')
    expect(await setsInWorkout(open)).toBe(0)

    const negative = await mcpCall(app, 'log_set', { workoutId: open, exerciseId: 1, reps: 5, weight: -1 })
    expect(negative.rpc.result?.isError).toBe(true)
    expect(await setsInWorkout(open)).toBe(0)
  })

  it('finish_workout refuses a second finish and an unknown workout', async () => {
    await seedUser()
    const app = bearerApp()
    const w = await startWorkout(app)
    toolJson<{ workout: WorkoutSummary }>((await mcpCall(app, 'finish_workout', { workoutId: w.id })).rpc)
    expectToolError(await mcpCall(app, 'finish_workout', { workoutId: w.id }), 'workout already finished')
    expectToolError(await mcpCall(app, 'finish_workout', { workoutId: 999999 }), 'not found')
  })

  it('update_set needs at least one field and a set that exists', async () => {
    await seedUser()
    const app = bearerApp()
    const w = await seedWorkout(TEST_USER.id)
    const sid = await seedSet(w, 1, 1, 10, 100)
    expectToolError(await mcpCall(app, 'update_set', { setId: sid }), 'invalid body')
    expectToolError(await mcpCall(app, 'update_set', { setId: 999999, reps: 5 }), 'not found')

    const onlyWeight = toolJson<SetRow>(
      (await mcpCall(app, 'update_set', { setId: sid, weight: 115 })).rpc,
    )
    expect(onlyWeight).toMatchObject({ reps: 10, weight: 115 })
  })

  it('create_exercise adds a private exercise that log_set can use', async () => {
    await seedUser(); await seedUser(OTHER_USER)
    const app = bearerApp()
    const created = toolJson<Exercise>(
      (await mcpCall(app, 'create_exercise', { name: 'Meadows Row', muscleGroup: 'back' })).rpc,
    )
    expect(created).toMatchObject({ name: 'Meadows Row', muscleGroup: 'back', custom: true, lastSet: null })

    const w = await startWorkout(app)
    const set = await logSet(app, { workoutId: w.id, exerciseId: created.id, reps: 12, weight: 60 })
    expect(set.exerciseName).toBe('Meadows Row')

    const theirs = toolJson<{ exercises: Exercise[] }>(
      (await mcpCall(bearerApp(OTHER_USER.id), 'list_exercises')).rpc,
    )
    expect(theirs.exercises.some((e) => e.name === 'Meadows Row')).toBe(false)

    expectToolError(
      await mcpCall(app, 'create_exercise', { name: 'Meadows Row' }), 'exercise already exists',
    )
    const blank = await mcpCall(app, 'create_exercise', { name: '   ' })
    expect(blank.rpc.result?.isError).toBe(true)
  })

  it('log_set cannot reach another lifter\'s private exercise', async () => {
    await seedUser(); await seedUser(OTHER_USER)
    const mine = toolJson<Exercise>(
      (await mcpCall(bearerApp(), 'create_exercise', { name: 'A Private Movement' })).rpc,
    )

    // Knowing the id is not enough: insertSet's visibility clause is what keeps
    // the exercise — and its name — out of the other lifter's sets.
    const intruder = bearerApp(OTHER_USER.id)
    const theirWorkout = await startWorkout(intruder)
    expectToolError(
      await mcpCall(intruder, 'log_set', {
        workoutId: theirWorkout.id, exerciseId: mine.id, reps: 5, weight: 50,
      }),
      'unknown exercise',
    )
    expect(await setsInWorkout(theirWorkout.id)).toBe(0)
  })

  it('get_exercise_history cannot read a real foreign private exercise', async () => {
    await seedUser(); await seedUser(OTHER_USER)
    const app = bearerApp()
    const mine = toolJson<Exercise>(
      (await mcpCall(app, 'create_exercise', { name: 'A Private Movement II' })).rpc,
    )
    const w = await startWorkout(app)
    await logSet(app, { workoutId: w.id, exerciseId: mine.id, reps: 8, weight: 95 })

    // Real history exists for the owner...
    const own = toolJson<ExerciseHistoryResponse>(
      (await mcpCall(app, 'get_exercise_history', { exerciseId: mine.id })).rpc,
    )
    expect(own.exerciseName).toBe('A Private Movement II')
    expect(own.history).toHaveLength(1)
    expect(own.history[0]).toMatchObject({ workoutId: w.id, volume: 760 })

    // ...and the other lifter gets a flat 'not found', not an empty history that
    // would still confirm the exercise (and its name) exists.
    const theirs = await mcpCall(bearerApp(OTHER_USER.id), 'get_exercise_history', {
      exerciseId: mine.id,
    })
    expectToolError(theirs, 'not found')
    expect(textOf(theirs.rpc)).not.toContain('A Private Movement II')
  })

  it('delete tools report a missing target instead of previewing nothing', async () => {
    await seedUser()
    const app = bearerApp()
    expectToolError(await mcpCall(app, 'delete_set', { setId: 999999 }), 'not found')
    expectToolError(await mcpCall(app, 'delete_workout', { workoutId: 999999 }), 'not found')
    expectToolError(await mcpCall(app, 'delete_set', { setId: 999999, confirm: true }), 'not found')
  })

  it('no write tool touches another lifter\'s rows', async () => {
    await seedUser(); await seedUser(OTHER_USER)
    const mine = await seedWorkout(TEST_USER.id)
    const mySet = await seedSet(mine, 1, 1, 10, 100)
    const intruder = bearerApp(OTHER_USER.id)

    expectToolError(
      await mcpCall(intruder, 'log_set', { workoutId: mine, exerciseId: 1, reps: 5, weight: 50 }),
      'forbidden',
    )
    expectToolError(await mcpCall(intruder, 'finish_workout', { workoutId: mine }), 'forbidden')
    expectToolError(await mcpCall(intruder, 'update_set', { setId: mySet, reps: 1 }), 'forbidden')
    expectToolError(await mcpCall(intruder, 'delete_set', { setId: mySet }), 'forbidden')
    expectToolError(await mcpCall(intruder, 'delete_set', { setId: mySet, confirm: true }), 'forbidden')
    expectToolError(await mcpCall(intruder, 'delete_workout', { workoutId: mine }), 'forbidden')
    expectToolError(
      await mcpCall(intruder, 'delete_workout', { workoutId: mine, confirm: true }), 'forbidden',
    )

    // Everything of mine survived, untouched.
    expect(await workoutExists(mine)).toBe(1)
    expect(await setsInWorkout(mine)).toBe(1)
    const row = await env.DB.prepare('SELECT reps, ended_at FROM sets s JOIN workouts w ON w.id = s.workout_id WHERE s.id = ?')
      .bind(mySet).first<{ reps: number; ended_at: string | null }>()
    expect(row).toMatchObject({ reps: 10, ended_at: null })

    // My open workout is no obstacle to theirs, and their exercise stays theirs.
    const theirWorkout = await startWorkout(intruder)
    expect(theirWorkout.id).not.toBe(mine)
    toolJson<Exercise>((await mcpCall(intruder, 'create_exercise', { name: 'Jefferson Curl' })).rpc)
    const minesList = toolJson<{ exercises: Exercise[] }>((await mcpCall(bearerApp(), 'list_exercises')).rpc)
    expect(minesList.exercises.some((e) => e.name === 'Jefferson Curl')).toBe(false)
  })
})
