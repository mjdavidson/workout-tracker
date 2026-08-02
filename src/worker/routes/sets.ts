import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import type { AppEnv } from '../app'
import type { SetRow } from '../../shared/api-types'

const sets = new Hono<AppEnv>()

interface OwnedSetRow {
  id: number; workout_id: number; exercise_id: number; exercise_name: string;
  set_number: number; reps: number; weight: number; created_at: string; owner: string
}

async function loadOwnedSet(db: D1Database, setId: number): Promise<OwnedSetRow | null> {
  return await db.prepare(
    `SELECT s.id, s.workout_id, s.exercise_id, e.name AS exercise_name,
            s.set_number, s.reps, s.weight, s.created_at, w.user_id AS owner
     FROM sets s JOIN workouts w ON w.id = s.workout_id JOIN exercises e ON e.id = s.exercise_id
     WHERE s.id = ?`,
  ).bind(setId).first<OwnedSetRow>()
}

const toSetRow = (r: OwnedSetRow): SetRow => ({
  id: r.id, exerciseId: r.exercise_id, exerciseName: r.exercise_name,
  setNumber: r.set_number, reps: r.reps, weight: r.weight, createdAt: r.created_at,
})

const patchSchema = z.object({
  reps: z.number().int().min(1).max(1000).optional(),
  weight: z.number().min(0).max(10000).optional(),
}).refine((v) => v.reps !== undefined || v.weight !== undefined, { message: 'empty patch' })

sets.patch('/sets/:id', zValidator('json', patchSchema, (result, c) => {
  if (!result.success) return c.json({ error: 'invalid body' }, 400)
}), async (c) => {
  const id = Number(c.req.param('id'))
  const row = await loadOwnedSet(c.env.DB, id)
  if (!row) return c.json({ error: 'not found' }, 404)
  if (row.owner !== c.get('user').id) return c.json({ error: 'forbidden' }, 403)
  const { reps, weight } = c.req.valid('json')
  await c.env.DB.prepare('UPDATE sets SET reps = COALESCE(?, reps), weight = COALESCE(?, weight) WHERE id = ?')
    .bind(reps ?? null, weight ?? null, id).run()
  return c.json(toSetRow((await loadOwnedSet(c.env.DB, id))!))
})

sets.delete('/sets/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const row = await loadOwnedSet(c.env.DB, id)
  if (!row) return c.json({ error: 'not found' }, 404)
  if (row.owner !== c.get('user').id) return c.json({ error: 'forbidden' }, 403)
  await c.env.DB.prepare('DELETE FROM sets WHERE id = ?').bind(id).run()
  return c.body(null, 204)
})

export default sets
