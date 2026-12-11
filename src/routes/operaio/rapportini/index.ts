import { Type, type FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox'
import {
  getMonthDateRange,
  getTodayParts,
  isFutureMonth,
  isValidIsoDate
} from '../../../lib/dates.ts'
import { getDatabase, runInTransaction } from '../../../lib/schema.ts'

const MAX_DAILY_HOURS = 13

interface RapportinoRow {
  id_rapportino: number
  id_cantiere: number
  nome_cantiere: string
  data: string
  n_ore: number
  numero_ddt: string | null
  extra_ddt: string | null
  is_confermato: number
}

interface CantiereLookupRow {
  id_cantiere: number
  nome_cantiere: string
  is_active: number
}

interface SumDailyHoursRow {
  total_ore: number
}

const rapportinoSchema = Type.Object({
  id: Type.Integer(),
  idCantiere: Type.Integer(),
  nomeCantiere: Type.String(),
  data: Type.String(),
  nOre: Type.Number(),
  numeroDdt: Type.Union([Type.String(), Type.Null()]),
  extraDdt: Type.Union([Type.String(), Type.Null()]),
  isConfermato: Type.Boolean()
})

const periodoSchema = Type.Object({
  anno: Type.Integer(),
  mese: Type.Integer({ minimum: 1, maximum: 12 }),
  from: Type.String(),
  to: Type.String()
})

const listRapportiniQuerySchema = Type.Object(
  {
    mese: Type.Optional(Type.String({ pattern: '^(0?[1-9]|1[0-2])$' })),
    anno: Type.Optional(Type.String({ pattern: '^\\d{4}$' }))
  },
  { additionalProperties: false }
)

const listRapportiniResponseSchema = Type.Object({
  periodo: periodoSchema,
  rapportini: Type.Array(rapportinoSchema)
})

const createRapportinoBodySchema = Type.Object(
  {
    idCantiere: Type.Integer({ minimum: 1 }),
    data: Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' }),
    nOre: Type.Number({ exclusiveMinimum: 0, maximum: MAX_DAILY_HOURS }),
    numeroDdt: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    extraDdt: Type.Optional(Type.Union([Type.String(), Type.Null()]))
  },
  { additionalProperties: false }
)

const createRapportinoResponseSchema = Type.Object({
  rapportino: rapportinoSchema
})

function mapRapportino (row: RapportinoRow) {
  return {
    id: row.id_rapportino,
    idCantiere: row.id_cantiere,
    nomeCantiere: row.nome_cantiere,
    data: row.data,
    nOre: row.n_ore,
    numeroDdt: row.numero_ddt,
    extraDdt: row.extra_ddt,
    isConfermato: row.is_confermato === 1
  }
}

function normalizeOptionalText (value: string | null | undefined): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function isPrimaryKeyOrUniqueError (err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false
  }
  const errcode = (err as { errcode?: unknown }).errcode
  return (
    err.message.includes('UNIQUE constraint failed') ||
    errcode === 1555 ||
    errcode === 2067
  )
}

const operaioRapportiniRoutes: FastifyPluginAsyncTypebox = async (fastify): Promise<void> => {
  const db = getDatabase(fastify)

  const listRapportiniStmt = db.prepare(`
    SELECT
      r.id_rapportino,
      r.id_cantiere,
      c.nome_cantiere,
      r.data,
      r.n_ore,
      r.numero_ddt,
      r.extra_ddt,
      r.is_confermato
    FROM rapportino r
    JOIN cantiere c ON c.id_cantiere = r.id_cantiere
    WHERE r.id_operaio = ?
      AND r.data >= ?
      AND r.data <= ?
    ORDER BY r.data DESC, r.id_cantiere ASC
  `)

  const findCantiereByIdStmt = db.prepare(`
    SELECT id_cantiere, nome_cantiere, is_active
    FROM cantiere
    WHERE id_cantiere = ?
  `)

  const findExistingRapportinoStmt = db.prepare(`
    SELECT 1 AS found
    FROM rapportino
    WHERE id_operaio = ? AND data = ? AND id_cantiere = ?
  `)

  const sumDailyHoursStmt = db.prepare(`
    SELECT COALESCE(SUM(n_ore), 0) AS total_ore
    FROM rapportino
    WHERE id_operaio = ? AND data = ?
  `)

  const insertRapportinoStmt = db.prepare(`
    INSERT INTO rapportino (
      id_cantiere,
      id_operaio,
      data,
      n_ore,
      numero_ddt,
      extra_ddt,
      created_at,
      created_by
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `)

  const insertAuditStmt = db.prepare(`
    INSERT INTO rapportino_audit (id_rapportino, azione, id_utente, eseguito_il, dettagli)
    VALUES (?, ?, ?, ?, ?)
  `)

  fastify.get(
    '/',
    {
      schema: {
        querystring: listRapportiniQuerySchema,
        response: { 200: listRapportiniResponseSchema }
      }
    },
    async (request) => {
      const operaioId = request.user!.id
      const today = getTodayParts(fastify.auth.now())
      const { mese, anno } = request.query

      if (anno !== undefined && mese === undefined) {
        throw fastify.httpErrors.badRequest("Il parametro 'anno' richiede anche il parametro 'mese'")
      }

      const targetMonth = mese !== undefined ? Number(mese) : today.month
      const targetYear = anno !== undefined ? Number(anno) : today.year

      if (isFutureMonth(targetYear, targetMonth, today)) {
        throw fastify.httpErrors.badRequest('Non è possibile richiedere rapportini di un mese futuro')
      }

      const periodo = getMonthDateRange(targetYear, targetMonth)
      const rows = listRapportiniStmt.all(operaioId, periodo.from, periodo.to) as unknown as RapportinoRow[]

      return {
        periodo,
        rapportini: rows.map(mapRapportino)
      }
    }
  )

  fastify.post(
    '/',
    {
      schema: {
        body: createRapportinoBodySchema,
        response: { 201: createRapportinoResponseSchema }
      }
    },
    async (request, reply) => {
      const operaioId = request.user!.id
      const { idCantiere, data, nOre } = request.body

      if (!isValidIsoDate(data)) {
        throw fastify.httpErrors.badRequest('Data non valida')
      }

      const now = fastify.auth.now()
      const today = getTodayParts(now)
      if (data > today.isoDate) {
        throw fastify.httpErrors.badRequest('Non è possibile inserire un rapportino con data futura')
      }

      const numeroDdt = normalizeOptionalText(request.body.numeroDdt)
      const extraDdt = normalizeOptionalText(request.body.extraDdt)

      const cantiere = findCantiereByIdStmt.get(idCantiere) as unknown as CantiereLookupRow | undefined
      if (!cantiere) {
        throw fastify.httpErrors.notFound('Cantiere non trovato')
      }
      if (cantiere.is_active !== 1) {
        throw fastify.httpErrors.badRequest('Cantiere non attivo')
      }

      const auditDetails = JSON.stringify({
        idCantiere,
        idOperaio: operaioId,
        data,
        nOre,
        numeroDdt,
        extraDdt
      })

      let insertedId: number
      try {
        insertedId = runInTransaction(db, () => {
          const existing = findExistingRapportinoStmt.get(operaioId, data, idCantiere)
          if (existing) {
            throw fastify.httpErrors.conflict('Esiste già un rapportino per questo cantiere in questa data')
          }

          const sumRow = sumDailyHoursStmt.get(operaioId, data) as unknown as SumDailyHoursRow
          const totalOre = Math.round((sumRow.total_ore + nOre) * 1e6) / 1e6
          if (totalOre > MAX_DAILY_HOURS) {
            throw fastify.httpErrors.badRequest(
              `Il totale delle ore giornaliere non può superare ${MAX_DAILY_HOURS}`
            )
          }

          const res = insertRapportinoStmt.run(
            idCantiere,
            operaioId,
            data,
            nOre,
            numeroDdt,
            extraDdt,
            now,
            operaioId
          )
          const rapportinoId = Number(res.lastInsertRowid)
          insertAuditStmt.run(rapportinoId, 'creazione', operaioId, now, auditDetails)
          return rapportinoId
        })
      } catch (err) {
        if (isPrimaryKeyOrUniqueError(err)) {
          throw fastify.httpErrors.conflict('Esiste già un rapportino per questo cantiere in questa data')
        }
        throw err
      }

      return reply.code(201).send({
        rapportino: {
          id: insertedId,
          idCantiere,
          nomeCantiere: cantiere.nome_cantiere,
          data,
          nOre,
          numeroDdt,
          extraDdt,
          isConfermato: false
        }
      })
    }
  )
}

export default operaioRapportiniRoutes
