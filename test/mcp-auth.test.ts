import { env } from 'cloudflare:workers'
import { createLocalJWKSet, exportJWK, exportSPKI, generateKeyPair, SignJWT } from 'jose'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { _setJwksForTests, verifyAuthKitBearer } from '../src/worker/auth/bearer'
import worker from '../src/worker/index'

// The real verifier fetches the AuthKit JWKS over the network, which is
// unreachable in vitest. Tests mint their own RS256 pair and install it through
// the module's test seam, so everything below exercises the production path
// (signature, iss, aud, exp, sub) against a key set we control.
const KID = 'test-signing-key'
const ORIGIN = 'http://localhost'
const RESOURCE = `${ORIGIN}/mcp`
const ISSUER = `https://${env.AUTHKIT_DOMAIN}`
const SUB = 'user_01AUTHKIT'

const wwwAuthFor = (origin: string) =>
  `Bearer error="invalid_token", error_description="Authorization needed", `
  + `resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`

let keys: Awaited<ReturnType<typeof generateKeyPair>>
let localJwks: ReturnType<typeof createLocalJWKSet>

beforeAll(async () => {
  keys = await generateKeyPair('RS256', { extractable: true })
  const jwk = await exportJWK(keys.publicKey)
  localJwks = createLocalJWKSet({ keys: [{ ...jwk, kid: KID, alg: 'RS256' }] })
})

beforeEach(() => {
  _setJwksForTests(localJwks)
})

// Reset the seam so no other suite inherits a locally-minted key set.
afterEach(() => {
  _setJwksForTests(undefined)
})

type Claims = {
  iss?: string
  aud?: string | string[]
  sub?: string
  expiresIn?: number
  kid?: string
}

async function mint({ iss = ISSUER, aud = RESOURCE, sub = SUB, expiresIn = 300, kid = KID }: Claims = {}) {
  const now = Math.floor(Date.now() / 1000)
  const jwt = new SignJWT({})
    .setProtectedHeader({ alg: 'RS256', kid })
    .setIssuedAt(now - 10)
    .setIssuer(iss)
    .setAudience(aud)
    .setExpirationTime(now + expiresIn)
  if (sub) jwt.setSubject(sub)
  return jwt.sign(keys.privateKey)
}

/** A well-formed JSON-RPC envelope, so a pass through the gate reaches the MCP handler. */
const RPC_HEADERS = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }
const RPC_BODY = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })

const postMcp = (token: string | undefined, overrides: Partial<Env> = {}) =>
  worker.request(
    '/mcp',
    {
      method: 'POST',
      headers: token ? { ...RPC_HEADERS, Authorization: token } : RPC_HEADERS,
      body: RPC_BODY,
    },
    { ...env, ...overrides },
  )

describe('verifyAuthKitBearer (unit)', () => {
  it('returns the token subject as the user id', async () => {
    const token = await mint()
    expect(await verifyAuthKitBearer(`Bearer ${token}`, env, RESOURCE)).toEqual({ userId: SUB })
  })

  it('accepts an aud array that contains the resource URL', async () => {
    const token = await mint({ aud: ['https://other.example/mcp', RESOURCE] })
    expect(await verifyAuthKitBearer(`Bearer ${token}`, env, RESOURCE)).toEqual({ userId: SUB })
  })

  it('rejects a token whose aud is a different resource', async () => {
    const token = await mint({ aud: 'https://tracker.example.com/mcp' })
    expect(await verifyAuthKitBearer(`Bearer ${token}`, env, RESOURCE)).toBeNull()
  })

  it('rejects a token from a different issuer', async () => {
    const token = await mint({ iss: 'https://evil.authkit.app' })
    expect(await verifyAuthKitBearer(`Bearer ${token}`, env, RESOURCE)).toBeNull()
  })

  it('rejects an expired token', async () => {
    const token = await mint({ expiresIn: -60 })
    expect(await verifyAuthKitBearer(`Bearer ${token}`, env, RESOURCE)).toBeNull()
  })

  it('rejects a token signed by an unknown key', async () => {
    const other = await generateKeyPair('RS256', { extractable: true })
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: KID })
      .setIssuedAt().setIssuer(ISSUER).setAudience(RESOURCE).setSubject(SUB)
      .setExpirationTime('5m')
      .sign(other.privateKey)
    expect(await verifyAuthKitBearer(`Bearer ${token}`, env, RESOURCE)).toBeNull()
  })

  it('rejects a token with no sub claim', async () => {
    const token = await mint({ sub: '' })
    expect(await verifyAuthKitBearer(`Bearer ${token}`, env, RESOURCE)).toBeNull()
  })

  it('rejects a missing header and non-Bearer schemes', async () => {
    const token = await mint()
    expect(await verifyAuthKitBearer(undefined, env, RESOURCE)).toBeNull()
    expect(await verifyAuthKitBearer(`Basic ${token}`, env, RESOURCE)).toBeNull()
    expect(await verifyAuthKitBearer('Bearer', env, RESOURCE)).toBeNull()
  })

  it('logs the failure kind but never the token or its claims', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const token = await mint({ expiresIn: -60 })
    expect(await verifyAuthKitBearer(`Bearer ${token}`, env, RESOURCE)).toBeNull()
    // A JWKS outage must be distinguishable from a bad token in the logs...
    expect(warn).toHaveBeenCalledWith('bearer verify failed:', 'JWTExpired')
    // ...without the log itself becoming a credential leak.
    expect(JSON.stringify(warn.mock.calls)).not.toContain(token)
    expect(JSON.stringify(warn.mock.calls)).not.toContain(SUB)
    warn.mockRestore()
  })
})

describe('/mcp with the real verifier wired (worker default export)', () => {
  it('lets a valid AuthKit token past the gate', async () => {
    const res = await postMcp(`Bearer ${await mint()}`)
    expect(res.status).not.toBe(401)
    expect(res.status).toBe(200) // the mounted MCP handler answered
  })

  it('401s a token minted for a different audience', async () => {
    const res = await postMcp(`Bearer ${await mint({ aud: 'https://tracker.example.com/mcp' })}`)
    expect(res.status).toBe(401)
    expect(res.headers.get('WWW-Authenticate')).toBe(wwwAuthFor(ORIGIN))
  })

  it('401s a token from a foreign issuer', async () => {
    const res = await postMcp(`Bearer ${await mint({ iss: 'https://evil.authkit.app' })}`)
    expect(res.status).toBe(401)
  })

  it('401s an expired token', async () => {
    const res = await postMcp(`Bearer ${await mint({ expiresIn: -60 })}`)
    expect(res.status).toBe(401)
  })

  it('401s with the challenge header when no token is sent', async () => {
    const res = await postMcp(undefined)
    expect(res.status).toBe(401)
    expect(res.headers.get('WWW-Authenticate')).toBe(wwwAuthFor(ORIGIN))
    expect(await res.json()).toEqual({ error: 'unauthorized' })
  })

  it('checks aud against the requesting origin, not a hardcoded one', async () => {
    const token = await mint({ aud: 'https://tracker.example.com/mcp' })
    const res = await worker.request(
      'https://tracker.example.com/mcp',
      { method: 'POST', headers: { ...RPC_HEADERS, Authorization: `Bearer ${token}` }, body: RPC_BODY },
      env,
    )
    expect(res.status).toBe(200)
  })

  it('401s a token that carries no exp claim (a token that never expires)', async () => {
    // jose only checks exp when it is present, so an AuthKit-signed token minted
    // without one would be valid forever without requiredClaims.
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: KID })
      .setIssuedAt().setIssuer(ISSUER).setAudience(RESOURCE).setSubject(SUB)
      .sign(keys.privateKey) // deliberately no setExpirationTime
    const res = await postMcp(`Bearer ${token}`)
    expect(res.status).toBe(401)
    expect(res.headers.get('WWW-Authenticate')).toBe(wwwAuthFor(ORIGIN))
  })

  it('401s an HS256 token forged with the RSA public key as the HMAC secret', async () => {
    // Canonical alg-confusion attack: the verifying key is public, so if the
    // server honours the header's alg the attacker can mint their own tokens.
    const spki = await exportSPKI(keys.publicKey)
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256', kid: KID })
      .setIssuedAt().setIssuer(ISSUER).setAudience(RESOURCE).setSubject(SUB)
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode(spki))
    const res = await postMcp(`Bearer ${token}`)
    expect(res.status).toBe(401)
  })

  it('500s rather than silently trusting a token when AUTHKIT_DOMAIN is unset', async () => {
    const res = await postMcp(`Bearer ${await mint()}`, { AUTHKIT_DOMAIN: '' })
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'internal error' })
  })
})
