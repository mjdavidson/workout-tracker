import { Hono } from 'hono'
import type { Context } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import type { AppEnv } from '../app'
import type { SetRow, WorkoutDetail, WorkoutExerciseGroup, WorkoutSummary } from '../../shared/api-types'

const workouts = new Hono<AppEnv>()

interface SummaryRow {
  id: number; started_at: string; ended_at: string | null; note: string | null;
  exercise_count: number; set_count: number; total_volume: number
}

const toSummary = (r: SummaryRow): WorkoutSummary => ({
  id: r.id, startedAt: r.started_at, endedAt: r.ended_at, note: r.note,
  exerciseCount: r.exercise_count, setCount: r.set_count, totalVolume: r.total_volume,
})

const SUMMARY_SQL = `
  SELECT w.id, w.started_at, w.ended_at, w.note,
         COUNT(DISTINCT s.exercise_id) AS exercise_count,
         COUNT(s.id)                   AS set_count,
         COALESCE(SUM(s.reps * s.weight), 0) AS total_volume
  FROM workouts w LEFT JOIN sets s ON s.workout_id = w.id`

async function loadSummary(db: D1Database, userId: string, id: number): Promise<WorkoutSummary | null> {
  const row = await db.prepare(`${SUMMARY_SQL} WHERE w.user_id = ? AND w.id = ? GROUP BY w.id`)
    .bind(userId, id).first<SummaryRow>()
  return row ? toSummary(row) : null
}

/** 404 if missing, 403 if owned by someone else, else the row. */
async function requireOwned(c: Context<AppEnv>, id: number) {
  const row = await c.env.DB.prepare('SELECT id, user_id, ended_at FROM workouts WHERE id = ?')
    .bind(id).first<{ id: number; user_id: string; ended_at: string | null }>()
  if (!row) return { error: c.json({ error: 'not found' }, 404) } as const
  if (row.user_id !== c.get('user').id) return { error: c.json({ error: 'forbidden' }, 403) } as const
  return { row } as const
}

workouts.post('/workouts', async (c) => {
  const userId = c.get('user').id
  const active = await c.env.DB.prepare(
    'SELECT id FROM workouts WHERE user_id = ? AND ended_at IS NULL',
  ).bind(userId).first<{ id: number }>()
  if (active) {
    const workout = await loadSummary(c.env.DB, userId, active.id)
    return c.json({ error: 'a workout is already in progress', workout }, 409)
  }
  try {
    const r = await c.env.DB.prepare('INSERT INTO workouts (user_id) VALUES (?)').bind(userId).run()
    const workout = await loadSummary(c.env.DB, userId, r.meta.last_row_id)
    return c.json({ workout }, 201)
  } catch (err) {
    // Lost a race with a concurrent start: idx_workouts_one_active is the source
    // of truth, the SELECT above is only a fast path.
    if (!String(err).includes('UNIQUE')) throw err
    const raced = await c.env.DB.prepare(
      'SELECT id FROM workouts WHERE user_id = ? AND ended_at IS NULL',
    ).bind(userId).first<{ id: number }>()
    const workout = raced ? await loadSummary(c.env.DB, userId, raced.id) : null
    return c.json({ error: 'a workout is already in progress', workout }, 409)
  }
})

workouts.get('/workouts', async (c) => {
  const userId = c.get('user').id
  if (c.req.query('active') === 'true') {
    const { results } = await c.env.DB.prepare(
      `${SUMMARY_SQL} WHERE w.user_id = ? AND w.ended_at IS NULL GROUP BY w.id
       ORDER BY w.started_at DESC, w.id DESC LIMIT 1`,
    ).bind(userId).all<SummaryRow>()
    return c.json({ workouts: results.map(toSummary), page: 1, hasMore: false })
  }
  const page = Math.max(1, Number.parseInt(c.req.query('page') ?? '1', 10) || 1)
  const PAGE_SIZE = 20
  const { results } = await c.env.DB.prepare(
    `${SUMMARY_SQL} WHERE w.user_id = ? GROUP BY w.id
     ORDER BY w.started_at DESC, w.id DESC LIMIT ? OFFSET ?`,
  ).bind(userId, PAGE_SIZE + 1, (page - 1) * PAGE_SIZE).all<SummaryRow>()
  return c.json({
    workouts: results.slice(0, PAGE_SIZE).map(toSummary),
    page,
    hasMore: results.length > PAGE_SIZE,
  })
})

workouts.get('/workouts/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const owned = await requireOwned(c, id)
  if ('error' in owned) return owned.error

  const summary = (await loadSummary(c.env.DB, c.get('user').id, id))!
  const { results } = await c.env.DB.prepare(
    `SELECT s.id, s.exercise_id, e.name AS exercise_name, s.set_number, s.reps, s.weight, s.created_at
     FROM sets s JOIN exercises e ON e.id = s.exercise_id
     WHERE s.workout_id = ? ORDER BY s.created_at ASC, s.id ASC`,
  ).bind(id).all<{
    id: number; exercise_id: number; exercise_name: string;
    set_number: number; reps: number; weight: number; created_at: string
  }>()

  const groups = new Map<number, WorkoutExerciseGroup>()
  for (const r of results) {
    const set: SetRow = {
      id: r.id, exerciseId: r.exercise_id, exerciseName: r.exercise_name,
      setNumber: r.set_number, reps: r.reps, weight: r.weight, createdAt: r.created_at,
    }
    const g = groups.get(r.exercise_id) ??
      { exerciseId: r.exercise_id, exerciseName: r.exercise_name, volume: 0, sets: [] }
    g.volume += r.reps * r.weight
    g.sets.push(set)
    groups.set(r.exercise_id, g)
  }
  const detail: WorkoutDetail = { ...summary, exercises: [...groups.values()] }
  return c.json(detail)
})

const patchSchema = z.object({
  finish: z.literal(true).optional(),
  note: z.string().trim().max(500).optional(),
}).refine((v) => v.finish !== undefined || v.note !== undefined, { message: 'empty patch' })

workouts.patch('/workouts/:id', zValidator('json', patchSchema, (result, c) => {
  if (!result.success) return c.json({ error: 'invalid body' }, 400)
}), async (c) => {
  const id = Number(c.req.param('id'))
  const owned = await requireOwned(c, id)
  if ('error' in owned) return owned.error
  const { finish, note } = c.req.valid('json')

  if (finish) {
    if (owned.row.ended_at !== null) return c.json({ error: 'workout already finished' }, 409)
    await c.env.DB.prepare(
      `UPDATE workouts SET ended_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
    ).bind(id).run()
  }
  if (note !== undefined) {
    await c.env.DB.prepare('UPDATE workouts SET note = ? WHERE id = ?').bind(note, id).run()
  }
  const workout = await loadSummary(c.env.DB, c.get('user').id, id)
  return c.json({ workout })
})

workouts.delete('/workouts/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const owned = await requireOwned(c, id)
  if ('error' in owned) return owned.error
  await c.env.DB.prepare('DELETE FROM workouts WHERE id = ?').bind(id).run()
  return c.body(null, 204)
})

const setSchema = z.object({
  exerciseId: z.number().int().positive(),
  reps: z.number().int().min(1).max(1000),
  weight: z.number().min(0).max(10000),
})

workouts.post('/workouts/:id/sets', zValidator('json', setSchema, (result, c) => {
  if (!result.success) return c.json({ error: 'invalid body' }, 400)
}), async (c) => {
  const id = Number(c.req.param('id'))
  const owned = await requireOwned(c, id)
  if ('error' in owned) return owned.error
  if (owned.row.ended_at !== null) return c.json({ error: 'workout is finished' }, 409)

  const { exerciseId, reps, weight } = c.req.valid('json')
  const userId = c.get('user').id
  const exercise = await c.env.DB.prepare(
    'SELECT id, name FROM exercises WHERE id = ? AND (created_by IS NULL OR created_by = ?)',
  ).bind(exerciseId, userId).first<{ id: number; name: string }>()
  if (!exercise) return c.json({ error: 'unknown exercise' }, 400)

  const r = await c.env.DB.prepare(
    `INSERT INTO sets (workout_id, exercise_id, set_number, reps, weight)
     VALUES (?1, ?2, (SELECT COALESCE(MAX(set_number), 0) + 1 FROM sets WHERE workout_id = ?1 AND exercise_id = ?2), ?3, ?4)`,
  ).bind(id, exerciseId, reps, weight).run()

  const row = await c.env.DB.prepare(
    'SELECT id, exercise_id, set_number, reps, weight, created_at FROM sets WHERE id = ?',
  ).bind(r.meta.last_row_id).first<{
    id: number; exercise_id: number; set_number: number; reps: number; weight: number; created_at: string
  }>()
  const set: SetRow = {
    id: row!.id, exerciseId: row!.exercise_id, exerciseName: exercise.name,
    setNumber: row!.set_number, reps: row!.reps, weight: row!.weight, createdAt: row!.created_at,
  }
  return c.json(set, 201)
})

export default workouts
