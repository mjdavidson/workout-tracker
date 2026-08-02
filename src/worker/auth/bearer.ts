import { createRemoteJWKSet, jwtVerify } from 'jose'
import type { JWTVerifyGetKey } from 'jose'

/**
 * Verifies an MCP bearer token. Separate from SessionVerifier: `/mcp` clients
 * send an AuthKit-issued JWT in `Authorization`, never the cookie session.
 *
 * `resourceUrl` is the canonical `<origin>/mcp` the token's `aud` must match.
 * Returns null for missing/invalid/expired/wrong-audience tokens → 401.
 */
export type BearerVerifier = (
  authHeader: string | undefined,
  env: Env,
  resourceUrl: string,
) => Promise<{ userId: string } | null>

// Memoized per domain, mirroring getWorkOS: createRemoteJWKSet holds the fetched
// key set plus its cooldown/rotation state, so a fresh one per request would
// re-fetch the JWKS on every call.
let jwksCache: { domain: string; getKey: JWTVerifyGetKey } | undefined
let testJwks: JWTVerifyGetKey | undefined

/** Test seam: the remote JWKS is unreachable offline; tests install a local key set. */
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

  // Misconfiguration, not a bad token: without the domain there is no issuer to
  // pin and no key set to fetch. Fail loudly (500) rather than 401-ing every
  // client or fetching https://undefined/oauth2/jwks.
  if (!env.AUTHKIT_DOMAIN) throw new Error('AUTHKIT_DOMAIN is not configured')

  try {
    const { payload } = await jwtVerify(token, getJwks(env.AUTHKIT_DOMAIN), {
      issuer: `https://${env.AUTHKIT_DOMAIN}`,
      audience: resourceUrl,
      // jose only validates exp when the claim is present, so without this a
      // token minted without one would verify forever.
      requiredClaims: ['exp'],
      // AuthKit's JWKS is RSA/RS256 (openid-configuration advertises
      // id_token_signing_alg_values_supported: ["RS256"]); pinning stops an
      // attacker re-signing with the public key under a symmetric alg.
      // Task 5's acceptance run should confirm the alg on a live access token.
      algorithms: ['RS256'],
    })
    if (typeof payload.sub !== 'string' || !payload.sub) return null
    return { userId: payload.sub }
  } catch (err) {
    // Name only, never the token or payload: a JWKS outage, a DNS failure and a
    // forged token all return null, and without this they are indistinguishable
    // in the logs. (jose's claim-validation errors carry the decoded payload —
    // do not widen this to the message or the error object.)
    console.warn('bearer verify failed:', err instanceof Error ? err.name : 'unknown')
    return null
  }
}
