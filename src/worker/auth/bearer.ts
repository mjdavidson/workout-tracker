/**
 * Verifies an MCP bearer token. Separate from SessionVerifier: `/mcp` clients
 * send an AuthKit-issued JWT in `Authorization`, never the cookie session.
 *
 * `resourceUrl` is the canonical `<origin>/mcp` the token's `aud` must match.
 * Returns null for missing/invalid/expired/wrong-audience tokens → 401.
 * The real JWKS-backed implementation arrives in Task 2.
 */
export type BearerVerifier = (
  authHeader: string | undefined,
  env: Env,
  resourceUrl: string,
) => Promise<{ userId: string } | null>
