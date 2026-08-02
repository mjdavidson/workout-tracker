import type {
  Exercise, ExerciseHistoryResponse, ExerciseStat, Me, SetRow,
  WorkoutDetail, WorkoutListResponse, WorkoutSummary,
} from '../shared/api-types'

export class ApiRequestError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  })
  if (!res.ok) {
    // Session died mid-use (refresh token expired): send the browser back through
    // AuthKit. Unfinished workouts live server-side, so nothing is lost.
    // The auth gate's GET /api/me probe is exempt — App handles that 401 itself by
    // showing Login. Every other call, PATCH /api/me included, redirects.
    if (res.status === 401 && !(path === '/api/me' && (init?.method ?? 'GET') === 'GET')) {
      window.location.assign('/auth/login')
    }
    let message = `request failed (${res.status})`
    try { message = ((await res.json()) as { error?: string }).error ?? message } catch { /* keep default */ }
    throw new ApiRequestError(res.status, message)
  }
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T)
}

export const api = {
  me: () => request<Me>('/api/me'),
  setUnit: (unit: 'lb' | 'kg') =>
    request<Me>('/api/me', { method: 'PATCH', body: JSON.stringify({ unit }) }),
  exercises: () => request<{ exercises: Exercise[] }>('/api/exercises'),
  createExercise: (name: string, muscleGroup?: string) =>
    request<Exercise>('/api/exercises', { method: 'POST', body: JSON.stringify({ name, muscleGroup }) }),
  startWorkout: () => request<{ workout: WorkoutSummary }>('/api/workouts', { method: 'POST' }),
  workouts: (page: number) => request<WorkoutListResponse>(`/api/workouts?page=${page}`),
  activeWorkout: () => request<WorkoutListResponse>('/api/workouts?active=true'),
  workout: (id: number) => request<WorkoutDetail>(`/api/workouts/${id}`),
  finishWorkout: (id: number) =>
    request<{ workout: WorkoutSummary }>(`/api/workouts/${id}`, { method: 'PATCH', body: JSON.stringify({ finish: true }) }),
  setNote: (id: number, note: string) =>
    request<{ workout: WorkoutSummary }>(`/api/workouts/${id}`, { method: 'PATCH', body: JSON.stringify({ note }) }),
  deleteWorkout: (id: number) => request<void>(`/api/workouts/${id}`, { method: 'DELETE' }),
  logSet: (workoutId: number, exerciseId: number, reps: number, weight: number) =>
    request<SetRow>(`/api/workouts/${workoutId}/sets`, {
      method: 'POST', body: JSON.stringify({ exerciseId, reps, weight }),
    }),
  updateSet: (id: number, patch: { reps?: number; weight?: number }) =>
    request<SetRow>(`/api/sets/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteSet: (id: number) => request<void>(`/api/sets/${id}`, { method: 'DELETE' }),
  stats: () => request<{ stats: ExerciseStat[] }>('/api/stats/exercises'),
  exerciseHistory: (id: number) => request<ExerciseHistoryResponse>(`/api/stats/exercises/${id}`),
}
