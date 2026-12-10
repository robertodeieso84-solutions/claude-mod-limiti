# limiti

Una mod per Claude Code che mostra sopra il prompt quanto hai usato dei limiti del piano: la finestra delle 5 ore e quella della settimana, con l'ora del reset nel fuso del tuo computer. Avvisa con un messaggio quando una finestra supera l'80% e il 90%.

```
Limiti  5 ore 36% (reset 20:20)  settimana 67% (reset ven 11.12 01:00)  Nascondi
```

Non chiama nessun modello: costo zero.

## Installazione

Nel prompt di una sessione Claude Code:

```
/plugin install limiti --marketplace robertodeieso84-solutions/claude-mod-limiti
```

Rispondi `y` per aggiungere il marketplace, poi scegli l'ambito (utente, progetto o locale). La mod si carica nelle sessioni nuove.

## Uso

- La fascia compare da sola quando il piano riporta i limiti. Il pulsante **Nascondi** la chiude.
- `/limiti` la riapre e scrive le stesse righe nella conversazione.
- Con più sessioni aperte, ogni misura che muove i limiti viene salvata in un archivio condiviso e ogni sessione lo ricontrolla ogni 30 secondi: una tab ferma si aggiorna con quello che hanno fatto le altre. Gli avvisi 80% e 90% escono una volta sola per tutte le sessioni.
- Se l'ultimo dato ha più di 10 minuti, la fascia aggiunge `dato: HH:MM`; se una sessione parte solo dal ricordo del motore scrive `dato da verificare`. Una finestra il cui reset è passato mostra `reset passato` invece della vecchia percentuale.

## Limiti

- I numeri arrivano dalle risposte di Claude Code: l'uso fatto altrove (claude.ai, telefono) si vede solo alla prima risposta di una sessione. Nel frattempo `dato: HH:MM` dice quanto è vecchio il numero.
- Fuori da un abbonamento, o prima della prima risposta, il motore non dà limiti e la fascia non compare.
- Provata con Claude Code 2.1.341. I testi sono in italiano.

## Sviluppo

I test girano con `claude plugin test .` e il controllo con `claude plugin validate .`. Il `tsconfig.json` rimanda ai tipi che il motore scrive in `.claude-plugin/types/` quando carica la mod.

## Licenza

MIT, vedi `LICENSE`.
