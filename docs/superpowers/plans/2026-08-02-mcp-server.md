# MCP Server Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remote MCP server at `/mcp` on the existing Worker — AuthKit-OAuth protected, full-CRUD workout tools with confirm-gated deletes — connectable from Claude via `claude mcp add --transport http`.

**Architecture:** `@modelcontextprotocol/server@2.0.0`'s `createMcpHandler` mounted in the existing Hono app (stateless; no Durable Objects; no `nodejs_compat`). A separate bearer-token middleware (NOT the cookie session middleware) guards `/mcp`: it 401s with the spec's `WWW-Authenticate … resource_metadata=…` header, verifies AuthKit-issued JWTs against the AuthKit JWKS, enforces `aud` == the MCP resource URL, and passes the user id to tools. RFC 9728 protected-resource metadata served at both well-known paths. Tool handlers reuse the HTTP routes' D1 logic via a small extracted query layer.

**Tech Stack:** existing stack + `@modelcontextprotocol/server@^2.0.0`, `jose` (JWT verify only). Research (live-verified 2026-08-02, READ THESE — they contain exact API shapes and gotchas):
- Transport/testing: `/private/tmp/claude-501/-Users-matt-health/8a7bb029-0040-4cca-b272-695cd381ad96/scratchpad/mcp-research-transport.md`
- Client acceptance criteria: `/private/tmp/claude-501/-Users-matt-health/8a7bb029-0040-4cca-b272-695cd381ad96/scratchpad/mcp-research-clients.md`
- AuthKit facts (full): `/private/tmp/claude-501/-Users-matt-health/8a7bb029-0040-4cca-b272-695cd381ad96/tasks/w50r266sd.output` and WorkOS MCP doc copy at `/private/tmp/claude-501/-Users-matt-health/8a7bb029-0040-4cca-b272-695cd381ad96/scratchpad/mcp.md`

## Global Constraints

- Local only until the STOP gate; never run wrangler login/deploy or any remote command; never use Cloudflare MCP tools.
- **`src/client/styles.css` is deliberately dirty (theme try-out). NEVER stage or commit it. Stage files explicitly by name — `git add -A` is FORBIDDEN for this plan.**
- Never commit `.superpowers/` or `.claude/`; secrets stay out of git; `.dev.vars` untouched.
- Existing behavior frozen: all 43 existing tests stay green; the cookie-auth `/api/*` surface is unchanged.
- `/mcp` responses on unauthenticated requests: HTTP **401** (never 200-with-isError) with header exactly:
  `WWW-Authenticate: Bearer error="invalid_token", error_description="Authorization needed", resource_metadata="<origin>/.well-known/oauth-protected-resource/mcp"`
- PRM document (served at BOTH `/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-protected-resource`):
  `{ "resource": "<origin>/mcp", "authorization_servers": ["https://<AUTHKIT_DOMAIN>"], "bearer_methods_supported": ["header"], "scopes_supported": [] }`
- Token rules: JWT verified via JWKS from the AuthKit AS metadata's `jwks_uri`; require `iss` == `https://<AUTHKIT_DOMAIN>`, `aud` == `<origin>/mcp` (string or array member), unexpired. `sub` is the WorkOS user id.
- New env var `AUTHKIT_DOMAIN` (e.g. `spontaneous-spirit-77-staging.authkit.app`): add to `.dev.vars.example`, real value to `.dev.vars` (Matt's authkit domain — derive from his WORKOS_CLIENT_ID env's AuthKit domain; it appeared in session logs), type via `src/worker/env.d.ts`, prod via `wrangler secret put` (runbook).
- wrangler.jsonc `assets.run_worker_first` gains `"/mcp"` and `"/.well-known/*"` — without these the SPA fallback swallows them (verified failure mode in research). After config change run `npm run types`.
- Destructive tools (`delete_workout`, `delete_set`) require `confirm: true`; without it they return a text preview of what would be deleted and do NOT delete.
- TDD per task: failing test → implement → green. Gates every task: `npm test` (all suites) + `npm run check`.
- vitest JSON-RPC calls: POST with headers `content-type: application/json`, `accept: application/json, text/event-stream`; responses are SSE-framed — parse the `data:` line (helper in Task 3). Stateless mode accepts `tools/list`/`tools/call` without `initialize`.

## File Structure

```
src/worker/
├── app.ts                    (modify: mount well-known + /mcp routes BEFORE /api/* middleware)
├── index.ts                  (modify: wire real bearer verifier alongside real session verifier)
├── env.d.ts                  (modify: AUTHKIT_DOMAIN)
├── auth/
│   ├── bearer.ts             (new: BearerVerifier type + real AuthKit JWKS verifier via jose)
│   └── types.ts              (unchanged)
├── mcp/
│   ├── metadata.ts           (new: PRM docs + WWW-Authenticate builder)
│   ├── server.ts             (new: buildMcpServer(env, userId) — all 12 tools)
│   └── routes.ts             (new: createMcpRoutes(verifyBearer) — 401 gate + createMcpHandler mount)
└── lib/
    └── queries.ts            (new: extracted D1 helpers shared by HTTP routes + tools)
test/
├── mcp-metadata.test.ts      (new)
├── mcp-tools.test.ts         (new)
├── mcp-auth.test.ts          (new)
└── helpers.ts                (modify: fake bearer verifier + JSON-RPC/SSE helpers)
```

Tasks: (1) metadata + 401 gate with injectable verifier; (2) real AuthKit JWKS verifier; (3) MCP server + read tools; (4) write tools + confirm-gated deletes; (5) shared-query dedup + docs/runbook + acceptance checklist. Tasks produce working, testable software independently; task text below carries complete code.

---

### Task 1: Routing + protected-resource metadata + 401 bearer gate (injectable verifier)

**Files:**
- Modify: `wrangler.jsonc` (run_worker_first), `src/worker/app.ts`, `test/helpers.ts`
- Create: `src/worker/mcp/metadata.ts`, `src/worker/mcp/routes.ts` (gate only this task; handler mount arrives Task 3), `src/worker/auth/bearer.ts` (type only this task)
- Test: `test/mcp-metadata.test.ts`

**Interfaces:**
- Produces: `type BearerVerifier = (authHeader: string | undefined, env: Env, resourceUrl: string) => Promise<{ userId: string } | null>` (in `auth/bearer.ts`). `createApp` signature becomes `createApp(verify: SessionVerifier, verifyBearer: BearerVerifier)`; ALL existing `createApp(...)` call sites in tests gain a second arg via helpers — add to `test/helpers.ts`: `export const fakeBearer = (userId = TEST_USER.id): BearerVerifier => async (h) => (h === 'Bearer test-token' ? { userId } : null)` and update `authedApp`/`anonApp` to pass `fakeBearer()`. `src/worker/index.ts` temporarily passes `async () => null` (Task 2 replaces).
- Produces: GET `/.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/mcp` → PRM per Global Constraints (origin-derived). ANY method on `/mcp` without a valid bearer → 401 + exact WWW-Authenticate header, body `{"error":"unauthorized"}`. With valid bearer (fake in tests) → 501 `{"error":"mcp handler not mounted yet"}` placeholder this task.
- wrangler.jsonc: `"run_worker_first": ["/api/*", "/auth/*", "/mcp", "/.well-known/*"]`; then `npm run types` (commit regenerated `worker-configuration.d.ts` if changed).

- [ ] **Step 1: failing tests** — `test/mcp-metadata.test.ts`: PRM at both paths (assert exact JSON incl. `resource` ending `/mcp`, `authorization_servers` = [`https://` + env.AUTHKIT_DOMAIN]); 401 on POST `/mcp` with no auth header (assert status AND full `WWW-Authenticate` header string AND that it is NOT 200); 401 on garbage bearer; 501 with `Bearer test-token` (fake verifier). Add `AUTHKIT_DOMAIN: 'test.authkit.app'` to vitest miniflare bindings and `test/env.d.ts`.
- [ ] **Step 2: run — new tests fail** (404s / missing header).
- [ ] **Step 3: implement.**

`src/worker/auth/bearer.ts` (this task):
```ts
export type BearerVerifier = (
  authHeader: string | undefined,
  env: Env,
  resourceUrl: string,
) => Promise<{ userId: string } | null>
```

`src/worker/mcp/metadata.ts`:
```ts
export function protectedResourceMetadata(origin: string, env: Env) {
  return {
    resource: `${origin}/mcp`,
    authorization_servers: [`https://${env.AUTHKIT_DOMAIN}`],
    bearer_methods_supported: ['header'],
    scopes_supported: [],
  }
}

export function wwwAuthenticate(origin: string): string {
  return [
    'Bearer error="invalid_token"',
    'error_description="Authorization needed"',
    `resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
  ].join(', ')
}
```

`src/worker/mcp/routes.ts` (this task's version):
```ts
import { Hono } from 'hono'
import type { AppEnv } from '../app'
import type { BearerVerifier } from '../auth/bearer'
import { protectedResourceMetadata, wwwAuthenticate } from './metadata'

export function createMcpRoutes(verifyBearer: BearerVerifier) {
  const mcp = new Hono<AppEnv>()

  mcp.get('/.well-known/oauth-protected-resource', (c) =>
    c.json(protectedResourceMetadata(new URL(c.req.url).origin, c.env)))
  mcp.get('/.well-known/oauth-protected-resource/mcp', (c) =>
    c.json(protectedResourceMetadata(new URL(c.req.url).origin, c.env)))

  mcp.all('/mcp', async (c) => {
    const origin = new URL(c.req.url).origin
    const auth = await verifyBearer(c.req.header('Authorization'), c.env, `${origin}/mcp`)
    if (!auth) {
      return c.json({ error: 'unauthorized' }, 401, { 'WWW-Authenticate': wwwAuthenticate(origin) })
    }
    return c.json({ error: 'mcp handler not mounted yet' }, 501) // Task 3 replaces
  })

  return mcp
}
```

`app.ts`: `createApp(verify, verifyBearer)`; `app.route('/', createMcpRoutes(verifyBearer))` registered with the auth routes, BEFORE the `/api/*` middleware. `index.ts`: second arg `async () => null` for now.

- [ ] **Step 4: green + check** (`npm test` — all suites; the two helper-updated apps keep 43 old tests passing). Also `npx wrangler d1 migrations list DB --local` untouched; verify SPA still serves: `curl -s localhost:5173/stats | grep -q root` with dev server (manual spot check allowed, controller does routing verification at the end — vitest can't see assets routing per research).
- [ ] **Step 5: commit** — `git add wrangler.jsonc worker-configuration.d.ts src/worker/app.ts src/worker/index.ts src/worker/mcp src/worker/auth/bearer.ts test/mcp-metadata.test.ts test/helpers.ts test/env.d.ts vitest.config.mts && git commit -m "feat: MCP protected-resource metadata and bearer 401 gate"`

---

### Task 2: Real AuthKit bearer verifier (jose + JWKS, aud/iss enforcement)

**Files:**
- Modify: `src/worker/auth/bearer.ts`, `src/worker/index.ts`, `src/worker/env.d.ts`, `.dev.vars.example`, `package.json` (add `jose`)
- Test: `test/mcp-auth.test.ts`

**Interfaces:**
- Produces: `verifyAuthKitBearer: BearerVerifier` — parses `Bearer <jwt>`; verifies with `jose.jwtVerify` against a module-memoized `createRemoteJWKSet(new URL(`https://${env.AUTHKIT_DOMAIN}/oauth2/jwks`))` (memo keyed on domain, same pattern as `getWorkOS`); requires `iss === `https://${env.AUTHKIT_DOMAIN}``, `aud` containing `resourceUrl`; returns `{ userId: payload.sub }`; any failure → null. ALSO exports `_setJwksForTests(getKey)` — a test seam replacing the remote JWKS (offline tests mint their own key pair; remote JWKS is unreachable in vitest).
- `index.ts` wires `createApp(verifyWorkOSSession, verifyAuthKitBearer)`.

- [ ] **Step 1: failing tests** — `test/mcp-auth.test.ts` mints a local key pair (`jose.generateKeyPair('RS256')`, extractable), installs it via `_setJwksForTests(jose.createLocalJWKSet(...))`, then through the WIRED worker (`exports.default.fetch`): valid JWT (right iss/aud/sub) → 501-or-200 (not 401); wrong `aud` → 401; wrong `iss` → 401; expired → 401; no header → 401 with WWW-Authenticate. NOTE vitest runs in workerd: use `jose`'s Web Crypto path (default export works — research verified the SDK's jose runs on workerd; if key export friction arises, `crypto.subtle.generateKey` + `jose.importJWK`).
- [ ] **Step 2: run — fail** (verifier not implemented; wired worker returns 401 for all).
- [ ] **Step 3: implement** — `src/worker/auth/bearer.ts` becomes:

```ts
import { createRemoteJWKSet, jwtVerify } from 'jose'
import type { JWTVerifyGetKey } from 'jose'

export type BearerVerifier = (
  authHeader: string | undefined,
  env: Env,
  resourceUrl: string,
) => Promise<{ userId: string } | null>

let jwksCache: { domain: string; getKey: JWTVerifyGetKey } | undefined
let testJwks: JWTVerifyGetKey | undefined
/** Test seam: remote JWKS is unreachable offline; tests install a local key set. */
export function _setJwksForTests(getKey: JWTVerifyGetKey | undefined): void {
  testJwks = getKey
}

function getJwks(domain: string): JWTVerifyGetKey {
  if (testJwks) return testJwks
  if (jwksCache?.domain !== domain) {
    jwksCache = { domain, getKey: createRemoteJWKSet(new URL(`https://${domain}/oauth2/jwks`)) }
  }
  return jwksCache.getKey
}

export const verifyAuthKitBearer: BearerVerifier = async (authHeader, env, resourceUrl) => {
  if (!authHeader?.startsWith('Bearer ')) return null
  const token = authHeader.slice(7)
  try {
    const { payload } = await jwtVerify(token, getJwks(env.AUTHKIT_DOMAIN), {
      issuer: `https://${env.AUTHKIT_DOMAIN}`,
      audience: resourceUrl,
    })
    if (typeof payload.sub !== 'string' || !payload.sub) return null
    return { userId: payload.sub }
  } catch {
    return null
  }
}
```

`.dev.vars.example` gains `AUTHKIT_DOMAIN=""` with a comment (find yours in WorkOS Dashboard → the AuthKit domain of the environment).
- [ ] **Step 4: green + check.** All suites.
- [ ] **Step 5: commit** — explicit paths only, message `feat: AuthKit JWKS bearer verification for MCP`.

---

### Task 3: MCP server + read tools

**Files:**
- Create: `src/worker/mcp/server.ts`, `src/worker/lib/queries.ts` (extraction limited to what these tools need)
- Modify: `src/worker/mcp/routes.ts` (replace 501 with handler), `package.json` (add `@modelcontextprotocol/server@^2.0.0`), `test/helpers.ts` (add `mcpCall` helper)
- Test: `test/mcp-tools.test.ts` (reads)

**Interfaces:**
- Produces: `buildMcpServer(env: Env, userId: string): McpServer` with read tools `get_profile`, `list_exercises`, `list_workouts` ({page}), `get_workout` ({workoutId}), `get_lifetime_stats`, `get_exercise_history` ({exerciseId}) — each returns `{ content: [{ type: 'text', text: JSON.stringify(data) }] }`, data shapes identical to the HTTP API's JSON (reuse `src/shared/api-types.ts` types). Missing/foreign rows → in-band tool error (`isError: true`, message text `not found` / `forbidden`) — HTTP stays 200.
- Produces in `lib/queries.ts` (moved verbatim from routes, routes updated to import): `loadSummary(db, userId, id)`, `SUMMARY_SQL`, the detail sets query + grouping (as `loadWorkoutDetail(db, userId, id)`), the exercises+lastSet query (as `listExercisesWithLastSet(db, userId)`), the two stats queries (as `lifetimeStats(db, userId)` / `exerciseHistory(db, userId, exerciseId)`). HTTP route files now call these; NO behavior change (43 tests are the referee).
- Produces in `test/helpers.ts`:
```ts
export async function mcpCall(app: ReturnType<typeof createApp>, name: string, args: object = {}) {
  const res = await app.request('/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: 'Bearer test-token',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  }, env)
  const text = await res.text()
  const data = text.startsWith('event:') || text.includes('\ndata: ')
    ? text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)
    : text
  return { status: res.status, rpc: JSON.parse(data) }
}
```
- `routes.ts` `/mcp` branch becomes:
```ts
import { createMcpHandler } from '@modelcontextprotocol/server'
import { buildMcpServer } from './server'
// inside the authed branch:
return createMcpHandler(() => buildMcpServer(c.env, auth.userId)).fetch(c.req.raw)
```

- [ ] **Step 1: failing tests** — `tools/list` returns all registered tool names; `get_profile` returns Me shape; `get_workout` on another user's workout → isError/forbidden; `get_lifetime_stats` matches the numbers from seeded fixtures (reuse the stats test fixture pattern: 1800/1000 ranking). Use `beforeEach(resetWorkoutData)` + `seedUser` etc.
- [ ] **Step 2: run — fail.** 
- [ ] **Step 3: implement** — extraction refactor FIRST (run full suite: 43 green proves extraction is behavior-neutral), then server.ts tools (inputSchema via zod objects per research snippet), then handler mount.
- [ ] **Step 4: green + check.** Confirm old suites untouched-green.
- [ ] **Step 5: commit** — explicit paths, `feat: MCP server with read tools over shared query layer`.

---

### Task 4: Write tools + confirm-gated destructive tools

**Files:**
- Modify: `src/worker/mcp/server.ts`, `src/worker/lib/queries.ts` (add `insertSet(db, userId, workoutId, exerciseId, reps, weight)` extracted from the POST sets route; routes updated)
- Test: `test/mcp-tools.test.ts` (extend)

**Interfaces:**
- Produces tools: `start_workout` (conflict → isError text `a workout is already in progress` + existing workout JSON), `log_set` ({workoutId, exerciseId, reps, weight} — same zod bounds as HTTP; finished workout → isError `workout is finished`), `finish_workout` ({workoutId}), `update_set` ({setId, reps?, weight?}), `create_exercise` ({name, muscleGroup?}), `delete_set` ({setId, confirm?}), `delete_workout` ({workoutId, confirm?}).
- Confirm gate: without `confirm: true`, delete tools do NOT mutate; they return `{ content: [{ type:'text', text: 'PREVIEW — would delete: <JSON of target incl. set count/volume>. Re-call with confirm: true to proceed.' }] }`. With confirm → perform delete, return what was deleted. Ownership via the same queries as HTTP (404/403 → isError text).

- [ ] **Step 1: failing tests** — full lifecycle via mcpCall: start → log_set ×2 (assert setNumber 1,2 + volume math) → finish → update_set → delete_set WITHOUT confirm (assert row still exists in D1 + text starts `PREVIEW`) → delete_set with confirm (row gone) → delete_workout preview then confirm (cascade verified in D1); cross-user: user B token (fakeBearer(OTHER_USER.id)) cannot log/update/delete user A's rows; second start_workout → isError conflict.
- [ ] **Step 2: run — fail.** 
- [ ] **Step 3: implement.** 
- [ ] **Step 4: green + check.** 
- [ ] **Step 5: commit** — `feat: MCP write tools with confirm-gated deletes`.

---

### Task 5: Runbook, README, acceptance checklist

**Files:**
- Modify: `README.md`
- Create: `docs/mcp-connect.md`

**Interfaces:** docs only. `docs/mcp-connect.md` contains: (1) WorkOS Dashboard steps — Connect → Configuration → enable **Client ID Metadata Document** (and optionally DCR for older clients); add Resource Indicators for `http://localhost:5173/mcp` (staging) and the deployed `https://<worker>.workers.dev/mcp`; note tokens get `aud` = resource. (2) Client connect: `claude mcp add --transport http workouts https://<worker>.workers.dev/mcp` (or localhost for dev). (3) The 15-step acceptance checklist from `/private/tmp/claude-501/-Users-matt-health/8a7bb029-0040-4cca-b272-695cd381ad96/scratchpad/mcp-research-clients.md` §4, condensed to the 10 steps that apply (no scopes v1: skip step 12; note flag (a) about spec-era support verbatim). (4) `AUTHKIT_DOMAIN` secret setup for dev + prod. README gains an "AI agents (MCP)" section linking to it.

- [ ] **Step 1: write both docs** (checklist items must be copy-runnable curl commands against localhost:5173).
- [ ] **Step 2: gates** (unchanged code — suites green).
- [ ] **Step 3: commit** — `docs: MCP connect runbook and acceptance checklist`.
- [ ] **Step 4: STOP — controller/live gate.** Matt: dashboard toggles + AUTHKIT_DOMAIN in .dev.vars; then controller runs the acceptance curls locally, then `claude mcp add` against local dev for a real end-to-end.
