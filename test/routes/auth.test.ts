import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import { getDatabase } from '../../src/lib/schema.ts'
import {
  SESSION_TTL_MS,
  SESSION_TTL_SECONDS,
  hashSessionToken
} from '../../src/lib/session.ts'
import {
  build,
  createTestUser,
  getSetCookieHeader,
  loginAndGetCookie
} from '../helper.ts'

test('login sets opaque HttpOnly cookie, stores only SHA-256 token_hash and user_agent, and returns user info', async (t) => {
  const fixedNow = 1_700_000_000_000
  const app = await build(t, {
    auth: {
      now: () => fixedNow
    }
  })

  const user = await createTestUser(app, {
    nomeUtente: 'Marco Neri',
    username: 'm.neri',
    password: 'Segreta!2026',
    role: 'operaio'
  })

  const res = await app.inject({
    method: 'POST',
    url: '/auth/login',
    headers: {
      'user-agent': 'EdiltrackMobile/1.0'
    },
    payload: {
      username: user.username,
      password: user.password
    }
  })

  assert.equal(res.statusCode, 200)
  const body = JSON.parse(res.payload) as {
    user: { id: number, nomeUtente: string, username: string, role: string }
    token?: unknown
  }

  assert.deepEqual(body, {
    user: {
      id: user.id,
      nomeUtente: 'Marco Neri',
      username: 'm.neri',
      role: 'operaio'
    }
  })
  assert.equal(body.token, undefined)

  const setCookie = getSetCookieHeader(res)
  assert.ok(setCookie.startsWith('ediltrack_session='))
  assert.ok(setCookie.includes('HttpOnly'))
  assert.ok(setCookie.includes('SameSite=Lax'))
  assert.ok(setCookie.includes('Path=/'))
  assert.ok(setCookie.includes(`Max-Age=${SESSION_TTL_SECONDS}`))
  assert.equal(setCookie.includes('Domain='), false)

  const rawToken = setCookie.split(';')[0].split('=')[1]
  assert.ok(Buffer.from(rawToken, 'base64url').length >= 32)
  const expectedHash = hashSessionToken(rawToken)

  const plaintextMatch = getDatabase(app)
    .prepare('SELECT token_hash FROM sessions WHERE token_hash = ?')
    .get(rawToken)
  assert.equal(plaintextMatch, undefined)

  const dbRow = getDatabase(app)
    .prepare(
      'SELECT token_hash, user_id, expires_at, last_seen_at, created_at, user_agent FROM sessions WHERE token_hash = ?'
    )
    .get(expectedHash) as {
      token_hash: string
      user_id: number
      expires_at: number
      last_seen_at: number
      created_at: number
      user_agent: string | null
    } | undefined

  assert.deepEqual(dbRow ? { ...dbRow } : undefined, {
    token_hash: expectedHash,
    user_id: user.id,
    expires_at: fixedNow + SESSION_TTL_MS,
    last_seen_at: fixedNow,
    created_at: fixedNow,
    user_agent: 'EdiltrackMobile/1.0'
  })
})

test('login rejects wrong password, unknown user, inactive user, and invalid payloads', async (t) => {
  const app = await build(t)
  await createTestUser(app, { username: 'active.user', password: 'CorrectPassword1!', isActive: true })
  await createTestUser(app, { username: 'disabled.user', password: 'CorrectPassword1!', isActive: false })

  const wrongPasswordRes = await app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { username: 'active.user', password: 'WrongPassword!' }
  })
  assert.equal(wrongPasswordRes.statusCode, 401)
  assert.equal(wrongPasswordRes.headers['set-cookie'], undefined)

  const unknownUserRes = await app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { username: 'nobody', password: 'CorrectPassword1!' }
  })
  assert.equal(unknownUserRes.statusCode, 401)

  const inactiveUserRes = await app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { username: 'disabled.user', password: 'CorrectPassword1!' }
  })
  assert.equal(inactiveUserRes.statusCode, 401)

  const invalidPayloadRes = await app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { username: '', password: '123' }
  })
  assert.equal(invalidPayloadRes.statusCode, 400)
})

test('sliding expiration renews only after threshold and clears expired or deactivated sessions', async (t) => {
  let currentNow = 1_700_000_000_000
  const app = await build(t, {
    auth: {
      now: () => currentNow
    }
  })

  const user = await createTestUser(app, { username: 'sliding.user', password: 'Password123!' })
  const { cookieHeader, token } = await loginAndGetCookie(app, user.username, user.password)
  const tokenHash = hashSessionToken(token)

  // Request 1 hour later: should NOT renew or send Set-Cookie
  currentNow += 60 * 60 * 1000
  const earlyRes = await app.inject({
    method: 'GET',
    url: '/auth/me',
    headers: { cookie: cookieHeader }
  })
  assert.equal(earlyRes.statusCode, 200)
  assert.equal(earlyRes.headers['set-cookie'], undefined)

  const beforeRow = getDatabase(app)
    .prepare('SELECT expires_at, last_seen_at FROM sessions WHERE token_hash = ?')
    .get(tokenHash) as { expires_at: number, last_seen_at: number }
  assert.equal(beforeRow.last_seen_at, 1_700_000_000_000)

  // Request 25 hours after login: SHOULD renew expires_at, last_seen_at and Set-Cookie
  currentNow = 1_700_000_000_000 + 25 * 60 * 60 * 1000
  const renewedRes = await app.inject({
    method: 'GET',
    url: '/auth/me',
    headers: { cookie: cookieHeader }
  })
  assert.equal(renewedRes.statusCode, 200)
  const renewedSetCookie = getSetCookieHeader(renewedRes)
  assert.ok(renewedSetCookie.includes(`Max-Age=${SESSION_TTL_SECONDS}`))
  assert.ok(renewedSetCookie.startsWith(`ediltrack_session=${token};`))

  const afterRow = getDatabase(app)
    .prepare('SELECT expires_at, last_seen_at FROM sessions WHERE token_hash = ?')
    .get(tokenHash) as { expires_at: number, last_seen_at: number }
  assert.equal(afterRow.last_seen_at, currentNow)
  assert.equal(afterRow.expires_at, currentNow + SESSION_TTL_MS)

  // Advance clock beyond 90 days of inactivity: session must be rejected and lazily deleted
  currentNow += SESSION_TTL_MS + 1000
  const expiredRes = await app.inject({
    method: 'GET',
    url: '/auth/me',
    headers: { cookie: cookieHeader }
  })
  assert.equal(expiredRes.statusCode, 401)
  const expiredSetCookie = getSetCookieHeader(expiredRes)
  assert.ok(expiredSetCookie.includes('Max-Age=0'))

  const deletedRow = getDatabase(app)
    .prepare('SELECT token_hash FROM sessions WHERE token_hash = ?')
    .get(tokenHash)
  assert.equal(deletedRow, undefined)
})

test('deactivating a user invalidates existing sessions on next request', async (t) => {
  const app = await build(t)
  const user = await createTestUser(app, { username: 'deactivate.me', password: 'Password123!' })
  const { cookieHeader } = await loginAndGetCookie(app, user.username, user.password)

  getDatabase(app).prepare('UPDATE utente SET is_active = 0 WHERE id_utente = ?').run(user.id)

  const res = await app.inject({
    method: 'GET',
    url: '/auth/me',
    headers: { cookie: cookieHeader }
  })
  assert.equal(res.statusCode, 401)
  assert.ok(getSetCookieHeader(res).includes('Max-Age=0'))

  const count = getDatabase(app)
    .prepare('SELECT COUNT(*) AS count FROM sessions WHERE user_id = ?')
    .get(user.id) as { count: number }
  assert.equal(count.count, 0)
})

test('invalid cookie token clears cookie and returns 401', async (t) => {
  const app = await build(t)

  const res = await app.inject({
    method: 'GET',
    url: '/auth/me',
    headers: { cookie: 'ediltrack_session=non-existent-token' }
  })
  assert.equal(res.statusCode, 401)
  assert.ok(getSetCookieHeader(res).includes('Max-Age=0'))
})

test('cookie parser handles multiple cookies and empty session cookie values', async (t) => {
  const app = await build(t)
  const user = await createTestUser(app, { username: 'multi.cookie', password: 'Password123!' })
  const { cookieHeader } = await loginAndGetCookie(app, user.username, user.password)

  const multiRes = await app.inject({
    method: 'GET',
    url: '/auth/me',
    headers: { cookie: `foo=bar; ${cookieHeader}; theme=dark` }
  })
  assert.equal(multiRes.statusCode, 200)

  const emptyRes = await app.inject({
    method: 'GET',
    url: '/auth/me',
    headers: { cookie: 'ediltrack_session=' }
  })
  assert.equal(emptyRes.statusCode, 401)
  assert.equal(emptyRes.headers['set-cookie'], undefined)
})

test('logout deletes only current session and logout-all revokes all sessions for current user', async (t) => {
  const app = await build(t)
  const user1 = await createTestUser(app, { username: 'user.one', password: 'Password123!' })
  const user2 = await createTestUser(app, { username: 'user.two', password: 'Password123!' })

  const u1SessA = await loginAndGetCookie(app, user1.username, user1.password, 'Browser A')
  const u1SessB = await loginAndGetCookie(app, user1.username, user1.password, 'Browser B')
  const u1SessC = await loginAndGetCookie(app, user1.username, user1.password, 'Browser C')
  const u2Sess = await loginAndGetCookie(app, user2.username, user2.password, 'User2 Browser')

  // Logout session A -> only session A is removed
  const logoutRes = await app.inject({
    method: 'POST',
    url: '/auth/logout',
    headers: { cookie: u1SessA.cookieHeader }
  })
  assert.equal(logoutRes.statusCode, 204)
  assert.ok(getSetCookieHeader(logoutRes).includes('Max-Age=0'))

  const u1ARetry = await app.inject({
    method: 'GET',
    url: '/auth/me',
    headers: { cookie: u1SessA.cookieHeader }
  })
  assert.equal(u1ARetry.statusCode, 401)

  const u1BCheck = await app.inject({
    method: 'GET',
    url: '/auth/me',
    headers: { cookie: u1SessB.cookieHeader }
  })
  assert.equal(u1BCheck.statusCode, 200)

  // Logout-all from session B -> revokes B and C, leaves user2 untouched
  const logoutAllRes = await app.inject({
    method: 'POST',
    url: '/auth/logout-all',
    headers: { cookie: u1SessB.cookieHeader }
  })
  assert.equal(logoutAllRes.statusCode, 200)
  assert.deepEqual(JSON.parse(logoutAllRes.payload), { revokedSessions: 2 })
  assert.ok(getSetCookieHeader(logoutAllRes).includes('Max-Age=0'))

  for (const sess of [u1SessB, u1SessC]) {
    const check = await app.inject({
      method: 'GET',
      url: '/auth/me',
      headers: { cookie: sess.cookieHeader }
    })
    assert.equal(check.statusCode, 401)
  }

  const u2Check = await app.inject({
    method: 'GET',
    url: '/auth/me',
    headers: { cookie: u2Sess.cookieHeader }
  })
  assert.equal(u2Check.statusCode, 200)
})

test('production cookieSecure mode uses __Host- prefix, Secure attribute, and no Domain', async (t) => {
  let currentNow = 1_700_000_000_000
  const app = await build(t, {
    auth: {
      cookieSecure: true,
      now: () => currentNow
    }
  })

  const user = await createTestUser(app, { username: 'prod.user', password: 'Password123!' })
  const { cookieHeader, setCookieHeader } = await loginAndGetCookie(app, user.username, user.password)

  assert.ok(setCookieHeader.startsWith('__Host-ediltrack_session='))
  assert.ok(setCookieHeader.includes('HttpOnly'))
  assert.ok(setCookieHeader.includes('SameSite=Lax'))
  assert.ok(setCookieHeader.includes('Path=/'))
  assert.ok(setCookieHeader.includes(`Max-Age=${SESSION_TTL_SECONDS}`))
  assert.ok(setCookieHeader.includes('Secure'))
  assert.equal(setCookieHeader.includes('Domain='), false)

  // Sliding renewal preserves __Host- and Secure
  currentNow += 25 * 60 * 60 * 1000
  const meRes = await app.inject({
    method: 'GET',
    url: '/auth/me',
    headers: { cookie: cookieHeader }
  })
  assert.equal(meRes.statusCode, 200)
  const renewedCookie = getSetCookieHeader(meRes)
  assert.ok(renewedCookie.startsWith('__Host-ediltrack_session='))
  assert.ok(renewedCookie.includes('Secure'))
  assert.equal(renewedCookie.includes('Domain='), false)

  // Logout clears __Host- cookie with Secure and Max-Age=0
  const logoutRes = await app.inject({
    method: 'POST',
    url: '/auth/logout',
    headers: { cookie: cookieHeader }
  })
  assert.equal(logoutRes.statusCode, 204)
  const clearedCookie = getSetCookieHeader(logoutRes)
  assert.ok(clearedCookie.startsWith('__Host-ediltrack_session=;'))
  assert.ok(clearedCookie.includes('Max-Age=0'))
  assert.ok(clearedCookie.includes('Secure'))
})

test('cleanupExpiredSessions and periodic timer remove expired sessions while keeping valid ones', async (t) => {
  let currentNow = 1_700_000_000_000
  const app = await build(t, {
    auth: {
      now: () => currentNow,
      cleanupIntervalMs: 25
    }
  })

  const user = await createTestUser(app, { username: 'cleanup.user', password: 'Password123!' })
  const valid = app.auth.createSession(user.id, 'valid-agent')
  const expired = app.auth.createSession(user.id, 'expired-agent')

  // Force one session to already be expired
  getDatabase(app)
    .prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?')
    .run(currentNow - 1, expired.session.tokenHash)

  // Wait briefly for the periodic cleanup timer to fire
  await new Promise((resolve) => setTimeout(resolve, 75))

  const expiredRow = getDatabase(app)
    .prepare('SELECT token_hash FROM sessions WHERE token_hash = ?')
    .get(expired.session.tokenHash)
  assert.equal(expiredRow, undefined)

  const validRow = getDatabase(app)
    .prepare('SELECT token_hash FROM sessions WHERE token_hash = ?')
    .get(valid.session.tokenHash)
  assert.ok(validRow)

  // Direct call also cleans up newly expired sessions
  currentNow += SESSION_TTL_MS + 100
  const deleted = app.auth.cleanupExpiredSessions()
  assert.equal(deleted, 1)
})

test('bootstrapped superadmin can log in and receives role superadmin', async (t) => {
  const app = await build(t, {
    bootstrapEnv: {
      SUPERADMIN_USERNAME: 'boot.super',
      SUPERADMIN_PASSWORD: 'BootSuperPassword1!',
      SUPERADMIN_NAME: 'Capo Supremo'
    }
  })

  const res = await app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: {
      username: 'boot.super',
      password: 'BootSuperPassword1!'
    }
  })

  assert.equal(res.statusCode, 200)
  assert.deepEqual(JSON.parse(res.payload), {
    user: {
      id: 1,
      nomeUtente: 'Capo Supremo',
      username: 'boot.super',
      role: 'superadmin'
    }
  })
})
