import { type DatabaseSync } from 'node:sqlite'
import { hashPassword } from './password.ts'

export interface BootstrapLogger {
  info: (obj: unknown, msg?: string) => void
  warn: (msg: string) => void
}

export interface BootstrapSuperadminOptions {
  env?: NodeJS.ProcessEnv
  logger?: BootstrapLogger
}

export interface BootstrapSuperadminResult {
  status: 'created' | 'already_exists'
  userId: number
  username: string
  envVarsPresent: boolean
}

interface ExistingSuperadminRow {
  id_utente: number
  username: string
}

/**
 * Ensures a single superadmin user exists in SQLite, bootstrapping it from env vars if absent,
 * and clears SUPERADMIN_* variables from the provided env object in memory.
 */
export async function bootstrapSuperadmin (
  db: DatabaseSync,
  options: BootstrapSuperadminOptions = {}
): Promise<BootstrapSuperadminResult> {
  const env = options.env ?? process.env
  const rawUsername = env.SUPERADMIN_USERNAME
  const rawPassword = env.SUPERADMIN_PASSWORD
  const rawName = env.SUPERADMIN_NAME

  const username = rawUsername?.trim() ?? ''
  const password = rawPassword ?? ''
  const nomeUtente = rawName?.trim() || 'Superadmin'
  const hasAnyEnvVar = Boolean(username || password || rawName?.trim())

  try {
    const existing = db
      .prepare("SELECT id_utente, username FROM utente WHERE ruolo = 'superadmin' LIMIT 1")
      .get() as ExistingSuperadminRow | undefined

    if (existing) {
      if (hasAnyEnvVar) {
        options.logger?.warn(
          'Superadmin già presente nel database: le variabili SUPERADMIN_* sono ancora impostate nel file .env e sono state ignorate. Rimuovile per sicurezza.'
        )
      }

      return {
        status: 'already_exists',
        userId: existing.id_utente,
        username: existing.username,
        envVarsPresent: hasAnyEnvVar
      }
    }

    if (!username || !password) {
      throw new Error(
        'Superadmin non presente nel database: configurare SUPERADMIN_USERNAME e SUPERADMIN_PASSWORD nel file .env'
      )
    }

    const passwordHash = await hashPassword(password)
    const res = db
      .prepare(
        "INSERT INTO utente (nome_utente, username, password, ruolo, is_active) VALUES (?, ?, ?, 'superadmin', 1)"
      )
      .run(nomeUtente, username, passwordHash)

    options.logger?.info({ username }, 'Superadmin inizializzato nel database')

    return {
      status: 'created',
      userId: Number(res.lastInsertRowid),
      username,
      envVarsPresent: true
    }
  } finally {
    delete env.SUPERADMIN_USERNAME
    delete env.SUPERADMIN_PASSWORD
    delete env.SUPERADMIN_NAME
  }
}
