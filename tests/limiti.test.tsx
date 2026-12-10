import { expect, mock, test } from 'claude-code/testing'
import type { On, SessionRateLimit } from 'claude-code'

const BANDA = {
  plugin: 'limiti',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 6,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 6 },
    view: {},
  },
} as const

// Mezzogiorno UTC del 10.12.2026.
const ORA = Date.parse('2026-12-10T12:00:00Z')
const CINQUE_ORE = '2026-12-10T18:20:00Z'
const SETTIMANA = '2026-12-11T00:00:00Z'
const MINUTO = 60_000

const limiti = (cinque: number, settimana: number): SessionRateLimit[] => [
  { kind: 'five_hour', percentUsed: cinque, resetsAt: CINQUE_ORE },
  { kind: 'seven_day', percentUsed: settimana, resetsAt: SETTIMANA },
]

const misura = (rateLimits: SessionRateLimit[]) => ({
  context: { window: 400_000 },
  rateLimits,
  changed: ['rateLimits' as const],
})

// Una lettura come sta nell'archivio condiviso fra le sessioni.
const lettura = (rateLimits: SessionRateLimit[], at: number) => ({
  finestre: rateLimits.map(l => ({ kind: l.kind, percent: l.percentUsed, resetsAt: l.resetsAt })),
  at,
})

const due = (n: number) => String(n).padStart(2, '0')
const hm = (iso: string) => {
  const d = new Date(iso)
  return `${due(d.getHours())}:${due(d.getMinutes())}`
}

// Sotto il mod ci sta il motore: queste sono le sue risposte. L'orologio è quello in memoria del kit
// e si muove solo quando il test lo muove; l'archivio è una mappa che il test legge e scrive,
// come farebbe un'altra sessione.
function motore(on: On, opzioni: { iniziali?: SessionRateLimit[]; archivio?: Record<string, unknown> } = {}) {
  const toast: string[] = []
  const orologio = mock.clock(on, { now: ORA })
  const archivio = new Map<string, unknown>(Object.entries(opzioni.archivio ?? {}))

  on('store.get', (_, e) => ({ value: archivio.get(e.key) }))
  on('store.set', (_, e) => {
    archivio.set(e.key, e.value)
    return { value: undefined }
  })

  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({
    value: { startedAt: ORA, context: { window: 400_000 }, rateLimits: opzioni.iniziali ?? [] },
  }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('ui.toast', (_, e) => {
    toast.push(e.text)
    return { value: undefined }
  })

  return { toast, orologio, archivio }
}

const INIZIO = { cwd: '/', surface: 'desktop', isInteractive: true } as const

test('la fascia mostra 5 ore e settimana con il reset, su ogni superficie', async ($, on) => {
  motore(on)
  await $.session.start(INIZIO)
  await $.session.measure(misura(limiti(4, 62)))

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BANDA, surface })

    const cinque = await ui.find({ type: 'Text', text: /5 ore 4%/ })
    expect(cinque?.text).toContain(`reset ${hm(CINQUE_ORE)}`)
    expect((await ui.find({ type: 'Text', text: /settimana 62%/ }))?.text).toContain('reset ven 11.12')
    await ui.unmount()
  }
})

test("l'ora del reset è quella del fuso del computer", async ($, on) => {
  motore(on)
  await $.session.start(INIZIO)
  await $.session.measure(misura(limiti(4, 62)))

  const ui = await $.ui.mount({ ...BANDA, surface: 'desktop' })
  const cinque = await ui.find({ type: 'Text', text: /5 ore/ })
  // A Roma in dicembre (UTC+1) le 18:20Z sono le 19:20.
  if (new Date(2026, 11, 10).getTimezoneOffset() === -60) {
    expect(cinque?.text).toContain('reset 19:20')
  }
  await ui.unmount()
})

test('senza letture dei limiti non disegna nulla', async ($, on) => {
  motore(on)
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>motore</Text>
  })
  await $.session.start(INIZIO)
  await $.session.measure(misura([]))

  const ui = await $.ui.mount({ ...BANDA, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /Limiti/ }))?.text).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /motore/ }))?.text).toBe('motore')
  await ui.unmount()
})

test("parte dall'ultima lettura che il motore ricorda, e dice che è da verificare", async ($, on) => {
  motore(on, { iniziali: limiti(10, 20) })
  await $.session.start(INIZIO)

  const ui = await $.ui.mount({ ...BANDA, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /settimana 20%/ }))?.text).toContain('settimana 20%')
  expect((await ui.find({ type: 'Text', text: /dato da verificare/ }))?.text).toContain('dato da verificare')
  await ui.unmount()
})

test("una sessione nuova parte dalla lettura di un'altra, e se è recente non dice nulla", async ($, on) => {
  motore(on, { archivio: { lettura: lettura(limiti(30, 60), ORA - 30_000) } })
  await $.session.start(INIZIO)

  const ui = await $.ui.mount({ ...BANDA, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /5 ore 30%/ }))?.text).toContain('5 ore 30%')
  expect((await ui.find({ type: 'Text', text: /dato/ }))?.text).toBeUndefined()
  await ui.unmount()
})

test("una misura nuova va nell'archivio, per le altre sessioni", async ($, on) => {
  const { archivio } = motore(on)
  await $.session.start(INIZIO)
  await $.session.measure(misura(limiti(36, 67)))

  const salvata = archivio.get('lettura') as { finestre: { kind: string; percent: number }[]; at: number }
  expect(salvata.at).toBe(ORA)
  expect(salvata.finestre.map(w => `${w.kind} ${w.percent}`).join(', ')).toBe('five_hour 36, seven_day 67')
})

test("una sessione ferma si aggiorna con la lettura che un'altra scrive", async ($, on) => {
  const { orologio, archivio } = motore(on)
  await $.session.start(INIZIO)
  await $.session.measure(misura(limiti(36, 67)))

  const ui = await $.ui.mount({ ...BANDA, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /5 ore 36%/ }))?.text).toContain('5 ore 36%')

  // Un'altra sessione lavora e scrive; questa resta ferma, e al controllo successivo la raccoglie.
  await orologio.advance(MINUTO)
  archivio.set('lettura', lettura(limiti(52, 70), orologio.now()))
  await orologio.advance(31_000)

  expect((await ui.find({ type: 'Text', text: /5 ore 52%/ }))?.text).toContain('5 ore 52%')
  expect((await ui.find({ type: 'Text', text: /settimana 70%/ }))?.text).toContain('settimana 70%')
  await ui.unmount()
})

test("la lettura non aggiornata dice a che ora è stata fatta", async ($, on) => {
  const { orologio } = motore(on)
  await $.session.start(INIZIO)
  await $.session.measure(misura(limiti(36, 67)))

  const ui = await $.ui.mount({ ...BANDA, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /dato/ }))?.text).toBeUndefined()

  await orologio.advance(11 * MINUTO)

  const nota = await ui.find({ type: 'Text', text: /dato: / })
  expect(nota?.text).toContain(`dato: ${due(new Date(ORA).getHours())}:${due(new Date(ORA).getMinutes())}`)
  await ui.unmount()
})

test('una finestra il cui reset è passato non mostra più la percentuale', async ($, on) => {
  const { orologio } = motore(on)
  await $.session.start(INIZIO)
  await $.session.measure(
    misura([
      { kind: 'five_hour', percentUsed: 36, resetsAt: new Date(ORA + 5 * MINUTO).toISOString() },
      { kind: 'seven_day', percentUsed: 67, resetsAt: SETTIMANA },
    ]),
  )

  const ui = await $.ui.mount({ ...BANDA, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /5 ore 36%/ }))?.text).toContain('5 ore 36%')

  await orologio.advance(6 * MINUTO)

  expect((await ui.find({ type: 'Text', text: /5 ore reset passato/ }))?.text).toContain('5 ore reset passato')
  expect((await ui.find({ type: 'Text', text: /5 ore 36%/ }))?.text).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /settimana 67%/ }))?.text).toContain('settimana 67%')
  await ui.unmount()
})

test("una misura che non riguarda i limiti non sovrascrive la lettura condivisa", async ($, on) => {
  const archiviata = lettura(limiti(52, 70), ORA - MINUTO)
  const { archivio } = motore(on, { archivio: { lettura: archiviata } })
  await $.session.start(INIZIO)

  // Cambia il contesto; i limiti che la sessione ricorda sono vecchi e non devono passare per nuovi.
  await $.session.measure({ context: { window: 400_000 }, rateLimits: limiti(1, 1), changed: ['context' as const] })

  expect(JSON.stringify(archivio.get('lettura'))).toBe(JSON.stringify(archiviata))
})

test("l'avviso esce una volta per soglia e per finestra", async ($, on) => {
  const { toast } = motore(on)
  await $.session.start(INIZIO)

  await $.session.measure(misura(limiti(4, 79)))
  expect(toast).toHaveLength(0)

  await $.session.measure(misura(limiti(4, 82)))
  expect(toast).toHaveLength(1)
  expect(toast[0]).toContain('settimana 82%')

  // Stessa soglia, stessa finestra: nessun secondo avviso.
  await $.session.measure(misura(limiti(4, 85)))
  expect(toast).toHaveLength(1)

  await $.session.measure(misura(limiti(4, 91)))
  expect(toast).toHaveLength(2)
  expect(toast[1]).toContain('settimana 91%')
})

test("un avviso già dato da un'altra sessione non si ripete", async ($, on) => {
  const { toast } = motore(on, { archivio: { avvisati: { [`seven_day|${SETTIMANA}`]: 80 } } })
  await $.session.start(INIZIO)

  await $.session.measure(misura(limiti(4, 82)))
  expect(toast).toHaveLength(0)

  await $.session.measure(misura(limiti(4, 91)))
  expect(toast).toHaveLength(1)
  expect(toast[0]).toContain('settimana 91%')
})

test('una finestra nuova (reset diverso) riparte da zero', async ($, on) => {
  const { toast } = motore(on)
  await $.session.start(INIZIO)

  await $.session.measure(misura(limiti(95, 10)))
  expect(toast).toHaveLength(1)

  await $.session.measure(
    misura([
      { kind: 'five_hour', percentUsed: 85, resetsAt: '2026-12-11T00:20:00Z' },
      { kind: 'seven_day', percentUsed: 10, resetsAt: SETTIMANA },
    ]),
  )
  expect(toast).toHaveLength(2)
})

test("un valore salvato dalla versione precedente viene scartato", async ($, on) => {
  motore(on)
  // Quanto scrisse il codice di prima: altro tag, quindi vale come assente.
  on('state.get', () => ({ value: { value: [{ nome: 'vecchio' }], version: 1 } }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>motore</Text>
  })

  const ui = await $.ui.mount({ ...BANDA, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /Limiti/ }))?.text).toBeUndefined()
  await ui.unmount()
})
