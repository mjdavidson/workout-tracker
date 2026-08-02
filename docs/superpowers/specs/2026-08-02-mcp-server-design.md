# Workout Tracker MCP Server — Design Spec

**Date:** 2026-08-02 · **Status:** Approved (auth: AuthKit OAuth; scope: full CRUD)

## Goal

Expose each user's workout data to their own AI agent over the standard
remote MCP protocol, so any MCP client (Claude, etc.) can connect with a URL,
authenticate as that user, and read/write their training data for coaching
and logging.

## Architecture

- **Same Worker.** The existing Hono app grows an `/mcp` endpoint speaking
  MCP streamable HTTP. One deploy, shared D1 binding, shared ownership logic.
- **Transport/session model** chosen at plan time after research (stateless
  streamable HTTP on Hono vs Cloudflare McpAgent/Durable Objects) — research
  decides on current-facts, favoring the simplest thing that works on the
  free tier.

## Authorization (MCP spec flow, AuthKit as OAuth server)

- The Worker is an OAuth **resource server**; Matt's WorkOS AuthKit
  environment is the **authorization server**.
- Serve `/.well-known/oauth-protected-resource` metadata pointing at the
  AuthKit issuer; unauthenticated `/mcp` requests get 401 +
  `WWW-Authenticate` per the MCP authorization spec, so compliant clients
  auto-discover and run the OAuth flow — the user sees the same AuthKit
  login the app uses.
- Bearer access tokens (JWTs) validated against AuthKit's JWKS; the token's
  user id becomes the scoping identity for every tool call. No cookies on
  this path.
- Same DI seam as the web app: the MCP handler takes an injectable token
  verifier so the offline test suite uses a fake; the real verifier is wired
  in `index.ts`.

## Tools (~12, mirroring the API; every call scoped to the token's user)

Reads: `get_profile`, `list_exercises`, `list_workouts` (paged),
`get_workout` (detail w/ sets + volumes), `get_lifetime_stats`,
`get_exercise_history`.
Writes: `start_workout` (409-aware), `log_set` (auto set numbers),
`finish_workout`, `update_set`, `create_exercise`.
Destructive: `delete_set`, `delete_workout` — both REQUIRE an explicit
`confirm: true` argument; without it the tool returns a preview of what
would be deleted and instructions, never deletes.

Tool handlers call the same D1 queries/rules as the HTTP routes (extracted
into shared functions where duplication would otherwise occur — refactor
only what the seam needs; behavior of existing routes unchanged).

## Errors

Tool errors are structured MCP tool results (not protocol errors) with the
same semantics as the API: not-found, forbidden (cross-user), conflict
(second active workout, double finish), validation.

## Testing

- Offline vitest (same pool): MCP endpoint exercised end-to-end with a fake
  verifier — tool listing, every tool's happy path, ownership isolation
  (user A's token cannot touch user B's rows), the confirm-gate on both
  destructive tools, and 401/WWW-Authenticate for missing/garbage tokens.
- Existing 43 web tests stay green untouched.
- Live gate: connect a real MCP client through AuthKit against local dev
  before deploy.

## Non-goals

Multi-tenant rate limiting, tool-level scopes/permissions per client,
webhooks/subscriptions, prompts/resources beyond tools (v1 is tools-only).
