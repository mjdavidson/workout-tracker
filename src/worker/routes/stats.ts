import { Hono } from 'hono'
import type { AppEnv } from '../app'
import type { ExerciseHistoryEntry, ExerciseHistoryResponse, ExerciseStat } from '../../shared/api-types'

const stats = new Hono<AppEnv>()

stats.get('/stats/exercises', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT e.id, e.name, e.muscle_group,
            SUM(s.reps * s.weight) AS total_volume,
            COUNT(s.id)            AS total_sets,
            MAX(w.started_at)      AS last_performed_at
     FROM sets s
     JOIN workouts w ON w.id = s.workout_id
     JOIN exercises e ON e.id = s.exercise_id
     WHERE w.user_id = ?
     GROUP BY e.id
     ORDER BY total_volume DESC, e.name COLLATE NOCASE`,
  ).bind(c.get('user').id).all<{
    id: number; name: string; muscle_group: string | null;
    total_volume: number; total_sets: number; last_performed_at: string | null
  }>()
  const out: ExerciseStat[] = results.map((r) => ({
    exerciseId: r.id, exerciseName: r.name, muscleGroup: r.muscle_group,
    totalVolume: r.total_volume, totalSets: r.total_sets, lastPerformedAt: r.last_performed_at,
  }))
  return c.json({ stats: out })
})

stats.get('/stats/exercises/:id', async (c) => {
  const exerciseId = Number(c.req.param('id'))
  const userId = c.get('user').id
  const exercise = await c.env.DB.prepare(
    'SELECT id, name FROM exercises WHERE id = ? AND (created_by IS NULL OR created_by = ?)',
  ).bind(exerciseId, userId).first<{ id: number; name: string }>()
  if (!exercise) return c.json({ error: 'not found' }, 404)

  const { results } = await c.env.DB.prepare(
    `SELECT s.workout_id, w.started_at, s.set_number, s.reps, s.weight
     FROM sets s JOIN workouts w ON w.id = s.workout_id
     WHERE w.user_id = ?1 AND s.exercise_id = ?2
       AND s.workout_id IN (
         SELECT s2.workout_id FROM sets s2 JOIN workouts w2 ON w2.id = s2.workout_id
         WHERE w2.user_id = ?1 AND s2.exercise_id = ?2
         GROUP BY s2.workout_id ORDER BY w2.started_at DESC LIMIT 10
       )
     ORDER BY w.started_at DESC, s.set_number ASC`,
  ).bind(userId, exerciseId).all<{
    workout_id: number; started_at: string; set_number: number; reps: number; weight: number
  }>()

  const byWorkout = new Map<number, ExerciseHistoryEntry>()
  for (const r of results) {
    const entry = byWorkout.get(r.workout_id) ??
      { workoutId: r.workout_id, startedAt: r.started_at, volume: 0, sets: [] }
    entry.volume += r.reps * r.weight
    entry.sets.push({ setNumber: r.set_number, reps: r.reps, weight: r.weight })
    byWorkout.set(r.workout_id, entry)
  }
  const body: ExerciseHistoryResponse = {
    exerciseId: exercise.id, exerciseName: exercise.name, history: [...byWorkout.values()],
  }
  return c.json(body)
})

export default stats
