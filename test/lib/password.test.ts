import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import { hashPassword, verifyDummyPassword, verifyPassword } from '../../src/lib/password.ts'

test('hashPassword produces Argon2id PHC string with unique random salts', async () => {
  const hash1 = await hashPassword('SuperSegreta!1')
  const hash2 = await hashPassword('SuperSegreta!1')

  assert.match(hash1, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/)
  assert.notEqual(hash1, hash2)
})

test('verifyPassword validates matching password and rejects wrong or malformed hashes', async () => {
  const hash = await hashPassword('Passw0rd!Ediltrack')

  assert.equal(await verifyPassword('Passw0rd!Ediltrack', hash), true)
  assert.equal(await verifyPassword('passw0rd!ediltrack', hash), false)
  assert.equal(await verifyPassword('', hash), false)

  // Malformed PHC strings return false safely without throwing
  assert.equal(await verifyPassword('anything', 'plain-text'), false)
  assert.equal(await verifyPassword('anything', '$scrypt$v=19$m=19456,t=2,p=1$aaaa$bbbb'), false)
  assert.equal(await verifyPassword('anything', '$argon2id$v=99$m=19456,t=2,p=1$aaaa$bbbb'), false)
  assert.equal(await verifyPassword('anything', '$argon2id$v=19$m=0,t=2,p=1$aaaa$bbbb'), false)
  assert.equal(await verifyPassword('anything', '$argon2id$v=19$m=19456,t=2,p=1$aa$bb'), false)
})

test('verifyDummyPassword completes without error', async () => {
  await verifyDummyPassword('non-existent-user-password')
})
