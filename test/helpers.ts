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
/** No session, only a bearer — how a real MCP client reaches /mcp. */
export const bearerApp = (userId: string = TEST_USER.id) =>
  createApp(async () => null, fakeBearer(userId))

/** POST a JSON-RPC envelope at /mcp with a passing bearer; unwrap the SSE frame. */
export async function mcpRpc(
  app: ReturnType<typeof createApp>, method: string, params: object = {},
) {
  const res = await app.request('/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: 'Bearer test-token',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  }, env)
  const text = await res.text()
  // Single results still come back SSE-framed ("event: message\ndata: {...}").
  const data = text.startsWith('event:') || text.includes('\ndata: ')
    ? text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)
    : text
  return { status: res.status, rpc: JSON.parse(data) as McpRpcResponse }
}

export const mcpCall = (
  app: ReturnType<typeof createApp>, name: string, args: object = {},
) => mcpRpc(app, 'tools/call', { name, arguments: args })

export interface McpRpcResponse {
  result?: {
    tools?: { name: string }[]
    content?: { type: string; text: string }[]
    isError?: boolean
  }
  error?: { code: number; message: string }
}

/** The tool's JSON payload, parsed. Throws if the call came back as a tool error. */
export function toolJson<T>(rpc: McpRpcResponse): T {
  if (rpc.result?.isError) throw new Error(`tool error: ${rpc.result.content?.[0]?.text}`)
  if (!rpc.result?.content) throw new Error(`no tool content: ${JSON.stringify(rpc)}`)
  return JSON.parse(rpc.result.content[0].text) as T
}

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
