# Dispatcher Pro — Video Wall + YOLO + Desktop

Această extensie adaugă peste `vmax-edge` modulul de monitorizare video pro:

- **Cameră (CRUD)** legate de obiective
- **Video Wall** — grilă live RTSP pe oricâte monitoare
- **YOLO human detection** (auto-CPU acum, auto-GPU când A5000 e detectată)
- **Alerte sonore + vizuale** pe tile-ul camerei
- **Aplicație desktop** Electron care încarcă consola și deschide ferestre wall fullscreen per monitor

## Arhitectura serviciilor

```
                     ┌────────────────────┐
                     │  Next.js web app   │  :3000
                     │  /cameras /api/... │
                     └─────────┬──────────┘
                               │  /api/cameras/public (token-protected)
                               │  /api/integrations/yolo (audit POST)
                     ┌─────────┴──────────┐
              ┌──────▼──────┐      ┌──────▼─────┐
              │ stream-proxy│      │ yolo-worker│
              │ :4011       │      │ :4002 (WS) │
              │ ffmpeg×N    │      │ ultralytics│
              │ RTSP→MPEG-TS│      │ CPU/CUDA   │
              └──────┬──────┘      └────────────┘
                     │ HTTP MPEG-TS
                     ▼
               ┌──────────────┐         ┌─────────────────┐
               │ Browser/UI   │◄────────│ Electron desktop│ (optional)
               │ jsmpeg+canvas│   WS    │ multi-window    │
               └──────────────┘         └─────────────────┘
```

## Pornire (toate serviciile)

```bash
# Terminal 1 — Next.js
cd /root/dispecerat
npm run dev

# Terminal 2 — Stream proxy
cd /root/dispecerat/stream-proxy
node server.js

# Terminal 3 — YOLO worker
cd /root/dispecerat/yolo-worker
.venv/bin/python main.py

# Terminal 4 — Electron (pe stația de dispecerat cu monitoare)
cd /root/dispecerat/desktop
npm install        # one-time
npm start
```

Acces în browser: **http://192.168.1.100:3000**

## Configurare camere

1. Login → `/cameras` → **„+ Cameră nouă"**.
2. Alege obiectivul (din Site-urile existente).
3. Introdu URL-ul RTSP (ex: `rtsp://user:parola@10.10.0.5:554/Streaming/Channels/101`).
4. Setează:
   - **Monitor**: pe ce ecran fizic apare camera (0 = primul, 1 = al doilea, etc.)
   - **Poziție**: ordinea în grila acelui monitor (0..(cols×rows-1))
   - **YOLO detection**: ON dacă vrei alertă pe persoane detectate
5. Salvează → Video Wall pickup automat (worker reîncarcă la 60s).

## Video Wall

- URL web: `/video-wall` — toate camerele într-o grilă 5×4 = 20.
- URL filtrat pe monitor: `/video-wall?monitor=0&cols=5&rows=4`
- Layout customizabil din `.env`: `WALL_COLS`, `WALL_ROWS`.

În Electron: meniu **„Video Wall" → „Deschide pe toate monitoarele"** (Ctrl+Shift+W).
Fiecare display primește o fereastră fullscreen care arată camerele cu `monitor=index`.

## Video pe fiecare PC (fără re-codare pe server)

Înainte, serverul re-coda fiecare cameră cu libx264 și trimitea tot video-ul
prin el, de aceea wall-ul mergea greu și făcea stop-cadru.

Acum:

- **Aplicația desktop pornește proxy-ul local** (`stream-proxy`, pe `127.0.0.1:4011`)
  pe fiecare PC de dispecerat. Video-ul merge direct cameră → PC. Serverul dă doar
  lista de camere (`/api/cameras/public`), alertele și rapoartele.
  Dezactivare (comportamentul vechi): `LOCAL_STREAM_PROXY=0`.
- **Fără re-codare**: fluxurile H.264 sunt copiate așa cum vin de la cameră
  (`STREAM_COPY=1`, implicit) și sunt decodate de placa video a PC-ului, în Chromium.
  Camerele H.265 sunt detectate automat și re-codate în H.264 (browserul nu le poate reda).
- **Substream în wall**: pentru tile-uri, proxy-ul cere automat fluxul mic al camerei
  (Hikvision `.../Channels/101` → `102`, Dahua `subtype=0` → `1`,
  Axis `resolution=640x360`). Dezactivare: `STREAM_WALL_SUBSTREAM=0`.
- **Moduri de flux**: `wall` (tile), `focus` (o cameră în HD), `default`. Fiecare mod
  are procesul lui, deci camera din față nu mai primește fluxul mic al wall-ului.
- ffmpeg vine împreună cu aplicația desktop (`ffmpeg-static`).

## Layout 16 / 32 / 48 / 64 pe 2 monitoare

- În editorul peretelui: butoane „16 / 32 / 48 / 64 camere”, care setează grila
  **per monitor**: 4×2, 4×4, 6×4, 8×4.
- În aplicația desktop: „Pereți video” → perete → **„Deschide pe toate monitoarele”**
  (Ctrl+Shift+W pentru primul perete). Monitorul principal arată camerele 1..N,
  următorul monitor camerele N+1..2N.
- Manual: `/walls/{id}?part=0&parts=2` și `/walls/{id}?part=1&parts=2`.

## Camera în față (HD)

- **Dublu-click** pe un tile → camera pe tot ecranul, pe fluxul HD (`mode=focus`).
- **La alertă YOLO** camera e adusă automat în față pe monitorul unde se află,
  cu chenar roșu, eticheta detecției și ora. Ultima alertă are prioritate.
- **Esc**, dublu-click sau „✕ Înapoi la perete” → înapoi la wall.

## YOLO worker — comportament

Detecția rulează **doar pe server**, pe placa lui video. PC-urile nu mai primesc
video de la server: își iau camerele direct, iar de la server primesc doar alertele
(WebSocket `:4002`).

- **Substream, doar cadre cheie**: worker-ul citește substream-ul fiecărei camere
  (Hikvision `…01` → `…02`, Dahua `subtype=1`, Axis `resolution=640x360`) cu PyAV și
  decodează **doar cadrele cheie** (de obicei 1 la 1–2 s). Astfel sute de camere
  costă foarte puțin CPU. Dacă substream-ul nu merge, revine la URL-ul configurat.
- **Motion gating**: YOLO rulează doar când cadrul diferă de cel precedent.
- **Loturi pe GPU**: cadrele cu mișcare de la toate camerele sunt analizate împreună,
  câte `YOLO_BATCH_SIZE` (16) odată, cu FP16 pe CUDA.
- **Verificare** (ca înainte): după `YOLO_REQUIRED_HITS` detecții la rând, camera e
  urmărită `YOLO_VERIFY_SECONDS` (8 s), pe `YOLO_VERIFY_FRAMES` (12) cadre, și alerta
  pleacă doar dacă majoritatea confirmă. Acum folosește aceeași conexiune
  (decodare completă temporar), fără a deschide încă o sesiune RTSP și fără coadă.
- **Cooldown alertă**: `YOLO_COOLDOWN_SECONDS` (8 s) per cameră.
- **Snapshot** salvat la `yolo-worker/snapshots/` la fiecare alertă.
- **Reload camere** la 60 s; dacă serverul web nu răspunde, camerele care rulează rămân pornite.
- La fiecare minut, în log: `stats: cameras=… connected=… inferences/s=… avg_batch=…`.

Setări noi: `YOLO_BATCH_SIZE` (16), `YOLO_IMGSZ` (640), `YOLO_FRAME_WIDTH` (640),
`YOLO_USE_SUBSTREAM` (1), `YOLO_HWACCEL` (gol = CPU; `cuda` = decodare pe NVDEC),
`YOLO_MAX_VERIFYING` (32).

Instalare pe server (GPU NVIDIA): instalează întâi `torch` cu CUDA de pe pytorch.org, apoi
`pip install -r yolo-worker/requirements.txt`. Teste: `cd yolo-worker && python -m pytest tests`.

### Capacitate estimată

| Mediu | YOLOv8n | Camere realiste |
|---|---|---|
| CPU Intel Sky Lake | ~80-150 ms/inferență | 4-8 |
| NVIDIA A5000 24GB, loturi de 16 | ~1 ms/cadru | sute; limita practică e rețeaua și numărul de conexiuni RTSP |

Estimările pentru GPU nu sunt încă măsurate pe serverul real: urmărește linia `stats` din log.

## Zone de detecție, program de armare și decizia dispecerului

**Zone + program** (pagina camerei → „Zone de detecție și program de armare”):

- Desenezi pe imaginea camerei una sau mai multe zone (click pentru puncte, dublu-click sau Enter ca să închizi zona).
  Detecția contează doar dacă persoana sau vehiculul **stă cu picioarele (roțile) în zonă**, adică marginea
  de jos a chenarului. Și mișcarea care pornește YOLO e măsurată doar în zone.
- Program de armare: zile și intervale (de ex. Lu–Vi 18:00–07:00; un interval care trece de miezul nopții
  aparține zilei în care începe). În afara programului camera nu e analizată deloc.
  Ora e cea a serverului: pornește worker-ul cu `TZ=Europe/Bucharest`.
- Fără zone = toată imaginea; fără program = armat mereu. Worker-ul preia modificările în maxim 60 s, fără reconectare.

**Decizia dispecerului**:

- Fiecare alertă salvată pe server vine cu `detectionId`. Toast-ul din consolă rămâne pe ecran până când
  dispecerul alege **Confirmat**, **Alarmă falsă** sau **Escaladat**, cu notă opțională.
- Decizia e salvată pe eveniment (cine, când, nota), în Audit și, dacă există o sesizare deschisă pe același
  obiectiv, în cronologia ei.
- Pagina **Evenimente AI** (`/detections`): evenimentele pe 24 h / 7 / 30 zile, numărate pe decizie, procentul de
  alarme false și camerele cu cele mai multe alarme false, cu link direct la zonele lor.

După actualizare, rulează `npx prisma db push` (câmpuri noi pe `Camera` și `CameraDetection`).

## Raport de eveniment, clip 30 s și raport zilnic

- **Clip 30 s cu secundele dinainte**: worker-ul ține în memorie ultimele `YOLO_CLIP_PRE_SECONDS` (5 s) din
  substream-ul fiecărei camere, ca pachete nedecodate (~0,3 MB/cameră). La prima detecție pornește clipul
  de `YOLO_CLIP_SECONDS` (30 s) care începe cu acel buffer, fără re-codare, în `yolo-worker/clips/`
  (`YOLO_CLIPS_DIR`). Dacă verificarea nu confirmă, clipul e șters. Cât timp se înregistrează, fișierul are
  extensia `.part`.
- **Poză marcată**: snapshot-ul are chenarul detecției, eticheta, zonele și ora desenate pe el.
- **Pagina de raport** (`/detections/{id}/report`, link „raport” în Evenimente AI): toate datele evenimentului,
  decizia dispecerului, poza și clipul. „Salvează PDF / Printează” scoate un A4 curat; „Trimite pe email”
  trimite raportul cu poza în mesaj și clipul atașat (dacă are sub 15 MB).
- **Raport zilnic pe email**: destinatarii se setează în Setări („Raport zilnic evenimente AI”). Worker-ul AI cere
  trimiterea în fiecare zi la `DAILY_REPORT_AT` (implicit `07:00`, gol = oprit), pentru ziua precedentă:
  totaluri pe decizie + lista celor confirmate, escaladate și nepreluate. Manual: butonul din Evenimente AI
  sau `curl -X POST -H "x-yolo-token: $YOLO_INGEST_TOKEN" http://server:3000/api/reports/daily?date=2026-12-18`.
- Pentru linkurile din email setează `PUBLIC_BASE_URL` (ex. `http://192.168.1.100:3000`). Emailul folosește
  `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM`.
- Curățenie: `find yolo-worker/clips -mtime +30 -delete` în cron (clipurile ocupă ~2 MB fiecare).

După actualizare: `npx prisma db push`.

## Harta obiectivului

- Obiectiv → **„Hartă live”** (`/sites/{id}/map`). La prima deschidere: încarci planul (PNG / JPG / WEBP / SVG,
  maxim 15 MB), alegi o cameră din listă și dai click pe plan unde se află; camerele puse se pot trage.
  „Salvează poziții”.
- În modul live, camera care dă alertă **clipește roșu** pe plan un minut, cu eticheta detecției. Click pe cameră:
  ultima alertă, butoane „Live” și „Raport”.
- Toast-ul de alertă din consolă are link „hartă” când obiectivul are plan.
- Planurile se salvează în `data/maps/` (`MAPS_DIR`).

## Starea sistemului

Pagina **Stare sistem** (`/system`, în meniu) arată, actualizat la 20 s:

- **Server AI**: activ dacă a raportat în ultimele 90 s.
- **Camere**: OK / fără video / acoperită sau mutată, cu istoric.
  Workerul YOLO verifică fiecare cameră pe substream:
  - *fără video*: niciun pachet de la cameră de 20 s (`HEALTH_OFFLINE_S`);
  - *acoperită / mutată?*: imagine uniformă sau neagră timp de 30 s (`HEALTH_TAMPER_S`);
  - la pornire există o perioadă de grație de 30 s.
- **PC-uri de dispecerat**: aplicația desktop trimite la 30 s un semnal
  (`POST /api/integrations/pc-heartbeat`, token `YOLO_INGEST_TOKEN`) cu numele PC-ului,
  versiunea, numărul de monitoare, ferestrele wall deschise și fluxurile din proxy-ul local.
  Un PC fără semnal de 90 s apare *oprit*.

La fiecare schimbare dispecerul primește o notificare (portocaliu = problemă, verde = revenire),
iar camera căzută apare gri pe hartă.

## PTZ automat și avertizare audio

Pe pagina camerei, secțiunea **Reacție la alertă**:

- **Comandă cameră (HTTP)**: producător (automat după URL-ul RTSP: Hikvision `/Streaming/Channels`,
  Dahua `/cam/realmonitor`, Axis `axis-media`), port web, canal. Adresa, utilizatorul și parola se iau
  din URL-ul RTSP. Se setează și pe camera PTZ, nu doar pe camera fixă.
- **PTZ automat la alertă**: camera PTZ legată merge pe preset, apoi (opțional) urmărește ținta:
  serverul AI citește substream-ul PTZ-ului, rulează YOLO de ~2,5 ori/s și dă comenzi de mișcare
  continuă ca persoana/mașina să rămână la mijloc (cu zoom automat). Dacă ținta dispare 12 s sau
  timpul expiră, PTZ-ul revine la presetul de revenire. Cât timp se mișcă (și încă 15 s după),
  PTZ-ul nu dă alerte. Un PTZ fără „Detecție AI” e citit doar pentru urmărire.
- **Avertizare audio**: automat la alertă sau doar la butonul dispecerului; pe difuzorul camerei,
  al altei camere sau pe o goarnă IP (`http://user:parola@ip`, ex. Axis C1310). Mesajul se încarcă în
  **Setări → Mesaj de avertizare audio** (MP3/WAV); fără mesaj se redă o sirenă. Automat: maxim o dată
  la 30 s pe același difuzor.
- În alerta din consolă apar butoanele **Avertizare**, **PTZ la țintă** și **Stop PTZ**
  (salvate în jurnalul de audit).

API-uri folosite: Hikvision ISAPI (`/ISAPI/PTZCtrl/...`, `/ISAPI/System/TwoWayAudio/...`),
Dahua CGI (`/cgi-bin/ptz.cgi`, `/cgi-bin/audio.cgi?action=postAudio`), Axis VAPIX
(`/axis-cgi/com/ptz.cgi`, `/axis-cgi/audio/transmit.cgi`). Audio G.711 8 kHz.

Reglaje (env pe serverul AI): `PTZ_TRACK_GAIN` (1.2), `PTZ_TRACK_DEADZONE` (0.1),
`PTZ_TRACK_SAMPLE_SECONDS` (0.4), `PTZ_SETTLE_SECONDS` (3), `TALKDOWN_COOLDOWN_SECONDS` (30),
`YOLO_ACTIONS_PORT` (4003, doar localhost; web-ul trimite comenzile la `YOLO_ACTIONS_URL`).

## Numere auto (ANPR)

Pagina **Numere auto** (`/plates`): liste albe / negre (lipești câte un număr pe rând, opțional cu
descriere și dată de expirare) și toate numerele citite, cu căutare.

Pe pagina camerei, secțiunea **ANPR**:
- **Serverul AI**: serverul citește fluxul principal (HD) al camerei când e mișcare și rulează
  fast-alpr (detector de plăcuțe + OCR, ONNX, ~1 citire/s pe cameră). `pip install "fast-alpr[onnx]"`
  (pe GPU și `onnxruntime-gpu`). Modelele (~11 MB) se descarcă automat de pe GitHub la prima pornire.
- **Camera ANPR (Hikvision)**: camera trimite singură numărul. Pe cameră: HTTP Listening către
  `IP-server:4004`, URL `/anpr/<YOLO_INGEST_TOKEN>`. Camera e recunoscută după IP.
- **Alertă când**: numărul e pe lista neagră (implicit) sau nu e pe lista albă (acces controlat).
  O citire cu un caracter diferit de un număr din lista neagră (ex. 8/B, 0/O) dă alertă „posibil”.

Alerta apare ca orice eveniment AI (poză cu numărul încadrat, clip 30 s pentru citirea AI, decizie,
raport), cu numărul în titlu. Același număr pe aceeași cameră nu se raportează din nou 2 minute.

Env: `ANPR_MIN_CONFIDENCE` (0.8), `ANPR_SAMPLE_SECONDS` (1), `ANPR_REPEAT_SECONDS` (120),
`ANPR_LISTEN_PORT` (4004), `ANPR_DETECTOR_MODEL`, `ANPR_OCR_MODEL` (`cct-xs-v2-global-model`;
pentru plăcuțe europene se poate încerca `european-plates-mobile-vit-v2-model`).

## Reguli fine: staționare, linie cu direcție, obiect abandonat

Pe pagina camerei, în „Zone de detecție”, secțiunea **Ce dă alertă**:
- **Intruziune**: alerta obișnuită (orice persoană / vehicul în zone). Se poate opri, de ex. pe un
  gard unde vrei doar linia.
- **Staționare suspectă**: aceeași persoană (sau vehicul, după tipul alarmei) stă în zonă mai mult
  de N secunde.
- **Linii de trecere**: „+ Desenează linie” (două click-uri). Alertă la traversare în ambele sensuri,
  doar în sensul săgeții sau doar invers.
- **Obiect abandonat**: rucsac / geantă / valiză nemișcat N secunde fără nicio persoană lângă el.

Cât e mișcare sau sunt obiecte urmărite, serverul analizează camera de 2 ori pe secundă
(`YOLO_RULES_SAMPLE_SECONDS`, 0.5) și urmărește fiecare obiect; fiecare obiect dă o singură alertă
per regulă. Alertele au poză (cu linia marcată), clip 30 s, decizie și raport ca orice eveniment.

## Notificări pe telefon (Telegram)

**Setări → Notificări pe telefon**: tokenul botului (de la @BotFather) și ID-urile chat-urilor
(persoane sau grupuri; botul răspunde la `/start` cu ID-ul). Butonul „Trimite test” verifică setarea.

La fiecare alertă, worker-ul trimite pe fiecare chat poza marcată cu titlul, obiectivul, camera,
ora, detaliul (număr auto, linie…) și linkul spre raport (dacă `PUBLIC_BASE_URL` e setat), cu
butoanele **Confirmă / Alarmă falsă / Escaladează**; clipul de 30 s vine după, ca video.
Apăsarea unui buton salvează decizia (jurnal de audit, incident) cu numele de pe Telegram;
prima decizie rămâne, iar mesajele de pe toate telefoanele se actualizează cu cine a decis.

Serverul AI folosește long polling (`getUpdates`): are nevoie doar de acces la internet spre
`api.telegram.org`, nu de IP public. Env: `TELEGRAM_API` (proxy / server propriu Bot API),
`NOTIFY_CLIP_WAIT_SECONDS` (60).

## Căutare evenimente și predare de tură

**Evenimente AI** are acum căutare: text (număr auto, zonă, linie, notă, cameră), tip (persoană,
vehicul, număr auto, staționare, linie, obiect abandonat), obiectiv, cameră și interval de/până la.

**Predare tură** (`/shift`): rezumatul turei curente (schimburile de tură se setează pe pagină,
implicit 07:00 și 19:00, ora serverului: setează `TZ=Europe/Bucharest` și pentru aplicația web):
alerte pe tip și decizie, **alerte nepreluate** (din ultimele 7 zile), escaladate, numere auto,
incidente, camere cu probleme și PC-uri fără semnal. Dispecerul scrie observațiile, numele celui
care preia și apasă „Predă tura”: rezumatul se îngheață într-un raport tipăribil (PDF, cu loc de
semnături) care se poate trimite pe email. Predările anterioare rămân în listă.

## Rezervă la cădere

**Al doilea server AI.** Pe un al doilea server cu GPU rulează același worker, cu
`WORKER_ROLE=standby` (pe principal `WORKER_ROLE=primary`, implicit), `WORKER_NAME` diferit și
`WORKER_PUBLIC_HOST=<IP-ul serverului>` pe amândouă. Worker-ele cer la 10 s un „lease” de la aplicația
web; doar cel care îl ține citește camerele, dă alerte, ANPR și răspunde pe Telegram. Dacă principalul
cade, rezerva preia în ~30 s (`WORKER_LEASE_SECONDS` în web); când principalul revine, preia înapoi.
Consolele se conectează singure la worker-ul activ (alerte live) și butoanele PTZ / avertizare merg la el.
Pagina **Stare sistem** arată serverul activ și rezerva.
Notă: aplicația web și baza de date rămân pe serverul principal; camerele ANPR care trimit singure
numerele trebuie configurate către IP-ul worker-ului activ (sau un IP virtual).

**Înregistrare locală pe PC.** Aplicația desktop primește de la server lista camerelor de pe pereții
deschiși pe acel PC și o păstrează pe disc. Dacă serverul nu răspunde 3 semnale la rând (~90 s) sau
niciun server AI nu rulează detecția, PC-ul înregistrează singur acele camere (ffmpeg, fără re-codare,
substream implicit) în fișiere MP4 de 5 minute, în `%APPDATA%/Dispecerat/inregistrari/<cameră>/`, și
anunță printr-o notificare (click = deschide folderul). Se oprește când serverul revine.
Env: `RECORD_DIR`, `RECORD_KEEP_HOURS` (24), `RECORD_MAX_GB` (50), `RECORD_STREAM=main` (HD),
`RECORD_WHEN_NO_AI=0` (doar la căderea serverului web), `FFMPEG_PATH`.

## Proceduri și timp de reacție

Pagina **Proceduri** (`/procedures`) ține ce face dispecerul la fiecare tip de alertă și telefoanele de urgență.

- O procedură are: tipurile de alertă la care se aplică (persoană, vehicul, număr auto, staționare, linie, obiect abandonat, mișcare, cameră căzută / acoperită sau „orice alertă”), obiectivul (sau toate), pașii și ținte de timp (preluare în X s, rezolvare în Y min).
- Un pas poate cere un telefon (Poliție, ISU, Ambulanță, Dispecerat ENGIE, Echipaj, Responsabil obiectiv); în alertă apar numerele potrivite, ale obiectivului întâi, apoi cele generale.
- Procedura obiectivului bate procedura generală; una care numește tipul bate „orice alertă”.
- Butonul „Adaugă procedurile standard” pune 4 proceduri pentru stații gaz (intruziune, vehicul / listă neagră, obiect abandonat, cameră căzută), de modificat după nevoie.
- Doar ADMIN / DIRECTOR modifică procedurile; dispecerii le văd.

În alertă (toast-ul din dreapta sus):

- cronometru de la alertă; „Preiau” pornește timpul de reacție (se înroșește după ținta procedurii);
- pașii de bifat, fiecare cu ora și dispecerul; apăsarea pe un telefon îl sună (`tel:`) și îl trece în jurnal;
- la camerele căzute / acoperite apare procedura, doar de citit.

Pe evenimentul salvat: `ackAt` (preluat), `handledAt` (decis) și `procedureLog` (copia pașilor și jurnalul). Raportul evenimentului arată „preluat în / decis în” și desfășurarea pas cu pas, cu pașii nebifați. Decizia fără „Preiau” (și cea de pe telefon) contează și ca preluare.

După merge: `npx prisma db push`.

## Indicatori și raport lunar

Pagina **Indicatori** (`/kpi`) arată pe o lună (și pe un obiectiv, opțional):

- alerte, confirmate, escaladate, alarme false (și procentul), nepreluate;
- timpul de preluare (mediană și 90%), procentul preluat în ținta procedurii, timpul până la decizie;
- disponibilitatea camerelor (timpul fără video sau acoperite, din istoricul stării camerelor);
- alarmele de la centrale (SEKA) și sesizările;
- alerte pe zi, pe tip de alertă și pe dispecer.

Butoane: „Salvează PDF” (print A4 landscape), CSV (se deschide în Excel), „Trimite pe e-mail” (admin).

Raportul lunar pe e-mail: destinatarii din Setări („Raport lunar de indicatori”). Worker-ul AI îl cere pe 1 ale lunii, la ora raportului zilnic (`DAILY_REPORT_AT`), pentru luna trecută; merge și cu cron: `curl -X POST -H "x-yolo-token: $YOLO_INGEST_TOKEN" http://localhost:3000/api/reports/monthly`. Tabelul e atașat ca CSV.

După merge: `npx prisma db push` (câmp nou Organization.monthlyReportTo).

## Echipaje de intervenție

Pagina **Echipaje** (`/crews`): harta cu obiectivele (cu coordonate GPS) și echipajele, cine e disponibil / trimis / la obiectiv, intervențiile în curs cu timpul scurs și ora de sosire.

- Coordonatele obiectivului: Obiective → editare → „Coordonate GPS” (ex. `44.4268, 26.1025`, copiate din Google Maps).
- Echipajele le adaugă un admin. Fiecare are un link secret `/crew/<cod>`:
  - pe telefon, pagina deschisă trimite poziția la 15 s, arată intervenția (obiectiv, adresă, buton Navigare) și butoanele „Am preluat”, „Am ajuns”, „Terminat” (cu ce au găsit);
  - sau aplicația **Traccar Client** (protocol OsmAnd): adresa `https://<server>/api/crew/position`, identificator = codul echipajului;
  - browserul dă locația doar pe HTTPS; pune serverul web în spatele unui reverse proxy cu certificat;
  - cu chat Telegram (botul din Setări), echipajul primește și mesaj cu obiectivul și linkul de navigare.
- Din alertă: „Trimite echipaj” arată echipajele, cele disponibile și mai apropiate întâi (distanță în linie dreaptă × 1,3, viteză medie `CREW_AVG_KMH`, implicit 45). Trimiterea preia și alerta.
- Sosirea se marchează singură când echipajul trimis intră la `CREW_ARRIVE_METERS` (implicit 150 m) de obiectiv.
- Fiecare pas (trimis, preluat, ajuns, terminat) intră în desfășurarea alertei și în raportul ei; Indicatori arată „Sosire echipaj (mediană)”.
- Harta folosește tile-uri OpenStreetMap; pentru un server de hărți propriu: `NEXT_PUBLIC_MAP_TILES=https://…/{z}/{x}/{y}.png`.

După merge: `npm install` (Leaflet) și `npx prisma db push` (modele Crew, Dispatch; Site.lat/lng).

## Centrală de alarmă și control acces

Alarmele de la centrale (SEKA / Contact ID) și de la controlul accesului aduc camera în față, ca o alertă AI.

- Pe pagina obiectivului, secțiunea „Centrală de alarmă și control acces”: zonele centralei și ușile legate de camere. Zona se scrie fără zerouri (`003` = `3`). O alarmă fără legătură deschide prima cameră a obiectivului.
- La o alarmă (eveniment nou, nu armare / test / bypass), serverul web cere worker-ului AI `POST /alert`. Worker-ul face poză și clip de 30 s (cu secundele dinainte), salvează alerta, o trimite pe pereți, pe telefon (Telegram) și pornește PTZ / avertizarea camerei. Dacă worker-ul nu răspunde, alerta se salvează direct, fără poză și clip. Sesizarea SEKA se creează ca înainte.
- Raportările de armare / dezarmare (Contact ID 400–409, 441) țin starea obiectivului: ARMAT / DEZARMAT, cu ora și utilizatorul.
- Pe cameră (Reguli de detecție): „Urmează centrala de alarmă”. Alertele AI vin doar când obiectivul e armat, adică nu când personalul e pe stație. Worker-ul preia starea la reîncărcarea camerelor (cel mult 60 s).
- Control acces: `POST /api/integrations/access`, antet `x-access-token` (`ACCESS_INGEST_TOKEN`, altfel tokenul worker-ului).
  - Corp: `{ "site": "<cod obiectiv>", "door": "1", "event": "forced", "person": "Card 4411" }`.
  - Evenimente cu alarmă: `forced`, `held_open`, `tamper`, `duress`, plus `denied` de 3 ori în 2 minute la aceeași ușă.
  - Fără alarmă (doar istoric): `granted`, `other`.
- Tipurile noi de alertă „Alarmă centrală” și „Control acces” au procedură standard și apar în Indicatori.

După merge: `npx prisma db push` (AlarmLink, AccessEvent; Site.armState…; Camera.followPanel). Repornește worker-ul AI (endpoint nou `/alert`).

## Camere termice

Pe pagina camerei, secțiunea „Cameră termică”:

- **Imagine termică** (alb = cald / negru = cald). Înainte de YOLO, worker-ul face imaginea gri și contrastată, iar negru-cald e inversat. Pragurile de încredere scad cu `THERMAL_CONF_SCALE` (implicit 0,75), pentru că pe termic oamenii și mașinile seamănă mai puțin cu pozele din care a învățat modelul. Zonele, programul, regulile fine și verificarea pe 8 s rămân la fel.
- **Alarmă peste X °C**. Worker-ul citește la `TEMP_POLL_SECONDS` (10 s) cel mai cald punct din regulile de măsurare ale camerei. Endpoint: Hikvision termografic, ISAPI `/ISAPI/Thermal/channels/<canal>/thermometry/1/rulesTemperatureInfo`; canalul termic e de obicei 2. Peste limită vine alerta „Alarmă de temperatură”, cu poză și clip, cel mult o dată la `TEMP_REPEAT_SECONDS` (300 s).
- **Evenimente trimise de cameră**. Hikvision „HTTP Listening” către `http://<server AI>:4004/event/<YOLO_INGEST_TOKEN>`:
  - alarma de temperatură (TMA) și prealarma (TMPA) → „Alarmă de temperatură”;
  - detecția de foc / fum → „Foc / fum detectat”.
  - Camera e găsită după IP.
- Procedură standard nouă: „Foc sau temperatură peste limită” (ISU, ENGIE, echipaj la distanță).

Netestat pe camere termice reale. Pentru alte mărci decât Hikvision: alarma camerei pe o intrare a centralei (legată de cameră) sau prin push.

După merge: `npx prisma db push` și repornirea worker-ului.

## Obiective live

Pagina **Obiective live** (`/overview`): câte o casetă pe obiectiv, actualizată la 10 s, cu problemele primele.

- **Roșu (ALARMĂ)**: alertă nepreluată în ultimele 24 h, sesizare deschisă sau echipaj trimis.
- **Galben (DEFECT)**: camere fără video sau acoperite.
- **Verde (OK)**: restul.
- Pe casetă:
  - starea centralei (armat / dezarmat / necunoscut);
  - camere online din total;
  - alarme de centrală în ultimele 24 h;
  - ultima alertă nepreluată;
  - sesizări deschise;
  - echipajul pe drum sau la obiectiv (și de cât timp);
  - linkuri spre alerte, planul obiectivului și indicatori.
- Căutare după cod / nume / client și „doar probleme”, pentru zeci de stații.

## Securitate, audit și date personale (GDPR / NIS2)

Pagina **Securitate** (`/security`):

- **2FA (TOTP)** pe fiecare cont: cod QR pentru Google / Microsoft Authenticator, 2FAS etc. La autentificare se cere și codul de 6 cifre. Administratorul poate reseta 2FA (telefon pierdut) din **Utilizatori**.
- **Blocare cont**: după 5 încercări greșite (parolă sau cod), contul se blochează 15 minute. Administratorul îl poate debloca din **Utilizatori**.
- **2FA obligatoriu** pentru toată organizația (se poate activa doar după ce administratorul și-a activat 2FA). Până își configurează 2FA, un cont poate doar să vadă: orice modificare prin API e refuzată, iar în aplicație apare un banner.
- **Deconectare automată** după N ore (implicit 12).
- **Rol „Observator (doar citire)”**: vede tot, nu poate modifica nimic (pentru ENGIE sau auditori). Regula e aplicată central în `src/proxy.ts`: orice cerere care nu e GET spre `/api` este refuzată cu 403.
- **Jurnal de audit cu amprentă**:
  - Fiecare intrare are `hash = sha256(hash anterior + câmpuri)`, calculat automat în `src/lib/prisma.ts` la orice `auditLog.create`.
  - „Verifică acum” (`GET /api/audit/verify`) arată dacă vreo intrare a fost modificată sau ștearsă din mijloc.
  - Export CSV complet: `GET /api/audit/export`, pentru administratori și observatori.
  - Jurnalul conține: autentificări (reușite, greșite, blocări, cu IP), 2FA, decizii pe alerte, modificări de setări și de politică, ștergerile automate.
- **Păstrarea datelor** (configurabilă):

  | Date | Implicit | Interval permis |
  |---|---|---|
  | Alerte AI, imagini, clipuri, intervenții închise | 90 zile | 7–3650 |
  | Numere auto citite | 30 zile | 1–3650 |
  | Control acces | 90 zile | 7–3650 |
  | Jurnal audit, istoric camere | 730 zile | 180–3650 |

  Worker-ul YOLO apelează `POST /api/maintenance/retention` zilnic la `RETENTION_AT` (implicit `03:30`; gol = oprit). Fișierele rămase fără înregistrare sunt șterse după cea mai lungă perioadă de păstrare. Fiecare rulare intră în audit.
  - Indicatorii lunari pentru luni mai vechi decât păstrarea alertelor nu mai pot fi recalculați. Rapoartele lunare trimise pe email rămân.
- **Setări**: parola SMTP nu mai pleacă din server (GET întoarce `********`), iar modificarea setărilor e permisă doar administratorilor.

După merge: `npm install` (`qrcode`) și `npx prisma db push`. Sesiunile vechi rămân valide până la expirare. Pentru producție setează `NEXTAUTH_SECRET`.

Ce rămâne la operator: semnalizarea camerelor, DPIA, registrul de prelucrări, contractul de împuternicire cu ENGIE.

## Sectoare: gaze și parcuri fotovoltaice

Fiecare obiectiv are un **sector**: Gaze (SRM / SRGN), Parc fotovoltaic sau Alte obiective. Se alege în formularul obiectivului; implicit e Gaze.

- **Obiective live**: file pe sector, cu numărul de obiective și de alarme. Pe „Toate sectoarele”, obiectivele sunt grupate pe sector. Linkul păstrează sectorul (`/overview?sector=FOTOVOLTAIC`), ca un monitor să rămână pe un singur sector.
- **Indicatori**: filtru pe sector și tabel „Pe sector”, ca să compari gazele cu parcurile. CSV-ul are coloana Sector (`/api/kpi?sector=…`).
- **Evenimente AI**: filtru pe sector.
- **Alertă**: sectorul apare lângă procedură.
- **Proceduri pe sector**:
  - Ordinea de prioritate: procedura obiectivului, apoi cea a sectorului, apoi cea generală.
  - Butoanele „+ Standard gaze” și „+ Standard fotovoltaic” adaugă setul sectorului.
  - Setul fotovoltaic acoperă: intruziune și furt de cabluri sau panouri, vehicul în afara programului, poartă forțată, foc la panouri, invertoare sau vegetație (atenție la tensiunea continuă).
  - Procedurile adăugate înainte de această versiune rămân generale. Le poți pune pe sectorul Gaze din „modifică”.

După merge: `npx prisma db push` (câmpurile noi `Site.sector` și `Procedure.sector`).

## Tokens & securitate

`.env` are:
```
YOLO_INGEST_TOKEN="dev-token-change-me"   # SCHIMBĂ înainte de prod
```

Folosit de:
- worker → `POST /api/integrations/yolo` (audit detecții)
- worker → `GET /api/cameras/public` (listă RTSP)
- proxy → `GET /api/cameras/public` (mapare cameraId → RTSP)

## Endpoint-uri noi

- `POST /api/integrations/worker-lease` (worker, token), `GET /api/system/worker` (consolă); `pc-heartbeat` răspunde acum cu `{detection, record}`.

- `GET /api/integrations/notify-config`, `POST /api/integrations/detection-decision` (worker, token); `GET/PUT/POST /api/settings/telegram` (admin).

- `POST /api/integrations/plate` (worker → server, token), `POST /api/plates`, `DELETE /api/plates/[id]`; worker `:4004/anpr/<token>` (push de la camere).

- `POST /api/cameras/[id]/action` `{action: talkdown|ptz|ptz_stop}` (sesiune) → worker `:4003/action`; `POST/DELETE /api/settings/talkdown-audio`; `GET /api/audio/[name]`.

- `POST /api/integrations/health` (worker → server, token) și `POST /api/integrations/pc-heartbeat` (PC → server, token).

| Metodă | Path | Auth | Scop |
|---|---|---|---|
| GET/POST | `/api/cameras` | sesiune | listă + creare cameră |
| GET/PATCH/DELETE | `/api/cameras/[id]` | sesiune | CRUD pe cameră |
| GET | `/api/cameras/public` | token | RTSP-uri pentru proxy/worker |
| POST | `/api/integrations/yolo` | token | scrie CameraDetection |

## Stream proxy — detalii

- Per cameraId, un singur proces ffmpeg rulează indiferent câți clienți se conectează.
- Toți clienții împart același stream → nu se consumă bandă RTSP suplimentară pe Wall.
- Dacă nu există client 10s, procesul ffmpeg este oprit (economie CPU).
- Format: `mpeg1video` + container `mpegts` — decodat în browser cu `jsmpeg` (vendor în `/public/vendor/`).

## Hardware GPU — pași de făcut

Acum sistemul nu vede A5000 (`lspci` arată doar Matrox). Fă:

1. **Power cycle complet** (oprire + scoatere alimentare + repornire).
2. **Verifică cablul 8-pin PCIe** la placă (A5000 = 230W).
3. **BIOS**: Above 4G Decoding = enabled, Primary Display = PCIe.
4. După ce `lspci | grep -i nvidia` arată placa, instalează driver-ul:
   ```bash
   sudo apt-get install -y nvidia-driver-550 nvidia-utils-550
   sudo reboot
   nvidia-smi   # trebuie să arate A5000 cu ~24GB
   ```
5. Worker-ul auto-detectează — restartează worker-ul.

## Limitări curente

- Worker-ul **nu** are mecanism de retry exponențial la SMTP/HTTP fail — eveniment pierdut dacă serverul moare.
- Stream proxy fără TLS (HTTP) — bun doar pe LAN izolat.
- Niciun control de bandwidth — 20 camere 720p @ 800kbps = ~16 Mbps proxy upstream.
- Snapshot-urile YOLO se acumulează — pune cron pentru cleanup (`find yolo-worker/snapshots -mtime +7 -delete`).
