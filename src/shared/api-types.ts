export interface Me { id: string; email: string; name: string | null; unit: 'lb' | 'kg' }
export interface Exercise {
  id: number; name: string; muscleGroup: string | null; custom: boolean;
  lastSet: { reps: number; weight: number } | null       // this user's most recent set
}
export interface WorkoutSummary {
  id: number; startedAt: string; endedAt: string | null; note: string | null;
  exerciseCount: number; setCount: number; totalVolume: number
}
export interface SetRow {
  id: number; exerciseId: number; exerciseName: string;
  setNumber: number; reps: number; weight: number; createdAt: string
}
export interface WorkoutExerciseGroup { exerciseId: number; exerciseName: string; volume: number; sets: SetRow[] }
export interface WorkoutDetail extends WorkoutSummary { exercises: WorkoutExerciseGroup[] }
export interface WorkoutListResponse { workouts: WorkoutSummary[]; page: number; hasMore: boolean }
export interface ExerciseStat {
  exerciseId: number; exerciseName: string; muscleGroup: string | null;
  totalVolume: number; totalSets: number; lastPerformedAt: string | null
}
export interface ExerciseHistoryEntry {
  workoutId: number; startedAt: string; volume: number;
  sets: { setNumber: number; reps: number; weight: number }[]
}
export interface ExerciseHistoryResponse { exerciseId: number; exerciseName: string; history: ExerciseHistoryEntry[] }
export interface ApiError { error: string }
