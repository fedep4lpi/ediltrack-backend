import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import { build, createTestUser, loginAndGetCookie } from '../helper.ts'

test('example route requires authentication and returns payload for authenticated user', async (t) => {
  const app = await build(t)

  const unauthRes = await app.inject({
    url: '/example'
  })
  assert.equal(unauthRes.statusCode, 401)

  const user = await createTestUser(app, { username: 'example.user', password: 'Password123!' })
  const { cookieHeader } = await loginAndGetCookie(app, user.username, user.password)

  const res = await app.inject({
    url: '/example',
    headers: { cookie: cookieHeader }
  })

  assert.equal(res.statusCode, 200)
  assert.equal(res.payload, 'this is an example')
})
