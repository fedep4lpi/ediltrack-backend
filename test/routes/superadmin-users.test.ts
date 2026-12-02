import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import { getDatabase } from '../../src/lib/schema.ts'
import { build, createTestUser, loginAndGetCookie } from '../helper.ts'

const SUPERADMIN_ENV = {
  SUPERADMIN_USERNAME: 'super.capo',
  SUPERADMIN_PASSWORD: 'SuperPassword1!',
  SUPERADMIN_NAME: 'Super Capo'
}

test('superadmin user routes require authentication and superadmin role', async (t) => {
  const app = await build(t, { bootstrapEnv: { ...SUPERADMIN_ENV } })

  const admin = await createTestUser(app, {
    nomeUtente: 'Admin Capo',
    username: 'admin.capo',
    password: 'AdminPassword1!',
    role: 'admin'
  })
  const operaio = await createTestUser(app, {
    nomeUtente: 'Operaio Uno',
    username: 'operaio.uno',
    password: 'OperaioPassword1!',
    role: 'operaio'
  })

  const endpoints: Array<{ method: 'GET' | 'POST' | 'PATCH', url: string, payload?: Record<string, unknown> }> = [
    { method: 'GET', url: '/superadmin/users' },
    {
      method: 'POST',
      url: '/superadmin/users',
      payload: {
        nomeUtente: 'Nuovo',
        username: 'nuovo.user',
        password: 'Password123!'
      }
    },
    {
      method: 'PATCH',
      url: `/superadmin/users/${operaio.id}/status`,
      payload: { isActive: false }
    },
    {
      method: 'PATCH',
      url: `/superadmin/users/${operaio.id}/password`,
      payload: { password: 'NewPassword123!' }
    }
  ]

  for (const endpoint of endpoints) {
    const unauthRes = await app.inject(endpoint)
    assert.equal(unauthRes.statusCode, 401, `Expected 401 on ${endpoint.method} ${endpoint.url}`)
  }

  const adminCookie = await loginAndGetCookie(app, admin.username, admin.password)
  const operaioCookie = await loginAndGetCookie(app, operaio.username, operaio.password)

  for (const cookie of [adminCookie.cookieHeader, operaioCookie.cookieHeader]) {
    for (const endpoint of endpoints) {
      const forbiddenRes = await app.inject({
        ...endpoint,
        headers: { cookie }
      })
      assert.equal(
        forbiddenRes.statusCode,
        403,
        `Expected 403 on ${endpoint.method} ${endpoint.url}`
      )
    }
  }
})

test('GET /superadmin/users excludes superadmin and separates active and inactive users', async (t) => {
  const app = await build(t, { bootstrapEnv: { ...SUPERADMIN_ENV } })
  const superCookie = await loginAndGetCookie(
    app,
    SUPERADMIN_ENV.SUPERADMIN_USERNAME,
    SUPERADMIN_ENV.SUPERADMIN_PASSWORD
  )

  const emptyRes = await app.inject({
    method: 'GET',
    url: '/superadmin/users',
    headers: { cookie: superCookie.cookieHeader }
  })
  assert.equal(emptyRes.statusCode, 200)
  assert.deepEqual(JSON.parse(emptyRes.payload), {
    active: [],
    inactive: []
  })

  const u1 = await createTestUser(app, {
    nomeUtente: 'Admin Attivo',
    username: 'admin.attivo',
    role: 'admin',
    isActive: true
  })
  const u2 = await createTestUser(app, {
    nomeUtente: 'Operaio Disattivo',
    username: 'operaio.disattivo',
    role: 'operaio',
    isActive: false
  })
  const u3 = await createTestUser(app, {
    nomeUtente: 'Operaio Attivo',
    username: 'operaio.attivo',
    role: 'operaio',
    isActive: true
  })
  const u4 = await createTestUser(app, {
    nomeUtente: 'Admin Disattivo',
    username: 'admin.disattivo',
    role: 'admin',
    isActive: false
  })

  const listRes = await app.inject({
    method: 'GET',
    url: '/superadmin/users',
    headers: { cookie: superCookie.cookieHeader }
  })
  assert.equal(listRes.statusCode, 200)

  const body = JSON.parse(listRes.payload) as {
    active: Array<Record<string, unknown>>
    inactive: Array<Record<string, unknown>>
  }

  assert.deepEqual(body, {
    active: [
      {
        id: u1.id,
        nomeUtente: 'Admin Attivo',
        username: 'admin.attivo',
        role: 'admin',
        isActive: true
      },
      {
        id: u3.id,
        nomeUtente: 'Operaio Attivo',
        username: 'operaio.attivo',
        role: 'operaio',
        isActive: true
      }
    ],
    inactive: [
      {
        id: u2.id,
        nomeUtente: 'Operaio Disattivo',
        username: 'operaio.disattivo',
        role: 'operaio',
        isActive: false
      },
      {
        id: u4.id,
        nomeUtente: 'Admin Disattivo',
        username: 'admin.disattivo',
        role: 'admin',
        isActive: false
      }
    ]
  })

  for (const user of [...body.active, ...body.inactive]) {
    assert.equal('password' in user, false)
  }
})

test('POST /superadmin/users creates admin and operaio users, hashes passwords, and validates input', async (t) => {
  const app = await build(t, { bootstrapEnv: { ...SUPERADMIN_ENV } })
  const superCookie = await loginAndGetCookie(
    app,
    SUPERADMIN_ENV.SUPERADMIN_USERNAME,
    SUPERADMIN_ENV.SUPERADMIN_PASSWORD
  )

  // Default role is 'operaio'; trims nomeUtente and username; preserves password spaces
  const createOperaioRes = await app.inject({
    method: 'POST',
    url: '/superadmin/users',
    headers: { cookie: superCookie.cookieHeader },
    payload: {
      nomeUtente: '  Marco Bianchi  ',
      username: '  m.bianchi  ',
      password: '  Pass123! '
    }
  })
  assert.equal(createOperaioRes.statusCode, 201)
  const createdOperaio = JSON.parse(createOperaioRes.payload) as {
    user: { id: number, nomeUtente: string, username: string, role: string, isActive: boolean, password?: unknown }
  }
  assert.equal(createdOperaio.user.password, undefined)
  assert.deepEqual(createdOperaio.user, {
    id: createdOperaio.user.id,
    nomeUtente: 'Marco Bianchi',
    username: 'm.bianchi',
    role: 'operaio',
    isActive: true
  })

  const dbRow = getDatabase(app)
    .prepare('SELECT password FROM utente WHERE id_utente = ?')
    .get(createdOperaio.user.id) as { password: string }
  assert.ok(dbRow.password.startsWith('$argon2id$'))

  // New user can log in with the exact password provided
  await loginAndGetCookie(app, 'm.bianchi', '  Pass123! ')

  // Explicit admin creation
  const createAdminRes = await app.inject({
    method: 'POST',
    url: '/superadmin/users',
    headers: { cookie: superCookie.cookieHeader },
    payload: {
      nomeUtente: 'Laura Verdi',
      username: 'l.verdi',
      password: 'AdminPassword1!',
      role: 'admin'
    }
  })
  assert.equal(createAdminRes.statusCode, 201)
  assert.equal(JSON.parse(createAdminRes.payload).user.role, 'admin')
  await loginAndGetCookie(app, 'l.verdi', 'AdminPassword1!')

  // Duplicate username (existing managed user and superadmin username) -> 409
  for (const duplicateUsername of ['m.bianchi', SUPERADMIN_ENV.SUPERADMIN_USERNAME]) {
    const dupRes = await app.inject({
      method: 'POST',
      url: '/superadmin/users',
      headers: { cookie: superCookie.cookieHeader },
      payload: {
        nomeUtente: 'Duplicato',
        username: duplicateUsername,
        password: 'Password123!'
      }
    })
    assert.equal(dupRes.statusCode, 409)
  }

  // Invalid payloads -> 400
  const invalidPayloads: Array<Record<string, unknown>> = [
    {
      nomeUtente: 'Secondo Super',
      username: 'super2',
      password: 'Password123!',
      role: 'superadmin'
    },
    {
      nomeUtente: 'Ruolo Errato',
      username: 'bad.role',
      password: 'Password123!',
      role: 'manager'
    },
    {
      nomeUtente: 'Password Corta',
      username: 'short.pass',
      password: '1234567'
    },
    {
      nomeUtente: '   ',
      username: 'empty.name',
      password: 'Password123!'
    },
    {
      nomeUtente: 'Nome Valido',
      username: '   ',
      password: 'Password123!'
    },
    {
      nomeUtente: 'Senza Password',
      username: 'no.pass'
    }
  ]

  for (const payload of invalidPayloads) {
    const badRes = await app.inject({
      method: 'POST',
      url: '/superadmin/users',
      headers: { cookie: superCookie.cookieHeader },
      payload
    })
    assert.equal(badRes.statusCode, 400, `Expected 400 for payload ${JSON.stringify(payload)}`)
  }
})

test('PATCH /superadmin/users/:id/status deactivates and reactivates users and revokes sessions', async (t) => {
  const app = await build(t, { bootstrapEnv: { ...SUPERADMIN_ENV } })
  const superCookie = await loginAndGetCookie(
    app,
    SUPERADMIN_ENV.SUPERADMIN_USERNAME,
    SUPERADMIN_ENV.SUPERADMIN_PASSWORD
  )

  const user = await createTestUser(app, {
    nomeUtente: 'Giulia Neri',
    username: 'g.neri',
    password: 'Password123!',
    role: 'operaio'
  })

  const sess1 = await loginAndGetCookie(app, user.username, user.password, 'Browser 1')
  const sess2 = await loginAndGetCookie(app, user.username, user.password, 'Browser 2')

  // Deactivate user -> is_active = 0 and revokes both active sessions
  const deactivateRes = await app.inject({
    method: 'PATCH',
    url: `/superadmin/users/${user.id}/status`,
    headers: { cookie: superCookie.cookieHeader },
    payload: { isActive: false }
  })
  assert.equal(deactivateRes.statusCode, 200)
  assert.deepEqual(JSON.parse(deactivateRes.payload), {
    user: {
      id: user.id,
      nomeUtente: 'Giulia Neri',
      username: 'g.neri',
      role: 'operaio',
      isActive: false
    },
    revokedSessions: 2
  })

  const dbState = getDatabase(app)
    .prepare('SELECT is_active FROM utente WHERE id_utente = ?')
    .get(user.id) as { is_active: number }
  assert.equal(dbState.is_active, 0)

  for (const sess of [sess1, sess2]) {
    const meRes = await app.inject({
      method: 'GET',
      url: '/auth/me',
      headers: { cookie: sess.cookieHeader }
    })
    assert.equal(meRes.statusCode, 401)
  }

  const loginBlockedRes = await app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { username: user.username, password: user.password }
  })
  assert.equal(loginBlockedRes.statusCode, 401)

  // Listed under inactive
  const listAfterDeactivate = await app.inject({
    method: 'GET',
    url: '/superadmin/users',
    headers: { cookie: superCookie.cookieHeader }
  })
  assert.equal(JSON.parse(listAfterDeactivate.payload).active.length, 0)
  assert.equal(JSON.parse(listAfterDeactivate.payload).inactive.length, 1)

  // Idempotent deactivation when already inactive -> 200 with revokedSessions: 0
  const idempotentDeactivateRes = await app.inject({
    method: 'PATCH',
    url: `/superadmin/users/${user.id}/status`,
    headers: { cookie: superCookie.cookieHeader },
    payload: { isActive: false }
  })
  assert.equal(idempotentDeactivateRes.statusCode, 200)
  assert.equal(JSON.parse(idempotentDeactivateRes.payload).revokedSessions, 0)

  // Reactivate user -> is_active = 1, login works again, moves back to active
  const reactivateRes = await app.inject({
    method: 'PATCH',
    url: `/superadmin/users/${user.id}/status`,
    headers: { cookie: superCookie.cookieHeader },
    payload: { isActive: true }
  })
  assert.equal(reactivateRes.statusCode, 200)
  assert.deepEqual(JSON.parse(reactivateRes.payload), {
    user: {
      id: user.id,
      nomeUtente: 'Giulia Neri',
      username: 'g.neri',
      role: 'operaio',
      isActive: true
    },
    revokedSessions: 0
  })

  await loginAndGetCookie(app, user.username, user.password)

  const listAfterReactivate = await app.inject({
    method: 'GET',
    url: '/superadmin/users',
    headers: { cookie: superCookie.cookieHeader }
  })
  assert.equal(JSON.parse(listAfterReactivate.payload).active.length, 1)
  assert.equal(JSON.parse(listAfterReactivate.payload).inactive.length, 0)

  // Superadmin target -> 403
  const superadminIdRow = getDatabase(app)
    .prepare("SELECT id_utente FROM utente WHERE ruolo = 'superadmin'")
    .get() as { id_utente: number }

  const selfStatusRes = await app.inject({
    method: 'PATCH',
    url: `/superadmin/users/${superadminIdRow.id_utente}/status`,
    headers: { cookie: superCookie.cookieHeader },
    payload: { isActive: false }
  })
  assert.equal(selfStatusRes.statusCode, 403)

  // Not found -> 404
  const notFoundRes = await app.inject({
    method: 'PATCH',
    url: '/superadmin/users/999999/status',
    headers: { cookie: superCookie.cookieHeader },
    payload: { isActive: false }
  })
  assert.equal(notFoundRes.statusCode, 404)

  // Bad params / bad body -> 400
  for (const req of [
    { url: '/superadmin/users/0/status', payload: { isActive: false } },
    { url: '/superadmin/users/abc/status', payload: { isActive: false } },
    { url: `/superadmin/users/${user.id}/status`, payload: { isActive: 'not-a-boolean' } },
    { url: `/superadmin/users/${user.id}/status`, payload: {} }
  ]) {
    const badRes = await app.inject({
      method: 'PATCH',
      url: req.url,
      headers: { cookie: superCookie.cookieHeader },
      payload: req.payload
    })
    assert.equal(badRes.statusCode, 400)
  }
})

test('PATCH /superadmin/users/:id/password resets password, revokes sessions, and protects superadmin', async (t) => {
  const app = await build(t, { bootstrapEnv: { ...SUPERADMIN_ENV } })
  const superCookie = await loginAndGetCookie(
    app,
    SUPERADMIN_ENV.SUPERADMIN_USERNAME,
    SUPERADMIN_ENV.SUPERADMIN_PASSWORD
  )

  const activeUser = await createTestUser(app, {
    nomeUtente: 'Paolo Rossi',
    username: 'p.rossi',
    password: 'OldPassword1!',
    role: 'admin'
  })
  const inactiveUser = await createTestUser(app, {
    nomeUtente: 'Luca Gialli',
    username: 'l.gialli',
    password: 'InactiveOld1!',
    role: 'operaio',
    isActive: false
  })

  const sess1 = await loginAndGetCookie(app, activeUser.username, activeUser.password, 'Phone')
  const sess2 = await loginAndGetCookie(app, activeUser.username, activeUser.password, 'Laptop')

  const resetRes = await app.inject({
    method: 'PATCH',
    url: `/superadmin/users/${activeUser.id}/password`,
    headers: { cookie: superCookie.cookieHeader },
    payload: { password: 'NewPassword2!' }
  })
  assert.equal(resetRes.statusCode, 200)
  assert.deepEqual(JSON.parse(resetRes.payload), {
    user: {
      id: activeUser.id,
      nomeUtente: 'Paolo Rossi',
      username: 'p.rossi',
      role: 'admin',
      isActive: true
    },
    revokedSessions: 2
  })

  for (const sess of [sess1, sess2]) {
    const meRes = await app.inject({
      method: 'GET',
      url: '/auth/me',
      headers: { cookie: sess.cookieHeader }
    })
    assert.equal(meRes.statusCode, 401)
  }

  const oldLoginRes = await app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { username: activeUser.username, password: 'OldPassword1!' }
  })
  assert.equal(oldLoginRes.statusCode, 401)

  await loginAndGetCookie(app, activeUser.username, 'NewPassword2!')

  // Works on inactive user as well; after reactivation user can log in with new password
  const inactiveResetRes = await app.inject({
    method: 'PATCH',
    url: `/superadmin/users/${inactiveUser.id}/password`,
    headers: { cookie: superCookie.cookieHeader },
    payload: { password: 'InactiveNew2!' }
  })
  assert.equal(inactiveResetRes.statusCode, 200)
  assert.deepEqual(JSON.parse(inactiveResetRes.payload), {
    user: {
      id: inactiveUser.id,
      nomeUtente: 'Luca Gialli',
      username: 'l.gialli',
      role: 'operaio',
      isActive: false
    },
    revokedSessions: 0
  })

  const reactivateRes = await app.inject({
    method: 'PATCH',
    url: `/superadmin/users/${inactiveUser.id}/status`,
    headers: { cookie: superCookie.cookieHeader },
    payload: { isActive: true }
  })
  assert.equal(reactivateRes.statusCode, 200)
  await loginAndGetCookie(app, inactiveUser.username, 'InactiveNew2!')

  // Superadmin target -> 403
  const superadminIdRow = getDatabase(app)
    .prepare("SELECT id_utente FROM utente WHERE ruolo = 'superadmin'")
    .get() as { id_utente: number }

  const selfResetRes = await app.inject({
    method: 'PATCH',
    url: `/superadmin/users/${superadminIdRow.id_utente}/password`,
    headers: { cookie: superCookie.cookieHeader },
    payload: { password: 'AnotherPassword1!' }
  })
  assert.equal(selfResetRes.statusCode, 403)

  // Not found -> 404
  const notFoundRes = await app.inject({
    method: 'PATCH',
    url: '/superadmin/users/999999/password',
    headers: { cookie: superCookie.cookieHeader },
    payload: { password: 'NewPassword2!' }
  })
  assert.equal(notFoundRes.statusCode, 404)

  // Invalid inputs -> 400
  for (const req of [
    { url: '/superadmin/users/0/password', payload: { password: 'NewPassword2!' } },
    { url: '/superadmin/users/abc/password', payload: { password: 'NewPassword2!' } },
    { url: `/superadmin/users/${activeUser.id}/password`, payload: { password: 'short' } },
    { url: `/superadmin/users/${activeUser.id}/password`, payload: {} }
  ]) {
    const badRes = await app.inject({
      method: 'PATCH',
      url: req.url,
      headers: { cookie: superCookie.cookieHeader },
      payload: req.payload
    })
    assert.equal(badRes.statusCode, 400)
  }
})
