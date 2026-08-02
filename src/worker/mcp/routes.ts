import { createMcpHandler } from '@modelcontextprotocol/server'
import { Hono } from 'hono'
import type { AppEnv } from '../app'
import type { BearerVerifier } from '../auth/bearer'
import { protectedResourceMetadata, wwwAuthenticate } from './metadata'
import { buildMcpServer } from './server'

export function createMcpRoutes(verifyBearer: BearerVerifier) {
  const mcp = new Hono<AppEnv>()

  // Both paths: clients differ on whether they append the resource path.
  mcp.get('/.well-known/oauth-protected-resource', (c) =>
    c.json(protectedResourceMetadata(new URL(c.req.url).origin, c.env)))
  mcp.get('/.well-known/oauth-protected-resource/mcp', (c) =>
    c.json(protectedResourceMetadata(new URL(c.req.url).origin, c.env)))

  mcp.all('/mcp', async (c) => {
    const origin = new URL(c.req.url).origin
    const auth = await verifyBearer(c.req.header('Authorization'), c.env, `${origin}/mcp`)
    if (!auth) {
      // 401 with the challenge header, never 200-with-isError: clients rely on
      // the status + resource_metadata pointer to start the OAuth dance.
      return c.json({ error: 'unauthorized' }, 401, { 'WWW-Authenticate': wwwAuthenticate(origin) })
    }
    // Stateless: a new server per request, so nothing leaks between users. The
    // handler answers session-era GET/DELETE with its own 405.
    return createMcpHandler(() => buildMcpServer(c.env, auth.userId)).fetch(c.req.raw)
  })

  return mcp
}
