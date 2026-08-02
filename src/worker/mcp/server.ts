import { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import {
  exerciseHistory, lifetimeStats, listExercisesWithLastSet, listWorkoutPage,
  loadMe, loadWorkoutDetail, loadWorkoutOwner,
} from '../lib/queries'

/** Tool payloads are the HTTP API's JSON verbatim — one shape for both surfaces. */
const json = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data) }] })

/**
 * In-band failure. The MCP spec wants tool-level problems reported inside a
 * successful response so the model can read and react to them; reserving HTTP
 * status codes for transport/auth failures.
 */
const toolError = (message: string) => ({
  content: [{ type: 'text' as const, text: message }],
  isError: true,
})

/**
 * A fresh server per request (createMcpHandler calls this as a factory), closed
 * over the bearer-verified user id — tools can never read another user's rows.
 */
export function buildMcpServer(env: Env, userId: string): McpServer {
  const server = new McpServer({ name: 'workout-tracker', version: '1.0.0' })
  const db = env.DB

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
    const owner = await loadWorkoutOwner(db, workoutId)
    if (!owner) return toolError('not found')
    if (owner.user_id !== userId) return toolError('forbidden')
    const detail = await loadWorkoutDetail(db, userId, workoutId)
    return detail ? json(detail) : toolError('not found')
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

  return server
}
