import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import type { AppEnv } from '../app'
import { loadMe } from '../lib/queries'

const me = new Hono<AppEnv>()

me.get('/me', async (c) => {
  const profile = await loadMe(c.env.DB, c.get('user').id)
  // Session valid but no row: user was never upserted (or was removed) — force re-login.
  if (!profile) return c.json({ error: 'unauthorized' }, 401)
  return c.json(profile)
})

const patchSchema = z.object({ unit: z.enum(['lb', 'kg']) })

me.patch('/me', zValidator('json', patchSchema, (result, c) => {
  if (!result.success) return c.json({ error: 'invalid body' }, 400)
}), async (c) => {
  const { unit } = c.req.valid('json')
  await c.env.DB.prepare('UPDATE users SET unit = ? WHERE id = ?')
    .bind(unit, c.get('user').id).run()
  const profile = await loadMe(c.env.DB, c.get('user').id)
  if (!profile) return c.json({ error: 'unauthorized' }, 401)
  return c.json(profile)
})

export default me
