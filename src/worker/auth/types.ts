export interface SessionUser {
  id: string
  email: string
  name: string | null
}

export interface VerifyResult {
  user: SessionUser
  /** New sealed cookie value when the session was refreshed mid-request. */
  refreshedCookie?: string
}

/** Returns null when the cookie is missing/invalid/expired → 401. */
export type SessionVerifier = (
  sessionCookie: string | undefined,
  env: Env,
) => Promise<VerifyResult | null>
