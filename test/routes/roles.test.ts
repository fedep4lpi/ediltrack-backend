import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import { build, createTestUser, loginAndGetCookie } from '../helper.ts'

test('role routes enforce strict separation between superadmin, admin, and operaio', async (t) => {
  const app = await build(t, {
    bootstrapEnv: {
      SUPERADMIN_USERNAME: 'super.capo',
      SUPERADMIN_PASSWORD: 'SuperPassword1!',
      SUPERADMIN_NAME: 'Super Capo'
    }
  })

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

  // Unauthenticated requests get 401 on all role areas
  for (const url of ['/superadmin', '/admin', '/operaio']) {
    const unauthRes = await app.inject({ url })
    assert.equal(unauthRes.statusCode, 401, `Expected 401 on ${url}`)
  }

  const superadminCookie = await loginAndGetCookie(app, 'super.capo', 'SuperPassword1!')
  const adminCookie = await loginAndGetCookie(app, admin.username, admin.password)
  const operaioCookie = await loginAndGetCookie(app, operaio.username, operaio.password)

  // /superadmin -> only superadmin
  const superOk = await app.inject({
    url: '/superadmin',
    headers: { cookie: superadminCookie.cookieHeader }
  })
  assert.equal(superOk.statusCode, 200)
  assert.deepEqual(JSON.parse(superOk.payload), {
    area: 'superadmin',
    user: {
      id: 1,
      nomeUtente: 'Super Capo',
      username: 'super.capo',
      role: 'superadmin'
    }
  })

  for (const cookie of [adminCookie.cookieHeader, operaioCookie.cookieHeader]) {
    const res = await app.inject({
      url: '/superadmin',
      headers: { cookie }
    })
    assert.equal(res.statusCode, 403)
  }

  // /admin -> only admin (superadmin is also rejected under strict separation)
  const adminOk = await app.inject({
    url: '/admin',
    headers: { cookie: adminCookie.cookieHeader }
  })
  assert.equal(adminOk.statusCode, 200)
  assert.deepEqual(JSON.parse(adminOk.payload), {
    area: 'admin',
    user: {
      id: admin.id,
      nomeUtente: 'Admin Capo',
      username: 'admin.capo',
      role: 'admin'
    }
  })

  for (const cookie of [superadminCookie.cookieHeader, operaioCookie.cookieHeader]) {
    const res = await app.inject({
      url: '/admin',
      headers: { cookie }
    })
    assert.equal(res.statusCode, 403)
  }

  // /operaio -> only operaio
  const operaioOk = await app.inject({
    url: '/operaio',
    headers: { cookie: operaioCookie.cookieHeader }
  })
  assert.equal(operaioOk.statusCode, 200)
  assert.deepEqual(JSON.parse(operaioOk.payload), {
    area: 'operaio',
    user: {
      id: operaio.id,
      nomeUtente: 'Operaio Uno',
      username: 'operaio.uno',
      role: 'operaio'
    }
  })

  for (const cookie of [superadminCookie.cookieHeader, adminCookie.cookieHeader]) {
    const res = await app.inject({
      url: '/operaio',
      headers: { cookie }
    })
    assert.equal(res.statusCode, 403)
  }
})
