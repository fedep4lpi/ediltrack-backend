import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import Fastify from 'fastify'
import sqlitePlugin from '../../src/plugins/sqlite.ts'

function getDb (fastify: { sqlite?: unknown }): DatabaseSync {
  assert.ok(fastify.sqlite instanceof DatabaseSync)
  return fastify.sqlite
}

test('sqlite plugin creates schema, enables foreign keys, and enforces operaio-only triggers', async (t) => {
  const fastify = Fastify()
  t.after(async () => {
    await fastify.close()
  })

  await fastify.register(sqlitePlugin, { dbFile: ':memory:' })
  await fastify.ready()

  const db = getDb(fastify)

  const fk = db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }
  assert.equal(fk.foreign_keys, 1)

  const objects = db
    .prepare(
      `SELECT type, name FROM sqlite_master
       WHERE type IN ('table', 'trigger')
         AND name NOT LIKE 'sqlite_%'
       ORDER BY type, name`
    )
    .all() as Array<{ type: string, name: string }>

  assert.deepEqual(
    objects.map((row) => ({ ...row })),
    [
      { type: 'table', name: 'cantiere' },
      { type: 'table', name: 'rapportino' },
      { type: 'table', name: 'utente' },
      { type: 'trigger', name: 'trg_rapportino_only_operaio_insert' },
      { type: 'trigger', name: 'trg_rapportino_only_operaio_update' },
      { type: 'trigger', name: 'trg_utente_no_admin_with_rapportini' }
    ]
  )

  const operaioRes = db
    .prepare('INSERT INTO utente (nome_utente, username, password, is_admin) VALUES (?, ?, ?, ?)')
    .run('Mario Rossi', 'm.rossi', 'hash1', 0)
  const adminRes = db
    .prepare('INSERT INTO utente (nome_utente, username, password, is_admin) VALUES (?, ?, ?, ?)')
    .run('Luigi Verdi', 'l.verdi', 'hash2', 1)
  const cantiereRes = db
    .prepare('INSERT INTO cantiere (nome_cantiere, is_active) VALUES (?, ?)')
    .run('Cantiere Nord', 1)

  const idOperaio = Number(operaioRes.lastInsertRowid)
  const idAdmin = Number(adminRes.lastInsertRowid)
  const idCantiere = Number(cantiereRes.lastInsertRowid)

  // Inserting a rapportino for an operaio succeeds
  db.prepare(
    'INSERT INTO rapportino (id_cantiere, id_operaio, data, n_ore, descrizione_materiale_utilizzato) VALUES (?, ?, ?, ?, ?)'
  ).run(idCantiere, idOperaio, '2026-11-27', 8, null)

  // Inserting a rapportino for an admin fails
  assert.throws(() => {
    db.prepare(
      'INSERT INTO rapportino (id_cantiere, id_operaio, data, n_ore) VALUES (?, ?, ?, ?)'
    ).run(idCantiere, idAdmin, '2026-11-28', 4)
  }, /solo a un operaio/)

  // Reassigning an existing rapportino to an admin fails
  assert.throws(() => {
    db.prepare(
      'UPDATE rapportino SET id_operaio = ? WHERE id_cantiere = ? AND id_operaio = ? AND data = ?'
    ).run(idAdmin, idCantiere, idOperaio, '2026-11-27')
  }, /solo a un operaio/)

  // Promoting an operaio with existing rapportini to admin fails
  assert.throws(() => {
    db.prepare('UPDATE utente SET is_admin = 1 WHERE id_utente = ?').run(idOperaio)
  }, /rapportini assegnati/)
})

test('sqlite plugin startup is idempotent on existing database file', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ediltrack-sqlite-'))
  const dbFile = path.join(tmpDir, 'nested', 'test.sqlite')
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  const app1 = Fastify()
  await app1.register(sqlitePlugin, { dbFile })
  await app1.ready()
  getDb(app1)
    .prepare('INSERT INTO utente (nome_utente, username, password, is_admin) VALUES (?, ?, ?, ?)')
    .run('Anna Bianchi', 'a.bianchi', 'hash', 0)
  await app1.close()

  const app2 = Fastify()
  t.after(async () => {
    await app2.close()
  })
  await app2.register(sqlitePlugin, { dbFile })
  await app2.ready()

  const row = getDb(app2)
    .prepare('SELECT nome_utente, username, is_admin FROM utente WHERE username = ?')
    .get('a.bianchi') as { nome_utente: string, username: string, is_admin: number } | undefined

  assert.deepEqual(row ? { ...row } : undefined, {
    nome_utente: 'Anna Bianchi',
    username: 'a.bianchi',
    is_admin: 0
  })
})
