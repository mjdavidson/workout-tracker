import type { Context } from 'hono'
import { deleteCookie, setCookie } from 'hono/cookie'

export const SESSION_COOKIE = 'wos-session'
export const STATE_COOKIE = 'wos-state'

const base = { path: '/', httpOnly: true, secure: true, sameSite: 'Lax' as const }

export function setSessionCookie(c: Context, value: string): void {
  setCookie(c, SESSION_COOKIE, value, { ...base, maxAge: 60 * 60 * 24 * 30 })
}
export function clearSessionCookie(c: Context): void {
  deleteCookie(c, SESSION_COOKIE, { path: '/', secure: true })
}
export function setStateCookie(c: Context, value: string): void {
  setCookie(c, STATE_COOKIE, value, { ...base, maxAge: 600 })
}
