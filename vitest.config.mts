import path from 'node:path'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-pool-workers'
import { defineConfig } from 'vitest/config'

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(import.meta.dirname, 'migrations'))

  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            // Dummy WorkOS config so /auth/login etc. are testable offline.
            WORKOS_API_KEY: 'sk_test_dummy',
            WORKOS_CLIENT_ID: 'client_test_dummy',
            WORKOS_COOKIE_PASSWORD: 'test-cookie-password-32-chars-min!!',
            AUTHKIT_DOMAIN: 'test.authkit.app',
          },
        },
      }),
    ],
    test: {
      setupFiles: ['./test/apply-migrations.ts'],
      include: ['test/**/*.test.ts'],
      // A spy left installed by a failing assertion must not leak into the next test.
      restoreMocks: true,
    },
  }
})
