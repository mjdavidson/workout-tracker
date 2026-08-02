import { McpServer } from '@modelcontextprotocol/server'
import type { CallToolResult } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { Exercise } from '../../shared/api-types'
import type { OwnedSetRow, WorkoutOwnerRow } from '../lib/queries'
import {
  exerciseHistory, insertSet, lifetimeStats, listExercisesWithLastSet, listWorkoutPage,
  loadActiveWorkout, loadMe, loadOwnedSet, loadSummary, loadWorkoutDetail, loadWorkoutOwner,
  toSetRow,
} from '../lib/queries'

// Annotated rather than inferred: handlers that hand a result straight back from
// a helper only typecheck against the SDK's callback signature if that helper is
// already declared as a CallToolResult.
const text = (message: string): CallToolResult => ({ content: [{ type: 'text', text: message }] })

/** Tool payloads are the HTTP API's JSON verbatim — one shape for both surfaces. */
const json = (data: unknown): CallToolResult => text(JSON.stringify(data))

/**
 * In-band failure. The MCP spec wants tool-level problems reported inside a
 * successful response so the model can read and react to them; reserving HTTP
 * status codes for transport/auth failures.
 */
const toolError = (message: string): CallToolResult => ({ ...text(message), isError: true })

/**
 * Destructive tools are two-step: the first call only describes the damage.
 * Nothing is written until the model comes back with `confirm: true`, so a
 * mis-parsed request can never cost a workout.
 */
const previewDelete = (target: unknown): CallToolResult =>
  text(`PREVIEW — would delete: ${JSON.stringify(target)}. Re-call with confirm: true to proceed.`)

const confirmArg = z.boolean().optional()
  .describe('Must be true to actually delete. Omit it to get a preview of what would go.')

/**
 * An ownership check's outcome: the error the tool must hand back, or the row it
 * may act on. Written out rather than inferred so `'error' in owned` narrows —
 * an inferred union gains an `error?: undefined` member and stops discriminating.
 */
type Owned<Row> = { error: CallToolResult } | { row: Row }

/**
 * A fresh server per request (createMcpHandler calls this as a factory), closed
 * over the bearer-verified user id — tools can never read another user's rows.
 */
export function buildMcpServer(env: Env, userId: string): McpServer {
  const server = new McpServer({ name: 'workout-tracker', version: '1.0.0' })
  const db = env.DB

  /** The HTTP routes' `requireOwned`, spelled in tool errors: missing → 404, theirs → 403. */
  const requireOwnedWorkout = async (workoutId: number): Promise<Owned<WorkoutOwnerRow>> => {
    const row = await loadWorkoutOwner(db, workoutId)
    if (!row) return { error: toolError('not found') }
    if (row.user_id !== userId) return { error: toolError('forbidden') }
    return { row }
  }

  const requireOwnedSet = async (setId: number): Promise<Owned<OwnedSetRow>> => {
    const row = await loadOwnedSet(db, setId)
    if (!row) return { error: toolError('not found') }
    if (row.owner !== userId) return { error: toolError('forbidden') }
    return { row }
  }

  const alreadyInProgress = async (activeId: number | undefined) => toolError(
    'a workout is already in progress: '
    + JSON.stringify(activeId === undefined ? null : await loadSummary(db, userId, activeId)),
  )

  server.registerTool('get_profile', {
    title: 'Get profile',
    description: 'The signed-in lifter\'s profile: id, email, name, and preferred weight unit.',
    inputSchema: z.object({}),
  }, async () => {
    const profile = await loadMe(db, userId)
    return profile ? json(profile) : toolError('not found')
  })

  server.registerTool('list_exercises', {
    title: 'List exercises',
    description:
      'Every exercise this lifter can log against (built-in plus their own custom ones), '
      + 'each with the reps and weight of their most recent set.',
    inputSchema: z.object({}),
  }, async () => json({ exercises: await listExercisesWithLastSet(db, userId) }))

  server.registerTool('list_workouts', {
    title: 'List workouts',
    description:
      'Workout summaries newest first, 20 per page. Each carries exercise/set counts and total volume.',
    inputSchema: z.object({
      page: z.number().int().min(1).default(1).describe('1-based page number'),
    }),
  }, async ({ page }) => json(await listWorkoutPage(db, userId, page)))

  server.registerTool('get_workout', {
    title: 'Get workout',
    description: 'One workout in full: its summary plus every set, grouped by exercise.',
    inputSchema: z.object({ workoutId: z.number().int().positive() }),
  }, async ({ workoutId }) => {
    const owned = await requireOwnedWorkout(workoutId)
    if ('error' in owned) return owned.error
    const detail = await loadWorkoutDetail(db, userId, workoutId)
    return detail ? json(detail) : toolError('not found')
  })

  server.registerTool('get_active_workout', {
    title: 'Get active workout',
    description:
      'The workout currently in progress, if any — start here before logging sets. '
      + 'Says so plainly when nothing is open.',
    inputSchema: z.object({}),
  }, async () => {
    // Deliberate divergence from "payloads are the HTTP JSON verbatim": the route
    // wraps this in a one-item list response, which reads as noise to a model.
    // A bare summary — and plain text, not an error, when nothing is open — is
    // the ergonomic shape here. Don't "fix" it back into the list envelope.
    const active = await loadActiveWorkout(db, userId)
    return active ? json(active) : text('no active workout')
  })

  server.registerTool('get_lifetime_stats', {
    title: 'Get lifetime stats',
    description:
      'Lifetime tonnage per exercise, ranked by total volume: sets, volume, and last performed date.',
    inputSchema: z.object({}),
  }, async () => json({ stats: await lifetimeStats(db, userId) }))

  server.registerTool('get_exercise_history', {
    title: 'Get exercise history',
    description:
      'The last 10 workouts containing a given exercise, newest first, with each set logged.',
    inputSchema: z.object({ exerciseId: z.number().int().positive() }),
  }, async ({ exerciseId }) => {
    const history = await exerciseHistory(db, userId, exerciseId)
    return history ? json(history) : toolError('not found')
  })

  server.registerTool('start_workout', {
    title: 'Start workout',
    description:
      'Open a new workout to log sets against. A lifter may only have one open at a time, '
      + 'so this fails while an earlier workout is still unfinished.',
    inputSchema: z.object({}),
  }, async () => {
    const active = await db.prepare(
      'SELECT id FROM workouts WHERE user_id = ? AND ended_at IS NULL',
    ).bind(userId).first<{ id: number }>()
    if (active) return await alreadyInProgress(active.id)
    try {
      const r = await db.prepare('INSERT INTO workouts (user_id) VALUES (?)').bind(userId).run()
      return json({ workout: await loadSummary(db, userId, r.meta.last_row_id) })
    } catch (err) {
      // Lost a race with a concurrent start: idx_workouts_one_active is the source
      // of truth, the SELECT above is only a fast path.
      if (!String(err).includes('UNIQUE')) throw err
      const raced = await db.prepare(
        'SELECT id FROM workouts WHERE user_id = ? AND ended_at IS NULL',
      ).bind(userId).first<{ id: number }>()
      return await alreadyInProgress(raced?.id)
    }
  })

  server.registerTool('log_set', {
    title: 'Log set',
    description:
      'Record one set — reps and weight — against an exercise in an open workout. '
      + 'Set numbers are assigned per exercise automatically.',
    inputSchema: z.object({
      workoutId: z.number().int().positive(),
      exerciseId: z.number().int().positive(),
      reps: z.number().int().min(1).max(1000),
      weight: z.number().min(0).max(10000).describe('In the lifter\'s unit; 0 for bodyweight'),
    }),
  }, async ({ workoutId, exerciseId, reps, weight }) => {
    const owned = await requireOwnedWorkout(workoutId)
    if ('error' in owned) return owned.error
    if (owned.row.ended_at !== null) return toolError('workout is finished')

    const set = await insertSet(db, userId, workoutId, exerciseId, reps, weight)
    return set ? json(set) : toolError('unknown exercise')
  })

  server.registerTool('finish_workout', {
    title: 'Finish workout',
    description: 'Close an open workout, stamping its end time. Already-finished workouts fail.',
    inputSchema: z.object({ workoutId: z.number().int().positive() }),
  }, async ({ workoutId }) => {
    const owned = await requireOwnedWorkout(workoutId)
    if ('error' in owned) return owned.error
    if (owned.row.ended_at !== null) return toolError('workout already finished')

    await db.prepare(
      `UPDATE workouts SET ended_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
    ).bind(workoutId).run()
    return json({ workout: await loadSummary(db, userId, workoutId) })
  })

  server.registerTool('update_set', {
    title: 'Update set',
    description:
      'Correct a logged set\'s reps and/or weight. Fields left out keep their current value.',
    inputSchema: z.object({
      setId: z.number().int().positive(),
      reps: z.number().int().min(1).max(1000).optional(),
      weight: z.number().min(0).max(10000).optional(),
    }),
  }, async ({ setId, reps, weight }) => {
    if (reps === undefined && weight === undefined) {
      return toolError('invalid body: give reps, weight, or both')
    }
    const owned = await requireOwnedSet(setId)
    if ('error' in owned) return owned.error

    await db.prepare('UPDATE sets SET reps = COALESCE(?, reps), weight = COALESCE(?, weight) WHERE id = ?')
      .bind(reps ?? null, weight ?? null, setId).run()
    return json(toSetRow((await loadOwnedSet(db, setId))!))
  })

  server.registerTool('create_exercise', {
    title: 'Create exercise',
    description:
      'Add a custom exercise, visible only to this lifter. Check list_exercises first — '
      + 'the built-in list is large, and duplicate names are rejected.',
    inputSchema: z.object({
      name: z.string().trim().min(1).max(80),
      muscleGroup: z.string().trim().min(1).max(40).optional(),
    }),
  }, async ({ name, muscleGroup }) => {
    try {
      const r = await db.prepare(
        'INSERT INTO exercises (name, muscle_group, created_by) VALUES (?, ?, ?)',
      ).bind(name, muscleGroup ?? null, userId).run()
      const created: Exercise = {
        id: r.meta.last_row_id, name, muscleGroup: muscleGroup ?? null, custom: true, lastSet: null,
      }
      return json(created)
    } catch (err) {
      if (String(err).includes('UNIQUE')) return toolError('exercise already exists')
      throw err
    }
  })

  server.registerTool('delete_set', {
    title: 'Delete set',
    description:
      'Delete one logged set. Destructive: called without confirm it only previews the set '
      + 'that would go; pass confirm: true to actually delete it.',
    inputSchema: z.object({ setId: z.number().int().positive(), confirm: confirmArg }),
  }, async ({ setId, confirm }) => {
    const owned = await requireOwnedSet(setId)
    if ('error' in owned) return owned.error
    const set = toSetRow(owned.row)
    if (confirm !== true) return previewDelete(set)

    await db.prepare('DELETE FROM sets WHERE id = ?').bind(setId).run()
    return json({ deleted: set })
  })

  server.registerTool('delete_workout', {
    title: 'Delete workout',
    description:
      'Delete a workout and every set in it. Destructive: called without confirm it only '
      + 'previews the workout that would go, set count and volume included; pass confirm: true '
      + 'to actually delete it.',
    inputSchema: z.object({ workoutId: z.number().int().positive(), confirm: confirmArg }),
  }, async ({ workoutId, confirm }) => {
    const owned = await requireOwnedWorkout(workoutId)
    if ('error' in owned) return owned.error
    const summary = await loadSummary(db, userId, workoutId)
    if (!summary) return toolError('not found')
    if (confirm !== true) return previewDelete(summary)

    await db.prepare('DELETE FROM workouts WHERE id = ?').bind(workoutId).run()
    return json({ deleted: summary })
  })

  return server
}
