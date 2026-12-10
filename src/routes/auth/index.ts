import { Type, type FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox'
import { verifyDummyPassword, verifyPassword } from '../../lib/password.ts'
import { type UserRole, getDatabase } from '../../lib/schema.ts'

interface UtenteRow {
  id_utente: number
  nome_utente: string
  username: string
  password: string
  ruolo: UserRole
  is_active: number
}

const userRoleSchema = Type.Union([
  Type.Literal('operaio'),
  Type.Literal('admin'),
  Type.Literal('superadmin')
])

const authUserSchema = Type.Object({
  id: Type.Integer(),
  nomeUtente: Type.String(),
  username: Type.String(),
  role: userRoleSchema
})

const loginBodySchema = Type.Object(
  {
    username: Type.String({ minLength: 1 }),
    password: Type.String({ minLength: 1 })
  },
  { additionalProperties: false }
)

const loginResponseSchema = Type.Object({
  user: authUserSchema
})

const meResponseSchema = Type.Object({
  user: Type.Union([authUserSchema, Type.Null()])
})

const logoutAllResponseSchema = Type.Object({
  revokedSessions: Type.Integer({ minimum: 0 })
})

const authRoutes: FastifyPluginAsyncTypebox = async (fastify): Promise<void> => {
  const db = getDatabase(fastify)
  const findUserByUsernameStmt = db.prepare(`
    SELECT id_utente, nome_utente, username, password, ruolo, is_active
    FROM utente
    WHERE username = ?
  `)

  fastify.post(
    '/login',
    {
      config: { public: true },
      schema: {
        body: loginBodySchema,
        response: { 200: loginResponseSchema }
      }
    },
    async (request, reply) => {
      const { username, password } = request.body
      const user = findUserByUsernameStmt.get(username) as unknown as UtenteRow | undefined

      if (!user) {
        await verifyDummyPassword(password)
        throw fastify.httpErrors.unauthorized('Credenziali non valide')
      }

      const passwordValid = await verifyPassword(password, user.password)
      if (!passwordValid || user.is_active !== 1) {
        throw fastify.httpErrors.unauthorized('Credenziali non valide')
      }

      const userAgentHeader = request.headers['user-agent']
      const userAgent = typeof userAgentHeader === 'string' && userAgentHeader.length > 0
        ? userAgentHeader
        : null

      const { token } = fastify.auth.createSession(user.id_utente, userAgent)
      fastify.auth.setSessionCookie(reply, token)

      return {
        user: {
          id: user.id_utente,
          nomeUtente: user.nome_utente,
          username: user.username,
          role: user.ruolo
        }
      }
    }
  )

  fastify.post('/logout', async (request, reply) => {
    if (request.session) {
      fastify.auth.deleteSession(request.session.tokenHash)
    }
    fastify.auth.clearSessionCookie(reply)
    return reply.code(204).send()
  })

  fastify.post(
    '/logout-all',
    {
      schema: {
        response: { 200: logoutAllResponseSchema }
      }
    },
    async (request, reply) => {
      const revokedSessions = request.user
        ? fastify.auth.deleteAllUserSessions(request.user.id)
        : 0
      fastify.auth.clearSessionCookie(reply)
      return { revokedSessions }
    }
  )

  fastify.get(
    '/me',
    {
      schema: {
        response: { 200: meResponseSchema }
      }
    },
    async (request) => {
      return { user: request.user }
    }
  )
}

export default authRoutes
