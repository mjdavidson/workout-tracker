import { createApp } from './app'
import { verifyAuthKitBearer } from './auth/bearer'
import { verifyWorkOSSession } from './auth/workos'

// Two independent credentials: the sealed cookie session for /api/*, an AuthKit
// JWT (JWKS-verified, audience-pinned to <origin>/mcp) for /mcp.
export default createApp(verifyWorkOSSession, verifyAuthKitBearer)
