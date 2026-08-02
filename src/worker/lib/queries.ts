/**
 * D1 access shared by the cookie-authed HTTP routes and the MCP tools.
 *
 * Every helper takes an explicit `userId` rather than a Hono context so the MCP
 * server (which authenticates with a bearer token, not a session) can reuse the
 * exact same SQL — the two surfaces must never drift apart on what a user can see.
 */
import type {
  Exercise, ExerciseHistoryEntry, ExerciseHistoryResponse, ExerciseStat, Me,
  SetRow, WorkoutDetail, WorkoutExerciseGroup, WorkoutListResponse, WorkoutSummary,
} from '../../shared/api-types'

export const WORKOUT_PAGE_SIZE = 20

export async function loadMe(db: D1Database, userId: string): Promise<Me | null> {
  const row = await db
    .prepare('SELECT id, email, name, unit FROM users WHERE id = ?')
    .bind(userId)
    .first<{ id: string; email: string; name: string | null; unit: 'lb' | 'kg' }>()
  return row ?? null
}

export async function listExercisesWithLastSet(db: D1Database, userId: string): Promise<Exercise[]> {
  const { results } = await db.prepare(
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

  return results.map((r) => ({
    id: r.id, name: r.name, muscleGroup: r.muscle_group, custom: r.created_by !== null,
    lastSet: r.last_reps === null ? null : { reps: r.last_reps, weight: r.last_weight! },
  }))
}

export interface SummaryRow {
  id: number; started_at: string; ended_at: string | null; note: string | null;
  exercise_count: number; set_count: number; total_volume: number
}

export const toSummary = (r: SummaryRow): WorkoutSummary => ({
  id: r.id, startedAt: r.started_at, endedAt: r.ended_at, note: r.note,
  exerciseCount: r.exercise_count, setCount: r.set_count, totalVolume: r.total_volume,
})

export const SUMMARY_SQL = `
  SELECT w.id, w.started_at, w.ended_at, w.note,
         COUNT(DISTINCT s.exercise_id) AS exercise_count,
         COUNT(s.id)                   AS set_count,
         COALESCE(SUM(s.reps * s.weight), 0) AS total_volume
  FROM workouts w LEFT JOIN sets s ON s.workout_id = w.id`

export async function loadSummary(
  db: D1Database, userId: string, id: number,
): Promise<WorkoutSummary | null> {
  const row = await db.prepare(`${SUMMARY_SQL} WHERE w.user_id = ? AND w.id = ? GROUP BY w.id`)
    .bind(userId, id).first<SummaryRow>()
  return row ? toSummary(row) : null
}

export async function listWorkoutPage(
  db: D1Database, userId: string, page: number,
): Promise<WorkoutListResponse> {
  const { results } = await db.prepare(
    `${SUMMARY_SQL} WHERE w.user_id = ? GROUP BY w.id
     ORDER BY w.started_at DESC, w.id DESC LIMIT ? OFFSET ?`,
  ).bind(userId, WORKOUT_PAGE_SIZE + 1, (page - 1) * WORKOUT_PAGE_SIZE).all<SummaryRow>()
  return {
    workouts: results.slice(0, WORKOUT_PAGE_SIZE).map(toSummary),
    page,
    hasMore: results.length > WORKOUT_PAGE_SIZE,
  }
}

/**
 * The one workout still open, or null. The unique partial index
 * `idx_workouts_one_active` caps this at one row per user; the ORDER BY is
 * belt-and-braces so the newest would win if that index ever went away.
 */
export async function loadActiveWorkout(
  db: D1Database, userId: string,
): Promise<WorkoutSummary | null> {
  const { results } = await db.prepare(
    `${SUMMARY_SQL} WHERE w.user_id = ? AND w.ended_at IS NULL GROUP BY w.id
       ORDER BY w.started_at DESC, w.id DESC LIMIT 1`,
  ).bind(userId).all<SummaryRow>()
  return results.length > 0 ? toSummary(results[0]) : null
}

export interface WorkoutOwnerRow { id: number; user_id: string; ended_at: string | null }

/** Ownership probe: callers turn a null into 404 and a foreign `user_id` into 403. */
export async function loadWorkoutOwner(
  db: D1Database, id: number,
): Promise<WorkoutOwnerRow | null> {
  return await db.prepare('SELECT id, user_id, ended_at FROM workouts WHERE id = ?')
    .bind(id).first<WorkoutOwnerRow>()
}

/** Assumes ownership was already checked; returns null only if the workout is gone. */
export async function loadWorkoutDetail(
  db: D1Database, userId: string, id: number,
): Promise<WorkoutDetail | null> {
  const summary = await loadSummary(db, userId, id)
  if (!summary) return null

  const { results } = await db.prepare(
    `SELECT s.id, s.exercise_id, e.name AS exercise_name, s.set_number, s.reps, s.weight, s.created_at
     FROM sets s JOIN exercises e ON e.id = s.exercise_id
     WHERE s.workout_id = ? ORDER BY s.created_at ASC, s.id ASC`,
  ).bind(id).all<{
    id: number; exercise_id: number; exercise_name: string;
    set_number: number; reps: number; weight: number; created_at: string
  }>()

  const groups = new Map<number, WorkoutExerciseGroup>()
  for (const r of results) {
    const set: SetRow = {
      id: r.id, exerciseId: r.exercise_id, exerciseName: r.exercise_name,
      setNumber: r.set_number, reps: r.reps, weight: r.weight, createdAt: r.created_at,
    }
    const g = groups.get(r.exercise_id) ??
      { exerciseId: r.exercise_id, exerciseName: r.exercise_name, volume: 0, sets: [] }
    g.volume += r.reps * r.weight
    g.sets.push(set)
    groups.set(r.exercise_id, g)
  }
  return { ...summary, exercises: [...groups.values()] }
}

export interface OwnedSetRow {
  id: number; workout_id: number; exercise_id: number; exercise_name: string;
  set_number: number; reps: number; weight: number; created_at: string; owner: string
}

/** Ownership probe for a set: null → 404, a foreign `owner` → 403. */
export async function loadOwnedSet(db: D1Database, setId: number): Promise<OwnedSetRow | null> {
  return await db.prepare(
    `SELECT s.id, s.workout_id, s.exercise_id, e.name AS exercise_name,
            s.set_number, s.reps, s.weight, s.created_at, w.user_id AS owner
     FROM sets s JOIN workouts w ON w.id = s.workout_id JOIN exercises e ON e.id = s.exercise_id
     WHERE s.id = ?`,
  ).bind(setId).first<OwnedSetRow>()
}

export const toSetRow = (r: OwnedSetRow): SetRow => ({
  id: r.id, exerciseId: r.exercise_id, exerciseName: r.exercise_name,
  setNumber: r.set_number, reps: r.reps, weight: r.weight, createdAt: r.created_at,
})

/**
 * Appends a set to a workout, numbering it per exercise. Callers must have
 * already checked that the workout is theirs and still open.
 *
 * Null means the exercise doesn't exist or belongs to someone else — the
 * caller's "unknown exercise" case.
 */
export async function insertSet(
  db: D1Database, userId: string, workoutId: number,
  exerciseId: number, reps: number, weight: number,
): Promise<SetRow | null> {
  const exercise = await db.prepare(
    'SELECT id, name FROM exercises WHERE id = ? AND (created_by IS NULL OR created_by = ?)',
  ).bind(exerciseId, userId).first<{ id: number; name: string }>()
  if (!exercise) return null

  const r = await db.prepare(
    `INSERT INTO sets (workout_id, exercise_id, set_number, reps, weight)
     VALUES (?1, ?2, (SELECT COALESCE(MAX(set_number), 0) + 1 FROM sets WHERE workout_id = ?1 AND exercise_id = ?2), ?3, ?4)`,
  ).bind(workoutId, exerciseId, reps, weight).run()

  const row = await db.prepare(
    'SELECT id, exercise_id, set_number, reps, weight, created_at FROM sets WHERE id = ?',
  ).bind(r.meta.last_row_id).first<{
    id: number; exercise_id: number; set_number: number; reps: number; weight: number; created_at: string
  }>()
  return {
    id: row!.id, exerciseId: row!.exercise_id, exerciseName: exercise.name,
    setNumber: row!.set_number, reps: row!.reps, weight: row!.weight, createdAt: row!.created_at,
  }
}

export async function lifetimeStats(db: D1Database, userId: string): Promise<ExerciseStat[]> {
  const { results } = await db.prepare(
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
  ).bind(userId).all<{
    id: number; name: string; muscle_group: string | null;
    total_volume: number; total_sets: number; last_performed_at: string | null
  }>()
  return results.map((r) => ({
    exerciseId: r.id, exerciseName: r.name, muscleGroup: r.muscle_group,
    totalVolume: r.total_volume, totalSets: r.total_sets, lastPerformedAt: r.last_performed_at,
  }))
}

/** Null when the exercise doesn't exist or belongs to another user. */
export async function exerciseHistory(
  db: D1Database, userId: string, exerciseId: number,
): Promise<ExerciseHistoryResponse | null> {
  const exercise = await db.prepare(
    'SELECT id, name FROM exercises WHERE id = ? AND (created_by IS NULL OR created_by = ?)',
  ).bind(exerciseId, userId).first<{ id: number; name: string }>()
  if (!exercise) return null

  const { results } = await db.prepare(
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
  return { exerciseId: exercise.id, exerciseName: exercise.name, history: [...byWorkout.values()] }
}
