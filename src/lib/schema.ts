import { DatabaseSync } from 'node:sqlite'

export type UserRole = 'operaio' | 'admin' | 'superadmin'

export type RapportinoAuditAction =
  | 'creazione'
  | 'modifica'
  | 'conferma'
  | 'revoca_conferma'
  | 'eliminazione'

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

/**
 * Executes a callback inside an immediate SQLite transaction, rolling back on error.
 */
export function runInTransaction<T> (db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (err) {
    if (db.isTransaction) {
      db.exec('ROLLBACK')
    }
    throw err
  }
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
  id_rapportino INTEGER PRIMARY KEY AUTOINCREMENT,
  id_cantiere   INTEGER NOT NULL,
  id_operaio    INTEGER NOT NULL,
  data          TEXT    NOT NULL,
  n_ore         REAL    NOT NULL CHECK (n_ore > 0),
  numero_ddt    TEXT,
  extra_ddt     TEXT,
  created_at    INTEGER NOT NULL,
  created_by    INTEGER NOT NULL,
  updated_at    INTEGER,
  updated_by    INTEGER,
  is_confermato INTEGER NOT NULL DEFAULT 0 CHECK (is_confermato IN (0, 1)),
  confermato_da INTEGER,
  confermato_il INTEGER,
  UNIQUE (id_operaio, data, id_cantiere),
  CHECK (
    (updated_at IS NULL AND updated_by IS NULL)
    OR (updated_at IS NOT NULL AND updated_by IS NOT NULL)
  ),
  CHECK (
    (is_confermato = 0 AND confermato_da IS NULL AND confermato_il IS NULL)
    OR (is_confermato = 1 AND confermato_da IS NOT NULL AND confermato_il IS NOT NULL)
  ),
  FOREIGN KEY (id_cantiere) REFERENCES cantiere(id_cantiere)
    ON UPDATE CASCADE
    ON DELETE RESTRICT,
  FOREIGN KEY (id_operaio) REFERENCES utente(id_utente)
    ON UPDATE CASCADE
    ON DELETE RESTRICT,
  FOREIGN KEY (created_by) REFERENCES utente(id_utente)
    ON UPDATE CASCADE
    ON DELETE RESTRICT,
  FOREIGN KEY (updated_by) REFERENCES utente(id_utente)
    ON UPDATE CASCADE
    ON DELETE RESTRICT,
  FOREIGN KEY (confermato_da) REFERENCES utente(id_utente)
    ON UPDATE CASCADE
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_rapportino_data ON rapportino(data);

CREATE TABLE IF NOT EXISTS rapportino_audit (
  id_audit      INTEGER PRIMARY KEY AUTOINCREMENT,
  id_rapportino INTEGER NOT NULL,
  azione        TEXT    NOT NULL CHECK (
    azione IN ('creazione', 'modifica', 'conferma', 'revoca_conferma', 'eliminazione')
  ),
  id_utente     INTEGER NOT NULL,
  eseguito_il   INTEGER NOT NULL,
  dettagli      TEXT    CHECK (dettagli IS NULL OR json_valid(dettagli)),
  FOREIGN KEY (id_utente) REFERENCES utente(id_utente)
    ON UPDATE CASCADE
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_rapportino_audit_rapportino
  ON rapportino_audit(id_rapportino, eseguito_il DESC, id_audit DESC);
CREATE INDEX IF NOT EXISTS idx_rapportino_audit_utente
  ON rapportino_audit(id_utente);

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

CREATE TRIGGER IF NOT EXISTS trg_rapportino_created_by_insert
BEFORE INSERT ON rapportino
FOR EACH ROW
WHEN EXISTS (
  SELECT 1
  FROM utente
  WHERE id_utente = NEW.id_operaio
    AND ruolo = 'operaio'
) AND EXISTS (
  SELECT 1
  FROM utente
  WHERE id_utente = NEW.created_by
    AND (
      ruolo NOT IN ('operaio', 'admin')
      OR (ruolo = 'operaio' AND id_utente <> NEW.id_operaio)
    )
)
BEGIN
  SELECT RAISE(ABORT, 'Un rapportino può essere creato solo dall''operaio stesso o da un admin');
END;

CREATE TRIGGER IF NOT EXISTS trg_rapportino_created_by_update
BEFORE UPDATE OF created_by, id_operaio ON rapportino
FOR EACH ROW
WHEN EXISTS (
  SELECT 1
  FROM utente
  WHERE id_utente = NEW.id_operaio
    AND ruolo = 'operaio'
) AND EXISTS (
  SELECT 1
  FROM utente
  WHERE id_utente = NEW.created_by
    AND (
      ruolo NOT IN ('operaio', 'admin')
      OR (ruolo = 'operaio' AND id_utente <> NEW.id_operaio)
    )
)
BEGIN
  SELECT RAISE(ABORT, 'Un rapportino può essere creato solo dall''operaio stesso o da un admin');
END;

CREATE TRIGGER IF NOT EXISTS trg_rapportino_admin_actors_insert
BEFORE INSERT ON rapportino
FOR EACH ROW
WHEN (
  NEW.updated_by IS NOT NULL AND EXISTS (
    SELECT 1
    FROM utente
    WHERE id_utente = NEW.updated_by
      AND ruolo <> 'admin'
  )
) OR (
  NEW.confermato_da IS NOT NULL AND EXISTS (
    SELECT 1
    FROM utente
    WHERE id_utente = NEW.confermato_da
      AND ruolo <> 'admin'
  )
)
BEGIN
  SELECT RAISE(ABORT, 'Modifica e conferma di un rapportino sono consentite solo a un admin');
END;

CREATE TRIGGER IF NOT EXISTS trg_rapportino_admin_actors_update
BEFORE UPDATE OF updated_by, confermato_da ON rapportino
FOR EACH ROW
WHEN (
  NEW.updated_by IS NOT NULL AND EXISTS (
    SELECT 1
    FROM utente
    WHERE id_utente = NEW.updated_by
      AND ruolo <> 'admin'
  )
) OR (
  NEW.confermato_da IS NOT NULL AND EXISTS (
    SELECT 1
    FROM utente
    WHERE id_utente = NEW.confermato_da
      AND ruolo <> 'admin'
  )
)
BEGIN
  SELECT RAISE(ABORT, 'Modifica e conferma di un rapportino sono consentite solo a un admin');
END;

CREATE TRIGGER IF NOT EXISTS trg_rapportino_no_update_when_confirmed
BEFORE UPDATE OF id_cantiere, id_operaio, data, n_ore, numero_ddt, extra_ddt, created_at, created_by, updated_at, updated_by ON rapportino
FOR EACH ROW
WHEN OLD.is_confermato = 1
BEGIN
  SELECT RAISE(ABORT, 'Impossibile modificare un rapportino confermato: revocare prima la conferma');
END;

CREATE TRIGGER IF NOT EXISTS trg_rapportino_no_delete_when_confirmed
BEFORE DELETE ON rapportino
FOR EACH ROW
WHEN OLD.is_confermato = 1
BEGIN
  SELECT RAISE(ABORT, 'Impossibile eliminare un rapportino confermato: revocare prima la conferma');
END;

CREATE TRIGGER IF NOT EXISTS trg_rapportino_audit_actor_role_insert
BEFORE INSERT ON rapportino_audit
FOR EACH ROW
WHEN (
  NEW.azione = 'creazione' AND (
    EXISTS (
      SELECT 1
      FROM utente
      WHERE id_utente = NEW.id_utente
        AND ruolo NOT IN ('operaio', 'admin')
    )
    OR (
      EXISTS (
        SELECT 1
        FROM utente
        WHERE id_utente = NEW.id_utente
          AND ruolo = 'operaio'
      )
      AND EXISTS (
        SELECT 1
        FROM rapportino
        WHERE id_rapportino = NEW.id_rapportino
          AND id_operaio <> NEW.id_utente
      )
    )
  )
) OR (
  NEW.azione <> 'creazione' AND EXISTS (
    SELECT 1
    FROM utente
    WHERE id_utente = NEW.id_utente
      AND ruolo <> 'admin'
  )
)
BEGIN
  SELECT RAISE(ABORT, 'Ruolo utente non consentito per questa azione di audit');
END;

CREATE TRIGGER IF NOT EXISTS trg_rapportino_audit_no_update
BEFORE UPDATE ON rapportino_audit
FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'Impossibile modificare un record di rapportino_audit');
END;

CREATE TRIGGER IF NOT EXISTS trg_rapportino_audit_no_delete
BEFORE DELETE ON rapportino_audit
FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'Impossibile eliminare un record di rapportino_audit');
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

CREATE TRIGGER IF NOT EXISTS trg_utente_only_admin_with_admin_actions
BEFORE UPDATE OF ruolo ON utente
FOR EACH ROW
WHEN (
  NEW.ruolo <> 'admin' AND (
    EXISTS (
      SELECT 1
      FROM rapportino
      WHERE updated_by = NEW.id_utente
         OR confermato_da = NEW.id_utente
         OR (created_by = NEW.id_utente AND id_operaio <> NEW.id_utente)
    )
    OR EXISTS (
      SELECT 1
      FROM rapportino_audit
      WHERE id_utente = NEW.id_utente
        AND (azione <> 'creazione' OR OLD.ruolo = 'admin')
    )
  )
) OR (
  NEW.ruolo NOT IN ('operaio', 'admin') AND (
    EXISTS (
      SELECT 1
      FROM rapportino
      WHERE created_by = NEW.id_utente
    )
    OR EXISTS (
      SELECT 1
      FROM rapportino_audit
      WHERE id_utente = NEW.id_utente
    )
  )
)
BEGIN
  SELECT RAISE(ABORT, 'Impossibile cambiare ruolo a un utente con azioni registrate sui rapportini');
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
