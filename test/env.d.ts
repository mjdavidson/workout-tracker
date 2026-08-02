declare namespace Cloudflare {
  interface Env {
    TEST_MIGRATIONS: import('cloudflare:test').D1Migration[]
    WORKOS_API_KEY: string
    WORKOS_CLIENT_ID: string
    WORKOS_COOKIE_PASSWORD: string
    AUTHKIT_DOMAIN: string
  }
}
