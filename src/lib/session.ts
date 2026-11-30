import { createHash, randomBytes } from 'node:crypto'

export const SESSION_TTL_SECONDS = 7_776_000 // 90 days in seconds
export const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000
export const HALF_SESSION_TTL_MS = Math.floor(SESSION_TTL_MS / 2) // 45 days in ms
export const DEFAULT_SLIDING_RENEWAL_INTERVAL_MS = 24 * 60 * 60 * 1000 // 24 hours in ms

export const SESSION_COOKIE_BASE_NAME = 'ediltrack_session'
export const PROD_SESSION_COOKIE_NAME = `__Host-${SESSION_COOKIE_BASE_NAME}`

const TOKEN_RANDOM_BYTES = 32

/**
 * Generates a cryptographically secure opaque session token (256 bits).
 */
export function generateSessionToken (): string {
  return randomBytes(TOKEN_RANDOM_BYTES).toString('base64url')
}

/**
 * Computes the SHA-256 hex digest of a session token for database storage and lookup.
 */
export function hashSessionToken (token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

/**
 * Returns the cookie name, using the `__Host-` prefix when Secure is active.
 */
export function getSessionCookieName (secure: boolean): string {
  return secure ? PROD_SESSION_COOKIE_NAME : SESSION_COOKIE_BASE_NAME
}

/**
 * Determines whether an active session should have its sliding expiration window renewed.
 */
export function shouldRenewSession (
  session: { expiresAt: number, lastSeenAt: number },
  now: number,
  renewalIntervalMs: number = DEFAULT_SLIDING_RENEWAL_INTERVAL_MS
): boolean {
  const elapsedSinceLastSeen = now - session.lastSeenAt
  const remainingUntilExpiry = session.expiresAt - now

  return (
    elapsedSinceLastSeen >= renewalIntervalMs ||
    remainingUntilExpiry <= HALF_SESSION_TTL_MS
  )
}
