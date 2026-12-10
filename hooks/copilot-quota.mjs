// Legge dal CLI di GitHub Copilot quante richieste premium restano e le scrive come UNA riga JSON su stdout.
//
// Come funziona: avvia `copilot --headless --stdio` (il server JSON-RPC nascosto del CLI, quello che usano
// gli SDK) e gli chiede una cosa sola, `account.getQuota`. Il CLI risponde con il proprio login: questo
// script non vede, non legge e non stampa nessun token. Nessun modello viene chiamato, quindi non dovrebbe
// essere consumata nessuna richiesta premium (non verificato sul contatore).
//
// ATTENZIONE: è un'interfaccia nascosta e non documentata del CLI, e può cambiare o sparire con un
// aggiornamento. In quel caso lo script esce con {"ok":false,...} e la mod non mostra la parte Copilot.
//
// Regole che questo file rispetta (non toglierle):
// - solo `account.getQuota`, con una whitelist esplicita: `account.getAllUsers`, nello stesso server,
//   restituisce un token e non va mai chiamato;
// - la risposta grezza non viene mai scritta, né su stdout né su stderr né su file: si stampano solo
//   tre numeri e un booleano;
// - il processo figlio viene chiuso in ogni caso (risposta, errore, timeout).
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const METODI_AMMESSI = new Set(['account.getQuota'])
const TIMEOUT_MS = 25_000

// Dove può stare il pacchetto del CLI installato con npm (`npm install -g @github/copilot`).
function cercaCaricatore() {
  const rel = path.join('@github', 'copilot', 'npm-loader.js')
  const radici = [
    process.env.APPDATA && path.join(process.env.APPDATA, 'npm', 'node_modules'),
    path.join(path.dirname(process.execPath), 'node_modules'),
    path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules'),
    path.join(os.homedir(), '.npm-global', 'lib', 'node_modules'),
    '/usr/local/lib/node_modules',
    '/usr/lib/node_modules',
  ].filter(Boolean)
  for (const r of radici) {
    const p = path.join(r, rel)
    if (fs.existsSync(p)) return p
  }
  return undefined
}

function esci(oggetto, codice) {
  process.stdout.write(JSON.stringify(oggetto) + '\n', () => process.exit(codice))
}

const caricatore = cercaCaricatore()
if (!caricatore) esci({ ok: false, motivo: 'cli-non-trovato' }, 2)

const qui = path.dirname(fileURLToPath(import.meta.url))
const figlio = spawn(
  process.execPath,
  [
    caricatore, '--headless', '--stdio', '--no-auto-update', '--no-remote', '--no-remote-export',
    '--disable-builtin-mcps', '--log-level', 'none',
  ],
  { cwd: qui, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true },
)

let finito = false
function chiudi(oggetto, codice) {
  if (finito) return
  finito = true
  clearTimeout(timer)
  try {
    figlio.kill()
  } catch {
    // già chiuso
  }
  esci(oggetto, codice)
}

const timer = setTimeout(() => chiudi({ ok: false, motivo: 'timeout' }, 3), TIMEOUT_MS)
figlio.on('error', () => chiudi({ ok: false, motivo: 'avvio' }, 4))
figlio.on('exit', () => chiudi({ ok: false, motivo: 'uscito' }, 4))

function chiama(id, metodo) {
  if (!METODI_AMMESSI.has(metodo)) throw new Error('metodo non ammesso')
  const corpo = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, method: metodo, params: {} }), 'utf8')
  figlio.stdin.write(`Content-Length: ${corpo.length}\r\n\r\n`)
  figlio.stdin.write(corpo)
}

const numero = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

function leggi(msg) {
  if (msg.error) return chiudi({ ok: false, motivo: 'rifiutato' }, 5)
  const s = msg.result?.quotaSnapshots?.premium_interactions
  const inclusi = numero(s?.entitlementRequests)
  const usate = numero(s?.usedRequests)
  // Illimitata o senza numeri: niente da mostrare.
  if (!s || s.isUnlimitedEntitlement === true || inclusi === undefined || usate === undefined || inclusi <= 0) {
    return chiudi({ ok: false, motivo: 'nessuna-quota' }, 6)
  }
  chiudi({ ok: true, inclusi, usate, oltreQuota: s.overageAllowedWithExhaustedQuota === true }, 0)
}

let buf = Buffer.alloc(0)
figlio.stdout.on('data', (d) => {
  buf = Buffer.concat([buf, d])
  for (;;) {
    const sep = buf.indexOf('\r\n\r\n')
    if (sep < 0) return
    const m = /Content-Length:\s*(\d+)/i.exec(buf.subarray(0, sep).toString('ascii'))
    if (!m) {
      buf = buf.subarray(sep + 4)
      continue
    }
    const fine = sep + 4 + Number(m[1])
    if (buf.length < fine) return
    let msg
    try {
      msg = JSON.parse(buf.subarray(sep + 4, fine).toString('utf8'))
    } catch {
      return chiudi({ ok: false, motivo: 'risposta-illeggibile' }, 7)
    }
    buf = buf.subarray(fine)
    if (msg.id === 1) return leggi(msg)
  }
})

try {
  chiama(1, 'account.getQuota')
} catch {
  chiudi({ ok: false, motivo: 'invio' }, 8)
}
