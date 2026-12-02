# OnAir — Piano di lavoro

## 1. Obiettivo

OnAir è un'applicazione desktop Windows e Linux che integra [pi](https://pi.dev/) e un server web locale. Dall'interfaccia desktop mostra URL e QR code per controllare pi da più dispositivi tramite una web app condivisa.

Lo stack di riferimento è Node.js 26+, TypeScript strict, ECMAScript modules e npm workspaces. L'integrazione con pi usa RPC per il controllo della sessione e le richieste interattive, affiancato dalle API SDK per la gestione delle sessioni.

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
- **Pi adapter:** interfaccia interna stabile e implementazione SDK/RPC; isola streaming, cronologia, steer/follow-up/stop e richieste native.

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

**Stato:** completata. Gli spike automatici usano Node 26.14.0 e non richiedono credenziali. Il pacchetto Windows unpacked è stato avviato con runtime Node 26 e SDK pi inclusi. Installer, packaging Linux e conversazione con un provider reale restano alle milestone successive.

### M2 — Integrazione pi

- Avvio e arresto controllato di una sessione.
- Invio di prompt e streaming normalizzato degli eventi.
- Stop, steer e follow-up.
- Elenco e ripresa delle sessioni lineari del workspace.
- Inoltro e risoluzione delle richieste interattive native.
- Gestione di crash, disconnessione ed errori del provider.
- Test di contratto sul fake e smoke test con pi reale.

**Uscita:** un scenario reale può completare una conversazione e riprenderla senza UI web.

**Stato:** completata. L'adapter RPC avvia e arresta pi, normalizza prompt e streaming, gestisce stop/steer/follow-up e richieste interattive, elenca e riprende le sessioni persistenti e traduce crash ed errori provider negli errori condivisi. I test di contratto usano un trasporto fake; la smoke avvia pi reale con un provider OpenAI-compatibile locale e verifica conversazione streaming, richiesta nativa, persistenza e ripresa senza UI né credenziali esterne. La verifica con provider esterni resta coperta dalle milestone di configurazione ed end-to-end.

### M3 — Server locale e sincronizzazione

- Generazione del token, pairing con cookie e redirect senza token.
- API HTTP e canale WebSocket con riconnessione e recupero dello stato.
- Una sessione attiva condivisa tra più client.
- Sincronizzazione di composer, coda follow-up, stop e richieste native.
- Protezioni per origini, messaggi non validi e accessi senza associazione.
- Binding HTTP locale e gestione dei conflitti di porta.

**Uscita:** test di integrazione con più client che osservano e controllano la stessa esecuzione.

**Stato:** completata. Il server genera un nuovo token a ogni avvio, associa i browser con cookie `HttpOnly` e rimuove il token tramite redirect. Le API HTTP e il canale WebSocket condividono una sola sessione, sincronizzano streaming, steer, follow-up, stop e richieste native e recuperano lo snapshot dopo una riconnessione. Origini, workspace, messaggi e associazioni sono validati; il binding predefinito è `127.0.0.1` e i conflitti di porta sono segnalati. I test di integrazione avviano il server reale con più client e verificano anche che la chiusura dei browser non arresti pi e che un riavvio invalidi le associazioni precedenti.

### M4 — Web app e PWA

- Elenco delle sessioni, nuova sessione e ripresa.
- Chat lineare con streaming e stati di connessione/lavoro.
- Invio, steer, follow-up, annullamento della coda e stop.
- UI per le richieste native di pi, sincronizzata tra client.
- Layout desktop e mobile accessibile.
- Manifest, icone, service worker e schermata offline.
- Verifica che dati sensibili non entrino nella cache.

**Uscita:** flusso chat completo da browser e PWA riconosciuta in un contesto HTTPS supportato.

**Stato:** implementazione completata e verificata in Chromium su HTTP locale. La web app elenca, crea e riprende sessioni; sincronizza streaming, steer, follow-up, stop e richieste native `confirm`/`select`/`input`/`editor` tra più browser; recupera lo stato dopo riconnessione e offre layout desktop/mobile accessibile. Manifest, icone PNG, service worker e schermata offline sono attivi; i test verificano che pairing, token, API e conversazioni non entrino nella cache. Il server serve la build web tramite `webRoot` configurabile. La prova di installazione PWA tramite HTTPS Tailscale resta nella M6.

### M5 — Procedura guidata e shell desktop

- Verifica di pi e configurazione del workspace.
- Configurazione guidata OAuth/API key e test del provider.
- Dashboard con stato, URL, QR e copia del collegamento.
- Avvio, recupero errori e arresto controllato dei servizi.
- Chiusura della finestra con arresto di server e pi.

**Uscita:** primo avvio completo dall'installazione alla chat e riavvio con nuovo token.

**Stato:** completata. La shell Electron verifica il runtime incluso, guida la scelta di workspace, provider, modello e metodo di accesso e usa le API di pi per OAuth/API key. Il server si avvia soltanto dopo un prompt funzionale completato; la dashboard mostra stato, workspace, URL, QR e copia/apertura del collegamento. La configurazione OnAir conserva soltanto device ID e selezioni non sensibili, mentre le credenziali restano nell'agent dir di pi. Gli scenari E2E eseguono sia i sorgenti sia `OnAir.exe` unpacked con un provider OpenAI-compatibile locale e verificano configurazione, chat reale, riavvio con nuovo token, arresto alla chiusura e assenza di segreti nei file OnAir. L'accesso con provider esterni rientra nelle prove end-to-end di M7.

### M6 — Tailscale HTTPS

- Rilevamento dello stato Tailscale senza renderlo un prerequisito.
- Configurazione del proxy HTTPS sulla tailnet e recupero dell'hostname.
- Visualizzazione preferenziale dell'URL/QR HTTPS.
- Fallback HTTP e diagnostica degli errori.
- Test di installazione PWA e riassociazione dopo riavvio.

**Uscita:** PWA installabile da un dispositivo della tailnet, senza esposizione pubblica.

**Stato:** implementazione completata. Il rilevamento usa la CLI Tailscale e non blocca mai l'avvio HTTP; `serve` configura soltanto HTTPS sulla tailnet, senza Funnel, e viene rimosso alla chiusura. La dashboard preferisce URL e QR HTTPS, mostra la diagnostica e conserva il fallback HTTP locale. Il server accetta l'hostname Tailscale e imposta cookie `Secure` sul pairing HTTPS. Le smoke con Tailscale reale hanno verificato certificato riconosciuto da Chromium, service worker attivo, manifest valido, zero errori di installabilità e riassociazione dopo riavvio (`401` con la vecchia associazione, `200` dopo il nuovo pairing). Resta la conferma manuale del prompt e dell'installazione su un dispositivo della tailnet: Chromium headless non emette `beforeinstallprompt` nonostante l'installabilità risulti valida.

### M7 — Packaging ed end-to-end

- Installer Windows e Linux con runtime, OnAir e pi.
- Test dalla procedura guidata alla conversazione con provider reale.
- Test multi-client, riconnessione, stop/steer/follow-up e richieste native.
- Test di ripresa sessione, arresto completo e nuovo token a ogni avvio.
- Test HTTP locale e HTTPS Tailscale, inclusa installabilità PWA.
- Verifica dell'assenza di segreti nei log e nei pacchetti.

**Uscita:** MVP installabile e verificato su Windows e almeno una distribuzione Linux supportata.

**Stato:** packaging implementato; end-to-end in corso. `package:win` genera un installer NSIS Windows x64 per utente e `package:linux` genera un'AppImage Linux x64. L'hook `afterPack` scarica il runtime Node 26 della piattaforma di destinazione e lo colloca in `resources/node-runtime`; pi e la build web restano inclusi. Su Windows sono stati verificati installazione, avvio della copia installata, disinstallazione, smoke SDK ed E2E completo con provider OpenAI-compatibile locale. L'AppImage è stata generata nativamente in Ubuntu 24.04 WSL; l'eseguibile Electron estratto ha completato la smoke avviando il runtime Node 26.14.0 e il worker pi inclusi. Restano le prove con provider esterni, il flusso conversazionale completo su Linux desktop e la conferma manuale dell'installazione PWA su un dispositivo della tailnet.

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

Le seguenti decisioni non bloccano il proseguimento delle milestone:

- Ottimizzazione ASAR e firma dei pacchetti, ancora da affrontare prima della distribuzione pubblica.

## 9. Decisioni tecniche registrate

- Runtime di riferimento: Node.js 26 LTS, verificato con 26.14.0. Il pacchetto npm `node` fornisce il runtime incluso; Electron 45.6.0 contiene Node 24.23.0 e quindi viene usato soltanto per la shell.
- Linguaggio e build: TypeScript 7 in modalità strict ed ECMAScript modules.
- Test di unità, contratto e spike: `node:test`, con esecuzione diretta dei sorgenti TypeScript tramite Node.js. Gli scenari browser usano Playwright 1.65.2 e Chromium contro il server reale con adapter fake; lo scenario desktop avvia Electron con pi reale e un provider OpenAI-compatibile locale. `npm run test:e2e` esegue le build necessarie e avvia i test dalla radice.
- Integrazione pi: `@earendil-works/pi-coding-agent` 1.7.0. Lo spike SDK verifica avvio, eventi, persistenza, elenco e riapertura delle sessioni; lo spike RPC verifica una conferma `extension_ui_request`/`extension_ui_response`. L'adapter userà quindi RPC per il runtime interattivo e le API SDK per le sessioni.
- Desktop: Electron 45.6.0 ed electron-builder 26.18.0. La prova `package:spike` genera e avvia un'applicazione Windows unpacked con Node 26 e pi inclusi. `asar: false` resta una semplificazione del MVP per mantenere direttamente eseguibili SDK e worker. La procedura guidata usa HTML/CSS/TypeScript locali, preload IPC con `contextIsolation` e `nodeIntegration: false`, `qrcode` 1.5.4 e il provider manager di `pi-adapter`; la build web viene copiata in `resources/web`.
- Packaging: `package:win` su Windows produce NSIS x64 con installazione per utente; `package:linux` su Linux produce AppImage x64. Il target Linux va compilato su Linux perché electron-builder crea symlink non sempre consentiti su Windows. L'hook `scripts/package-runtime.mjs` installa in una directory temporanea il pacchetto `node-win-x64` o `node-linux-x64` alla stessa versione 26.14.0 e copia soltanto l'eseguibile necessario in `resources/node-runtime`.
- Web: Lit 3.3.3 e Vite 8.4.1. La PWA usa manifest e service worker espliciti; la cache contiene soltanto app shell e asset statici, mai token, pairing, API, conversazioni o risposte AI.
- Server: API HTTP basate su `node:http`, WebSocket tramite `ws` 8.23.1 e distribuzione della build web da `webRoot` (predefinito `apps/web/dist`). Il coordinatore serializza i comandi, mantiene lo snapshot condiviso e ignora gli eventi tardivi delle sessioni sostituite; il pairing e le associazioni restano in memoria e vengono invalidati a ogni riavvio.
- Tailscale: integrazione opzionale tramite `tailscale status --json` e `tailscale serve --bg --https=443`, senza dipendenze aggiuntive e senza Funnel. Il proxy punta esclusivamente al server HTTP loopback; la regola HTTPS viene disattivata alla chiusura. L'eventuale eseguibile può essere indicato con `ONAIR_TAILSCALE_PATH`, usata anche dagli E2E per isolare il servizio reale.
- Dipendenze: override di `cross-spawn` 7.1.0 e `minimatch` 11.0.10 per l'albero production di pi; `npm audit --omit=dev` è pulito. L'audit completo segnala ancora vulnerabilità nelle dipendenze di sviluppo di electron-builder, da riesaminare entro M7.
- Prove riproducibili: `packages/pi-adapter/test/pi-sdk-spike.test.ts`, `apps/desktop/test/runtime.test.ts` e `apps/desktop/test/e2e/desktop.spec.ts`; la smoke del pacchetto usa `ONAIR_PACKAGING_SMOKE` per salvare il risultato senza registrare credenziali. Impostando `ONAIR_E2E_EXECUTABLE` sul percorso di `OnAir.exe`, lo scenario desktop verifica il pacchetto unpacked e la sua web app inclusa.
