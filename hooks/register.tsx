import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionRateLimit, Timer } from 'claude-code'

import type { Finestra, Lettura } from '../types'

// Le soglie dell'avviso: a ogni finestra di limite, una volta per soglia.
const SOGLIA_1 = 80
const SOGLIA_2 = 90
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
const nascosta = atom({ plugin: 'limiti', key: 'nascosta' } as const, false)
// La fascia legge questo valore mentre si disegna: scriverlo la fa ridisegnare, e così l'età del dato resta giusta.
const battito = atom({ plugin: 'limiti', key: 'battito' } as const, 0)

let controllo: Timer | undefined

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

// Porta nella sessione la lettura più recente fra tutte le sessioni, e fa ridisegnare la fascia.
// I limiti sono dell'account, non della sessione: una sessione ferma altrimenti resterebbe indietro.
async function sincronizza($: EngineInterface) {
  const adesso = await $.clock.now()
  const altra = comeLettura(await $.store.get(CHIAVE_LETTURA).catch(() => undefined))
  const mia = await read($, lettura)
  if (altra && altra.at > mia.at) await update($, lettura, () => altra)
  await update($, battito, () => adesso)
}

// Avvisa una volta per finestra e per soglia, in tutte le sessioni insieme: la memoria degli avvisi sta
// nell'archivio condiviso. La chiave comprende il reset, quindi una finestra nuova riparte da zero.
async function avvisa($: EngineInterface, elenco: Finestra[]) {
  const letto = await $.store.get(CHIAVE_AVVISI).catch(() => undefined)
  const noti = (typeof letto === 'object' && letto !== null ? letto : {}) as Record<string, unknown>
  const nuovi: Record<string, number> = {}
  const da: Finestra[] = []
  for (const w of elenco) {
    const chiave = `${w.kind}|${w.resetsAt ?? ''}`
    const prima = Number(noti[chiave]) || 0
    const adesso = livello(w.percent)
    nuovi[chiave] = Math.max(prima, adesso)
    if (adesso > prima) da.push(w)
  }
  if (da.length === 0 && JSON.stringify(nuovi) === JSON.stringify(noti)) return
  await $.store.set(CHIAVE_AVVISI, nuovi).catch(() => undefined)
  const adesso = await $.clock.now()
  for (const w of da) $.ui.toast(`Limite ${riga(w, adesso)}`)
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
    if (m.finestre.length === 0) {
      return { text: 'Nessuna lettura dei limiti per ora: arriva con la prima risposta, e il piano potrebbe non averne.' }
    }
    const adesso = await $.clock.now()
    const righe = ordinate(m.finestre).map(w => rigaOScaduta(w, adesso))
    const eta_ = eta(m, adesso)

    return { text: (eta_ ? [...righe, eta_] : righe).join('\n') }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const m = await read($, lettura)
    // Letto solo per iscriversi: il controllo periodico lo scrive e la fascia si ridisegna.
    await read($, battito)
    const isQuiet = e.props.hasSurvey || m.finestre.length === 0 || (await read($, nascosta))

    if (isQuiet) {
      return next(e)
    }

    const adesso = await $.clock.now()
    const { Box, Button, Text } = $.ui.resolve(e)
    const nota = eta(m, adesso)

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
        <Button key="nascondi" label="Nascondi" onPress={() => update($, nascosta, () => true)} />
      </Box>
    )
  })
}
