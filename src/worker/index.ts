import { createApp } from './app'
import { verifyWorkOSSession } from './auth/workos'

// Bearer verifier is a stub until Task 2 wires the real AuthKit JWKS check:
// every /mcp request 401s with the challenge header for now.
export default createApp(verifyWorkOSSession, async () => null)
