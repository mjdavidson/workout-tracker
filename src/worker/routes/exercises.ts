import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import type { AppEnv } from '../app'
import type { Exercise } from '../../shared/api-types'
import { listExercisesWithLastSet } from '../lib/queries'

const exercises = new Hono<AppEnv>()

exercises.get('/exercises', async (c) =>
  c.json({ exercises: await listExercisesWithLastSet(c.env.DB, c.get('user').id) }))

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
