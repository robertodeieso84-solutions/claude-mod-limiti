# limiti

Una mod per Claude Code che mostra sopra il prompt quanto hai usato dei limiti del piano: la finestra delle 5 ore e quella della settimana, con l'ora del reset nel fuso del tuo computer. Avvisa con un messaggio quando una finestra supera l'80% e il 90%.

```
Limiti  5 ore 36% (reset 20:20)  settimana 67% (reset ven 11.12 01:00)  Copilot 880 rimaste su 1000  Nascondi
```

Se sul computer c'è il CLI di GitHub Copilot, la fascia mostra anche quante richieste premium di Copilot restano nel mese. Senza il CLI quella parte non compare e il resto funziona come prima.

Non chiama nessun modello.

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

## Copilot

- Il numero sono le **richieste premium** del mese che il tuo piano Copilot include, meno quelle già usate. Colore e avvisi seguono le stesse soglie (80% e 90% *usato*, un avviso al mese per soglia). Oltre le incluse la fascia scrive `Copilot oltre la quota di N`: se il tuo account permette di proseguire a pagamento, a quel punto potresti star pagando.
- Come funziona: ogni 15 minuti (una sola volta per tutte le sessioni aperte) la mod esegue `node hooks/copilot-quota.mjs`, che avvia `copilot --headless --stdio` e chiede al CLI **una sola cosa**, `account.getQuota`. Il CLI risponde con il proprio login: la mod e lo script non vedono nessun token, non chiamano nessun modello, quindi la lettura non dovrebbe consumare richieste premium (non verificato sul contatore). Lo script non scrive mai la risposta grezza e chiude sempre il processo.
- **Interfaccia nascosta.** `--headless` e `account.getQuota` non sono documentati: un aggiornamento del CLI può cambiarli o toglierli. In quel caso la parte Copilot sparisce in silenzio (si riprova ogni 30 minuti) e il resto della fascia non cambia.
- Serve Node nel `PATH` e il CLI installato con npm (`npm install -g @github/copilot`) e già collegato (`copilot login`). Il CLI viene cercato nelle cartelle globali di npm più comuni.
- La data del reset non è mostrata: il CLI non la dà in modo affidabile.
- `/limiti` scrive anche la riga di Copilot, o dice che non ci sono dati.

## Limiti

- I numeri arrivano dalle risposte di Claude Code: l'uso fatto altrove (claude.ai, telefono) si vede solo alla prima risposta di una sessione. Nel frattempo `dato: HH:MM` dice quanto è vecchio il numero.
- Fuori da un abbonamento, o prima della prima risposta, il motore non dà limiti e la fascia non compare.
- Provata con Claude Code 2.1.341. I testi sono in italiano.

## Sviluppo

I test girano con `claude plugin test .` e il controllo con `claude plugin validate .`. Il `tsconfig.json` rimanda ai tipi che il motore scrive in `.claude-plugin/types/` quando carica la mod.

## Licenza

MIT, vedi `LICENSE`.
