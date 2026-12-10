import { type CookieSerializeOptions } from '@fastify/cookie'
import { type FastifyReply, type FastifyRequest } from 'fastify'
import fp from 'fastify-plugin'
import { type UserRole, getDatabase } from '../lib/schema.ts'
import {
  DEFAULT_SLIDING_RENEWAL_INTERVAL_MS,
  SESSION_TTL_MS,
  SESSION_TTL_SECONDS,
  generateSessionToken,
  getSessionCookieName,
  hashSessionToken,
  shouldRenewSession
} from '../lib/session.ts'

export type AuthRole = UserRole

export interface AuthUser {
  id: number
  nomeUtente: string
  username: string
  role: AuthRole
}

export interface AuthSession {
  tokenHash: string
  userId: number
  expiresAt: number
  lastSeenAt: number
  createdAt: number
  userAgent: string | null
}

export interface AuthPluginOptions {
  cookieSecure?: boolean
  now?: () => number
  cleanupIntervalMs?: number
  renewalIntervalMs?: number
  auth?: AuthPluginOptions
}

export interface AuthService {
  cookieSecure: boolean
  cookieName: string
  now: () => number
  createSession: (userId: number, userAgent: string | null) => { token: string, session: AuthSession }
  deleteSession: (tokenHash: string) => number
  deleteAllUserSessions: (userId: number) => number
  cleanupExpiredSessions: () => number
  setSessionCookie: (reply: FastifyReply, token: string) => void
  clearSessionCookie: (reply: FastifyReply) => void
}

interface SessionLookupRow {
  token_hash: string
  user_id: number
  expires_at: number
  last_seen_at: number
  created_at: number
  user_agent: string | null
  nome_utente: string
  username: string
  ruolo: AuthRole
  is_active: number
}

const DEFAULT_CLEANUP_INTERVAL_MS = 60 * 60 * 1000 // 1 hour

function resolveCookieSecure (explicit?: boolean): boolean {
  if (typeof explicit === 'boolean') {
    return explicit
  }
  if (process.env.COOKIE_SECURE === 'true') {
    return true
  }
  if (process.env.COOKIE_SECURE === 'false') {
    return false
  }
  return process.env.NODE_ENV === 'production'
}

export default fp<AuthPluginOptions>(
  async (fastify, rawOpts) => {
    const opts = { ...rawOpts.auth, ...rawOpts }
    const cookieSecure = resolveCookieSecure(opts.cookieSecure)
    const cookieName = getSessionCookieName(cookieSecure)
    const getNow = opts.now ?? (() => Date.now())
    const cleanupIntervalMs = opts.cleanupIntervalMs ?? DEFAULT_CLEANUP_INTERVAL_MS
    const renewalIntervalMs = opts.renewalIntervalMs ?? DEFAULT_SLIDING_RENEWAL_INTERVAL_MS

    const db = getDatabase(fastify)

    const insertSessionStmt = db.prepare(`
      INSERT INTO sessions (token_hash, user_id, expires_at, last_seen_at, created_at, user_agent)
      VALUES (?, ?, ?, ?, ?, ?)
    `)

    const lookupSessionStmt = db.prepare(`
      SELECT
        s.token_hash,
        s.user_id,
        s.expires_at,
        s.last_seen_at,
        s.created_at,
        s.user_agent,
        u.nome_utente,
        u.username,
        u.ruolo,
        u.is_active
      FROM sessions s
      JOIN utente u ON u.id_utente = s.user_id
      WHERE s.token_hash = ?
    `)

    const renewSessionStmt = db.prepare(`
      UPDATE sessions
      SET expires_at = ?, last_seen_at = ?
      WHERE token_hash = ?
    `)

    const deleteSessionStmt = db.prepare(`
      DELETE FROM sessions WHERE token_hash = ?
    `)

    const deleteAllUserSessionsStmt = db.prepare(`
      DELETE FROM sessions WHERE user_id = ?
    `)

    const cleanupExpiredStmt = db.prepare(`
      DELETE FROM sessions WHERE expires_at <= ?
    `)

    const baseCookieOptions: CookieSerializeOptions = {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure: cookieSecure
    }

    function setSessionCookie (reply: FastifyReply, token: string): void {
      reply.setCookie(cookieName, token, {
        ...baseCookieOptions,
        maxAge: SESSION_TTL_SECONDS
      })
    }

    function clearSessionCookie (reply: FastifyReply): void {
      reply.setCookie(cookieName, '', {
        ...baseCookieOptions,
        maxAge: 0
      })
    }

    function createSession (
      userId: number,
      userAgent: string | null
    ): { token: string, session: AuthSession } {
      const token = generateSessionToken()
      const tokenHash = hashSessionToken(token)
      const now = getNow()
      const expiresAt = now + SESSION_TTL_MS

      insertSessionStmt.run(tokenHash, userId, expiresAt, now, now, userAgent)

      return {
        token,
        session: {
          tokenHash,
          userId,
          expiresAt,
          lastSeenAt: now,
          createdAt: now,
          userAgent
        }
      }
    }

    function deleteSession (tokenHash: string): number {
      const res = deleteSessionStmt.run(tokenHash)
      return Number(res.changes)
    }

    function deleteAllUserSessions (userId: number): number {
      const res = deleteAllUserSessionsStmt.run(userId)
      return Number(res.changes)
    }

    function cleanupExpiredSessions (): number {
      const res = cleanupExpiredStmt.run(getNow())
      return Number(res.changes)
    }

    const authService: AuthService = {
      cookieSecure,
      cookieName,
      now: getNow,
      createSession,
      deleteSession,
      deleteAllUserSessions,
      cleanupExpiredSessions,
      setSessionCookie,
      clearSessionCookie
    }

    fastify.decorate('auth', authService)
    fastify.decorateRequest('user', null)
    fastify.decorateRequest('session', null)

    function createRoleGuard (
      requiredRole: AuthRole,
      forbiddenMessage: string
    ): (request: FastifyRequest) => Promise<void> {
      return async (request: FastifyRequest): Promise<void> => {
        if (!request.user) {
          throw fastify.httpErrors.unauthorized('Autenticazione richiesta')
        }
        if (request.user.role !== requiredRole) {
          throw fastify.httpErrors.forbidden(forbiddenMessage)
        }
      }
    }

    fastify.decorate(
      'requireSuperadmin',
      createRoleGuard('superadmin', 'Accesso riservato al superadmin')
    )
    fastify.decorate(
      'requireAdmin',
      createRoleGuard('admin', 'Accesso riservato agli amministratori')
    )
    fastify.decorate(
      'requireOperaio',
      createRoleGuard('operaio', 'Accesso riservato agli operai')
    )

    fastify.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
      if (request.routeOptions.config?.public === true) {
        return
      }

      const token = request.cookies[cookieName]
      if (!token) {
        throw fastify.httpErrors.unauthorized('Autenticazione richiesta')
      }

      const tokenHash = hashSessionToken(token)
      const row = lookupSessionStmt.get(tokenHash) as unknown as SessionLookupRow | undefined

      if (!row) {
        clearSessionCookie(reply)
        throw fastify.httpErrors.unauthorized('Sessione non valida')
      }

      const now = getNow()
      if (row.expires_at <= now) {
        deleteSession(tokenHash)
        clearSessionCookie(reply)
        throw fastify.httpErrors.unauthorized('Sessione scaduta')
      }

      if (row.is_active !== 1) {
        deleteAllUserSessions(row.user_id)
        clearSessionCookie(reply)
        throw fastify.httpErrors.unauthorized('Utente non attivo')
      }

      let expiresAt = row.expires_at
      let lastSeenAt = row.last_seen_at

      if (shouldRenewSession({ expiresAt, lastSeenAt }, now, renewalIntervalMs)) {
        expiresAt = now + SESSION_TTL_MS
        lastSeenAt = now
        renewSessionStmt.run(expiresAt, lastSeenAt, tokenHash)
        setSessionCookie(reply, token)
      }

      request.user = {
        id: row.user_id,
        nomeUtente: row.nome_utente,
        username: row.username,
        role: row.ruolo
      }
      request.session = {
        tokenHash: row.token_hash,
        userId: row.user_id,
        expiresAt,
        lastSeenAt,
        createdAt: row.created_at,
        userAgent: row.user_agent
      }
    })

    if (cleanupIntervalMs > 0) {
      const timer = setInterval(() => {
        try {
          cleanupExpiredSessions()
        } catch (err) {
          fastify.log.error({ err }, 'Errore durante la pulizia periodica delle sessioni scadute')
        }
      }, cleanupIntervalMs)
      timer.unref()

      fastify.addHook('onClose', async () => {
        clearInterval(timer)
      })
    }
  },
  {
    name: 'auth',
    dependencies: ['sqlite', 'cookie']
  }
)

declare module 'fastify' {
  export interface FastifyContextConfig {
    public?: boolean
  }

  export interface FastifyRequest {
    user: AuthUser | null
    session: AuthSession | null
  }

  export interface FastifyInstance {
    auth: AuthService
    requireSuperadmin: (request: FastifyRequest, reply: FastifyReply) => Promise<void>
    requireAdmin: (request: FastifyRequest, reply: FastifyReply) => Promise<void>
    requireOperaio: (request: FastifyRequest, reply: FastifyReply) => Promise<void>
  }
}
