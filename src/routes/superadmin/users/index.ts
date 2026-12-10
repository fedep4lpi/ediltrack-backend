import { Type, type FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox'
import { hashPassword } from '../../../lib/password.ts'
import { type UserRole, getDatabase } from '../../../lib/schema.ts'

type ManagedUserRole = 'operaio' | 'admin'

interface UtenteRow {
  id_utente: number
  nome_utente: string
  username: string
  ruolo: UserRole
  is_active: number
}

interface ManagedUserRow extends UtenteRow {
  ruolo: ManagedUserRole
}

const managedRoleSchema = Type.Union([
  Type.Literal('operaio'),
  Type.Literal('admin')
])

const managedUserSchema = Type.Object({
  id: Type.Integer(),
  nomeUtente: Type.String(),
  username: Type.String(),
  role: managedRoleSchema,
  isActive: Type.Boolean()
})

const userIdParamsSchema = Type.Object({
  id: Type.Integer({ minimum: 1 })
})

const listUsersResponseSchema = Type.Object({
  active: Type.Array(managedUserSchema),
  inactive: Type.Array(managedUserSchema)
})

const createUserBodySchema = Type.Object(
  {
    nomeUtente: Type.String({ minLength: 1 }),
    username: Type.String({ minLength: 1 }),
    password: Type.String({ minLength: 8 }),
    role: Type.Optional(managedRoleSchema)
  },
  { additionalProperties: false }
)

const createUserResponseSchema = Type.Object({
  user: managedUserSchema
})

const updateStatusBodySchema = Type.Object(
  {
    isActive: Type.Boolean()
  },
  { additionalProperties: false }
)

const updateStatusResponseSchema = Type.Object({
  user: managedUserSchema,
  revokedSessions: Type.Integer({ minimum: 0 })
})

const resetPasswordBodySchema = Type.Object(
  {
    password: Type.String({ minLength: 8 })
  },
  { additionalProperties: false }
)

const resetPasswordResponseSchema = Type.Object({
  user: managedUserSchema,
  revokedSessions: Type.Integer({ minimum: 0 })
})

function mapManagedUser (row: ManagedUserRow) {
  return {
    id: row.id_utente,
    nomeUtente: row.nome_utente,
    username: row.username,
    role: row.ruolo,
    isActive: row.is_active === 1
  }
}

function isUniqueConstraintError (err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false
  }
  const errcode = (err as { errcode?: unknown }).errcode
  return err.message.includes('UNIQUE constraint failed') || errcode === 2067
}

const superadminUsersRoutes: FastifyPluginAsyncTypebox = async (fastify): Promise<void> => {
  const db = getDatabase(fastify)

  const listManagedUsersStmt = db.prepare(`
    SELECT id_utente, nome_utente, username, ruolo, is_active
    FROM utente
    WHERE ruolo <> 'superadmin'
    ORDER BY id_utente ASC
  `)

  const findUserByIdStmt = db.prepare(`
    SELECT id_utente, nome_utente, username, ruolo, is_active
    FROM utente
    WHERE id_utente = ?
  `)

  const findUserByUsernameStmt = db.prepare(`
    SELECT id_utente
    FROM utente
    WHERE username = ?
  `)

  const insertUserStmt = db.prepare(`
    INSERT INTO utente (nome_utente, username, password, ruolo, is_active)
    VALUES (?, ?, ?, ?, 1)
  `)

  const updateUserStatusStmt = db.prepare(`
    UPDATE utente
    SET is_active = ?
    WHERE id_utente = ? AND ruolo <> 'superadmin'
  `)

  const updateUserPasswordStmt = db.prepare(`
    UPDATE utente
    SET password = ?
    WHERE id_utente = ? AND ruolo <> 'superadmin'
  `)

  function findManagedUserOrThrow (
    id: number,
    superadminForbiddenMessage: string
  ): ManagedUserRow {
    const user = findUserByIdStmt.get(id) as unknown as UtenteRow | undefined
    if (!user) {
      throw fastify.httpErrors.notFound('Utente non trovato')
    }
    if (user.ruolo === 'superadmin') {
      throw fastify.httpErrors.forbidden(superadminForbiddenMessage)
    }
    return user as ManagedUserRow
  }

  fastify.get(
    '/',
    {
      schema: {
        response: { 200: listUsersResponseSchema }
      }
    },
    async () => {
      const rows = listManagedUsersStmt.all() as unknown as ManagedUserRow[]
      const active: Array<ReturnType<typeof mapManagedUser>> = []
      const inactive: Array<ReturnType<typeof mapManagedUser>> = []

      for (const row of rows) {
        const mapped = mapManagedUser(row)
        if (row.is_active === 1) {
          active.push(mapped)
        } else {
          inactive.push(mapped)
        }
      }

      return { active, inactive }
    }
  )

  fastify.post(
    '/',
    {
      schema: {
        body: createUserBodySchema,
        response: { 201: createUserResponseSchema }
      }
    },
    async (request, reply) => {
      const nomeUtente = request.body.nomeUtente.trim()
      const username = request.body.username.trim()

      if (!nomeUtente || !username) {
        throw fastify.httpErrors.badRequest('nomeUtente e username non possono essere vuoti')
      }

      const role: ManagedUserRole = request.body.role ?? 'operaio'

      const existing = findUserByUsernameStmt.get(username)
      if (existing) {
        throw fastify.httpErrors.conflict('Username già in uso')
      }

      const passwordHash = await hashPassword(request.body.password)

      let lastInsertRowid: number | bigint
      try {
        const res = insertUserStmt.run(nomeUtente, username, passwordHash, role)
        lastInsertRowid = res.lastInsertRowid
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          throw fastify.httpErrors.conflict('Username già in uso')
        }
        throw err
      }

      return reply.code(201).send({
        user: {
          id: Number(lastInsertRowid),
          nomeUtente,
          username,
          role,
          isActive: true
        }
      })
    }
  )

  fastify.patch(
    '/:id/status',
    {
      schema: {
        params: userIdParamsSchema,
        body: updateStatusBodySchema,
        response: { 200: updateStatusResponseSchema }
      }
    },
    async (request) => {
      const user = findManagedUserOrThrow(
        request.params.id,
        'Non è possibile modificare lo stato del superadmin'
      )

      const nextIsActive = request.body.isActive ? 1 : 0
      updateUserStatusStmt.run(nextIsActive, user.id_utente)

      const revokedSessions = request.body.isActive
        ? 0
        : fastify.auth.deleteAllUserSessions(user.id_utente)

      return {
        user: mapManagedUser({
          ...user,
          is_active: nextIsActive
        }),
        revokedSessions
      }
    }
  )

  fastify.patch(
    '/:id/password',
    {
      schema: {
        params: userIdParamsSchema,
        body: resetPasswordBodySchema,
        response: { 200: resetPasswordResponseSchema }
      }
    },
    async (request) => {
      const user = findManagedUserOrThrow(
        request.params.id,
        'Non è possibile resettare la password del superadmin'
      )

      const passwordHash = await hashPassword(request.body.password)
      const res = updateUserPasswordStmt.run(passwordHash, user.id_utente)
      if (Number(res.changes) === 0) {
        throw fastify.httpErrors.notFound('Utente non trovato')
      }

      const revokedSessions = fastify.auth.deleteAllUserSessions(user.id_utente)

      return {
        user: mapManagedUser(user),
        revokedSessions
      }
    }
  )
}

export default superadminUsersRoutes
