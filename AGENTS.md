# AGENTS.md

Queste regole si applicano a tutto il repository OnAir.

## Regole Git obbligatorie

- **Non fare né commit né push se non espressamente richiesto.**
- Una richiesta di commit non implica una richiesta di push; una richiesta di push non implica una richiesta di commit.
- Non usare commit automatici, hook o comandi equivalenti per aggirare questo divieto.
- Lascia le modifiche nell'area di lavoro e riporta un riepilogo dei file modificati.

## Linguaggio e convenzioni

- Documentazione di progetto e comunicazione con il maintainer in italiano.
- Identificatori, nomi dei file tecnici e API in inglese.
- Node.js 26 o successivo, TypeScript strict ed ECMAScript modules.
- npm workspaces; non introdurre un secondo package manager.
- Non aggiungere framework o dipendenze prima di averne verificato la necessità e la compatibilità con il progetto.

## Sviluppo guidato dai test (TDD)

Ogni modifica comportamentale deve seguire il ciclo **red, green, refactor**:

1. **Red:** scrivi un test che descriva il comportamento richiesto ed eseguilo. Deve fallire per il motivo atteso, non per un errore del test o dell'ambiente.
2. **Green:** scrivi l'implementazione minima sufficiente a far passare il test.
3. **Refactor:** migliora la struttura senza cambiare comportamento, mantenendo tutti i test verdi.

Regole aggiuntive:

- Per un bug, riproduci prima il problema con un test di regressione.
- Testa il comportamento osservabile, non i dettagli interni dell'implementazione.
- Non indebolire o eliminare un test per nascondere una regressione.
- Usa test di unità per il dominio, test di integrazione/contratto per i confini tra moduli e test end-to-end per i flussi utente.
- Documentazione, configurazione statica e spike senza codice possono non richiedere TDD; ogni eccezione va dichiarata.
- Esegui prima i test rilevanti e poi la suite completa che copre la modifica.
- Non dichiarare completato un lavoro con test rossi, verifiche mancanti o implementazione parziale.

Comandi standard da configurare e usare alla radice:

```bash
npm test
npm run typecheck
npm run build
npm run test:e2e
```

Per il packaging desktop usa `npm run package:win --workspace @onair/desktop` su Windows e `npm run package:linux --workspace @onair/desktop` su Linux. I due target vanno generati sul rispettivo sistema operativo.

Un comando ancora non configurato o privo di test non costituisce una verifica: segnalalo esplicitamente.

## Struttura del progetto

```text
apps/
  desktop/          Applicazione desktop, procedura guidata e ciclo di vita
  server/           Server HTTP/WebSocket, pairing, coordinamento e Tailscale
  web/              Client web e PWA installabile
packages/
  core/             Contratti, tipi ed eventi condivisi
  pi-adapter/       Isolamento dell'integrazione con pi
docs/
  PLAN.md           Requisiti, milestone e criteri di accettazione
```

Ogni modulo applicativo contiene `src/` per il codice e `test/` per i test. I test possono essere collocati vicino ai sorgenti quando il framework scelto lo richiede, mantenendo una convenzione uniforme nel modulo.

### Confini tra moduli

- `core` non dipende da desktop, server, browser o SDK di pi.
- `pi-adapter` espone un'interfaccia stabile verso il server e contiene tutti i dettagli dell'SDK di pi.
- `server` coordina una sola sessione attiva e sincronizza tutti i client; non contiene UI.
- `web` comunica solo tramite i contratti condivisi e non accede direttamente a pi.
- `desktop` avvia e arresta i processi, gestisce la configurazione iniziale e mostra URL e QR.
- Il motore deve restare separato dalla shell desktop per non precludere il futuro server Android.

## Invarianti funzionali del MVP

- Un workspace e una sessione pi attiva alla volta.
- Più sessioni riprendibili con vista lineare; rami e bookmark restano nel backlog.
- Tutti i dispositivi associati controllano e vedono la stessa sessione.
- Chat in streaming con stop, steer e follow-up sincronizzati.
- Le autorizzazioni e le policy restano quelle di pi; le richieste interattive native vengono inoltrate ai client.
- La cronologia delle sessioni appartiene a pi: non duplicarla in un database OnAir.
- Un token casuale nuovo a ogni avvio; dopo il pairing, il token viene rimosso dall'URL.
- Chiudere un browser non arresta pi; chiudere la finestra desktop arresta server e pi.
- L'app web è sempre configurata come PWA. Su HTTP locale resta utilizzabile nel browser; con Tailscale HTTPS correttamente configurato diventa installabile.
- Tailscale resta opzionale, limitato alla tailnet e senza Funnel; in sua assenza OnAir mostra URL e QR HTTP locale.

## Sicurezza e dati locali

- Non registrare token, cookie, API key, contenuti OAuth o altre credenziali nei log.
- Non includere credenziali nei pacchetti distribuiti.
- Non salvare token o conversazioni sensibili nella cache del service worker.
- Valida workspace, origini, messaggi WebSocket e risposte alle richieste interattive.
- Non esporre il server su interfacce pubbliche senza una richiesta esplicita e un'analisi della sicurezza.

## Verifica e consegna

Prima di considerare terminata una modifica:

1. Esegui test, typecheck e build pertinenti al deliverable.
2. Verifica il flusso utente reale interessato, non soltanto import o compilazione.
3. Aggiorna `docs/PLAN.md` e questo file se requisiti, struttura o comandi sono cambiati.
4. Controlla `git status` ed elimina soltanto gli artefatti generati dalla verifica che non servono al progetto.
5. Riporta cosa è stato verificato e cosa resta da verificare.
