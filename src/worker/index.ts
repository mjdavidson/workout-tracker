import { createApp } from './app'
import { verifyWorkOSSession } from './auth/workos'

export default createApp(verifyWorkOSSession)
