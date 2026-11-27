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

2. Avvia il server in modalità sviluppo (con hot-reload su `src/`):

```bash
npm run dev
```

Il server sarà disponibile su [http://localhost:3000](http://localhost:3000).

### Altri comandi disponibili

| Comando | Descrizione |
| --- | --- |
| `npm run dev` | Avvia l'app in modalità sviluppo (`src/app.ts`) |
| `npm run build` | Compila TypeScript nella cartella `dist/` |
| `npm start` | Avvia l'app in produzione da `dist/app.js` (eseguire prima `npm run build`) |
| `npm test` | Esegue la suite di test |
| `npm run clean` | Rimuove i file generati dalla build |

### Configurazione database

All'avvio, il plugin SQLite ([`src/plugins/sqlite.ts`](./src/plugins/sqlite.ts)) inizializza automaticamente il database e crea le tabelle se non esistono.

- Percorso predefinito: `data/ediltrack.sqlite`
- Variabile d'ambiente opzionale: `SQLITE_DB_FILE` per specificare un percorso personalizzato (oppure `:memory:`).

---

## Schema del Database

### Diagramma concettuale

```mermaid
flowchart LR
    CANTIERE["<b>CANTIERE</b><br/><u>id_cantiere</u><br/>nome_cantiere<br/>is_active (bool)"]
    RAPPORTINO{"<b>RAPPORTINO</b><br/><u>id_cantiere</u>, <u>id_operaio</u>, <u>data (date)</u><br/>n_ore<br/>descrizione_materiale_utilizzato (opt)"}
    OPERAIO["<b>OPERAIO</b><br/><u>id_utente</u><br/>is_admin (bool)"]
    UTENTE{"<b>UTENTE</b><br/><u>id_utente</u><br/>nome_utente<br/>username, password"}
    ADMIN["<b>ADMIN</b><br/><u>id_utente</u><br/>is_admin (bool)"]

    CANTIERE ---|"(1,N)"| RAPPORTINO
    RAPPORTINO ---|"(1,N)"| OPERAIO
    OPERAIO ---|"(1,1)"| UTENTE
    UTENTE ---|"(1,1)"| ADMIN

    classDef entity fill:#1e293b,stroke:#38bdf8,stroke-width:2px,color:#f8fafc
    classDef rel fill:#0f172a,stroke:#a78bfa,stroke-width:2px,color:#f8fafc

    class CANTIERE,OPERAIO,ADMIN entity
    class RAPPORTINO,UTENTE rel
```

### Dettaglio tabelle e vincoli

Lo schema concettuale è implementato in SQLite con tre tabelle principali:

- **`utente`**: contiene le credenziali e i dati anagrafici (`id_utente`, `nome_utente`, `username` univoco, `password`, `is_admin`). Il flag booleano `is_admin` (`0` o `1`) distingue i ruoli **Operaio** (`0`) e **Admin** (`1`).
- **`cantiere`**: anagrafica dei cantieri (`id_cantiere`, `nome_cantiere`, `is_active`).
- **`rapportino`**: associa un operaio a un cantiere in una specifica data (`id_cantiere`, `id_operaio`, `data`, `n_ore > 0`, `descrizione_materiale_utilizzato` opzionale), con chiave primaria composta `(id_cantiere, id_operaio, data)`.
  - Trigger dedicati garantiscono che un rapportino possa essere assegnato esclusivamente a utenti con `is_admin = 0` (operai).
