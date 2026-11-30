import * as fs from 'node:fs'
import * as path from 'node:path'
import fp from 'fastify-plugin'
import fastifySqlite from 'fastify-sqlite'
import { bootstrapSuperadmin } from '../lib/bootstrap.ts'
import { getDatabase, initializeDatabase } from '../lib/schema.ts'

export interface SqliteAppPluginOptions {
  dbFile?: string
  readOnly?: boolean
  verbose?: boolean
  bootstrapEnv?: NodeJS.ProcessEnv
}

export default fp<SqliteAppPluginOptions>(
  async (fastify, opts) => {
    const dbFile = opts.dbFile ?? process.env.SQLITE_DB_FILE ?? path.join(process.cwd(), 'data', 'ediltrack.sqlite')

    if (dbFile !== ':memory:') {
      fs.mkdirSync(path.dirname(dbFile), { recursive: true })
    }

    await fastify.register(fastifySqlite, {
      ...opts,
      dbFile
    })

    const db = getDatabase(fastify)

    initializeDatabase(db, { isMemory: dbFile === ':memory:' })

    if (!opts.readOnly) {
      await bootstrapSuperadmin(db, {
        env: opts.bootstrapEnv ?? process.env,
        logger: fastify.log
      })
    }
  },
  { name: 'sqlite' }
)
