// Secrets are not in wrangler.jsonc, so `wrangler types` can't emit them.
// Both shapes need them, and augmenting one does NOT augment the other:
// wrangler generates `interface Env extends __BaseEnv_Env {}` (what worker code
// sees) alongside `Cloudflare.Env` (what `env` from 'cloudflare:workers' is).
interface WorkOSSecrets {
  WORKOS_API_KEY: string
  WORKOS_CLIENT_ID: string
  WORKOS_COOKIE_PASSWORD: string
  /** AuthKit hostname, e.g. "example-staging.authkit.app" — the MCP authorization server. */
  AUTHKIT_DOMAIN: string
}

declare namespace Cloudflare {
  interface Env extends WorkOSSecrets {}
}

interface Env extends WorkOSSecrets {}
