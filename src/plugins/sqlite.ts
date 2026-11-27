import * as fs from 'node:fs'
import * as path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import fp from 'fastify-plugin'
import fastifySqlite from 'fastify-sqlite'

export interface SqliteAppPluginOptions {
  dbFile?: string
  readOnly?: boolean
  verbose?: boolean
}

const SCHEMA_SQL = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS utente (
  id_utente   INTEGER PRIMARY KEY AUTOINCREMENT,
  nome_utente TEXT    NOT NULL,
  username    TEXT    NOT NULL UNIQUE,
  password    TEXT    NOT NULL,
  is_admin    INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1))
);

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
    AND is_admin = 1
)
BEGIN
  SELECT RAISE(ABORT, 'Un rapportino può essere assegnato solo a un operaio (is_admin = 0)');
END;

CREATE TRIGGER IF NOT EXISTS trg_rapportino_only_operaio_update
BEFORE UPDATE OF id_operaio ON rapportino
FOR EACH ROW
WHEN EXISTS (
  SELECT 1
  FROM utente
  WHERE id_utente = NEW.id_operaio
    AND is_admin = 1
)
BEGIN
  SELECT RAISE(ABORT, 'Un rapportino può essere assegnato solo a un operaio (is_admin = 0)');
END;

CREATE TRIGGER IF NOT EXISTS trg_utente_no_admin_with_rapportini
BEFORE UPDATE OF is_admin ON utente
FOR EACH ROW
WHEN NEW.is_admin = 1 AND EXISTS (
  SELECT 1
  FROM rapportino
  WHERE id_operaio = NEW.id_utente
)
BEGIN
  SELECT RAISE(ABORT, 'Impossibile impostare is_admin = 1 per un utente con rapportini assegnati');
END;
`

export default fp<SqliteAppPluginOptions>(async (fastify, opts) => {
  const dbFile = opts.dbFile ?? process.env.SQLITE_DB_FILE ?? path.join(process.cwd(), 'data', 'ediltrack.sqlite')

  if (dbFile !== ':memory:') {
    fs.mkdirSync(path.dirname(dbFile), { recursive: true })
  }

  await fastify.register(fastifySqlite, {
    ...opts,
    dbFile
  })

  const db = fastify.sqlite
  if (!(db instanceof DatabaseSync)) {
    throw new Error('Expected fastify.sqlite to be a DatabaseSync instance')
  }

  db.exec(SCHEMA_SQL)
})
