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
    })
    if (typeof payload.sub !== 'string' || !payload.sub) return null
    return { userId: payload.sub }
  } catch {
    return null
  }
}
