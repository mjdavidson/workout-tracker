# Workout Tracker

Mobile-first workout logger: sets × reps × weight with automatic timestamps,
per-workout volume, lifetime per-exercise tonnage, and multi-user accounts via
WorkOS AuthKit. Cloudflare Workers + Hono + D1 + Vite/React.

## Local development

1. `npm install`
2. WorkOS setup (personal account, **Sandbox** environment):
   - dashboard.workos.com → create a personal workspace → Authentication → enable AuthKit
   - Redirects tab → add `http://localhost:5173/auth/callback` (and set it default)
   - Copy `.dev.vars.example` → `.dev.vars`; fill `WORKOS_API_KEY` (sk_test_…),
     `WORKOS_CLIENT_ID` (client_…), `WORKOS_COOKIE_PASSWORD` (`openssl rand -base64 32`),
     and `AUTHKIT_DOMAIN` (the AuthKit hostname for that environment — needed by `/mcp`)
3. `npx wrangler d1 migrations apply DB --local`
4. `npm run dev` → http://localhost:5173

Tests: `npm test` · Types/build: `npm run check`

## Deploy (personal Cloudflare account ONLY)

> The Cloudflare MCP in Claude Code is a WORK account. Never deploy through it.

1. `npx wrangler login` — log into the PERSONAL account, then `npx wrangler whoami` to verify
2. `npx wrangler d1 create workout-tracker-db`, then paste the printed `database_id` into the
   `d1_databases` block of `wrangler.jsonc` (the command prints the exact snippet to copy), then
   re-run `npm run types`
3. Pre-flight for migration 0003 on a non-fresh DB:
   `npx wrangler d1 execute workout-tracker-db --remote --command "SELECT user_id, COUNT(*) FROM workouts WHERE ended_at IS NULL GROUP BY user_id HAVING COUNT(*) > 1"`
   (`d1 execute` takes the database NAME, `workout-tracker-db` — not the `DB` binding used in
   step 4) must return zero rows (the one-active-workout index cannot be created over
   violating data).
4. `npx wrangler d1 migrations apply DB --remote`
5. Secrets: `npx wrangler secret put WORKOS_API_KEY` / `WORKOS_CLIENT_ID` /
   `WORKOS_COOKIE_PASSWORD` / `AUTHKIT_DOMAIN` (skip the last and the deployed `/mcp`
   metadata advertises `https://undefined` as its authorization server)
6. `npm run deploy` → note the `*.workers.dev` URL
7. WorkOS dashboard → Redirects → add `https://<worker>.workers.dev/auth/callback`
8. Phone install: open the URL in Safari/Chrome → Share → Add to Home Screen

## AI agents (MCP)

The Worker also serves a Model Context Protocol endpoint at `/mcp` — 14 tools
covering the same ground as the HTTP API (log sets, start/finish workouts, read
history and lifetime stats), each scoped to the signed-in lifter. Auth is an
AuthKit-issued OAuth token, separate from the browser session.

Connect with `claude mcp add --transport http workouts <base-url>/mcp`. Dashboard
toggles, the `AUTHKIT_DOMAIN` secret, and the acceptance checklist live in
[docs/mcp-connect.md](docs/mcp-connect.md).

## Notes

- Weights are stored as entered; the lb/kg setting is a display label (no conversion).
- Volume = Σ reps × weight, computed in SQL, never stored.
- One unfinished workout at a time; Home shows Resume if one exists.
- Future work: offline sync, Hevy CSV import, rest timer, PR detection, charts.
