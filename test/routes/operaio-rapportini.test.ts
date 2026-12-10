import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import { getDatabase } from '../../src/lib/schema.ts'
import { build, createTestCantiere, createTestUser, loginAndGetCookie } from '../helper.ts'

const SUPERADMIN_ENV = {
  SUPERADMIN_USERNAME: 'super.capo',
  SUPERADMIN_PASSWORD: 'SuperPassword1!',
  SUPERADMIN_NAME: 'Super Capo'
}

// 2026-04-15 12:00:00 Europe/Rome (CEST = UTC+2 -> 10:00:00Z)
const FIXED_NOW_APR_2026 = Date.UTC(2026, 3, 15, 10, 0, 0)

test('operaio cantieri and rapportini routes require authentication and operaio role', async (t) => {
  const app = await build(t, {
    bootstrapEnv: { ...SUPERADMIN_ENV },
    auth: { now: () => FIXED_NOW_APR_2026 }
  })

  const cantiere = await createTestCantiere(app, { nomeCantiere: 'Cantiere Centro' })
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

  const endpoints: Array<{ method: 'GET' | 'POST', url: string, payload?: Record<string, unknown> }> = [
    { method: 'GET', url: '/operaio/cantieri' },
    { method: 'GET', url: '/operaio/rapportini' },
    {
      method: 'POST',
      url: '/operaio/rapportini',
      payload: {
        idCantiere: cantiere.id,
        data: '2026-04-15',
        nOre: 8
      }
    }
  ]

  for (const endpoint of endpoints) {
    const unauthRes = await app.inject(endpoint)
    assert.equal(unauthRes.statusCode, 401, `Expected 401 on ${endpoint.method} ${endpoint.url}`)
  }

  const superCookie = await loginAndGetCookie(
    app,
    SUPERADMIN_ENV.SUPERADMIN_USERNAME,
    SUPERADMIN_ENV.SUPERADMIN_PASSWORD
  )
  const adminCookie = await loginAndGetCookie(app, admin.username, admin.password)

  for (const cookie of [superCookie.cookieHeader, adminCookie.cookieHeader]) {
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

  // Sanity check that operaio can access
  const operaioCookie = await loginAndGetCookie(app, operaio.username, operaio.password)
  const okCantieri = await app.inject({
    method: 'GET',
    url: '/operaio/cantieri',
    headers: { cookie: operaioCookie.cookieHeader }
  })
  assert.equal(okCantieri.statusCode, 200)
})

test('GET /operaio/cantieri returns only active cantieri ordered by id_cantiere DESC', async (t) => {
  const app = await build(t, { auth: { now: () => FIXED_NOW_APR_2026 } })
  const operaio = await createTestUser(app, { username: 'op.cantieri' })
  const operaioCookie = await loginAndGetCookie(app, operaio.username, operaio.password)

  const emptyRes = await app.inject({
    method: 'GET',
    url: '/operaio/cantieri',
    headers: { cookie: operaioCookie.cookieHeader }
  })
  assert.equal(emptyRes.statusCode, 200)
  assert.deepEqual(JSON.parse(emptyRes.payload), { cantieri: [] })

  const c1 = await createTestCantiere(app, { nomeCantiere: 'Primo Cantiere', isActive: true })
  await createTestCantiere(app, { nomeCantiere: 'Cantiere Chiuso', isActive: false })
  const c3 = await createTestCantiere(app, { nomeCantiere: 'Terzo Cantiere', isActive: true })
  const c4 = await createTestCantiere(app, { nomeCantiere: 'Quarto Cantiere', isActive: true })

  const listRes = await app.inject({
    method: 'GET',
    url: '/operaio/cantieri',
    headers: { cookie: operaioCookie.cookieHeader }
  })
  assert.equal(listRes.statusCode, 200)
  assert.deepEqual(JSON.parse(listRes.payload), {
    cantieri: [
      { id: c4.id, nomeCantiere: 'Quarto Cantiere' },
      { id: c3.id, nomeCantiere: 'Terzo Cantiere' },
      { id: c1.id, nomeCantiere: 'Primo Cantiere' }
    ]
  })
})

test('POST /operaio/rapportini creates rapportini, normalizes optional DDT fields, and persists to DB', async (t) => {
  const app = await build(t, { auth: { now: () => FIXED_NOW_APR_2026 } })

  const operaio1 = await createTestUser(app, { username: 'op.uno' })
  const operaio2 = await createTestUser(app, { username: 'op.due' })
  const cookie1 = await loginAndGetCookie(app, operaio1.username, operaio1.password)
  const cookie2 = await loginAndGetCookie(app, operaio2.username, operaio2.password)

  const c1 = await createTestCantiere(app, { nomeCantiere: 'Cantiere Nord' })
  const c2 = await createTestCantiere(app, { nomeCantiere: 'Cantiere Sud' })

  // Today with DDT strings trimmed
  const res1 = await app.inject({
    method: 'POST',
    url: '/operaio/rapportini',
    headers: { cookie: cookie1.cookieHeader },
    payload: {
      idCantiere: c1.id,
      data: '2026-04-15',
      nOre: 8,
      numeroDdt: '  DDT-123  ',
      extraDdt: '  Cemento 25kg  '
    }
  })
  assert.equal(res1.statusCode, 201)
  assert.deepEqual(JSON.parse(res1.payload), {
    rapportino: {
      idCantiere: c1.id,
      nomeCantiere: 'Cantiere Nord',
      data: '2026-04-15',
      nOre: 8,
      numeroDdt: 'DDT-123',
      extraDdt: 'Cemento 25kg'
    }
  })

  // Same day, second cantiere, decimal hours summing to 13 (8 + 5 = 13), whitespace DDT normalized to null
  const res2 = await app.inject({
    method: 'POST',
    url: '/operaio/rapportini',
    headers: { cookie: cookie1.cookieHeader },
    payload: {
      idCantiere: c2.id,
      data: '2026-04-15',
      nOre: 5,
      numeroDdt: '   ',
      extraDdt: ''
    }
  })
  assert.equal(res2.statusCode, 201)
  assert.deepEqual(JSON.parse(res2.payload), {
    rapportino: {
      idCantiere: c2.id,
      nomeCantiere: 'Cantiere Sud',
      data: '2026-04-15',
      nOre: 5,
      numeroDdt: null,
      extraDdt: null
    }
  })

  // Past date with omitted optional fields and decimal hours up to 13
  const res3 = await app.inject({
    method: 'POST',
    url: '/operaio/rapportini',
    headers: { cookie: cookie1.cookieHeader },
    payload: {
      idCantiere: c1.id,
      data: '2026-03-20',
      nOre: 7.5
    }
  })
  assert.equal(res3.statusCode, 201)
  assert.deepEqual(JSON.parse(res3.payload), {
    rapportino: {
      idCantiere: c1.id,
      nomeCantiere: 'Cantiere Nord',
      data: '2026-03-20',
      nOre: 7.5,
      numeroDdt: null,
      extraDdt: null
    }
  })

  // Different operaio can submit for the same (idCantiere, data)
  const resOther = await app.inject({
    method: 'POST',
    url: '/operaio/rapportini',
    headers: { cookie: cookie2.cookieHeader },
    payload: {
      idCantiere: c1.id,
      data: '2026-04-15',
      nOre: 13,
      numeroDdt: null
    }
  })
  assert.equal(resOther.statusCode, 201)

  const dbRows = getDatabase(app)
    .prepare('SELECT id_cantiere, id_operaio, data, n_ore, numero_ddt, extra_ddt FROM rapportino ORDER BY id_operaio, data, id_cantiere')
    .all() as Array<{
      id_cantiere: number
      id_operaio: number
      data: string
      n_ore: number
      numero_ddt: string | null
      extra_ddt: string | null
    }>

  assert.deepEqual(
    dbRows.map((row) => ({ ...row })),
    [
      { id_cantiere: c1.id, id_operaio: operaio1.id, data: '2026-03-20', n_ore: 7.5, numero_ddt: null, extra_ddt: null },
      { id_cantiere: c1.id, id_operaio: operaio1.id, data: '2026-04-15', n_ore: 8, numero_ddt: 'DDT-123', extra_ddt: 'Cemento 25kg' },
      { id_cantiere: c2.id, id_operaio: operaio1.id, data: '2026-04-15', n_ore: 5, numero_ddt: null, extra_ddt: null },
      { id_cantiere: c1.id, id_operaio: operaio2.id, data: '2026-04-15', n_ore: 13, numero_ddt: null, extra_ddt: null }
    ]
  )
})

test('POST /operaio/rapportini enforces duplicate, cantiere, date, and 13-hour limits', async (t) => {
  // 2026-04-15 23:30:00 Europe/Rome -> still 2026-04-15 in Rome (21:30Z)
  let currentNow = Date.UTC(2026, 3, 15, 21, 30, 0)
  const app = await build(t, { auth: { now: () => currentNow } })

  const operaio = await createTestUser(app, { username: 'op.validation' })
  const cookie = await loginAndGetCookie(app, operaio.username, operaio.password)

  const active1 = await createTestCantiere(app, { nomeCantiere: 'Attivo 1', isActive: true })
  const active2 = await createTestCantiere(app, { nomeCantiere: 'Attivo 2', isActive: true })
  const inactive = await createTestCantiere(app, { nomeCantiere: 'Inattivo', isActive: false })

  // Seed 8 hours on active1 for 2026-04-15
  const seedRes = await app.inject({
    method: 'POST',
    url: '/operaio/rapportini',
    headers: { cookie: cookie.cookieHeader },
    payload: { idCantiere: active1.id, data: '2026-04-15', nOre: 8 }
  })
  assert.equal(seedRes.statusCode, 201)

  // Duplicate on same (idCantiere, data) -> 409 Conflict (takes precedence over >13 daily hours check)
  const dupRes = await app.inject({
    method: 'POST',
    url: '/operaio/rapportini',
    headers: { cookie: cookie.cookieHeader },
    payload: { idCantiere: active1.id, data: '2026-04-15', nOre: 8 }
  })
  assert.equal(dupRes.statusCode, 409)

  // Daily sum across cantieri > 13 (8 + 5.5 = 13.5) -> 400
  const overDailyLimitRes = await app.inject({
    method: 'POST',
    url: '/operaio/rapportini',
    headers: { cookie: cookie.cookieHeader },
    payload: { idCantiere: active2.id, data: '2026-04-15', nOre: 5.5 }
  })
  assert.equal(overDailyLimitRes.statusCode, 400)

  // Missing cantiere -> 404
  const notFoundRes = await app.inject({
    method: 'POST',
    url: '/operaio/rapportini',
    headers: { cookie: cookie.cookieHeader },
    payload: { idCantiere: 999999, data: '2026-04-15', nOre: 4 }
  })
  assert.equal(notFoundRes.statusCode, 404)

  // Inactive cantiere -> 400
  const inactiveRes = await app.inject({
    method: 'POST',
    url: '/operaio/rapportini',
    headers: { cookie: cookie.cookieHeader },
    payload: { idCantiere: inactive.id, data: '2026-04-15', nOre: 4 }
  })
  assert.equal(inactiveRes.statusCode, 400)

  // Future date in Europe/Rome (2026-04-16 while Rome is still 2026-04-15 23:30) -> 400
  const futureRes = await app.inject({
    method: 'POST',
    url: '/operaio/rapportini',
    headers: { cookie: cookie.cookieHeader },
    payload: { idCantiere: active2.id, data: '2026-04-16', nOre: 4 }
  })
  assert.equal(futureRes.statusCode, 400)

  // Advance clock 45 minutes -> 2026-04-16 00:15 Europe/Rome (still 2026-04-15 22:15 UTC!) -> now succeeds
  currentNow += 45 * 60 * 1000
  const midnightPassedRes = await app.inject({
    method: 'POST',
    url: '/operaio/rapportini',
    headers: { cookie: cookie.cookieHeader },
    payload: { idCantiere: active2.id, data: '2026-04-16', nOre: 4 }
  })
  assert.equal(midnightPassedRes.statusCode, 201)

  // Invalid payloads -> 400
  const invalidPayloads: Array<Record<string, unknown>> = [
    { idCantiere: active2.id, data: '2026-02-29', nOre: 4 },
    { idCantiere: active2.id, data: '2026-04-31', nOre: 4 },
    { idCantiere: active2.id, data: '2026-4-1', nOre: 4 },
    { idCantiere: active2.id, data: '2026-04-10', nOre: 0 },
    { idCantiere: active2.id, data: '2026-04-10', nOre: -2 },
    { idCantiere: active2.id, data: '2026-04-10', nOre: 13.5 },
    { idCantiere: active2.id, data: '2026-04-10', nOre: 14 },
    { idCantiere: 0, data: '2026-04-10', nOre: 4 },
    { idCantiere: active2.id, nOre: 4 }
  ]

  for (const payload of invalidPayloads) {
    const badRes = await app.inject({
      method: 'POST',
      url: '/operaio/rapportini',
      headers: { cookie: cookie.cookieHeader },
      payload
    })
    assert.equal(badRes.statusCode, 400, `Expected 400 for payload ${JSON.stringify(payload)}`)
  }
})

test('GET /operaio/rapportini returns current month by default, filters past months, and isolates operai', async (t) => {
  const app = await build(t, { auth: { now: () => FIXED_NOW_APR_2026 } })

  const operaio1 = await createTestUser(app, { username: 'op.alpha' })
  const operaio2 = await createTestUser(app, { username: 'op.beta' })
  const cookie1 = await loginAndGetCookie(app, operaio1.username, operaio1.password)
  const cookie2 = await loginAndGetCookie(app, operaio2.username, operaio2.password)

  const c1 = await createTestCantiere(app, { nomeCantiere: 'Cantiere Uno' })
  const c2 = await createTestCantiere(app, { nomeCantiere: 'Cantiere Due' })

  const insertStmt = getDatabase(app).prepare(
    'INSERT INTO rapportino (id_cantiere, id_operaio, data, n_ore, numero_ddt, extra_ddt) VALUES (?, ?, ?, ?, ?, ?)'
  )

  // Operaio 1: April 2026 (current month), March 2026, Feb 2024 (leap year)
  insertStmt.run(c2.id, operaio1.id, '2026-04-01', 8, null, null)
  insertStmt.run(c1.id, operaio1.id, '2026-04-15', 6, 'DDT-15', null)
  insertStmt.run(c2.id, operaio1.id, '2026-04-15', 4.5, null, 'Extra 15')
  insertStmt.run(c1.id, operaio1.id, '2026-03-31', 8, 'DDT-MAR', null)
  insertStmt.run(c1.id, operaio1.id, '2026-03-01', 7, null, null)
  insertStmt.run(c1.id, operaio1.id, '2024-02-29', 9, 'DDT-LEAP', 'Bisestile')

  // Operaio 2: April 2026 (must never leak to operaio 1)
  insertStmt.run(c1.id, operaio2.id, '2026-04-15', 8, 'OTHER', null)

  // Deactivate c2 after historical rapportini were created -> still visible in GET
  getDatabase(app).prepare('UPDATE cantiere SET is_active = 0 WHERE id_cantiere = ?').run(c2.id)

  // Default: current solar month (April 2026), ordered data DESC, idCantiere ASC
  const defaultRes = await app.inject({
    method: 'GET',
    url: '/operaio/rapportini',
    headers: { cookie: cookie1.cookieHeader }
  })
  assert.equal(defaultRes.statusCode, 200)
  assert.deepEqual(JSON.parse(defaultRes.payload), {
    periodo: {
      anno: 2026,
      mese: 4,
      from: '2026-04-01',
      to: '2026-04-30'
    },
    rapportini: [
      {
        idCantiere: c1.id,
        nomeCantiere: 'Cantiere Uno',
        data: '2026-04-15',
        nOre: 6,
        numeroDdt: 'DDT-15',
        extraDdt: null
      },
      {
        idCantiere: c2.id,
        nomeCantiere: 'Cantiere Due',
        data: '2026-04-15',
        nOre: 4.5,
        numeroDdt: null,
        extraDdt: 'Extra 15'
      },
      {
        idCantiere: c2.id,
        nomeCantiere: 'Cantiere Due',
        data: '2026-04-01',
        nOre: 8,
        numeroDdt: null,
        extraDdt: null
      }
    ]
  })

  // ?mese=03 and ?mese=3 default to current year (2026)
  for (const query of ['mese=03', 'mese=3']) {
    const marchRes = await app.inject({
      method: 'GET',
      url: `/operaio/rapportini?${query}`,
      headers: { cookie: cookie1.cookieHeader }
    })
    assert.equal(marchRes.statusCode, 200)
    assert.deepEqual(JSON.parse(marchRes.payload), {
      periodo: {
        anno: 2026,
        mese: 3,
        from: '2026-03-01',
        to: '2026-03-31'
      },
      rapportini: [
        {
          idCantiere: c1.id,
          nomeCantiere: 'Cantiere Uno',
          data: '2026-03-31',
          nOre: 8,
          numeroDdt: 'DDT-MAR',
          extraDdt: null
        },
        {
          idCantiere: c1.id,
          nomeCantiere: 'Cantiere Uno',
          data: '2026-03-01',
          nOre: 7,
          numeroDdt: null,
          extraDdt: null
        }
      ]
    })
  }

  // ?mese=02&anno=2024 (past leap year)
  const leapRes = await app.inject({
    method: 'GET',
    url: '/operaio/rapportini?mese=02&anno=2024',
    headers: { cookie: cookie1.cookieHeader }
  })
  assert.equal(leapRes.statusCode, 200)
  assert.deepEqual(JSON.parse(leapRes.payload), {
    periodo: {
      anno: 2024,
      mese: 2,
      from: '2024-02-01',
      to: '2024-02-29'
    },
    rapportini: [
      {
        idCantiere: c1.id,
        nomeCantiere: 'Cantiere Uno',
        data: '2024-02-29',
        nOre: 9,
        numeroDdt: 'DDT-LEAP',
        extraDdt: 'Bisestile'
      }
    ]
  })

  // Empty month returns empty list
  const emptyMonthRes = await app.inject({
    method: 'GET',
    url: '/operaio/rapportini?mese=01&anno=2025',
    headers: { cookie: cookie1.cookieHeader }
  })
  assert.equal(emptyMonthRes.statusCode, 200)
  assert.deepEqual(JSON.parse(emptyMonthRes.payload), {
    periodo: {
      anno: 2025,
      mese: 1,
      from: '2025-01-01',
      to: '2025-01-31'
    },
    rapportini: []
  })

  // Operaio 2 only sees its own rapportino
  const op2Res = await app.inject({
    method: 'GET',
    url: '/operaio/rapportini',
    headers: { cookie: cookie2.cookieHeader }
  })
  assert.equal(op2Res.statusCode, 200)
  assert.equal(JSON.parse(op2Res.payload).rapportini.length, 1)
  assert.equal(JSON.parse(op2Res.payload).rapportini[0].numeroDdt, 'OTHER')

  // Invalid or future queries -> 400
  const invalidQueries = [
    'anno=2025',
    'mese=05',
    'mese=12',
    'mese=01&anno=2027',
    'mese=00',
    'mese=13',
    'mese=abc',
    'mese=003',
    'mese=03&anno=26',
    'mese=03&anno=abcd',
    'mese=03&anno=20260'
  ]

  for (const query of invalidQueries) {
    const badRes = await app.inject({
      method: 'GET',
      url: `/operaio/rapportini?${query}`,
      headers: { cookie: cookie1.cookieHeader }
    })
    assert.equal(badRes.statusCode, 400, `Expected 400 for query ?${query}`)
  }
})
