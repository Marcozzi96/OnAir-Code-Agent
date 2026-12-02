# OnAir — Piano di lavoro

## 1. Obiettivo

OnAir è un'applicazione desktop Windows e Linux che integra [pi](https://pi.dev/) e un server web locale. Dall'interfaccia desktop mostra URL e QR code per controllare pi da più dispositivi tramite una web app condivisa.

Lo stack di riferimento è Node.js 26+, TypeScript strict, ECMAScript modules e npm workspaces. L'integrazione preferita con pi è il suo SDK; RPC resta un'alternativa se il packaging o i contratti dell'SDK non risultano adeguati.

## 2. Ambito del MVP

### Installazione e configurazione

- Pacchetto con runtime necessario, OnAir e pi inclusi.
- Procedura guidata per verifica dell'installazione, scelta del workspace e configurazione del provider.
- Supporto OAuth o API key attraverso i meccanismi offerti da pi.
- Test funzionale del modello prima di aprire la dashboard.
- Nessuna credenziale inclusa nel pacchetto o scritta nei log.

### Sessioni e client

- Un workspace e una sessione pi attiva alla volta.
- Più sessioni conservate e riprendibili, presentate in forma lineare.
- Più browser collegati condividono stato e controllo della stessa sessione.
- Sincronizzazione di messaggi, streaming, richieste interattive, steer, follow-up e stop.
- Follow-up accodati visibili e annullabili.
- Chiusura di un browser senza arresto di pi; chiusura della finestra desktop con arresto controllato di server e pi.

### Accesso e sicurezza

- Token casuale nuovo a ogni avvio.
- URL e QR contenenti il token iniziale.
- Associazione del browser tramite cookie dopo la validazione del token.
- Rimozione del token dall'URL tramite redirect dopo il pairing.
- Invalidazione delle associazioni precedenti a ogni riavvio.
- Policy e autorizzazioni delegate a pi, senza un secondo sistema di permessi OnAir.
- Inoltro ai client delle eventuali richieste interattive native di pi; la prima risposta valida chiude la richiesta su tutti.

### Web app e PWA

- Chat responsive con vista lineare delle sessioni e streaming delle risposte.
- Composer con invio, steer, follow-up e stop in base allo stato di pi.
- Manifest con nome, icone 192/512 px, `start_url` e modalità `standalone`.
- Service worker per l'app shell e una schermata offline/disconnessa.
- Nessuna chat operativa offline e nessuna cache di token, risposte AI o contenuti sensibili.
- Pulsante di installazione quando esposto dal browser.
- Su HTTP locale la web app resta utilizzabile, ma l'installabilità PWA dipende dalle limitazioni del browser.

### Tailscale opzionale

- Rilevamento di Tailscale disponibile e correttamente configurato per HTTPS.
- Esposizione preferenziale di URL e QR HTTPS tramite hostname Tailscale.
- Accesso limitato alla tailnet, senza Tailscale Funnel o esposizione pubblica.
- Fallback HTTP locale con istruzioni se Tailscale è presente ma HTTPS non è pronto.
- Riassociazione della PWA quando il riavvio di OnAir invalida il cookie precedente.

## 3. Architettura prevista

```text
Browser / PWA  <── HTTP + WebSocket ──>  Server OnAir
                                            │
Desktop OnAir ── avvio/arresto/config       ▼
                                   Coordinatore sessione
                                            │
                                            ▼
                                      Pi Adapter (SDK)
                                            │
                                            ▼
                                       pi / provider AI
```

- **Desktop:** procedura guidata, selezione del workspace, stato dei servizi, URL/QR e ciclo di vita. Electron è il candidato iniziale, da confermare con uno spike di packaging.
- **Server:** HTTP, WebSocket, pairing, coordinamento della sessione attiva, sincronizzazione dei client e integrazione Tailscale.
- **Web/PWA:** interfaccia condivisa, senza accesso diretto a pi. Il framework UI e il test runner saranno scelti nella fase di fondazione.
- **Core:** contratti, comandi, eventi ed errori condivisi, senza dipendenze dai runtime applicativi.
- **Pi adapter:** interfaccia interna stabile e implementazione SDK; isola streaming, cronologia, steer/follow-up/stop e richieste native.

Pi resta la fonte di verità per la cronologia delle sessioni. OnAir conserva soltanto configurazione e metadati strettamente necessari.

## 4. Struttura del workspace

```text
onair-code-agent/
├── apps/
│   ├── desktop/
│   │   ├── src/
│   │   ├── test/
│   │   └── package.json
│   ├── server/
│   │   ├── src/
│   │   ├── test/
│   │   └── package.json
│   └── web/
│       ├── src/
│       ├── test/
│       └── package.json
├── packages/
│   ├── core/
│   │   ├── src/
│   │   ├── test/
│   │   └── package.json
│   └── pi-adapter/
│       ├── src/
│       ├── test/
│       └── package.json
├── docs/
│   └── PLAN.md
├── AGENTS.md
├── package.json
└── tsconfig.base.json
```

## 5. Milestone e sviluppo TDD

Ogni comportamento viene implementato con il ciclo red-green-refactor definito in `AGENTS.md`. Le milestone non si considerano complete finché test, typecheck, build e scenario utente pertinente non sono verificati.

### M0 — Workspace e baseline

- Creare monorepo, regole degli agent e piano.
- Definire ambito MVP e backlog.
- Non introdurre ancora framework o implementazione.

**Uscita:** struttura npm riconosciuta e documenti coerenti.

### M1 — Fondazione tecnica e contratti

- Validare con uno spike l'SDK di pi su Node 26, inclusi avvio, eventi, sessioni e richieste interattive.
- Validare il packaging candidato desktop con runtime e pi inclusi.
- Scegliere shell desktop, framework web e test runner sulla base delle prove.
- Configurare test, typecheck e build in tutti i workspace.
- Definire in `core` comandi, eventi, stati ed errori tramite test dei contratti.
- Definire un fake dell'adattatore pi per i test deterministici.

**Uscita:** toolchain operativa, decisioni tecniche registrate e contratti verificati.

### M2 — Integrazione pi

- Avvio e arresto controllato di una sessione.
- Invio di prompt e streaming normalizzato degli eventi.
- Stop, steer e follow-up.
- Elenco e ripresa delle sessioni lineari del workspace.
- Inoltro e risoluzione delle richieste interattive native.
- Gestione di crash, disconnessione ed errori del provider.
- Test di contratto sul fake e smoke test con pi reale.

**Uscita:** un scenario reale può completare una conversazione e riprenderla senza UI web.

### M3 — Server locale e sincronizzazione

- Generazione del token, pairing con cookie e redirect senza token.
- API HTTP e canale WebSocket con riconnessione e recupero dello stato.
- Una sessione attiva condivisa tra più client.
- Sincronizzazione di composer, coda follow-up, stop e richieste native.
- Protezioni per origini, messaggi non validi e accessi senza associazione.
- Binding HTTP locale e gestione dei conflitti di porta.

**Uscita:** test di integrazione con più client che osservano e controllano la stessa esecuzione.

### M4 — Web app e PWA

- Elenco delle sessioni, nuova sessione e ripresa.
- Chat lineare con streaming e stati di connessione/lavoro.
- Invio, steer, follow-up, annullamento della coda e stop.
- UI per le richieste native di pi, sincronizzata tra client.
- Layout desktop e mobile accessibile.
- Manifest, icone, service worker e schermata offline.
- Verifica che dati sensibili non entrino nella cache.

**Uscita:** flusso chat completo da browser e PWA riconosciuta in un contesto HTTPS supportato.

### M5 — Procedura guidata e shell desktop

- Verifica di pi e configurazione del workspace.
- Configurazione guidata OAuth/API key e test del provider.
- Dashboard con stato, URL, QR e copia del collegamento.
- Avvio, recupero errori e arresto controllato dei servizi.
- Chiusura della finestra con arresto di server e pi.

**Uscita:** primo avvio completo dall'installazione alla chat e riavvio con nuovo token.

### M6 — Tailscale HTTPS

- Rilevamento dello stato Tailscale senza renderlo un prerequisito.
- Configurazione del proxy HTTPS sulla tailnet e recupero dell'hostname.
- Visualizzazione preferenziale dell'URL/QR HTTPS.
- Fallback HTTP e diagnostica degli errori.
- Test di installazione PWA e riassociazione dopo riavvio.

**Uscita:** PWA installabile da un dispositivo della tailnet, senza esposizione pubblica.

### M7 — Packaging ed end-to-end

- Installer Windows e Linux con runtime, OnAir e pi.
- Test dalla procedura guidata alla conversazione con provider reale.
- Test multi-client, riconnessione, stop/steer/follow-up e richieste native.
- Test di ripresa sessione, arresto completo e nuovo token a ogni avvio.
- Test HTTP locale e HTTPS Tailscale, inclusa installabilità PWA.
- Verifica dell'assenza di segreti nei log e nei pacchetti.

**Uscita:** MVP installabile e verificato su Windows e almeno una distribuzione Linux supportata.

## 6. Criteri di accettazione del MVP

Il MVP è accettabile quando un utente può:

1. Installare OnAir e completare la procedura guidata senza installare manualmente Node.js o pi.
2. Configurare il proprio provider e superare un test funzionale.
3. Collegare due dispositivi tramite URL/QR e token valido.
4. Osservare la stessa chat e lo stesso stato su entrambi.
5. Inviare un prompt, ricevere streaming e usare stop, steer e follow-up.
6. Riprendere una sessione precedente in vista lineare.
7. Rispondere da un client a una richiesta nativa di pi e vederla risolta sugli altri.
8. Chiudere un browser senza interrompere pi.
9. Chiudere OnAir e verificare l'arresto di server e pi.
10. Riavviare OnAir e verificare che il token precedente non sia più valido.
11. Usare la web app su HTTP locale e installare la PWA tramite HTTPS Tailscale supportato.

## 7. Backlog successivo al MVP

- Timeline di comandi, strumenti e modifiche ai file.
- Selezione dei modelli e supporto dei principali comandi di pi.
- Allegati e immagini.
- Cronologia ad albero, rami e bookmark.
- Gestione di skill, estensioni e pacchetti predefiniti.
- Più sessioni o progetti paralleli.
- Server OnAir eseguito direttamente su Android.
- Identità separate e ruoli diversi per i dispositivi collegati.

## 8. Decisioni ancora aperte

Le seguenti decisioni appartengono a M1 e non devono essere anticipate aggiungendo dipendenze:

- Conferma di Electron come shell desktop.
- Framework della web app e strategia di build della PWA.
- SDK diretto oppure RPC come integrazione finale di pi.
- Formato degli installer e distribuzioni Linux supportate inizialmente.

## 9. Decisioni tecniche registrate

- Runtime di riferimento: Node.js 26 LTS, verificato inizialmente con 26.14.0.
- Linguaggio e build: TypeScript 7 in modalità strict ed ECMAScript modules.
- Test di unità e contratto: `node:test`, con esecuzione diretta dei sorgenti TypeScript tramite Node.js.
- I framework desktop e web restano subordinati agli spike di M1.
