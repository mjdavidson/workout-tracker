import { Hono } from 'hono'
import type { Context } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import type { AppEnv } from '../app'
import {
  insertSet, listWorkoutPage, loadActiveWorkout, loadSummary, loadWorkoutDetail, loadWorkoutOwner,
} from '../lib/queries'

const workouts = new Hono<AppEnv>()

/** 404 if missing, 403 if owned by someone else, else the row. */
async function requireOwned(c: Context<AppEnv>, id: number) {
  const row = await loadWorkoutOwner(c.env.DB, id)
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
    const active = await loadActiveWorkout(c.env.DB, userId)
    return c.json({ workouts: active ? [active] : [], page: 1, hasMore: false })
  }
  const page = Math.max(1, Number.parseInt(c.req.query('page') ?? '1', 10) || 1)
  return c.json(await listWorkoutPage(c.env.DB, userId, page))
})

workouts.get('/workouts/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const owned = await requireOwned(c, id)
  if ('error' in owned) return owned.error

  // Not `!`: the workout can vanish between the ownership probe and the read.
  const detail = await loadWorkoutDetail(c.env.DB, c.get('user').id, id)
  if (!detail) return c.json({ error: 'not found' }, 404)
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
  const set = await insertSet(c.env.DB, c.get('user').id, id, exerciseId, reps, weight)
  if (!set) return c.json({ error: 'unknown exercise' }, 400)
  return c.json(set, 201)
})

export default workouts
