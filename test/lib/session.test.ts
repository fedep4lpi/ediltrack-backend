import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import {
  DEFAULT_SLIDING_RENEWAL_INTERVAL_MS,
  HALF_SESSION_TTL_MS,
  PROD_SESSION_COOKIE_NAME,
  SESSION_COOKIE_BASE_NAME,
  SESSION_TTL_MS,
  SESSION_TTL_SECONDS,
  generateSessionToken,
  getSessionCookieName,
  hashSessionToken,
  shouldRenewSession
} from '../../src/lib/session.ts'

test('generateSessionToken creates unique >=32-byte random tokens and SHA-256 hex hashes', () => {
  const tokens = new Set<string>()
  for (let i = 0; i < 20; i++) {
    const token = generateSessionToken()
    assert.ok(Buffer.from(token, 'base64url').length >= 32)
    tokens.add(token)
  }
  assert.equal(tokens.size, 20)

  const sample = 'sample-opaque-token'
  const hash1 = hashSessionToken(sample)
  const hash2 = hashSessionToken(sample)
  assert.equal(hash1, hash2)
  assert.match(hash1, /^[a-f0-9]{64}$/)
  assert.notEqual(hash1, sample)
})

test('session cookie constants and cookie name resolution match dev and prod (__Host-)', () => {
  assert.equal(SESSION_TTL_SECONDS, 7_776_000)
  assert.equal(getSessionCookieName(false), SESSION_COOKIE_BASE_NAME)
  assert.equal(getSessionCookieName(true), PROD_SESSION_COOKIE_NAME)
})

test('shouldRenewSession respects 24h inactivity interval and 45-day half-TTL boundary', () => {
  const now = 1_700_000_000_000
  const freshSession = {
    lastSeenAt: now - (DEFAULT_SLIDING_RENEWAL_INTERVAL_MS - 1),
    expiresAt: now + SESSION_TTL_MS - 1000
  }
  assert.equal(shouldRenewSession(freshSession, now), false)

  const pastLastSeenThreshold = {
    lastSeenAt: now - DEFAULT_SLIDING_RENEWAL_INTERVAL_MS,
    expiresAt: now + SESSION_TTL_MS - 1000
  }
  assert.equal(shouldRenewSession(pastLastSeenThreshold, now), true)

  const nearHalfLife = {
    lastSeenAt: now - 1000,
    expiresAt: now + HALF_SESSION_TTL_MS
  }
  assert.equal(shouldRenewSession(nearHalfLife, now), true)
})
