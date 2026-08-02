/**
 * RFC 9728 protected-resource metadata: it tells an MCP client which
 * authorization server issues tokens for this resource. Origin-derived so the
 * same Worker is correct on localhost, a preview URL, and production.
 */
export function protectedResourceMetadata(origin: string, env: Env) {
  return {
    resource: `${origin}/mcp`,
    authorization_servers: [`https://${env.AUTHKIT_DOMAIN}`],
    bearer_methods_supported: ['header'],
    scopes_supported: [],
  }
}

/** The 401 challenge that points clients at the metadata document above. */
export function wwwAuthenticate(origin: string): string {
  return [
    'Bearer error="invalid_token"',
    'error_description="Authorization needed"',
    `resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
  ].join(', ')
}
