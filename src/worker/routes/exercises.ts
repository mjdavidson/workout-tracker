import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import type { AppEnv } from '../app'
import type { Exercise } from '../../shared/api-types'

const exercises = new Hono<AppEnv>()

exercises.get('/exercises', async (c) => {
  const userId = c.get('user').id
  const { results } = await c.env.DB.prepare(
    `SELECT e.id, e.name, e.muscle_group, e.created_by, ls.reps AS last_reps, ls.weight AS last_weight
     FROM exercises e
     LEFT JOIN (
       SELECT s.exercise_id, s.reps, s.weight,
              ROW_NUMBER() OVER (PARTITION BY s.exercise_id ORDER BY s.created_at DESC, s.id DESC) AS rn
       FROM sets s JOIN workouts w ON w.id = s.workout_id
       WHERE w.user_id = ?1
     ) ls ON ls.exercise_id = e.id AND ls.rn = 1
     WHERE e.created_by IS NULL OR e.created_by = ?1
     ORDER BY e.name COLLATE NOCASE`,
  ).bind(userId).all<{
    id: number; name: string; muscle_group: string | null; created_by: string | null;
    last_reps: number | null; last_weight: number | null
  }>()

  const out: Exercise[] = results.map((r) => ({
    id: r.id, name: r.name, muscleGroup: r.muscle_group, custom: r.created_by !== null,
    lastSet: r.last_reps === null ? null : { reps: r.last_reps, weight: r.last_weight! },
  }))
  return c.json({ exercises: out })
})

const createSchema = z.object({
  name: z.string().trim().min(1).max(80),
  muscleGroup: z.string().trim().min(1).max(40).optional(),
})

exercises.post('/exercises', zValidator('json', createSchema, (result, c) => {
  if (!result.success) return c.json({ error: 'invalid body' }, 400)
}), async (c) => {
  const { name, muscleGroup } = c.req.valid('json')
  const userId = c.get('user').id
  try {
    const r = await c.env.DB.prepare(
      'INSERT INTO exercises (name, muscle_group, created_by) VALUES (?, ?, ?)',
    ).bind(name, muscleGroup ?? null, userId).run()
    const created: Exercise = {
      id: r.meta.last_row_id, name, muscleGroup: muscleGroup ?? null, custom: true, lastSet: null,
    }
    return c.json(created, 201)
  } catch (err) {
    if (String(err).includes('UNIQUE')) return c.json({ error: 'exercise already exists' }, 400)
    throw err
  }
})

export default exercises
