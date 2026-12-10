import { Type, type FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox'
import { getDatabase } from '../../../lib/schema.ts'

interface CantiereRow {
  id_cantiere: number
  nome_cantiere: string
}

const cantiereSchema = Type.Object({
  id: Type.Integer(),
  nomeCantiere: Type.String()
})

const listCantieriResponseSchema = Type.Object({
  cantieri: Type.Array(cantiereSchema)
})

const operaioCantieriRoutes: FastifyPluginAsyncTypebox = async (fastify): Promise<void> => {
  const db = getDatabase(fastify)

  const listActiveCantieriStmt = db.prepare(`
    SELECT id_cantiere, nome_cantiere
    FROM cantiere
    WHERE is_active = 1
    ORDER BY id_cantiere DESC
  `)

  fastify.get(
    '/',
    {
      schema: {
        response: { 200: listCantieriResponseSchema }
      }
    },
    async () => {
      const rows = listActiveCantieriStmt.all() as unknown as CantiereRow[]
      return {
        cantieri: rows.map((row) => ({
          id: row.id_cantiere,
          nomeCantiere: row.nome_cantiere
        }))
      }
    }
  )
}

export default operaioCantieriRoutes
