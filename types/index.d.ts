// Una finestra di limite come la dà il motore: percentuale usata e ora del reset (ISO 8601, UTC).
export type Finestra = { kind: string; percent: number; resetsAt?: string }
// Una lettura: le finestre e quando sono state lette (millisecondi; 0 se non si sa).
export type Lettura = { finestre: Finestra[]; at: number }

declare module 'claude-code' {
  interface PluginState {
    // `lettura`: l'ultima lettura nota alla sessione (cambiare il tag se cambiano i campi di Lettura o Finestra).
    // `nascosta`: l'utente ha chiuso la fascia; `/limiti` la riapre.
    // `battito`: l'ora dell'ultimo controllo; scriverlo fa ridisegnare la fascia.
    limiti: { lettura: Shaped<Lettura>; nascosta: boolean; battito: number }
  }
}
