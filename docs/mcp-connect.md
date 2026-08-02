# MCP connect runbook

How to point an AI agent at this tracker's `/mcp` endpoint: what to switch on in
the WorkOS dashboard, how to set `AUTHKIT_DOMAIN`, the client connect commands,
and the acceptance checklist to run before calling it done.

The Worker is a **pure OAuth resource server**. It never issues tokens; AuthKit
(WorkOS Connect) is the authorization server. The Worker's whole auth job is:
serve RFC 9728 protected-resource metadata, 401 with a `WWW-Authenticate`
pointer, and verify the bearer JWT against AuthKit's JWKS with `iss` and `aud`
pinned (`src/worker/auth/bearer.ts`, `src/worker/mcp/metadata.ts`).

| Piece | Value |
|---|---|
| MCP endpoint | `http://localhost:5173/mcp` (dev) · `https://<worker-subdomain>.workers.dev/mcp` (prod) |
| PRM | `<origin>/.well-known/oauth-protected-resource` **and** `…/oauth-protected-resource/mcp` |
| Authorization server | `https://$AUTHKIT_DOMAIN` |
| JWKS | `https://$AUTHKIT_DOMAIN/oauth2/jwks` (RS256) |
| Token `aud` | must equal `<origin>/mcp`, exactly |
| Tools | 14 (7 read, 7 write) |

## 1. `AUTHKIT_DOMAIN`

The AuthKit hostname for the WorkOS environment you're pointing at — Dashboard →
Authentication → AuthKit. Shapes: `<slug>-staging.authkit.app` (staging) or
`<slug>.authkit.app` / a custom domain (production only).

**Hostname only.** No `https://` prefix, no trailing slash, no path — the Worker
builds `https://${AUTHKIT_DOMAIN}` for the issuer and JWKS URL itself.

- **Dev:** in `.dev.vars` (see `.dev.vars.example`), same environment as the
  `WORKOS_CLIENT_ID` already there.
- **Prod:** `npx wrangler secret put AUTHKIT_DOMAIN` — personal Cloudflare
  account only, same caveat as the other secrets in the README.

**What happens if it's unset**, precisely — the behaviour differs per route, so
don't expect one symptom:

- A request with **no** (or non-`Bearer`) `Authorization` header still gets a
  normal **401**. The `Bearer ` prefix check in `verifyAuthKitBearer` runs
  *before* the config check, so a missing token is answered as a missing token.
- A request that **does** present a bearer token gets a **500**. That's
  deliberate: a missing issuer is a misconfiguration, and 401-ing a real token
  would look like a token problem and send you hunting in the wrong place.
- The **PRM route has no guard at all** — it happily publishes
  `"authorization_servers": ["https://undefined"]`. Nothing errors; clients just
  discover a nonexistent authorization server.

So the tell-tale of a missing `AUTHKIT_DOMAIN` is step 2 of the checklist, not
step 1: the 401 path looks perfectly healthy.

## 2. WorkOS dashboard

Everything here is per-environment. Staging and production are fully isolated —
toggles, Resource Indicators and client IDs must be created in **both**; nothing
carries over.

### 2a. Client ID Metadata Document (required)

**Connect → Configuration → enable Client ID Metadata Document.**

> "Client ID Metadata Document is off by default, but you should enable it in the
> WorkOS Dashboard under *Connect* → *Configuration*."

This is the minimum action for any Claude surface to connect. Claude picks CIMD
only when the AS metadata advertises **both** `client_id_metadata_document_supported:
true` **and** `"none"` in `token_endpoint_auth_methods_supported`; AuthKit
advertises both once the toggle is on. Without it, Claude falls back to looking
for a `registration_endpoint` (DCR).

### 2b. Dynamic Client Registration (optional)

Same page. Also off by default.

> "You can enable the previous approach, Dynamic Client Registration (DCR), in the
> WorkOS Dashboard for backwards compatibility with MCP clients that don't yet
> support Client ID Metadata Document."

DCR is **deprecated** in the 2026-07-28 MCP spec and Anthropic recommends against
it (a fresh client registration on every connection). Turn it on only if you hit
a client that predates CIMD (pre-2025-11-25). CIMD + DCR is the safe superset.

### 2c. Resource Indicators (required)

Dashboard → the **Resource Indicator** list. Add **both**, exactly as the client
will type them, with no trailing slash:

```
http://localhost:5173/mcp
https://<worker-subdomain>.workers.dev/mcp
```

`<worker-subdomain>` is a placeholder — the deploy URL isn't fixed yet. Add the
real one right after `npm run deploy` prints it (README deploy step 6), before
any client authorizes against production.

These must match the `resource` field the Worker publishes in its PRM, which is
origin-derived (`<origin>/mcp`). Same string on both sides or the audience check
fails.

**`aud` semantics:**

> "Access tokens will be issued with an `aud` claim that matches the requested
> `resource`. If you don't configure any Resource Indicators in the WorkOS
> Dashboard, then a default `aud` value unique to your WorkOS Environment will be
> used instead, **with the `resource` parameter then ignored**. This value is the
> environment's client ID, found in the WorkOS Dashboard under *Developer* →
> *API Keys*."

That's the failure mode to watch: with no Resource Indicator configured, every
token silently comes back with `aud: "client_…"`, and the Worker's
`audience: '<origin>/mcp'` check rejects all of them with a 401 that looks like a
bad token.

**Default resource indicator** — the "…" menu on a Resource Indicator row offers
**Set as default**. Set one so clients that omit the `resource` parameter still
get a usable audience. Its rules:

- Requests omitting `resource` get the default as `aud`; requests *including*
  `resource` are still validated against the configured list.
- "The default is only used by clients that register themselves through Client ID
  Metadata Document or Dynamic Client Registration" — hand-created OAuth/M2M apps
  never use it and must always send `resource` explicitly.
- "Existing authorizations are unaffected. Access tokens minted from refresh
  tokens issued before the default was set keep their original audience." So set
  it *before* anyone authorizes, or re-consent afterwards.

### 2d. Redirect URIs

Only relevant for hand-created OAuth apps (§4's manual token recipe); CIMD/DCR
clients bring their own. Staging accepts `http://` and `localhost`; production
requires `https://` (except `http://127.0.0.1` for native clients).

## 3. Connect a client

**Claude Code** (dev, against `npm run dev`):

```sh
claude mcp add --transport http workouts http://localhost:5173/mcp
```

**Claude Code** (prod):

```sh
claude mcp add --transport http workouts https://<worker-subdomain>.workers.dev/mcp
```

Then drive the OAuth flow from the `/mcp` panel, or `claude mcp login workouts`.
`--no-browser` prints the URL instead of opening it. Claude Code uses an RFC 8252
loopback callback on an ephemeral port (`http://localhost:<random>/callback`), and
its CIMD declares `http://localhost/callback` + `http://127.0.0.1/callback` — so
AuthKit **must** match those port-agnostically for the flow to complete. Step 5 of
the checklist is what confirms it does; treat it as a requirement to verify, not a
settled fact.

Do **not** pass `--header "Authorization: …"`. Header auth and OAuth are mutually
exclusive in Claude Code: if a configured header is rejected the connection is
reported as failed rather than falling back to OAuth.

**claude.ai (web/desktop/mobile) custom connector:** Settings → Connectors → Add
custom connector → paste `https://<worker-subdomain>.workers.dev/mcp`. Leave
Advanced settings' Client ID/Secret empty — CIMD handles registration. Localhost
will not work here; hosted Claude reaches the server from Anthropic's egress
range `160.79.104.0/21`, so this needs the deployed URL.

## 4. Acceptance checklist

Run against local dev (`npm run dev` → `http://localhost:5173`) unless a step
says otherwise:

- **Steps 1–4** — pure curl, no token needed.
- **Step 5** — browser-driven; it *is* the flow that produces a token, so it needs
  none going in.
- **Steps 6–10** — need an access token in `$TOKEN`. Either finish step 5 and reuse
  the token Claude Code obtained, or mint one with the recipe below.
- **Step 11** — production only.

Set up a shell first:

```sh
export BASE=http://localhost:5173
export AUTHKIT_DOMAIN=$(grep '^AUTHKIT_DOMAIN' .dev.vars | cut -d'"' -f2)
echo "$BASE  /  $AUTHKIT_DOMAIN"
```

### 1. Unauthenticated POST is refused correctly

```sh
curl -sS -i -X POST "$BASE/mcp" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

Assert **`HTTP/1.1 401`** — not 200-with-`isError`, which produces no auth prompt
in Claude — and:

```
WWW-Authenticate: Bearer error="invalid_token", error_description="Authorization needed", resource_metadata="http://localhost:5173/.well-known/oauth-protected-resource/mcp"
```

Body is `{"error":"unauthorized"}`.

### 2. PRM resolves from the header URL

```sh
curl -sS "$BASE/.well-known/oauth-protected-resource/mcp"
```

Assert 200 JSON, `resource` **exactly** the URL the user typed
(`http://localhost:5173/mcp`), `authorization_servers[0]` = `https://$AUTHKIT_DOMAIN`
(Claude uses the first entry only and never falls back to later ones),
`bearer_methods_supported: ["header"]`, `scopes_supported: []`, no `offline_access`.

### 3. PRM fallback path is identical

```sh
diff <(curl -sS "$BASE/.well-known/oauth-protected-resource") \
     <(curl -sS "$BASE/.well-known/oauth-protected-resource/mcp") && echo IDENTICAL
```

Both must be 200 with the same document — clients differ on whether they append
the resource path, and some skip the `WWW-Authenticate` header entirely.

### 4. AS metadata + registration path

```sh
curl -sS "https://$AUTHKIT_DOMAIN/.well-known/oauth-authorization-server" \
  | python3 -c 'import json,sys,os
d=json.load(sys.stdin); dom=os.environ["AUTHKIT_DOMAIN"]
checks=[
 ("issuer exact", d.get("issuer")==f"https://{dom}"),
 ("authorization_endpoint", bool(d.get("authorization_endpoint"))),
 ("token_endpoint", bool(d.get("token_endpoint"))),
 ("S256", "S256" in d.get("code_challenge_methods_supported",[])),
 ("CIMD on", d.get("client_id_metadata_document_supported") is True),
 ("auth method none", "none" in d.get("token_endpoint_auth_methods_supported",[])),
 ("refresh_token grant", "refresh_token" in d.get("grant_types_supported",[])),
 ("jwks_uri", d.get("jwks_uri")==f"https://{dom}/oauth2/jwks"),
]
[print(("PASS " if ok else "FAIL ")+n) for n,ok in checks]'
```

All eight must pass, and the response must come back in **under 10s** (Claude's
discovery timeout). `CIMD on` + `auth method none` together are what make Claude
choose CIMD over DCR — that's step 5 of the source checklist, folded in here.
Also spot-check `/.well-known/openid-configuration` returns 200.

The `jwks_uri` check is not ceremony: `verifyAuthKitBearer` builds
`https://$AUTHKIT_DOMAIN/oauth2/jwks` itself rather than reading it out of this
document (see §5). If AuthKit ever moves the path, that check fails here — before
every token starts failing verification.

### 5. Authorization flow (browser + AS side)

Covers redirect-URI matching, the consent screen, and the code exchange. Run
`claude mcp add` (§3) then trigger login, and confirm:

- The authorization URL carries `client_id`, `code_challenge` + `code_challenge_method=S256`,
  `state`, `redirect_uri`, and `resource=http%3A%2F%2Flocalhost%3A5173%2Fmcp`.
- AuthKit accepts the loopback redirect with the **port ignored**
  (`http://localhost:<random>/callback` and `http://127.0.0.1:<random>/callback`),
  and — for hosted Claude — `https://claude.ai/api/mcp/auth_callback` exactly.
- Consent renders, naming the client.
- `/token` accepts `application/x-www-form-urlencoded` and returns 200 with
  `access_token` + `refresh_token` in under 10s.

AuthKit does **not** advertise `authorization_response_iss_parameter_supported`
(RFC 9207), so no `iss` is expected on the redirect. That's client-side tolerable.

<details>
<summary>Recipe: mint a <code>$TOKEN</code> by hand for steps 6–10</summary>

Steps 6–10 want an access token in `$TOKEN`. Create a Connect application in the
WorkOS dashboard with redirect `http://localhost:8765/callback`, note its
`client_id`, then:

```sh
export CLIENT_ID=client_...
export VERIFIER=$(openssl rand -base64 60 | tr -d '\n=+/' | cut -c1-64)
export CHALLENGE=$(printf %s "$VERIFIER" | openssl dgst -binary -sha256 | openssl base64 | tr '+/' '-_' | tr -d '=')

open "https://$AUTHKIT_DOMAIN/oauth2/authorize?response_type=code&client_id=$CLIENT_ID&redirect_uri=http%3A%2F%2Flocalhost%3A8765%2Fcallback&code_challenge=$CHALLENGE&code_challenge_method=S256&state=xyz&resource=http%3A%2F%2Flocalhost%3A5173%2Fmcp"

nc -l 8765          # read ?code=... off the request line, then Ctrl-C
export CODE=...

export TOKEN=$(curl -sS -X POST "https://$AUTHKIT_DOMAIN/oauth2/token" \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  -d grant_type=authorization_code -d "client_id=$CLIENT_ID" -d "code=$CODE" \
  -d "code_verifier=$VERIFIER" -d 'redirect_uri=http://localhost:8765/callback' \
  -d "resource=$BASE/mcp" | python3 -c 'import json,sys;print(json.load(sys.stdin)["access_token"])')
```

A hand-created app never uses the default Resource Indicator, so `resource` must
be sent explicitly on **both** the authorize and token requests.

</details>

### 6. Token audience

A JWT is `header.payload.signature` — `alg` lives in segment 0, the claims in
segment 1. Decode both:

```sh
python3 -c 'import base64,json,os
d=lambda s: json.loads(base64.urlsafe_b64decode(s + "="*(-len(s)%4)))
h,p = os.environ["TOKEN"].split(".")[:2]
print("header:", json.dumps(d(h),indent=2))
print("claims:", json.dumps(d(p),indent=2))'
```

From **claims**: assert `aud` == the PRM `resource` (`http://localhost:5173/mcp`),
`iss` == `https://$AUTHKIT_DOMAIN`, `sub` is a `user_…` id, `exp` present. If `aud`
is a `client_…` value, the Resource Indicator isn't configured — go back to §2c.

From **header**: assert `alg` is `RS256`. The Worker pins RS256 and will reject
anything else — this is the live confirmation the code comment in `bearer.ts`
asks for.

### 7. Authenticated request succeeds

```sh
curl -sS -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

Assert 200 and **14** tools: `create_exercise`, `delete_set`, `delete_workout`,
`finish_workout`, `get_active_workout`, `get_exercise_history`, `get_lifetime_stats`,
`get_profile`, `get_workout`, `list_exercises`, `list_workouts`, `log_set`,
`start_workout`, `update_set`. Then confirm in Claude Code: `/mcp` shows
`workouts` as `connected` with a tool count of 14.

### 8. Audience rejection (negative)

Mint a token with `resource=https://<worker-subdomain>.workers.dev/mcp` (or any
other configured indicator) and present it to localhost:

```sh
curl -sS -o /dev/null -w '%{http_code}\n' -X POST "$BASE/mcp" \
  -H "Authorization: Bearer $OTHER_AUD_TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

Assert **401**, not 200. A token minted for a different resource must never be
accepted — the spec's "MUST validate the token was issued specifically for them
as audience".

### 9. Expiry and refresh

AuthKit access tokens are `expires_in: 3600`. Replay a stale token:

```sh
curl -sS -i -X POST "$BASE/mcp" -H "Authorization: Bearer $EXPIRED_TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' | head -20
```

Assert 401 + the `WWW-Authenticate` challenge. Refresh is entirely client-side —
the Worker never sees a refresh token. On the client side, confirm Claude Code
refreshes and retries rather than dropping the connection (it refreshes reactively
on 401 and proactively up to 5 min before expiry, with a 30s timeout).

### 10. Transport hygiene

```sh
curl -sS -o /dev/null -w 'GET   no-token: %{http_code}\n' -X GET "$BASE/mcp"
curl -sS -o /dev/null -w 'GET      token: %{http_code}\n' -X GET -H "Authorization: Bearer $TOKEN" "$BASE/mcp"
curl -sS -o /dev/null -w 'DELETE   token: %{http_code}\n' -X DELETE -H "Authorization: Bearer $TOKEN" "$BASE/mcp"
```

The bearer gate runs before the MCP handler and covers every method, so
`GET no-token` is **401**. With a valid token the SDK handler answers the
session-era GET/DELETE with **405**. Confirm both.

Origin validation (403 on an invalid `Origin`) is **not implemented** in v1 — see
the gaps in §5. Note the result here rather than treating it as a pass.

### 11. Reachability (production only)

After deploy, confirm both the Worker host **and** `$AUTHKIT_DOMAIN` are reachable
from Anthropic's egress range `160.79.104.0/21`. A WAF in front of the IdP breaks
the flow even when the MCP server itself is reachable. Easiest check: add the
connector on claude.ai and watch it complete the flow.

Then re-run steps 1, 2, 3 and 7 with `export BASE=https://<deployed-origin>`:
asset routing (`run_worker_first`) is evaluated by a different code path in
production than under `vite dev`, so `/mcp` and `/.well-known/*` passing locally
does not prove they aren't swallowed by the SPA fallback once deployed.

### Skipped: scope step-up

Source-checklist step 12 (403 + `error="insufficient_scope"` + re-consent) does
not apply. v1 has **no scopes** — PRM publishes `scopes_supported: []`, and AuthKit
has no per-tool scope story today (its AS metadata advertises only
`email`/`offline_access`/`openid`/`profile`, and dynamically-registered apps come
back with `"scopes": []`). Authorization is all-or-nothing per user: a valid token
for this resource reaches every tool, scoped to that user's own rows by `sub`.

## 5. Decisions and known gaps

**Workout notes are API-only — no MCP note tool in v1.** This is a deliberate
parity gap, not an oversight. `PATCH /api/workouts/:id` with `{ note }` is the
only way to write a workout note; there is no corresponding MCP tool and none of
the 14 tools accepts a `note` argument. Notes are still **readable** over MCP —
they ride along in every workout summary (`list_workouts`, `get_workout`,
`start_workout`, `finish_workout`). Rationale: notes are free-text prose a lifter
types about how a session felt, and letting a model author them turns its
inferences into first-person history that later reads as the lifter's own words.
Revisit only with a deliberate decision, not as a "complete the parity" cleanup.

**Spec-era support — resolve before finalizing criteria.** Verbatim from the
client research:

> (a) Anthropic's published auth-spec support stops at `2025-11-25`, so a
> 2026-07-28-only server (no `initialize`, mandatory `Mcp-*` headers) may not
> connect — build the server to accept both eras until confirmed.

The bundled `@modelcontextprotocol/server` handler decides which eras it answers;
step 7 of the checklist is the live confirmation that Claude Code's chosen era is
one of them.

> (b) WorkOS AuthKit ships with both CIMD and DCR **off by default**; enabling
> CIMD is the minimum required action for Claude.

**No Origin validation.** The 2026-07-28 transport requires `403` on an invalid
`Origin`. The Worker doesn't check it. Low risk today — `/mcp` is bearer-gated and
sets no cookies, so there's no ambient authority for a hostile page to ride — but
it's a spec gap.

**No CORS headers on `/mcp` or the well-knowns.** Fine for Claude Code (a native
client) and claude.ai (server-side fetch from Anthropic egress); it would block a
browser-based MCP client, which can't read `WWW-Authenticate` without
`access-control-expose-headers` and therefore can't discover the AS at all.

**Stateless per request.** A fresh `McpServer` is built per request, closed over
the bearer-verified `sub`, so nothing leaks between users. No `Mcp-Session-Id`, no
GET event stream, no resumability.

**Two independent credentials.** `/api/*` uses the sealed WorkOS cookie session;
`/mcp` uses an AuthKit JWT. Neither is accepted in place of the other — a valid
browser session gets a 401 at `/mcp`.

## Sources

- [WorkOS AuthKit — Model Context Protocol](https://workos.com/docs/authkit/mcp)
- [WorkOS Connect — OAuth](https://workos.com/docs/authkit/connect/oauth) · [verifying tokens](https://workos.com/docs/authkit/connect/oauth/verifying-tokens) · [environments](https://workos.com/docs/authkit/environments)
- [MCP 2026-07-28 authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization) · [client registration](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration) · [AS discovery](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/authorization-server-discovery) · [Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http)
- [Claude connector authentication](https://claude.com/docs/connectors/building/authentication) · [Claude Code MCP](https://code.claude.com/docs/en/mcp) · [custom connectors](https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp)
