import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionRateLimit, Timer } from 'claude-code'

import type { Finestra, Lettura, QuotaCopilot } from '../types'

// Le soglie dell'avviso: a ogni finestra di limite, una volta per soglia.
const SOGLIA_1 = 80
const SOGLIA_2 = 90
// La quota di Copilot (richieste premium del mese) si rilegge al massimo ogni 15 minuti, per tutte le sessioni
// insieme; dopo un errore si riprova dopo 30. Un giro in corso blocca gli altri per 2 minuti.
const COPILOT_MS = 15 * 60_000
const COPILOT_RIPROVA_MS = 30 * 60_000
const COPILOT_BLOCCO_MS = 2 * 60_000
const COPILOT_VECCHIO_MS = 45 * 60_000
const COPILOT_TIMEOUT_MS = 40_000
const CHIAVE_COPILOT = 'copilot'
const CHIAVE_BLOCCO = 'copilot-blocco'
const GIORNI = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab']
// L'ordine in cui le finestre stanno nella fascia; le altre (un limite di spesa) vengono dopo.
const ORDINE = ['five_hour', 'seven_day']
// Ogni quanto una sessione ricontrolla la lettura più recente (di qualunque sessione) e ridisegna la fascia.
const CONTROLLO_MS = 30_000
// Oltre questa età la fascia dice a che ora è stato letto il dato.
const VECCHIA_MS = 10 * 60_000
// Le chiavi dell'archivio condiviso fra le sessioni.
const CHIAVE_LETTURA = 'lettura'
const CHIAVE_AVVISI = 'avvisati'

// Cambiare il tag quando cambiano i campi di Lettura o Finestra: scarta quanto salvato prima.
const lettura = atom({ plugin: 'limiti', key: 'lettura' } as const, { finestre: [], at: 0 } as Lettura, {
  shape: 'lettura-1',
})
const copilot = atom({ plugin: 'limiti', key: 'copilot' } as const, { inclusi: 0, usate: 0, at: 0 } as QuotaCopilot, {
  shape: 'copilot-1',
})
const nascosta = atom({ plugin: 'limiti', key: 'nascosta' } as const, false)
// La fascia legge questo valore mentre si disegna: scriverlo la fa ridisegnare, e così l'età del dato resta giusta.
const battito = atom({ plugin: 'limiti', key: 'battito' } as const, 0)

let controllo: Timer | undefined
// Questa sessione sta già leggendo la quota di Copilot.
let giroInCorso = false

// Quello che sta nell'archivio condiviso: la quota, l'ora della lettura buona e, dopo un errore, l'ora dell'errore.
type RecordCopilot = QuotaCopilot & { errAt?: number }

type Voce = { chiave: string; percent: number; testo: string }

const due = (n: number) => String(n).padStart(2, '0')

const nome = (kind: string) =>
  kind === 'five_hour' ? '5 ore' : kind === 'seven_day' ? 'settimana' : kind === 'spend_limit' ? 'spesa' : kind

const livello = (percent: number) => (percent >= SOGLIA_2 ? SOGLIA_2 : percent >= SOGLIA_1 ? SOGLIA_1 : 0)

const colore = (percent: number) => (percent >= SOGLIA_2 ? 'error' : percent >= SOGLIA_1 ? 'warning' : undefined)

// Un'ora nel fuso del computer: "19:20" se è oggi, altrimenti "ven 11.12 00:00".
// I metodi di Date senza "UTC" danno l'ora locale.
const quando = (ms: number, adesso: number) => {
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return ''
  const ora = `${due(d.getHours())}:${due(d.getMinutes())}`
  const oggi = new Date(adesso)
  const stessoGiorno =
    d.getDate() === oggi.getDate() && d.getMonth() === oggi.getMonth() && d.getFullYear() === oggi.getFullYear()
  return stessoGiorno ? ora : `${GIORNI[d.getDay()] ?? ''} ${due(d.getDate())}.${due(d.getMonth() + 1)} ${ora}`
}

// `resetsAt` è ISO in UTC.
const resetMs = (w: Finestra) => (w.resetsAt ? Date.parse(w.resetsAt) : Number.NaN)

// Una finestra il cui reset è passato non vale più: il dato è di prima del reset.
const scaduta = (w: Finestra, adesso: number) => resetMs(w) <= adesso

const riga = (w: Finestra, adesso: number) => {
  const reset = Number.isNaN(resetMs(w)) ? '' : quando(resetMs(w), adesso)
  return `${nome(w.kind)} ${Math.round(w.percent)}%${reset ? ` (reset ${reset})` : ''}`
}

const rigaOScaduta = (w: Finestra, adesso: number) =>
  scaduta(w, adesso) ? `${nome(w.kind)} reset passato` : riga(w, adesso)

const haCopilot = (q: QuotaCopilot) => q.inclusi > 0 && q.at > 0

const usataCopilot = (q: QuotaCopilot) => (q.inclusi > 0 ? (q.usate / q.inclusi) * 100 : 0)

const rimasteCopilot = (q: QuotaCopilot) => Math.max(0, q.inclusi - q.usate)

// "Copilot 880 rimaste su 1000"; oltre le incluse dice di quanto; se il dato è vecchio, di quando è.
const rigaCopilot = (q: QuotaCopilot, adesso: number) => {
  const base =
    q.usate > q.inclusi
      ? `Copilot oltre la quota di ${q.usate - q.inclusi}`
      : `Copilot ${rimasteCopilot(q)} rimaste su ${q.inclusi}`

  return adesso - q.at > COPILOT_VECCHIO_MS ? `${base} (dato ${quando(q.at, adesso)})` : base
}

// Vuota se il dato è recente; altrimenti dice quando è stato letto.
const eta = (m: Lettura, adesso: number) =>
  m.at === 0 ? 'dato da verificare' : adesso - m.at > VECCHIA_MS ? `dato: ${quando(m.at, adesso)}` : ''

const ordinate = (elenco: Finestra[]) =>
  [...elenco].sort((a, b) => {
    const ia = ORDINE.indexOf(a.kind)
    const ib = ORDINE.indexOf(b.kind)
    return (ia < 0 ? ORDINE.length : ia) - (ib < 0 ? ORDINE.length : ib)
  })

// Le finestre come le dà il motore, senza campi vuoti (l'archivio vuole JSON).
const daLimiti = (limiti: SessionRateLimit[]): Finestra[] =>
  limiti.map(l =>
    l.resetsAt ? { kind: l.kind, percent: l.percentUsed, resetsAt: l.resetsAt } : { kind: l.kind, percent: l.percentUsed },
  )

// Una lettura letta dall'archivio: quello che c'è dentro può venire da un'altra versione del mod.
const comeLettura = (v: unknown): Lettura | undefined => {
  const l = v as Partial<Lettura> | null | undefined
  if (!l || typeof l.at !== 'number' || !Array.isArray(l.finestre)) return undefined
  const buone = l.finestre.filter(w => w && typeof w.kind === 'string' && typeof w.percent === 'number')
  return buone.length > 0 ? { finestre: buone, at: l.at } : undefined
}

// Una quota letta dall'archivio: quello che c'è dentro può venire da un'altra versione del mod.
const comeCopilot = (v: unknown): RecordCopilot | undefined => {
  const q = v as Partial<RecordCopilot> | null | undefined
  if (!q || typeof q.at !== 'number') return undefined
  const buona = typeof q.inclusi === 'number' && typeof q.usate === 'number' && q.inclusi > 0 && q.usate >= 0
  return {
    inclusi: buona ? (q.inclusi as number) : 0,
    usate: buona ? (q.usate as number) : 0,
    at: q.at,
    ...(typeof q.errAt === 'number' ? { errAt: q.errAt } : {}),
  }
}

// Le richieste premium di Copilot di questo mese, chieste al CLI di Copilot dall'aiuto `copilot-quota.mjs`.
// Interfaccia nascosta del CLI: se non c'è, non è collegato o cambia, non esce niente e la fascia resta com'era.
async function leggiQuota($: EngineInterface): Promise<QuotaCopilot | undefined> {
  try {
    const r = await $.process.run(['node', `${$.plugin.root}/hooks/copilot-quota.mjs`], { timeoutMs: COPILOT_TIMEOUT_MS })
    if (r.exitCode !== 0) return undefined
    const o = JSON.parse(r.stdout.trim().split('\n').pop() ?? '') as { ok?: unknown; inclusi?: unknown; usate?: unknown }
    if (o.ok === true && typeof o.inclusi === 'number' && typeof o.usate === 'number' && o.inclusi > 0 && o.usate >= 0) {
      return { inclusi: o.inclusi, usate: o.usate, at: 0 }
    }
  } catch {
    // nessun CLI, nessun accesso, risposta illeggibile: niente Copilot nella fascia
  }

  return undefined
}

// Porta nella sessione l'ultima quota Copilot letta da qualunque sessione. Solo l'archivio: nessun processo.
async function portaCopilot($: EngineInterface): Promise<RecordCopilot | undefined> {
  const salvata = comeCopilot(await $.store.get(CHIAVE_COPILOT).catch(() => undefined))
  if (salvata && salvata.inclusi > 0) {
    const mia = await read($, copilot)
    if (salvata.at > mia.at) await update($, copilot, () => ({ inclusi: salvata.inclusi, usate: salvata.usate, at: salvata.at }))
  }

  return salvata
}

// Rilegge la quota se è passato il tempo e nessun'altra sessione lo sta facendo. Non va aspettata: il processo
// dura qualche secondo. L'esito va nell'archivio per le altre sessioni; un errore tiene i numeri di prima.
async function giroCopilot($: EngineInterface, salvata: RecordCopilot | undefined) {
  if (giroInCorso) return
  const adesso = await $.clock.now()
  const buona = salvata?.at ?? 0
  const errore = salvata?.errAt ?? 0
  if (adesso - Math.max(buona, errore) < (errore > buona ? COPILOT_RIPROVA_MS : COPILOT_MS)) return
  const blocco = Number(await $.store.get(CHIAVE_BLOCCO).catch(() => 0)) || 0
  if (adesso - blocco < COPILOT_BLOCCO_MS) return

  giroInCorso = true
  try {
    await $.store.set(CHIAVE_BLOCCO, adesso).catch(() => undefined)
    const nuova = await leggiQuota($)
    const dopo = await $.clock.now()
    if (nuova) {
      const q: QuotaCopilot = { inclusi: nuova.inclusi, usate: nuova.usate, at: dopo }
      await $.store.set(CHIAVE_COPILOT, q).catch(() => undefined)
      await update($, copilot, () => q)
      await avvisaCopilot($, q).catch(() => undefined)
    } else {
      const resto = { inclusi: salvata?.inclusi ?? 0, usate: salvata?.usate ?? 0, at: buona, errAt: dopo }
      await $.store.set(CHIAVE_COPILOT, resto).catch(() => undefined)
    }
  } finally {
    giroInCorso = false
    await $.store.set(CHIAVE_BLOCCO, 0).catch(() => undefined)
  }
}

// Porta nella sessione la lettura più recente fra tutte le sessioni, e fa ridisegnare la fascia.
// I limiti sono dell'account, non della sessione: una sessione ferma altrimenti resterebbe indietro.
async function sincronizza($: EngineInterface) {
  const adesso = await $.clock.now()
  const altra = comeLettura(await $.store.get(CHIAVE_LETTURA).catch(() => undefined))
  const mia = await read($, lettura)
  if (altra && altra.at > mia.at) await update($, lettura, () => altra)
  const salvata = await portaCopilot($).catch(() => undefined)
  await update($, battito, () => adesso)
  // Dopo il ridisegno e senza aspettarlo: il processo di Copilot dura qualche secondo.
  void giroCopilot($, salvata).catch(() => undefined)
}

// Avvisa una volta per voce e per soglia, in tutte le sessioni insieme: la memoria degli avvisi sta
// nell'archivio condiviso. La chiave di una finestra comprende il reset, quella di Copilot il mese, quindi
// una finestra o un mese nuovo riparte da zero. Le voci dell'altra famiglia (Claude / Copilot) restano come sono.
async function avvisaVoci($: EngineInterface, voci: Voce[], perCopilot: boolean) {
  const letto = await $.store.get(CHIAVE_AVVISI).catch(() => undefined)
  const noti = (typeof letto === 'object' && letto !== null ? letto : {}) as Record<string, unknown>
  const nuovi: Record<string, number> = {}
  for (const [k, v] of Object.entries(noti)) if (k.startsWith('copilot|') !== perCopilot) nuovi[k] = Number(v) || 0
  const da: Voce[] = []
  for (const v of voci) {
    const prima = Number(noti[v.chiave]) || 0
    const adesso = livello(v.percent)
    nuovi[v.chiave] = Math.max(prima, adesso)
    if (adesso > prima) da.push(v)
  }
  const ordinato = (o: Record<string, unknown>) => JSON.stringify(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)))
  if (da.length === 0 && ordinato(nuovi) === ordinato(noti)) return
  await $.store.set(CHIAVE_AVVISI, nuovi).catch(() => undefined)
  for (const v of da) $.ui.toast(v.testo)
}

async function avvisa($: EngineInterface, elenco: Finestra[]) {
  const adesso = await $.clock.now()
  await avvisaVoci(
    $,
    elenco.map(w => ({ chiave: `${w.kind}|${w.resetsAt ?? ''}`, percent: w.percent, testo: `Limite ${riga(w, adesso)}` })),
    false,
  )
}

async function avvisaCopilot($: EngineInterface, q: QuotaCopilot) {
  const adesso = await $.clock.now()
  const mese = new Date(adesso).toISOString().slice(0, 7)
  const usata = Math.round(usataCopilot(q))
  await avvisaVoci(
    $,
    [
      {
        chiave: `copilot|${mese}`,
        percent: usataCopilot(q),
        testo: `Limite Copilot ${usata}% usato (${rimasteCopilot(q)} rimaste su ${q.inclusi})`,
      },
    ],
    true,
  )
}

// Una lettura nuova, arrivata a questa sessione dal motore: vale per tutte, quindi va nell'archivio.
async function registra($: EngineInterface, limiti: SessionRateLimit[]) {
  // Vuoto prima della prima risposta o fuori da un abbonamento: la fascia resta com'era.
  if (limiti.length === 0) return
  const nuova: Lettura = { finestre: daLimiti(limiti), at: await $.clock.now() }
  await update($, lettura, () => nuova)
  await $.store.set(CHIAVE_LETTURA, nuova).catch(() => undefined)
  await avvisa($, nuova.finestre).catch(() => undefined)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'limiti',
      description: "Mostra l'uso dei limiti del piano (5 ore e settimana) e riapre la fascia sopra il prompt",
    })
    // Parte dalla lettura più recente di qualunque sessione...
    await sincronizza($)
    // ...e, se nessuna ne ha, da quella che il motore ricorda: senza ora, quindi da verificare.
    if ((await read($, lettura)).finestre.length === 0) {
      const uso = await $.session.usage().catch(() => undefined)
      if (uso && uso.rateLimits.length > 0) await update($, lettura, () => ({ finestre: daLimiti(uso.rateLimits), at: 0 }))
    }
    controllo?.cancel()
    controllo = $.clock.every(CONTROLLO_MS, () => {
      sincronizza($).catch(() => undefined)
    })

    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    // Solo quando i limiti si sono mossi davvero: un'altra misura (il contesto) porterebbe
    // un dato vecchio di questa sessione e lo farebbe passare per nuovo.
    if (e.changed.includes('rateLimits')) await registra($, e.rateLimits)

    return next(e)
  })

  on('command.run', { command: 'limiti' }, async $ => {
    await update($, nascosta, () => false)
    await sincronizza($)
    const m = await read($, lettura)
    const q = await read($, copilot)
    const adesso = await $.clock.now()
    const righeCopilot = haCopilot(q)
      ? [`${rigaCopilot(q, adesso)} richieste premium (usate ${q.usate}, ${Math.round(usataCopilot(q))}%)`]
      : ['Copilot: nessun dato (il CLI di Copilot non c\'è, non è collegato o non risponde)']
    if (m.finestre.length === 0) {
      return {
        text: [
          'Nessuna lettura dei limiti per ora: arriva con la prima risposta, e il piano potrebbe non averne.',
          ...righeCopilot,
        ].join('\n'),
      }
    }
    const righe = ordinate(m.finestre).map(w => rigaOScaduta(w, adesso))
    const eta_ = eta(m, adesso)

    return { text: [...righe, ...(eta_ ? [eta_] : []), ...righeCopilot].join('\n') }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const m = await read($, lettura)
    const q = await read($, copilot)
    // Letto solo per iscriversi: il controllo periodico lo scrive e la fascia si ridisegna.
    await read($, battito)
    const isQuiet = e.props.hasSurvey || (m.finestre.length === 0 && !haCopilot(q)) || (await read($, nascosta))

    if (isQuiet) {
      return next(e)
    }

    const adesso = await $.clock.now()
    const { Box, Button, Text } = $.ui.resolve(e)
    const nota = m.finestre.length > 0 ? eta(m, adesso) : ''

    return (
      <Box>
        <Text dimColor>Limiti </Text>
        {ordinate(m.finestre).map(w =>
          scaduta(w, adesso) ? (
            <Text dimColor>{rigaOScaduta(w, adesso)}{'  '}</Text>
          ) : (
            <Text color={colore(w.percent)}>{riga(w, adesso)}{'  '}</Text>
          ),
        )}
        <Text dimColor>{nota ? `${nota}  ` : ''}</Text>
        <Text color={colore(usataCopilot(q))}>{haCopilot(q) ? `${rigaCopilot(q, adesso)}  ` : ''}</Text>
        <Button key="nascondi" label="Nascondi" onPress={() => update($, nascosta, () => true)} />
      </Box>
    )
  })
}
