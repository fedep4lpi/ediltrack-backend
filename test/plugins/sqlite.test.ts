import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { Writable } from 'node:stream'
import { DatabaseSync } from 'node:sqlite'
import Fastify from 'fastify'
import { verifyPassword } from '../../src/lib/password.ts'
import { runInTransaction } from '../../src/lib/schema.ts'
import sqlitePlugin from '../../src/plugins/sqlite.ts'

function getDb (fastify: { sqlite?: unknown }): DatabaseSync {
  assert.ok(fastify.sqlite instanceof DatabaseSync)
  return fastify.sqlite
}

test('sqlite plugin creates schema, enforces single superadmin and operaio-only triggers', async (t) => {
  const fastify = Fastify()
  t.after(async () => {
    await fastify.close()
  })

  const bootstrapEnv: NodeJS.ProcessEnv = {
    SUPERADMIN_USERNAME: 'root.super',
    SUPERADMIN_PASSWORD: 'SuperSecretPassword1!',
    SUPERADMIN_NAME: 'Root Superadmin'
  }

  await fastify.register(sqlitePlugin, {
    dbFile: ':memory:',
    bootstrapEnv
  })
  await fastify.ready()

  const db = getDb(fastify)

  const fk = db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }
  assert.equal(fk.foreign_keys, 1)

  const objects = db
    .prepare(
      `SELECT type, name FROM sqlite_master
       WHERE type IN ('table', 'trigger', 'index')
         AND name NOT LIKE 'sqlite_%'
       ORDER BY type, name`
    )
    .all() as Array<{ type: string, name: string }>

  assert.deepEqual(
    objects.map((row) => ({ ...row })),
    [
      { type: 'index', name: 'idx_rapportino_audit_rapportino' },
      { type: 'index', name: 'idx_rapportino_audit_utente' },
      { type: 'index', name: 'idx_rapportino_data' },
      { type: 'index', name: 'idx_sessions_expires_at' },
      { type: 'index', name: 'idx_sessions_user_id' },
      { type: 'index', name: 'idx_utente_single_superadmin' },
      { type: 'table', name: 'cantiere' },
      { type: 'table', name: 'rapportino' },
      { type: 'table', name: 'rapportino_audit' },
      { type: 'table', name: 'sessions' },
      { type: 'table', name: 'utente' },
      { type: 'trigger', name: 'trg_rapportino_admin_actors_insert' },
      { type: 'trigger', name: 'trg_rapportino_admin_actors_update' },
      { type: 'trigger', name: 'trg_rapportino_audit_actor_role_insert' },
      { type: 'trigger', name: 'trg_rapportino_audit_no_delete' },
      { type: 'trigger', name: 'trg_rapportino_audit_no_update' },
      { type: 'trigger', name: 'trg_rapportino_created_by_insert' },
      { type: 'trigger', name: 'trg_rapportino_created_by_update' },
      { type: 'trigger', name: 'trg_rapportino_no_delete_when_confirmed' },
      { type: 'trigger', name: 'trg_rapportino_no_update_when_confirmed' },
      { type: 'trigger', name: 'trg_rapportino_only_operaio_insert' },
      { type: 'trigger', name: 'trg_rapportino_only_operaio_update' },
      { type: 'trigger', name: 'trg_utente_only_admin_with_admin_actions' },
      { type: 'trigger', name: 'trg_utente_only_operaio_with_rapportini' }
    ]
  )

  const rapportinoColumns = db
    .prepare('PRAGMA table_info(rapportino)')
    .all() as Array<{ name: string, pk: number }>
  const pkColumns = rapportinoColumns
    .filter((col) => col.pk > 0)
    .sort((a, b) => a.pk - b.pk)
    .map((col) => col.name)
  assert.deepEqual(pkColumns, ['id_rapportino'])

  const superadminRow = db
    .prepare("SELECT id_utente, nome_utente, username, password, ruolo, is_active FROM utente WHERE ruolo = 'superadmin'")
    .get() as {
      id_utente: number
      nome_utente: string
      username: string
      password: string
      ruolo: string
      is_active: number
    } | undefined

  assert.ok(superadminRow)
  assert.equal(superadminRow.nome_utente, 'Root Superadmin')
  assert.equal(superadminRow.username, 'root.super')
  assert.equal(superadminRow.ruolo, 'superadmin')
  assert.equal(superadminRow.is_active, 1)
  assert.equal(await verifyPassword('SuperSecretPassword1!', superadminRow.password), true)

  // bootstrapEnv is cleared in memory after bootstrap
  assert.equal(bootstrapEnv.SUPERADMIN_USERNAME, undefined)
  assert.equal(bootstrapEnv.SUPERADMIN_PASSWORD, undefined)
  assert.equal(bootstrapEnv.SUPERADMIN_NAME, undefined)

  // Inserting a second superadmin fails due to partial unique index
  assert.throws(() => {
    db.prepare(
      "INSERT INTO utente (nome_utente, username, password, ruolo) VALUES (?, ?, ?, 'superadmin')"
    ).run('Secondo Super', 'second.super', 'hash')
  }, /UNIQUE constraint failed/)

  // Invalid ruolo fails CHECK constraint
  assert.throws(() => {
    db.prepare(
      "INSERT INTO utente (nome_utente, username, password, ruolo) VALUES (?, ?, ?, 'manager')"
    ).run('Bad Role', 'bad.role', 'hash')
  }, /CHECK constraint failed/)

  // Default ruolo is 'operaio' and default is_active is 1
  const operaioRes = db
    .prepare('INSERT INTO utente (nome_utente, username, password) VALUES (?, ?, ?)')
    .run('Mario Rossi', 'm.rossi', 'hash1')
  const adminRes = db
    .prepare("INSERT INTO utente (nome_utente, username, password, ruolo) VALUES (?, ?, ?, 'admin')")
    .run('Luigi Verdi', 'l.verdi', 'hash2')
  const cantiereRes = db
    .prepare('INSERT INTO cantiere (nome_cantiere, is_active) VALUES (?, ?)')
    .run('Cantiere Nord', 1)

  const idOperaio = Number(operaioRes.lastInsertRowid)
  const idAdmin = Number(adminRes.lastInsertRowid)
  const idCantiere = Number(cantiereRes.lastInsertRowid)

  const operaioRow = db
    .prepare('SELECT ruolo, is_active FROM utente WHERE id_utente = ?')
    .get(idOperaio) as { ruolo: string, is_active: number }
  assert.equal(operaioRow.ruolo, 'operaio')
  assert.equal(operaioRow.is_active, 1)

  // sessions ON DELETE CASCADE removes user sessions when utente is deleted
  db.prepare(
    'INSERT INTO sessions (token_hash, user_id, expires_at, last_seen_at, created_at, user_agent) VALUES (?, ?, ?, ?, ?, ?)'
  ).run('a'.repeat(64), idAdmin, Date.now() + 10000, Date.now(), Date.now(), 'test-agent')
  db.prepare('DELETE FROM utente WHERE id_utente = ?').run(idAdmin)
  const remainingSessions = db
    .prepare('SELECT COUNT(*) AS count FROM sessions WHERE user_id = ?')
    .get(idAdmin) as { count: number }
  assert.equal(remainingSessions.count, 0)

  // Re-insert admin for trigger assertions
  const admin2Res = db
    .prepare("INSERT INTO utente (nome_utente, username, password, ruolo) VALUES (?, ?, ?, 'admin')")
    .run('Luigi Verdi', 'l.verdi', 'hash2')
  const idAdmin2 = Number(admin2Res.lastInsertRowid)

  // Inserting a rapportino for an operaio succeeds
  db.prepare(
    'INSERT INTO rapportino (id_cantiere, id_operaio, data, n_ore, numero_ddt, extra_ddt, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(idCantiere, idOperaio, '2026-11-27', 8, null, null, 1000, idOperaio)

  // Duplicate (id_operaio, data, id_cantiere) fails UNIQUE constraint
  assert.throws(() => {
    db.prepare(
      'INSERT INTO rapportino (id_cantiere, id_operaio, data, n_ore, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(idCantiere, idOperaio, '2026-11-27', 4, 1001, idOperaio)
  }, /UNIQUE constraint failed/)

  // Inserting a rapportino for an admin or superadmin fails
  assert.throws(() => {
    db.prepare(
      'INSERT INTO rapportino (id_cantiere, id_operaio, data, n_ore, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(idCantiere, idAdmin2, '2026-11-28', 4, 1000, idAdmin2)
  }, /solo a un operaio/)

  assert.throws(() => {
    db.prepare(
      'INSERT INTO rapportino (id_cantiere, id_operaio, data, n_ore, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(idCantiere, superadminRow.id_utente, '2026-11-28', 4, 1000, idAdmin2)
  }, /solo a un operaio/)

  // Reassigning an existing rapportino to an admin or superadmin fails
  assert.throws(() => {
    db.prepare(
      'UPDATE rapportino SET id_operaio = ? WHERE id_cantiere = ? AND id_operaio = ? AND data = ?'
    ).run(idAdmin2, idCantiere, idOperaio, '2026-11-27')
  }, /solo a un operaio/)

  assert.throws(() => {
    db.prepare(
      'UPDATE rapportino SET id_operaio = ? WHERE id_cantiere = ? AND id_operaio = ? AND data = ?'
    ).run(superadminRow.id_utente, idCantiere, idOperaio, '2026-11-27')
  }, /solo a un operaio/)

  // Changing ruolo from operaio to admin fails when rapportini exist
  assert.throws(() => {
    db.prepare("UPDATE utente SET ruolo = 'admin' WHERE id_utente = ?").run(idOperaio)
  }, /rapportini assegnati/)
})

test('rapportino and rapportino_audit enforce CHECK constraints, role triggers, confirmation immutability, append-only audit, and AUTOINCREMENT', async (t) => {
  const fastify = Fastify()
  t.after(async () => {
    await fastify.close()
  })

  await fastify.register(sqlitePlugin, {
    dbFile: ':memory:',
    bootstrapEnv: {
      SUPERADMIN_USERNAME: 'root.super',
      SUPERADMIN_PASSWORD: 'SuperSecretPassword1!',
      SUPERADMIN_NAME: 'Root Superadmin'
    }
  })
  await fastify.ready()

  const db = getDb(fastify)

  const superadmin = db
    .prepare("SELECT id_utente FROM utente WHERE ruolo = 'superadmin'")
    .get() as { id_utente: number }
  const idSuper = superadmin.id_utente

  const idOperaio1 = Number(
    db
      .prepare("INSERT INTO utente (nome_utente, username, password, ruolo) VALUES (?, ?, ?, 'operaio')")
      .run('Operaio Uno', 'op.1', 'h1').lastInsertRowid
  )
  const idOperaio2 = Number(
    db
      .prepare("INSERT INTO utente (nome_utente, username, password, ruolo) VALUES (?, ?, ?, 'operaio')")
      .run('Operaio Due', 'op.2', 'h2').lastInsertRowid
  )
  const idAdmin1 = Number(
    db
      .prepare("INSERT INTO utente (nome_utente, username, password, ruolo) VALUES (?, ?, ?, 'admin')")
      .run('Admin Uno', 'adm.1', 'h3').lastInsertRowid
  )
  const idAdmin2 = Number(
    db
      .prepare("INSERT INTO utente (nome_utente, username, password, ruolo) VALUES (?, ?, ?, 'admin')")
      .run('Admin Due', 'adm.2', 'h4').lastInsertRowid
  )
  const idCantiere = Number(
    db
      .prepare('INSERT INTO cantiere (nome_cantiere, is_active) VALUES (?, ?)')
      .run('Cantiere Alpha', 1).lastInsertRowid
  )

  // CHECK constraints on updated_at / updated_by and is_confermato / confermato_da / confermato_il
  assert.throws(() => {
    db.prepare(
      'INSERT INTO rapportino (id_cantiere, id_operaio, data, n_ore, created_at, created_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(idCantiere, idOperaio1, '2026-05-01', 8, 1000, idOperaio1, 1001)
  }, /CHECK constraint failed/)

  assert.throws(() => {
    db.prepare(
      'INSERT INTO rapportino (id_cantiere, id_operaio, data, n_ore, created_at, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(idCantiere, idOperaio1, '2026-05-01', 8, 1000, idOperaio1, idAdmin1)
  }, /CHECK constraint failed/)

  assert.throws(() => {
    db.prepare(
      'INSERT INTO rapportino (id_cantiere, id_operaio, data, n_ore, created_at, created_by, is_confermato) VALUES (?, ?, ?, ?, ?, ?, 1)'
    ).run(idCantiere, idOperaio1, '2026-05-01', 8, 1000, idOperaio1)
  }, /CHECK constraint failed/)

  assert.throws(() => {
    db.prepare(
      'INSERT INTO rapportino (id_cantiere, id_operaio, data, n_ore, created_at, created_by, is_confermato, confermato_da) VALUES (?, ?, ?, ?, ?, ?, 1, ?)'
    ).run(idCantiere, idOperaio1, '2026-05-01', 8, 1000, idOperaio1, idAdmin1)
  }, /CHECK constraint failed/)

  assert.throws(() => {
    db.prepare(
      'INSERT INTO rapportino (id_cantiere, id_operaio, data, n_ore, created_at, created_by, is_confermato, confermato_il) VALUES (?, ?, ?, ?, ?, ?, 0, ?)'
    ).run(idCantiere, idOperaio1, '2026-05-01', 8, 1000, idOperaio1, 1002)
  }, /CHECK constraint failed/)

  // created_by role triggers: operaio can create only for self; admin can create for operaio; superadmin cannot create
  assert.throws(() => {
    db.prepare(
      'INSERT INTO rapportino (id_cantiere, id_operaio, data, n_ore, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(idCantiere, idOperaio1, '2026-05-01', 8, 1000, idOperaio2)
  }, /creato solo dall'operaio stesso o da un admin/)

  assert.throws(() => {
    db.prepare(
      'INSERT INTO rapportino (id_cantiere, id_operaio, data, n_ore, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(idCantiere, idOperaio1, '2026-05-01', 8, 1000, idSuper)
  }, /creato solo dall'operaio stesso o da un admin/)

  const r1Id = Number(
    db
      .prepare(
        'INSERT INTO rapportino (id_cantiere, id_operaio, data, n_ore, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(idCantiere, idOperaio1, '2026-05-01', 8, 1000, idOperaio1).lastInsertRowid
  )

  const r2Id = Number(
    db
      .prepare(
        'INSERT INTO rapportino (id_cantiere, id_operaio, data, n_ore, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(idCantiere, idOperaio1, '2026-05-02', 6, 2000, idAdmin2).lastInsertRowid
  )

  assert.throws(() => {
    db.prepare('UPDATE rapportino SET created_by = ? WHERE id_rapportino = ?').run(idOperaio2, r1Id)
  }, /creato solo dall'operaio stesso o da un admin/)

  // updated_by and confermato_da role triggers: only admin allowed on INSERT and UPDATE
  assert.throws(() => {
    db.prepare(
      'INSERT INTO rapportino (id_cantiere, id_operaio, data, n_ore, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(idCantiere, idOperaio1, '2026-05-03', 4, 1000, idOperaio1, 1001, idOperaio1)
  }, /solo a un admin/)

  assert.throws(() => {
    db.prepare(
      'INSERT INTO rapportino (id_cantiere, id_operaio, data, n_ore, created_at, created_by, is_confermato, confermato_da, confermato_il) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)'
    ).run(idCantiere, idOperaio1, '2026-05-03', 4, 1000, idOperaio1, idSuper, 1001)
  }, /solo a un admin/)

  assert.throws(() => {
    db.prepare('UPDATE rapportino SET updated_at = ?, updated_by = ? WHERE id_rapportino = ?').run(
      1100,
      idOperaio1,
      r1Id
    )
  }, /solo a un admin/)

  assert.throws(() => {
    db.prepare(
      'UPDATE rapportino SET is_confermato = 1, confermato_da = ?, confermato_il = ? WHERE id_rapportino = ?'
    ).run(idSuper, 1100, r1Id)
  }, /solo a un admin/)

  // Admin confirms r1Id -> further data updates and DELETE are blocked until revoked
  db.prepare(
    'UPDATE rapportino SET is_confermato = 1, confermato_da = ?, confermato_il = ? WHERE id_rapportino = ?'
  ).run(idAdmin1, 1200, r1Id)

  assert.throws(() => {
    db.prepare('UPDATE rapportino SET n_ore = ? WHERE id_rapportino = ?').run(7, r1Id)
  }, /revocare prima la conferma/)

  assert.throws(() => {
    db.prepare('UPDATE rapportino SET updated_at = ?, updated_by = ? WHERE id_rapportino = ?').run(
      1250,
      idAdmin1,
      r1Id
    )
  }, /revocare prima la conferma/)

  assert.throws(() => {
    db.prepare('DELETE FROM rapportino WHERE id_rapportino = ?').run(r1Id)
  }, /revocare prima la conferma/)

  // Revoking confirmation unlocks updates and delete
  db.prepare(
    'UPDATE rapportino SET is_confermato = 0, confermato_da = NULL, confermato_il = NULL WHERE id_rapportino = ?'
  ).run(r1Id)

  db.prepare(
    'UPDATE rapportino SET n_ore = ?, updated_at = ?, updated_by = ? WHERE id_rapportino = ?'
  ).run(7.5, 1300, idAdmin1, r1Id)

  // rapportino_audit CHECK constraints (azione & json_valid)
  assert.throws(() => {
    db.prepare(
      "INSERT INTO rapportino_audit (id_rapportino, azione, id_utente, eseguito_il) VALUES (?, 'invalid_action', ?, ?)"
    ).run(r1Id, idAdmin1, 1300)
  }, /CHECK constraint failed/)

  assert.throws(() => {
    db.prepare(
      "INSERT INTO rapportino_audit (id_rapportino, azione, id_utente, eseguito_il, dettagli) VALUES (?, 'modifica', ?, ?, ?)"
    ).run(r1Id, idAdmin1, 1300, '{not-json')
  }, /CHECK constraint failed/)

  // rapportino_audit role trigger
  assert.throws(() => {
    db.prepare(
      "INSERT INTO rapportino_audit (id_rapportino, azione, id_utente, eseguito_il) VALUES (?, 'creazione', ?, ?)"
    ).run(r1Id, idOperaio2, 1000)
  }, /Ruolo utente non consentito/)

  assert.throws(() => {
    db.prepare(
      "INSERT INTO rapportino_audit (id_rapportino, azione, id_utente, eseguito_il) VALUES (?, 'modifica', ?, ?)"
    ).run(r1Id, idOperaio1, 1300)
  }, /Ruolo utente non consentito/)

  assert.throws(() => {
    db.prepare(
      "INSERT INTO rapportino_audit (id_rapportino, azione, id_utente, eseguito_il) VALUES (?, 'creazione', ?, ?)"
    ).run(r1Id, idSuper, 1000)
  }, /Ruolo utente non consentito/)

  // Valid audit inserts (NULL and valid JSON)
  db.prepare(
    "INSERT INTO rapportino_audit (id_rapportino, azione, id_utente, eseguito_il, dettagli) VALUES (?, 'creazione', ?, ?, NULL)"
  ).run(r1Id, idOperaio1, 1000)

  const auditModRes = db
    .prepare(
      "INSERT INTO rapportino_audit (id_rapportino, azione, id_utente, eseguito_il, dettagli) VALUES (?, 'modifica', ?, ?, ?)"
    )
    .run(r1Id, idAdmin1, 1300, JSON.stringify({ before: { nOre: 8 }, after: { nOre: 7.5 } }))
  const auditModId = Number(auditModRes.lastInsertRowid)

  // Admin can log all remaining actions ('creazione', 'conferma', 'revoca_conferma', 'eliminazione')
  db.prepare(
    "INSERT INTO rapportino_audit (id_rapportino, azione, id_utente, eseguito_il, dettagli) VALUES (?, 'creazione', ?, ?, NULL)"
  ).run(r2Id, idAdmin2, 2000)
  db.prepare(
    "INSERT INTO rapportino_audit (id_rapportino, azione, id_utente, eseguito_il, dettagli) VALUES (?, 'conferma', ?, ?, NULL)"
  ).run(r1Id, idAdmin1, 1200)
  db.prepare(
    "INSERT INTO rapportino_audit (id_rapportino, azione, id_utente, eseguito_il, dettagli) VALUES (?, 'revoca_conferma', ?, ?, NULL)"
  ).run(r1Id, idAdmin1, 1250)

  // Append-only triggers block UPDATE and DELETE on rapportino_audit
  assert.throws(() => {
    db.prepare('UPDATE rapportino_audit SET dettagli = NULL WHERE id_audit = ?').run(auditModId)
  }, /Impossibile modificare un record di rapportino_audit/)

  assert.throws(() => {
    db.prepare('DELETE FROM rapportino_audit WHERE id_audit = ?').run(auditModId)
  }, /Impossibile eliminare un record di rapportino_audit/)

  // Hard DELETE on unconfirmed rapportino preserves audit history and AUTOINCREMENT never reuses ID
  const snapshot = db.prepare('SELECT * FROM rapportino WHERE id_rapportino = ?').get(r2Id)
  db.prepare('DELETE FROM rapportino WHERE id_rapportino = ?').run(r2Id)
  db.prepare(
    "INSERT INTO rapportino_audit (id_rapportino, azione, id_utente, eseguito_il, dettagli) VALUES (?, 'eliminazione', ?, ?, ?)"
  ).run(r2Id, idAdmin1, 2100, JSON.stringify(snapshot))

  const r2AuditRows = db
    .prepare('SELECT azione FROM rapportino_audit WHERE id_rapportino = ? ORDER BY id_audit ASC')
    .all(r2Id) as Array<{ azione: string }>
  assert.deepEqual(
    r2AuditRows.map((row) => row.azione),
    ['creazione', 'eliminazione']
  )

  const r3Id = Number(
    db
      .prepare(
        'INSERT INTO rapportino (id_cantiere, id_operaio, data, n_ore, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(idCantiere, idOperaio2, '2026-05-02', 5, 2200, idOperaio2).lastInsertRowid
  )
  assert.ok(r3Id > r2Id)

  // Role-change protections on utente
  // Admin1 performed admin actions -> cannot become operaio
  assert.throws(() => {
    db.prepare("UPDATE utente SET ruolo = 'operaio' WHERE id_utente = ?").run(idAdmin1)
  }, /azioni registrate sui rapportini/)

  // Admin2 created r2 (now deleted, leaving 'creazione' audit row as admin) -> cannot become operaio
  assert.throws(() => {
    db.prepare("UPDATE utente SET ruolo = 'operaio' WHERE id_utente = ?").run(idAdmin2)
  }, /azioni registrate sui rapportini/)

  // Operaio1's rapportino r1Id exists -> delete r1Id first so only rapportino_audit ('creazione') remains
  db.prepare('DELETE FROM rapportino WHERE id_rapportino = ?').run(r1Id)
  // Changing operaio1 to superadmin must still fail because rapportino_audit has their 'creazione'
  assert.throws(() => {
    db.prepare("UPDATE utente SET ruolo = 'superadmin' WHERE id_utente = ?").run(idOperaio1)
  }, /azioni registrate sui rapportini/)

  // runInTransaction commits on success and rolls back on failure
  const committedId = runInTransaction(db, () => {
    const res = db
      .prepare(
        'INSERT INTO rapportino (id_cantiere, id_operaio, data, n_ore, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(idCantiere, idOperaio2, '2026-05-04', 4, 3000, idOperaio2)
    return Number(res.lastInsertRowid)
  })
  assert.ok(
    db.prepare('SELECT id_rapportino FROM rapportino WHERE id_rapportino = ?').get(committedId)
  )

  assert.throws(() => {
    runInTransaction(db, () => {
      db.prepare(
        'INSERT INTO rapportino (id_cantiere, id_operaio, data, n_ore, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(idCantiere, idOperaio2, '2026-05-05', 4, 3100, idOperaio2)
      throw new Error('forced rollback')
    })
  }, /forced rollback/)

  assert.equal(
    db
      .prepare("SELECT id_rapportino FROM rapportino WHERE id_operaio = ? AND data = '2026-05-05'")
      .get(idOperaio2),
    undefined
  )
})

test('sqlite plugin throws on startup when superadmin is missing and env vars are absent or incomplete', async (t) => {
  const appMissing = Fastify()
  t.after(async () => {
    await appMissing.close()
  })

  await assert.rejects(
    async () => {
      await appMissing.register(sqlitePlugin, {
        dbFile: ':memory:',
        bootstrapEnv: {}
      })
      await appMissing.ready()
    },
    /Superadmin non presente nel database/
  )

  const partialEnv: NodeJS.ProcessEnv = {
    SUPERADMIN_USERNAME: 'only.user',
    SUPERADMIN_NAME: 'Solo Nome'
  }
  const appPartial = Fastify()
  t.after(async () => {
    await appPartial.close()
  })

  await assert.rejects(
    async () => {
      await appPartial.register(sqlitePlugin, {
        dbFile: ':memory:',
        bootstrapEnv: partialEnv
      })
      await appPartial.ready()
    },
    /Superadmin non presente nel database/
  )

  // Even on error, partial env vars are cleared from memory
  assert.equal(partialEnv.SUPERADMIN_USERNAME, undefined)
  assert.equal(partialEnv.SUPERADMIN_NAME, undefined)
})

test('sqlite plugin enables WAL mode, skips bootstrap when superadmin exists, and warns if env vars remain', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ediltrack-sqlite-'))
  const dbFile = path.join(tmpDir, 'nested', 'test.sqlite')
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  // First boot creates superadmin with default nome_utente ('Superadmin')
  const app1 = Fastify()
  await app1.register(sqlitePlugin, {
    dbFile,
    bootstrapEnv: {
      SUPERADMIN_USERNAME: 'capo.supremo',
      SUPERADMIN_PASSWORD: 'InitialPassword1!'
    }
  })
  await app1.ready()

  const db1 = getDb(app1)
  const journal = db1.prepare('PRAGMA journal_mode').get() as { journal_mode: string }
  assert.equal(journal.journal_mode.toLowerCase(), 'wal')

  const initialRow = db1
    .prepare("SELECT nome_utente, username, password, ruolo, is_active FROM utente WHERE ruolo = 'superadmin'")
    .get() as { nome_utente: string, username: string, password: string, ruolo: string, is_active: number } | undefined

  assert.ok(initialRow)
  assert.equal(initialRow.nome_utente, 'Superadmin')
  assert.equal(initialRow.username, 'capo.supremo')
  assert.equal(initialRow.ruolo, 'superadmin')
  assert.equal(initialRow.is_active, 1)
  await app1.close()

  // Second boot without SUPERADMIN_* env vars succeeds without warning
  const logsNoEnv: Array<{ level: number, msg: string }> = []
  const streamNoEnv = new Writable({
    write (chunk, _encoding, callback) {
      logsNoEnv.push(JSON.parse(chunk.toString()))
      callback()
    }
  })
  const app2 = Fastify({ logger: { stream: streamNoEnv } })
  t.after(async () => {
    await app2.close()
  })
  await app2.register(sqlitePlugin, { dbFile, bootstrapEnv: {} })
  await app2.ready()
  assert.equal(logsNoEnv.some((entry) => entry.level >= 40), false)
  await app2.close()

  // Third boot with stale SUPERADMIN_* env vars keeps existing superadmin, logs warning, and clears env
  const staleEnv: NodeJS.ProcessEnv = {
    SUPERADMIN_USERNAME: 'altro.superadmin',
    SUPERADMIN_PASSWORD: 'DifferentPassword2!',
    SUPERADMIN_NAME: 'Altro Nome'
  }
  const logsWithEnv: Array<{ level: number, msg: string }> = []
  const streamWithEnv = new Writable({
    write (chunk, _encoding, callback) {
      logsWithEnv.push(JSON.parse(chunk.toString()))
      callback()
    }
  })
  const app3 = Fastify({ logger: { stream: streamWithEnv } })
  t.after(async () => {
    await app3.close()
  })
  await app3.register(sqlitePlugin, { dbFile, bootstrapEnv: staleEnv })
  await app3.ready()

  const afterRow = getDb(app3)
    .prepare("SELECT nome_utente, username, password FROM utente WHERE ruolo = 'superadmin'")
    .get() as { nome_utente: string, username: string, password: string }

  assert.equal(afterRow.username, 'capo.supremo')
  assert.equal(afterRow.nome_utente, 'Superadmin')
  assert.equal(afterRow.password, initialRow.password)
  assert.equal(staleEnv.SUPERADMIN_USERNAME, undefined)
  assert.equal(staleEnv.SUPERADMIN_PASSWORD, undefined)
  assert.equal(staleEnv.SUPERADMIN_NAME, undefined)
  assert.ok(
    logsWithEnv.some(
      (entry) => entry.level === 40 && entry.msg.includes('SUPERADMIN_*')
    )
  )
})
