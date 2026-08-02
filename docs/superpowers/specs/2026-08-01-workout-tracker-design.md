# Workout Tracker — Design Spec

**Date:** 2026-08-01
**Status:** Approved design, pending implementation plan

## Overview

A mobile-first webapp for logging workouts: sets, reps, and weight per set, with
automatic date/time capture, per-workout volume totals, lifetime per-exercise
tonnage, and browsable history. Multi-user via WorkOS AuthKit accounts.

Primary purpose: fun/learning project. Real usage is a bonus, so the design
favors simplicity and zero-cost operation over scale.

## Goals

1. Log a workout live at the gym from a phone: pick exercise, enter reps + weight per set.
2. Date/time recorded automatically — workout start, workout finish, and each set.
3. Cumulative weight shown two ways: total volume per workout (Σ reps × weight)
   and lifetime tonnage per exercise.
4. Look back on past workouts (list + detail).
5. Multiple people can sign up and keep separate logs.

## Non-goals (v1)

- Offline support / background sync (future work — needs network at the gym).
- Routine/program planning, rest timers, supersets, RPE.
- Social features between accounts (each user sees only their own data).
- Unit conversion (unit is a per-user display label, `lb` default, `kg` allowed).
- Hevy import (future work; Matt has CSV exports).

## Constraints

- **Deploys go to Matt's PERSONAL Cloudflare account only.** The Cloudflare MCP
  connected in Claude Code is the work account and must never be used for this
  project. Deploys happen via wrangler CLI after an interactive `wrangler login`
  to the personal account; verify with `wrangler whoami` before every deploy.
- **AuthKit runs on a personal WorkOS account** — a new project/environment,
  nothing connected to work.
- Free tiers only (Workers + D1 free tier covers this comfortably).

## Architecture

One repo (`~/health/workout-tracker`), one Cloudflare Worker:

- **Backend:** Hono on Workers. Serves `/auth/*` (login/callback/logout) and
  `/api/*` (JSON, session-cookie auth).
- **Frontend:** Vite + React SPA, served by the same Worker via Workers static
  assets. Mobile-first CSS; PWA manifest + icons so it installs to the home
  screen. SPA fallback: non-`/api`/`/auth` routes serve `index.html`.
- **Database:** D1 (SQLite). Migrations via `wrangler d1 migrations`.
- **Dev:** `wrangler dev` (local D1). **Deploy:** `wrangler deploy`.

## Data model

```sql
CREATE TABLE users (
  id         TEXT PRIMARY KEY,              -- WorkOS user id
  email      TEXT NOT NULL UNIQUE,
  name       TEXT,
  unit       TEXT NOT NULL DEFAULT 'lb' CHECK (unit IN ('lb','kg')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE exercises (
  id           INTEGER PRIMARY KEY,
  name         TEXT NOT NULL,
  muscle_group TEXT,                        -- e.g. 'chest', 'back', 'legs'
  created_by   TEXT REFERENCES users(id),   -- NULL = seeded/global exercise
  UNIQUE (name, created_by)
);

CREATE TABLE workouts (
  id         INTEGER PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id),
  started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ended_at   TEXT,                          -- set when user taps Finish
  note       TEXT
);
CREATE INDEX idx_workouts_user ON workouts(user_id, started_at DESC);

CREATE TABLE sets (
  id          INTEGER PRIMARY KEY,
  workout_id  INTEGER NOT NULL REFERENCES workouts(id) ON DELETE CASCADE,
  exercise_id INTEGER NOT NULL REFERENCES exercises(id),
  set_number  INTEGER NOT NULL,             -- per exercise within the workout
  reps        INTEGER NOT NULL CHECK (reps > 0),
  weight      REAL NOT NULL CHECK (weight >= 0),  -- 0 allowed for bodyweight
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_sets_workout  ON sets(workout_id);
CREATE INDEX idx_sets_exercise ON sets(exercise_id);
```

Rules:

- All timestamps are UTC ISO-8601, set server-side (auto capture requirement).
  Client renders in local timezone.
- Volume is **always computed in SQL, never stored**:
  per-workout `SUM(reps * weight)`; lifetime per-exercise the same grouped by
  `exercise_id` across all the user's workouts.
- Exercise list is seeded with ~50 common lifts (global, `created_by IS NULL`).
  Users can add custom exercises, visible only to their creator.
- Every workout/set query is scoped by the session's `user_id`. Sets are
  authorized through their workout's owner.
- Weight is stored as entered; `users.unit` is a display label only.

## API

Auth routes (browser redirects):

| Route | Behavior |
|---|---|
| `GET /auth/login` | Redirect to AuthKit hosted authorization URL |
| `GET /auth/callback` | Exchange code, upsert `users` row, set sealed HttpOnly session cookie, redirect to `/` |
| `POST /auth/logout` | Clear cookie, redirect to AuthKit logout URL |

JSON API (all require a valid session; 401 otherwise):

| Endpoint | Purpose |
|---|---|
| `GET /api/me` / `PATCH /api/me` | Profile; update unit preference |
| `GET /api/exercises` | Global + own custom exercises, each with the user's most recent set (reps/weight) for input pre-fill |
| `POST /api/exercises` | Create custom exercise |
| `POST /api/workouts` | Start workout (server sets `started_at`); 409 with the existing workout if one is unfinished |
| `GET /api/workouts?page=` | History list with computed totals (date, exercise count, volume); `?active=true` returns only the unfinished workout, if any |
| `GET /api/workouts/:id` | Detail: sets grouped by exercise, per-exercise + total volume |
| `PATCH /api/workouts/:id` | Finish (server sets `ended_at`) or edit note |
| `DELETE /api/workouts/:id` | Delete workout (cascades sets) |
| `POST /api/workouts/:id/sets` | Log a set (server sets `created_at`) |
| `PATCH /api/sets/:id` / `DELETE /api/sets/:id` | Fix or remove a set |
| `GET /api/stats/exercises` | Lifetime tonnage per exercise, ranked |
| `GET /api/stats/exercises/:id` | Recent history for one exercise (last 10 workouts containing it: sets, volume) |

## Screens (mobile-first)

1. **Login** — single button → AuthKit hosted page.
2. **Home / History** — prominent "Start workout" button; if a workout is
   unfinished, it shows "Resume workout" instead. Below: past workouts
   (date, exercise count, total volume), newest first, paginated.
3. **Active workout** — searchable exercise picker (seeded list + own customs);
   per exercise, log sets with reps + weight inputs pre-filled from the
   previous set (of that exercise this workout, else last time it was
   performed); running session volume at top; Finish button ends the workout.
4. **Workout detail** — sets grouped by exercise with per-exercise volume and
   session total; edit/delete sets; delete workout.
5. **Stats** — exercises ranked by lifetime tonnage; tapping one shows its
   recent per-workout history.

Only one unfinished workout per user at a time: starting a new one while
another is unfinished prompts to resume or finish the old one.

## Auth flow

- WorkOS AuthKit, hosted UI. Worker uses the WorkOS Node SDK (fetch-based,
  Workers-compatible).
- Callback exchanges the code, upserts the user, seals the session into an
  HttpOnly, Secure, SameSite=Lax cookie using `WORKOS_COOKIE_PASSWORD`.
- Hono middleware on `/api/*` unseals/validates the session, refreshes tokens
  when expired, and puts `user_id` on context. Invalid/expired → 401; the SPA
  redirects to Login.
- Secrets via `wrangler secret put`: `WORKOS_API_KEY`, `WORKOS_CLIENT_ID`,
  `WORKOS_COOKIE_PASSWORD`. Never committed; `.dev.vars` is gitignored.

## Error handling

- API errors: structured JSON `{ "error": "message" }` with correct status
  (400 validation, 401 auth, 403 ownership, 404 missing, 500 unexpected).
- Client: failed set-log keeps the entered values in the form and shows a
  retry affordance — never drop user input mid-workout.
- Expired session mid-workout: redirect to login; the unfinished workout is
  server-side, so nothing is lost — Home shows Resume after re-login.
- No silent fallbacks: D1 errors surface as 500s with logged details
  (`wrangler tail` for prod debugging).

## Testing

- **Vitest + @cloudflare/vitest-pool-workers**: API route tests against real
  local D1 (migrations applied in test setup) — auth middleware behavior,
  ownership checks, CRUD, and volume math verified through the endpoints.
- Unit tests for the stats/volume SQL (known fixture → expected totals).
- Manual mobile smoke test via Chrome DevTools device emulation before done:
  full loop login → start → log sets → finish → history → stats.

## Deployment

1. Local dev first; everything works under `wrangler dev` with a local D1.
2. Before first deploy: Matt runs `! wrangler login` (personal account);
   verify with `wrangler whoami`; create D1 database + apply migrations;
   set the three secrets; configure AuthKit redirect URI for the deployed URL.
3. `wrangler deploy` on the `workers.dev` subdomain (custom domain later if
   wanted).

## Future work (explicitly out of scope)

Offline/PWA sync, Hevy CSV import, rest timer, per-exercise PR detection,
charts in Stats.
