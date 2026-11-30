import { DatabaseSync } from 'node:sqlite'

export type UserRole = 'operaio' | 'admin' | 'superadmin'

export interface InitializeDatabaseOptions {
  isMemory?: boolean
}

/**
 * Extracts and verifies the active single DatabaseSync instance from Fastify.
 */
export function getDatabase (fastify: { sqlite?: unknown }): DatabaseSync {
  if (!(fastify.sqlite instanceof DatabaseSync)) {
    throw new Error('Expected fastify.sqlite to be a DatabaseSync instance')
  }
  return fastify.sqlite
}

const SCHEMA_SQL = `
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS utente (
  id_utente   INTEGER PRIMARY KEY AUTOINCREMENT,
  nome_utente TEXT    NOT NULL,
  username    TEXT    NOT NULL UNIQUE,
  password    TEXT    NOT NULL,
  ruolo       TEXT    NOT NULL DEFAULT 'operaio' CHECK (ruolo IN ('operaio', 'admin', 'superadmin')),
  is_active   INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_utente_single_superadmin
  ON utente(ruolo)
  WHERE ruolo = 'superadmin';

CREATE TABLE IF NOT EXISTS cantiere (
  id_cantiere   INTEGER PRIMARY KEY AUTOINCREMENT,
  nome_cantiere TEXT    NOT NULL,
  is_active     INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))
);

CREATE TABLE IF NOT EXISTS rapportino (
  id_cantiere                      INTEGER NOT NULL,
  id_operaio                       INTEGER NOT NULL,
  data                             TEXT    NOT NULL,
  n_ore                            REAL    NOT NULL CHECK (n_ore > 0),
  descrizione_materiale_utilizzato TEXT,
  PRIMARY KEY (id_cantiere, id_operaio, data),
  FOREIGN KEY (id_cantiere) REFERENCES cantiere(id_cantiere)
    ON UPDATE CASCADE
    ON DELETE RESTRICT,
  FOREIGN KEY (id_operaio) REFERENCES utente(id_utente)
    ON UPDATE CASCADE
    ON DELETE RESTRICT
);

CREATE TRIGGER IF NOT EXISTS trg_rapportino_only_operaio_insert
BEFORE INSERT ON rapportino
FOR EACH ROW
WHEN EXISTS (
  SELECT 1
  FROM utente
  WHERE id_utente = NEW.id_operaio
    AND ruolo <> 'operaio'
)
BEGIN
  SELECT RAISE(ABORT, 'Un rapportino può essere assegnato solo a un operaio');
END;

CREATE TRIGGER IF NOT EXISTS trg_rapportino_only_operaio_update
BEFORE UPDATE OF id_operaio ON rapportino
FOR EACH ROW
WHEN EXISTS (
  SELECT 1
  FROM utente
  WHERE id_utente = NEW.id_operaio
    AND ruolo <> 'operaio'
)
BEGIN
  SELECT RAISE(ABORT, 'Un rapportino può essere assegnato solo a un operaio');
END;

CREATE TRIGGER IF NOT EXISTS trg_utente_only_operaio_with_rapportini
BEFORE UPDATE OF ruolo ON utente
FOR EACH ROW
WHEN NEW.ruolo <> 'operaio' AND EXISTS (
  SELECT 1
  FROM rapportino
  WHERE id_operaio = NEW.id_utente
)
BEGIN
  SELECT RAISE(ABORT, 'Impossibile cambiare ruolo a un utente con rapportini assegnati');
END;

CREATE TABLE IF NOT EXISTS sessions (
  token_hash   TEXT    PRIMARY KEY,
  user_id      INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  created_at   INTEGER NOT NULL,
  user_agent   TEXT,
  FOREIGN KEY (user_id) REFERENCES utente(id_utente)
    ON UPDATE CASCADE
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
`

/**
 * Initializes pragmas, schema tables, triggers, and indexes.
 */
export function initializeDatabase (
  db: DatabaseSync,
  options: InitializeDatabaseOptions = {}
): void {
  if (!options.isMemory) {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;')
  }

  db.exec(SCHEMA_SQL)
}
