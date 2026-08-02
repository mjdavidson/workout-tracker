import { env } from 'cloudflare:workers'
import { createApp } from '../src/worker/app'
import type { BearerVerifier } from '../src/worker/auth/bearer'
import type { SessionUser } from '../src/worker/auth/types'

export const TEST_USER: SessionUser = { id: 'user_test_1', email: 'test@example.com', name: 'Test User' }
export const OTHER_USER: SessionUser = { id: 'user_test_2', email: 'other@example.com', name: 'Other' }

/** Stand-in for the real AuthKit JWT verifier (Task 2): only 'Bearer test-token' passes. */
export const fakeBearer = (userId = TEST_USER.id): BearerVerifier =>
  async (h) => (h === 'Bearer test-token' ? { userId } : null)

export const authedApp = (user: SessionUser = TEST_USER) =>
  createApp(async () => ({ user }), fakeBearer(user.id))
export const anonApp = () => createApp(async () => null, fakeBearer())

export async function seedUser(user: SessionUser = TEST_USER): Promise<void> {
  await env.DB.prepare('INSERT OR IGNORE INTO users (id, email, name) VALUES (?, ?, ?)')
    .bind(user.id, user.email, user.name).run()
}

/** D1 storage persists across tests in a file; never touches exercises or users. */
export async function resetWorkoutData(): Promise<void> {
  await env.DB.prepare('DELETE FROM sets').run()
  await env.DB.prepare('DELETE FROM workouts').run()
}

export async function seedWorkout(
  userId: string,
  opts: { endedAt?: string; startedAt?: string } = {},
): Promise<number> {
  const r = await env.DB
    .prepare(`INSERT INTO workouts (user_id, started_at, ended_at)
              VALUES (?, COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now')), ?)`)
    .bind(userId, opts.startedAt ?? null, opts.endedAt ?? null).run()
  return r.meta.last_row_id
}

export async function seedSet(
  workoutId: number, exerciseId: number, setNumber: number, reps: number, weight: number,
): Promise<number> {
  const r = await env.DB
    .prepare('INSERT INTO sets (workout_id, exercise_id, set_number, reps, weight) VALUES (?, ?, ?, ?, ?)')
    .bind(workoutId, exerciseId, setNumber, reps, weight).run()
  return r.meta.last_row_id
}
