import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

describe('schema', () => {
  it('seeds global exercises', async () => {
    const row = await env.DB
      .prepare('SELECT COUNT(*) AS n FROM exercises WHERE created_by IS NULL')
      .first<{ n: number }>()
    expect(row!.n).toBeGreaterThanOrEqual(50)
  })

  it('rejects zero reps', async () => {
    await env.DB.prepare(`INSERT INTO users (id,email) VALUES ('u1','u1@x.com')`).run()
    await env.DB.prepare(`INSERT INTO workouts (id,user_id) VALUES (1,'u1')`).run()
    await expect(
      env.DB.prepare(`INSERT INTO sets (workout_id,exercise_id,set_number,reps,weight) VALUES (1,1,1,0,100)`).run(),
    ).rejects.toThrow(/CHECK/)
  })

  it('cascades set deletion when a workout is deleted', async () => {
    await env.DB.prepare(`INSERT INTO users (id,email) VALUES ('u2','u2@x.com')`).run()
    await env.DB.prepare(`INSERT INTO workouts (id,user_id) VALUES (2,'u2')`).run()
    await env.DB.prepare(`INSERT INTO sets (workout_id,exercise_id,set_number,reps,weight) VALUES (2,1,1,5,100)`).run()
    await env.DB.prepare(`DELETE FROM workouts WHERE id = 2`).run()
    const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM sets WHERE workout_id = 2`).first<{ n: number }>()
    expect(n!.n).toBe(0)
  })

  it('auto-stamps ISO-8601 UTC timestamps', async () => {
    await env.DB.prepare(`INSERT INTO users (id,email) VALUES ('u3','u3@x.com')`).run()
    const r = await env.DB.prepare(`INSERT INTO workouts (user_id) VALUES ('u3')`).run()
    const w = await env.DB.prepare(`SELECT started_at FROM workouts WHERE id = ?`)
      .bind(r.meta.last_row_id).first<{ started_at: string }>()
    expect(w!.started_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  })
})
