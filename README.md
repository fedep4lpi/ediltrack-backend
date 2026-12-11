# ediltrack-backend

Backend per la gestione di cantieri, operai e rapportini giornalieri, realizzato con **Fastify**, **TypeScript** e **SQLite**.

## Requisiti

- **Node.js >= 26** (vedi [`.nvmrc`](./.nvmrc))
- **npm**

## Avvio del progetto

1. Installa le dipendenze:

```bash
npm install
```

2. Configura le variabili d'ambiente copiando [`.env.example`](./.env.example) in `.env`:

```bash
cp .env.example .env
```

Compila almeno `SUPERADMIN_USERNAME` e `SUPERADMIN_PASSWORD` (e opzionalmente `SUPERADMIN_NAME`) per inizializzare l'unico utente `superadmin` al primo avvio.

3. Avvia il server in modalità sviluppo (con hot-reload su `src/`):

```bash
npm run dev
```

Il server sarà disponibile su [http://localhost:3000](http://localhost:3000).

> Dopo il primo avvio, il `superadmin` viene salvato nel database e le variabili `SUPERADMIN_*` vengono rimosse da `process.env` in memoria; rimuovile anche dal file `.env` (ai riavvii successivi, se ancora presenti, vengono ignorate con un messaggio di warning nei log).

### Altri comandi disponibili

| Comando | Descrizione |
| --- | --- |
| `npm run dev` | Avvia l'app in modalità sviluppo (`src/app.ts`) caricando `.env` via `--env-file-if-exists=.env` |
| `npm run build` | Compila TypeScript nella cartella `dist/` |
| `npm start` | Avvia l'app in produzione da `dist/app.js` caricando `.env` (eseguire prima `npm run build`) |
| `npm test` | Esegue typecheck e suite di test |
| `npm run clean` | Rimuove i file generati dalla build |

### Variabili d'ambiente

Tutte le variabili configurabili sono elencate in [`.env.example`](./.env.example). Quelle opzionali sono commentate di default:

| Variabile | Default | Descrizione |
| --- | --- | --- |
| `NODE_ENV` | *(non impostata)* | Ambiente di esecuzione; con `production` abilita di default i cookie `Secure` |
| `PORT` | `3000` | Porta di ascolto del server HTTP |
| `FASTIFY_ADDRESS` | `localhost` (`0.0.0.0` in Docker/K8s) | Indirizzo di bind del server HTTP |
| `SQLITE_DB_FILE` | `data/ediltrack.sqlite` | Percorso del file SQLite (oppure `:memory:`) |
| `COOKIE_SECURE` | `true` se `NODE_ENV=production`, altrimenti `false` | Forza il flag `Secure` e il prefisso `__Host-` sul cookie di sessione |
| `APP_TIMEZONE` | `Europe/Rome` | Fuso orario IANA usato per il calcolo della data odierna e dei mesi solari |
| `SUPERADMIN_USERNAME` | *(obbligatoria al primo avvio)* | Username del `superadmin` iniziale (rimuovere dopo il primo avvio) |
| `SUPERADMIN_PASSWORD` | *(obbligatoria al primo avvio)* | Password del `superadmin` iniziale (rimuovere dopo il primo avvio) |
| `SUPERADMIN_NAME` | `Superadmin` | Nome visualizzato del `superadmin` iniziale (rimuovere dopo il primo avvio) |

### Configurazione database e bootstrap

All'avvio, il plugin SQLite ([`src/plugins/sqlite.ts`](./src/plugins/sqlite.ts)) inizializza automaticamente il database, crea le tabelle se non esistono ed esegue il bootstrap del `superadmin` ([`src/lib/bootstrap.ts`](./src/lib/bootstrap.ts)):

- Percorso predefinito: `data/ediltrack.sqlite`
- Variabile d'ambiente opzionale: `SQLITE_DB_FILE` per specificare un percorso personalizzato (oppure `:memory:`).
- Se nel database non è presente alcun `superadmin` e mancano `SUPERADMIN_USERNAME` o `SUPERADMIN_PASSWORD`, l'avvio fallisce con un errore esplicito.

---

## Schema del Database

### Diagramma concettuale

```mermaid
flowchart LR
    CANTIERE["<b>CANTIERE</b><br/><u>id_cantiere</u><br/>nome_cantiere<br/>is_active (bool)"]
    RAPPORTINO{"<b>RAPPORTINO</b><br/><u>id_rapportino</u><br/>id_cantiere, id_operaio, data (UNIQUE)<br/>n_ore, numero_ddt, extra_ddt<br/>created_at, created_by<br/>updated_at, updated_by<br/>is_confermato, confermato_da, confermato_il"}
    AUDIT["<b>RAPPORTINO_AUDIT</b><br/><u>id_audit</u><br/>id_rapportino (no FK)<br/>azione, id_utente, eseguito_il<br/>dettagli (JSON)"]
    OPERAIO["<b>OPERAIO</b><br/><u>id_utente</u><br/>ruolo = 'operaio'"]
    UTENTE{"<b>UTENTE</b><br/><u>id_utente</u><br/>nome_utente<br/>username, password<br/>ruolo, is_active"}
    ADMIN["<b>ADMIN / SUPERADMIN</b><br/><u>id_utente</u><br/>ruolo IN ('admin', 'superadmin')"]

    CANTIERE ---|"(1,N)"| RAPPORTINO
    RAPPORTINO ---|"(1,N)"| OPERAIO
    RAPPORTINO -.->|"(1,N) storico"| AUDIT
    OPERAIO ---|"(1,1)"| UTENTE
    UTENTE ---|"(1,1)"| ADMIN

    classDef entity fill:#1e293b,stroke:#38bdf8,stroke-width:2px,color:#f8fafc
    classDef rel fill:#0f172a,stroke:#a78bfa,stroke-width:2px,color:#f8fafc

    class CANTIERE,OPERAIO,ADMIN,AUDIT entity
    class RAPPORTINO,UTENTE rel
```

### Dettaglio tabelle e vincoli

Lo schema concettuale è implementato in SQLite con cinque tabelle principali:

- **`utente`**: contiene le credenziali, i dati anagrafici e il ruolo (`id_utente`, `nome_utente`, `username` univoco, `password`, `ruolo`, `is_active`). La colonna `ruolo` ammette esclusivamente i valori **`operaio`** (default), **`admin`** e **`superadmin`**.
  - Un indice univoco parziale (`idx_utente_single_superadmin`) garantisce che possa esistere al massimo un solo utente con `ruolo = 'superadmin'`.
  - Trigger dedicati impediscono il cambio di ruolo da `operaio` per utenti con rapportini assegnati (`trg_utente_only_operaio_with_rapportini`) e bloccano cambi di ruolo incompatibili con le azioni già registrate su `rapportino` o `rapportino_audit` (`trg_utente_only_admin_with_admin_actions`).
- **`cantiere`**: anagrafica dei cantieri (`id_cantiere`, `nome_cantiere`, `is_active`).
- **`rapportino`**: associa un operaio a un cantiere in una specifica data (`id_rapportino` chiave primaria surrogata con `AUTOINCREMENT`, `id_cantiere`, `id_operaio`, `data`, `n_ore > 0`, `numero_ddt` e `extra_ddt` opzionali), con vincolo `UNIQUE (id_operaio, data, id_cantiere)` e campi di tracciamento (`created_at`, `created_by`, `updated_at`, `updated_by`, `is_confermato`, `confermato_da`, `confermato_il`).
  - Vincoli `CHECK` garantiscono la coerenza tra `updated_at`/`updated_by` e tra `is_confermato`/`confermato_da`/`confermato_il`.
  - Trigger dedicati assicurano che `id_operaio` sia sempre un `operaio`, che `created_by` appartenga all'operaio stesso o a un `admin`, che `updated_by` e `confermato_da` appartengano solo a un `admin`, e impediscono modifiche dati o eliminazioni quando `is_confermato = 1` (richiedendo una revoca esplicita della conferma).
- **`rapportino_audit`**: registro storico append-only delle azioni sui rapportini (`id_audit`, `id_rapportino`, `azione` tra `'creazione'`, `'modifica'`, `'conferma'`, `'revoca_conferma'`, `'eliminazione'`, `id_utente`, `eseguito_il`, `dettagli` validato con `json_valid`).
  - `id_rapportino` non ha una foreign key verso `rapportino`: in caso di eliminazione fisica di un rapportino non confermato, lo storico (incluso lo snapshot finale in `dettagli`) resta preservato e `AUTOINCREMENT` impedisce il riutilizzo degli ID.
  - Trigger dedicati validano il ruolo dell'attore (`operaio` solo per la propria `'creazione'`, `admin` per tutte le azioni) e bloccano `UPDATE` e `DELETE` sulla tabella.
- **`sessions`**: memorizza le sessioni attive (`token_hash` SHA-256, `user_id`, `expires_at`, `last_seen_at`, `created_at`, `user_agent`) con `ON DELETE CASCADE` verso `utente`.
