// This file contains code that we reuse between our tests.
import helper from 'fastify-cli/helper.js'
import { type FastifyInstance } from 'fastify'
import * as assert from 'node:assert/strict'
import * as test from 'node:test'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { type AppOptions } from '../src/app.ts'
import { hashPassword } from '../src/lib/password.ts'
import { type UserRole, getDatabase } from '../src/lib/schema.ts'

export type TestContext = {
  after: typeof test.after
}

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const AppPath = path.join(__dirname, '..', 'src', 'app.ts')

type HelperConfig = Partial<AppOptions> & { skipOverride?: boolean }

function config (extraConfig: Partial<AppOptions> = {}): HelperConfig {
  return {
    skipOverride: true,
    dbFile: ':memory:',
    ...extraConfig,
    bootstrapEnv: extraConfig.bootstrapEnv ?? {
      SUPERADMIN_USERNAME: 'superadmin',
      SUPERADMIN_PASSWORD: 'SuperadminPassword1!',
      SUPERADMIN_NAME: 'Superadmin'
    },
    auth: {
      cleanupIntervalMs: 0,
      ...extraConfig.auth
    }
  }
}

async function build (
  t: TestContext,
  extraConfig: Partial<AppOptions> = {}
): Promise<FastifyInstance> {
  const argv = [AppPath]
  const app = await helper.build(argv, config(extraConfig))

  t.after(() => app.close())

  return app
}

export interface CreateTestCantiereInput {
  nomeCantiere?: string
  isActive?: boolean
}

async function createTestCantiere (
  app: FastifyInstance,
  overrides: CreateTestCantiereInput = {}
): Promise<{ id: number, nomeCantiere: string, isActive: boolean }> {
  const nomeCantiere = overrides.nomeCantiere ?? 'Cantiere Test'
  const isActive = overrides.isActive ?? true

  const res = getDatabase(app)
    .prepare(
      'INSERT INTO cantiere (nome_cantiere, is_active) VALUES (?, ?)'
    )
    .run(nomeCantiere, isActive ? 1 : 0)

  return {
    id: Number(res.lastInsertRowid),
    nomeCantiere,
    isActive
  }
}

export interface CreateTestUserInput {
  nomeUtente?: string
  username?: string
  password?: string
  role?: UserRole
  isActive?: boolean
}

async function createTestUser (
  app: FastifyInstance,
  overrides: CreateTestUserInput = {}
): Promise<{ id: number, nomeUtente: string, username: string, password: string, role: UserRole, isActive: boolean }> {
  const nomeUtente = overrides.nomeUtente ?? 'Mario Rossi'
  const username = overrides.username ?? 'm.rossi'
  const password = overrides.password ?? 'PasswordSicura123!'
  const role: UserRole = overrides.role ?? 'operaio'
  const isActive = overrides.isActive ?? true

  const passwordHash = await hashPassword(password)
  const res = getDatabase(app)
    .prepare(
      'INSERT INTO utente (nome_utente, username, password, ruolo, is_active) VALUES (?, ?, ?, ?, ?)'
    )
    .run(nomeUtente, username, passwordHash, role, isActive ? 1 : 0)

  return {
    id: Number(res.lastInsertRowid),
    nomeUtente,
    username,
    password,
    role,
    isActive
  }
}

function getSetCookieHeader (res: { headers: Record<string, unknown> }): string {
  const raw = res.headers['set-cookie']
  if (Array.isArray(raw)) {
    assert.ok(raw.length > 0, 'Expected non-empty set-cookie array')
    return String(raw[0])
  }
  assert.equal(typeof raw, 'string', 'Expected string set-cookie header')
  return raw as string
}

async function loginAndGetCookie (
  app: FastifyInstance,
  username: string,
  password: string,
  userAgent?: string
): Promise<{ cookieHeader: string, setCookieHeader: string, token: string }> {
  const headers: Record<string, string> = {}
  if (userAgent) {
    headers['user-agent'] = userAgent
  }

  const res = await app.inject({
    method: 'POST',
    url: '/auth/login',
    headers,
    payload: { username, password }
  })

  assert.equal(res.statusCode, 200, `Expected login 200, got ${res.statusCode}: ${res.payload}`)
  const setCookieHeader = getSetCookieHeader(res)
  const cookiePair = setCookieHeader.split(';')[0]
  const eqIdx = cookiePair.indexOf('=')
  assert.ok(eqIdx > 0, `Malformed Set-Cookie pair: ${cookiePair}`)

  return {
    cookieHeader: cookiePair,
    setCookieHeader,
    token: cookiePair.slice(eqIdx + 1)
  }
}

export {
  config,
  build,
  createTestCantiere,
  createTestUser,
  getSetCookieHeader,
  loginAndGetCookie
}
