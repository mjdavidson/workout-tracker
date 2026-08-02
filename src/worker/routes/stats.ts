import { Hono } from 'hono'
import type { AppEnv } from '../app'
import { exerciseHistory, lifetimeStats } from '../lib/queries'

const stats = new Hono<AppEnv>()

stats.get('/stats/exercises', async (c) =>
  c.json({ stats: await lifetimeStats(c.env.DB, c.get('user').id) }))

stats.get('/stats/exercises/:id', async (c) => {
  const body = await exerciseHistory(c.env.DB, c.get('user').id, Number(c.req.param('id')))
  if (!body) return c.json({ error: 'not found' }, 404)
  return c.json(body)
})

export default stats
