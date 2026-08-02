import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import type { AppEnv } from '../app'
import { loadOwnedSet, toSetRow } from '../lib/queries'

const sets = new Hono<AppEnv>()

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
