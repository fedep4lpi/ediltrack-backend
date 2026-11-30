import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import { build, createTestUser, loginAndGetCookie } from '../helper.ts'

test('root route requires authentication and returns payload for authenticated user', async (t) => {
  const app = await build(t)

  const unauthRes = await app.inject({
    url: '/'
  })
  assert.equal(unauthRes.statusCode, 401)

  const user = await createTestUser(app, { username: 'root.user', password: 'Password123!' })
  const { cookieHeader } = await loginAndGetCookie(app, user.username, user.password)

  const res = await app.inject({
    url: '/',
    headers: { cookie: cookieHeader }
  })
  assert.equal(res.statusCode, 200)
  assert.deepEqual(JSON.parse(res.payload), { root: true })
})
