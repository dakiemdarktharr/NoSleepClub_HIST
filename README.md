# Nếp Phố

A mobile web prototype with a published self-guided walk and a private recognition workbench:

* **Published walk:** Central Post Office → Notre Dame Cathedral (exterior) → Independence Palace (exterior). New visitors can read sourced English/Vietnamese guidance, listen with a compatible device voice, pause/resume, open a walking leg, identify a published facade and finish with an honest summary. Camera and location are optional.

* **Place recognition:** on **Teach a place** you record and name a five-second clip. On **Camera** you point at that place; the app displays its name when visual evidence is sufficient, or `...` when it is not.
* **Ho Chi Minh City maps:** users choose two points and request walking, motorbike or bus/metro directions inside the app.

The UI brand is **Nếp Phố**. The existing GitHub repository, Vercel URL, room capabilities and browser storage keys keep their technical identifiers so saved recordings, QR links and models continue to work.

[Open the HTTPS app](https://nosleepclub-hist-connected.vercel.app/) · [App QR](docs/qr-app.png) · [UI audit](docs/audit-localization.md) · [Translation review](docs/translation-review.md)

[Open the published walk directly](https://nosleepclub-hist-connected.vercel.app/?tour=central-architecture-v1) · [Public walk QR](docs/qr-walk.png) · [Walk architecture and acceptance audit](docs/audit-published-walk.md)

![QR code that opens the app, without granting room access](docs/qr-app.png)

![The cover of the walk on a phone: paper cut-outs of the three landmarks standing on a tiled pavement](docs/preview-mobile.png)

## Interface

The walk is a pop-up book. *Nếp* is also the Vietnamese word for a fold, so every page is a sheet that folds. Scrolling moves from page to page: as a page arrives its landmark stands up from the crease, the scooters ride in, and a pleated leaflet with the photo, the story and the notes opens over it. What has opened stays open in both directions; it only leaves by scrolling off the screen. The [design notes](docs/design-indochine.md) record the rules.

| Address | View |
| --- | --- |
| `/`, `/walk/post-office`, `/walk/cathedral`, `/walk/palace`, `/walk/end` | The book, at its cover, a stop or its last page |
| `/camera` | Recognize a landmark or a place from a room |
| `/map` | Directions |
| `/teach` | Record and name places (opened from **Menu**) |

There is no entry screen: English is the default and the other five languages are in the header and in **Menu**. Links shared before this version still work: `/?tour=…` opens the walk and `/?room=…` opens the camera with that room.

[stage.ts](src/book/stage.ts) draws the book with [three.js](https://threejs.org/) (MIT licence). The buildings are vector drawings in [art.ts](src/book/art.ts), extruded into thin card when the page opens, so there are no model files to download. A pop-up is folded with one matrix per group of cut-outs that keeps every point's distance along both sheets, which is how a real parallel fold shuts flat. The scene renders only while something moves. The post office clock shows the time in Ho Chi Minh City. Without WebGL the pages use the still pictures in `public/book/`; with reduced motion every page is already standing and nothing moves by itself.

## Published walk architecture

A `?tour=central-architecture-v1` link opens the walk without creating a room, requesting device permissions or loading private-room references. The six-language interface remains available; guide content is explicitly published in English and Vietnamese. The two language choices are independent.

The immutable stop catalogue in `src/tour/content.ts` is the shared identity boundary for guide content, camera labels and exterior map waypoints. Each entry has a stable `siteId`, editorial text, observation/access notes, primary-source links, review date and credited reference photo. Waypoints intentionally differ from 3D building centres. The walk is an exterior itinerary, not a ticket, booking, promise of entry or surveyed accessible route. Allow 45–60 minutes as an editorial planning estimate; road distance/time comes from the routing provider when requested.

`tourReducer` controls overview, active, paused and complete states. `open` changes the selected content without marking it complete; only an explicit **Finish this stop** action adds a completion. The last page can be reached at any time and lists what is still to see. `localStorage` stores only this device's progress and content-language choice. Invalid/version-mismatched state resets safely; blocked storage falls back to the current session. No location, image, room capability or assertion of a physical visit enters the tour progress object.

`ReadAloud` uses `speechSynthesis` after an explicit tap, chooses a voice matching the guide language, queues short utterances and cancels on a stop/language/view change or page backgrounding. Devices without a suitable voice retain the full text and show an explanation. Voice availability, pronunciation, background playback and offline synthesis depend on the browser/OS; no pre-recorded narrator is claimed.

Camera uses a separately published, pre-fitted DINOv2/ORB artifact at `/guide/reference-model-v1.json`. Its nine supports come from three historical licensed photographs with nested crops. A strong geometric match maps `tour:<siteId>` to that stop's **Read this place** action. This does not change progress until the visitor explicitly completes a stop. Unknown frames keep `...`; selecting a stop by hand remains available. This is a small experimental visual reference set, not proof of independent field accuracy or coverage of every viewing angle. See [photo licences and model provenance](public/guide/README.md) and [the generation receipt](docs/public-recognition-build.json).

Private clips can optionally carry `siteId` (`post-office`, `cathedral`, `palace`). The server validates and returns this metadata; existing clips remain compatible. Room predictions open guide content only when all ready reference clips with that exact normalized label share one explicit binding. Missing/conflicting bindings, backgrounds and validation clips never infer a site. Private room models and public references are selected separately, never merged or published automatically. A walk QR contains only the public tour URL; a room QR retains its existing read capability.

`MapsPanel.tourRequest` carries the selected exterior destination and, for later stops, the previous stop as a planned origin. The first stop leaves origin empty for manual entry or **My location**; no GPS permission is requested automatically. The route card names the previous stop as the start of later legs. Requests invalidate stale routes and pass explicit endpoint objects to the road API, avoiding React state-update races. The existing bus/metro, pins and 3D layers remain available.

Production builds generate `/offline-guide.js`. It pre-caches the public shell, English/Vietnamese font files, ornaments and three guide photos, the pop-up book, and the ten still pictures shown when WebGL is missing (five pages, narrow and wide, about 1 MB; the build stops above 1.2 MB); fetched public JS/CSS/font assets have a separate bounded runtime cache. Navigations to the app's own addresses prefer the network and fall back to the saved shell. API responses, room media/credentials, external map tiles/routes and vision weights are not stored by this worker. A first online load and successful service-worker installation are required. New map loading is guarded when offline; the saved text/photo guide and local progress remain usable. Clearing browser data removes this cache and progress. There is no claim of offline routing or guaranteed offline speech/camera initialization.

Browser acceptance scripts use an optional Playwright installation: `node scripts/audit-tour.mjs` (Vite), `node scripts/audit-tour-camera.mjs` (real vision with synthetic photo streams), `node scripts/audit-tour-offline.mjs` and `node scripts/audit-tour-still.mjs` (build + preview at port 4173; the second one checks the still pictures offline without WebGL), and `node --import tsx scripts/audit-room-outage.mts` (same preview; a room whose database goes away and comes back, with the real server code over an in-memory database). `node scripts/audit-map-panel.mjs` moves pins, asks for the position and loses connections while directions are being looked up, with made-up roads and addresses. `node scripts/audit-camera-failures.mjs` takes the camera away, removes it and breaks images, with a stand-in for the recognition model. `node scripts/audit-small-screens.mjs` (preview) checks the menu and the main button of every view on 320 and 360 px phones in all six languages. `node scripts/audit-sizes.mjs` (preview) checks upright tablets, phones on their side, late fonts and windows that change their height. `node --import tsx scripts/audit-rooms.mts` (preview) checks own rooms, other people's rooms and their links with an in-memory database. Set `AUDIT_URL` to change the target; `PLAYWRIGHT_MODULE` and `CHROMIUM_EXECUTABLE` can point to existing installations. The first script uses deterministic road/speech/permission fixtures and checks six locales at four viewports. It does not measure field accuracy. Regenerate the public classifier against Vite with `node scripts/build-tour-references.mjs`; no private room is needed.

## Try the private recognition flow

1. Open **Menu → Teach a place**. The browser creates a room when you first save or share, if it does not already have a writable one.
2. Start the camera and record five seconds of one area. Give the clip a place name and choose **Save & train**.
3. Wait for training to finish. Open **Library → Room QR** on the same device.
4. Scan that room QR on another phone. It opens **Camera** with the room's places; start it. You can switch between the three landmarks and the room's places in **Menu**.

The QR above opens the app only. A **room QR** additionally grants access to that room's recordings and recognition references. **Teach a place** is a workflow, not an account login. Public walk QR links grant no private-room access.

Opening **Teach a place** and recording do not wait for MongoDB. A writable room is created only when saving/training or sharing a room QR; a room/storage error leaves the recorded draft available to retry or download. Existing-room refresh runs in the background. RPC calls abort after 25 seconds rather than holding controls indefinitely. In browsers that block persistent storage, the current session can continue but room credentials will not survive a reload.

Five seconds is the recording duration, not a promise of five-second training or instant startup. A new device must download and initialize the vision backbone. Once ready, a strong match can return a name from the first processed frame. Later views still need visual overlap with the recorded place.

## Architecture and data flow

React coordinates the camera, workers, cache and API calls. The vision worker extracts features and predicts places; it does not upload recordings or call the room API itself.

```mermaid
flowchart TB
  subgraph device["Browser on each device"]
    camera["Camera and MediaRecorder"]
    client["React UI and RPC client"]
    vision["Vision worker: DINOv2 and ORB/RANSAC"]
    cache["IndexedDB classifier cache"]
    camera --> client
    client <--> vision
    client <--> cache
  end
  api["Vercel: /api/rpc"]
  database[("MongoDB Atlas")]
  weights["Pinned model files on Hugging Face"]
  client <-->|"JSON over HTTPS"| api
  api <--> database
  vision -->|"Download model files"| weights
```

[Open the rendered architecture SVG](docs/architecture-1.svg) if your Markdown viewer does not render Mermaid.

**Data boundaries:** Camera frames stay in the browser while recognizing. When you save a clip in **Teach a place**, the client uploads the original video, a thumbnail and extracted reference features. It also saves the fitted classifier. Vercel validates and stores these objects in MongoDB; it does not run DINOv2 inference. Changing the interface language does not rename footage, modify references or retrain the model.

| Source | Responsibility |
| --- | --- |
| [App.tsx](src/App.tsx), [route.ts](src/route.ts) | Views and addresses, camera lifecycle, recording, training and evaluation |
| [Book.tsx](src/tour/Book.tsx), [book/](src/book/) | The walk: scroll-driven pop-up book, its drawings and pages |
| [client.ts](src/client.ts) | JSON RPC, room capabilities, chunked video transfer and worker requests |
| [vision.worker.ts](src/vision.worker.ts) | Backbone loading, embeddings, ORB extraction and geometric matching |
| [fewshot.ts](src/fewshot.ts), [evidence.ts](src/evidence.ts), [recognition.ts](src/recognition.ts) | Classifier fitting/ranking, acceptance rules, quality checks and temporal confirmation |
| [model-cache.ts](src/model-cache.ts), [shared.ts](src/shared.ts) | IndexedDB cache and shared feature/model types |
| [MapsPanel.tsx](src/maps/MapsPanel.tsx), [MapCanvas.tsx](src/maps/MapCanvas.tsx), [transit.ts](src/maps/transit.ts) | Pitched vector map, pin addresses, route verification and transit search |
| [i18n/](src/i18n/) | Six-language UI, progress/error localization and font selection |
| [rpc.ts](server/rpc.ts), [validation.ts](server/validation.ts) | Authorization, upload lifecycle, quotas and input validation |
| [db.ts](server/db.ts), [maps.ts](server/maps.ts) | MongoDB connection/indexes and cached map-provider requests |
| [api/](api/) | Vercel HTTP entry points |

## Run locally

Requirements: a patched **Node 24.x release, at least 24.22.1**, npm, and a MongoDB database reachable by the API server. The declared Node range is `>=24.22.1 <25`.

```powershell
npm ci --ignore-scripts
Copy-Item .env.example .env.local
# Edit .env.local and set MONGODB_URI before starting the API.
npm run dev
```

Open `http://127.0.0.1:5173`. Vite proxies `/api` to the local API at `127.0.0.1:8787`. Frontend edits reload automatically; restart the dev command after backend edits. A phone needs the HTTPS deployment for camera access. Localhost HTTP works for testing on the development computer.

| Environment variable | Meaning |
| --- | --- |
| `MONGODB_URI` | Required by the API; use a TLS connection URI with database-scoped credentials |
| `MONGODB_DB` | Optional database name; defaults to `nosleepclub_hist` |

Keep credentials server-side. Variables prefixed with `VITE_` are exposed to client code. Environment files, recordings, dependency caches, temporary tools and generated build output are ignored by Git.

```powershell
npm run typecheck
npm run typecheck:server
npm test
npm run build
npm audit --audit-level=high
```

Build checks TypeScript, copies ONNX Runtime WASM assets with `scripts/assets.mjs`, and produces `dist` with Vite. WASM and fonts are served by the app; model weights are downloaded from Hugging Face. Keep `assetsInlineLimit: 0`, because the production `font-src 'self'` policy does not allow inlined font data URLs.

`GET /api/health` pings MongoDB. When it cannot, it answers 503 with `reason`: `not_configured` (this deployment has no connection string) or `unreachable` (it has one, and the database does not answer). The public walk works in both cases; rooms say that they could not be loaded. A successful health response confirms database connectivity, not camera permission, model readiness or map-provider availability. `npm run preview` serves the frontend build; a local API process is still needed for database-backed operations.

## How recognition works

### Terms used in code

| Term | Meaning in this project |
| --- | --- |
| Backbone | Frozen pretrained DINOv2 model used to extract image features |
| Embedding | A normalized vector of 384 numbers describing an image |
| Prototype | A representative embedding fitted from a labelled group of frames |
| Support frame | A retained reference embedding and its ORB keypoints/descriptors |
| Inlier | A keypoint match consistent with the estimated geometric transformation |
| Classifier artifact | Versioned prototypes, support frames, labels and training metadata |
| Held-out clip | A separately recorded test clip that is excluded from reference training |

### Capture and fitting

The client samples frames every 200 ms during recording. Quality filtering runs at capture time; expensive feature extraction runs after recording stops. The quality check uses a consistent 256 px scale and accepts mean luminance in `[18, 240]` with Laplacian variance at least `65`. This rejects many dark, overexposed or blurred frames, but is not a perfect motion-blur detector.

Up to eight time bins retain their sharpest frame. A stationary recording remains valid. The crop matches the live viewfinder's `object-fit: cover`, with its longer side reduced to at most 512 px. DINOv2 Small q8 produces the embedding; OpenCV extracts up to 250 ORB points distributed across a 4×4 grid, with 32-byte descriptors. The exact backbone ID and pinned revision are in [vision.worker.ts](src/vision.worker.ts).

Training fits a small classifier over these frozen features; it does not fine-tune DINOv2. Labels are grouped with NFC normalization and case folding. Each class receives up to three spherical prototypes, fitted over six iterations. Support selection keeps at most 24 frames across all classes, with a per-class budget of 2–8. Background examples form a rejection class.

### Prediction and rejection

For normalized embeddings, cosine similarity is the dot product `s(q, x) = q · x`. Ranking uses each class's best prototype or support score, preserving distinct viewpoints instead of averaging all views together.

The current v3 decision path is:

1. Consider up to three classes with semantic score `≥ 0.60`; compare up to four support frames per candidate.
2. Match ORB descriptors using Hamming distance `< 64`, Lowe ratio `< 0.75` and unique reference matches.
3. Estimate a homography with RANSAC: 4 px reprojection tolerance, 600 iterations, confidence `0.995`.
4. Count geometric evidence only when there are at least 10 inliers, an inlier ratio `≥ 0.35`, and an inlier bounding-box area covering `≥ 0.025` of the query image.
5. Accept a non-background winner only with **at least 12 inliers**. When a competitor has inliers, require `bestInliers ≥ 1.35 × secondInliers + 3`.
6. Confirm immediately with **24 inliers**, or with 12 inliers plus a fast semantic match. Otherwise require two consistent predictions. A weak or unfamiliar frame clears the result to `...`.

A fast semantic match must exceed the fitted `fastThreshold` in `[0.95, 0.995]` and have a score gap of at least `0.04`. The artifact also stores a fitted `threshold` in `[0.88, 0.94]`; **that field is not an acceptance gate in the current v3 predictor**. Geometric evidence remains mandatory even for high semantic scores. See [fewshot.ts](src/fewshot.ts) and [evidence.ts](src/evidence.ts) for the actual decision path.

Results without fresh confirmation expire after `clamp(1.8 × inferenceLatency + 120 ms, 2500 ms, 5000 ms)`. Similarity and inlier counts are comparison metrics, not calibrated probabilities. The app recognizes the visible scene; it does not determine the holder's coordinates, gaze or a 3D room position. Repeated patterns, changed objects and large lighting/viewpoint changes can cause rejection or mistakes.

### Reusing and evaluating a trained model

Feature version: `dinov2-small-q8-orb-v1`. Classifier version: `fewshot-dinov2-v3`. The client checks these versions and sorted source footage IDs before reuse. It tries IndexedDB, then the room's MongoDB artifact. If neither artifact matches, it fits from stored reference features. Only a writable room can save the new artifact remotely; a read-only visitor can cache it locally.

Use held-out clips for evaluation. Reports separate correct, incorrect and uncertain predictions, including unknown scenes that were wrongly accepted. Frames from one clip are correlated; this report alone is not an independent accuracy benchmark.

The WASM backbone uses one thread for device compatibility. OpenCV allocations are released explicitly. Its module is thenable: wait for runtime initialization rather than awaiting the module object directly.

## API, permissions and storage

All app operations use `POST /api/rpc` with a JSON `action`. Room operations also supply `roomId` and a capability `key`. Zod validates input dimensions, descriptor lengths, chunk sizes and model references. Unknown internal errors are not shown verbatim in the UI.

| Action | Required access | Purpose |
| --- | --- | --- |
| `workspace.create` | Public; rate limited | Creates a room and returns read/write keys |
| `workspace.get` | Read or write | Lists footage; read access sees ready clips only |
| `footage.create` | Write | Reserves storage and creates pending metadata |
| `footage.chunk`, `footage.frames` | Write | Uploads numbered video parts and feature pages |
| `footage.complete` | Write | Checks uploaded counts before marking footage ready |
| `footage.delete` | Write | Removes footage/features and invalidates the saved model |
| `media.get`, `frames.get` | Read or write | Downloads video parts or feature pages |
| `model.get` | Read or write | Loads the room's fitted classifier |
| `model.save` | Write | Stores a classifier if its dataset version/references are still current |
| `maps.search`, `maps.reverse`, `maps.route` | Public; rate limited | Search, nearby pin address or road routing |

Read and write keys each contain 32 random bytes. MongoDB stores SHA-256 hashes; authorization compares them in constant time. The creator's browser retains the write key. Room QR links carry the read key in a URL fragment; the app stores it and removes the fragment from the visible URL. A room UUID alone grants no access. Losing browser storage can lose write access; account recovery is not implemented.

Video upload is staged: create metadata → upload 256 KiB parts → upload features → complete. This keeps individual JSON requests below the API body limit; video parts are base64 encoded in transit and stored as BSON Binary. Pending or incomplete clips do not become recognition sources. On failure, the client attempts cleanup and retains the unsaved draft for retry/download; leftover pending clips can be removed in **Library**.

| MongoDB collection | Contents / index |
| --- | --- |
| `workspaces` | Unique room ID, key hashes, reservation, dataset version and model artifact |
| `footages` | Unique footage ID; room, label, kind, status, counts, thumbnail and reservation |
| `chunks` | Video binary; unique `(footageId, n)` |
| `frames` | Feature objects; unique `(footageId, n)` |
| `quota` | Application reservation counter |
| `limits` | Rate-limit / provider-lease buckets; TTL expiry |
| `maps_cache` | Hashed request key and response; 24-hour TTL |

Application limits are 24 MiB/video, 80 feature frames/video, 12 clips/room, 96 MiB reserved/room, 360 MiB reserved/app, 200 active rooms/app, five new rooms/IP/hour and 120 MiB/IP/day. Unfinished uploads are released after five idle minutes; see [the security notes](docs/security-2026-12-24.md) for every limit and what is still open. Each clip reserves its declared video size plus 2 MiB overhead. JSON request bodies are limited to 700,000 bytes. These are prototype controls; cross-collection operations are not one ACID transaction. Atlas has additional resource limits. Footage remains until its owner deletes it.

Each function process reuses a MongoDB pool of five with 8-second connection/selection timeouts. Connection initialization ensures indexes idempotently.

## Maps and transit routing

```mermaid
flowchart LR
  map["Browser map UI"]
  planner["Transit worker"]
  api["Vercel maps RPC"]
  cache[("MongoDB: cache and limits")]
  photon["Photon: search"]
  valhalla["Valhalla: roads"]
  snapshot["Transit JSON"]
  tiles["OpenFreeMap / HOT fallback"]
  map -->|"Search, pin addresses, roads"| api
  map <-->|"Bus and metro"| planner
  map -->|"Map imagery"| tiles
  api <--> cache
  api --> photon
  api --> valhalla
  planner -->|"Load snapshot"| snapshot
```

[Open the rendered maps SVG](docs/architecture-2.svg) if your viewer does not render Mermaid. Location and route queries go to the relevant services; camera images do not. Tile requests also reveal the viewed map area to the tile provider.

Users can search explicitly with the magnifier/Enter, type `latitude,longitude`, choose one of ten curated destinations, or place A/B pins. Pin controls support drag-and-drop and tap-then-place; existing markers are draggable. Editing an endpoint invalidates the previous route and any pending result. Geolocation permission is requested only by **My location**.

Bus/metro rides use a shared presentation model in `journeyPresentation.ts`: a numbered leg and service colour appear on the track, legend, stop marker and instructions. Transfer summaries put the alighting stop/address, connecting walk (or same-stop change), next boarding stop/address and next service direction near the top of the route sheet, even when detailed steps are collapsed. Stop markers open localized text popups. Colours distinguish services in the current journey; route numbers and stop names remain visible alongside colour. Search costs and the routing algorithm are unchanged.

The renderer is [MapLibre GL JS](https://maplibre.org/maplibre-gl-js/docs/API/classes/Map/), loaded with the map panel. The primary [OpenFreeMap Positron style](https://openfreemap.org/quick_start/) uses vector streets and local ink/paper background and water colors; HOT raster tiles are the fallback. Maps opens over Independence Palace at zoom 17.25 (17.1 on shorter phones) with a true 52° pitch, facing its main facade and framing it clear of the search panel. **2D/3D** switches pitch, the compass resets north, and zoom buttons/pinch control zoom (up to 20). Wheel zoom is disabled to avoid accidental zoom while scrolling. Camera interactions and pin screen positions use MapLibre projection/unprojection, not a CSS perspective transform. Route geometry remains `[latitude, longitude]` in application types and is converted to GeoJSON `[longitude, latitude]` at the renderer boundary.

A dropped or dragged pin calls `maps.reverse`, a cached, region-bounded Photon reverse lookup. The input displays the nearby street address while the **exact selected coordinates remain the routing endpoint**. Provider results more than 250 m away and city-only results are rejected. Until resolution, or on failure, coordinates are shown instead of a fabricated address. Unique pin IDs prevent an older response from replacing a later pin; endpoint swaps retain the identity of a pending lookup. The interface labels these as nearby addresses, not exact surveyed entrances.

Map rendering includes a self-hosted module worker, resize/visibility recovery, WebGL context-loss handling, a tile-stall watchdog, one automatic provider switch and bounded tile retries. A terminal failure leaves a stable retry control and preserves selected pins/routes. Browser HTTP caches are honored; there is no city prefetch or offline tile download. The canvas has no CSS saturation/blur filter. CSP allows only the selected map hosts for fetch/images and keeps font/script restrictions in place.

[Ten original Blender models](assets/landmarks/README.md) now share MapLibre's camera and depth buffer through [siteModels.ts](src/maps/siteModels.ts). Each is an untextured neutral mesh with near/far GLB levels; shading uses surface normals and one paper colour per building that matches the pop-up book. There is one draw call per visible site and no texture loading, shadow map or continuous animation loop. Assets load on settled camera events with two concurrent requests, retain a bounded CPU cache, and use immutable content-hashed URLs. Overview zooms use coarse meshes; low zoom and distant sites are culled before loading.

The [placement source](assets/landmarks/sites.json) records facade bearings, metre-scale envelopes, reference links and their accuracy limits. Building model anchors use footprint centres separately from routing POIs. The seven isolated building outlines were measured from OSM-derived tiles after merging tile seams; Thiên Hậu's roof strips were isolated from adjoining houses. The Thích Quảng Đức monument is a simplified sculpture, and Củ Chi is a small schematic tunnel hatch at the Bến Dược POI, not the memorial temple at a different location. Heights and small details are approximate reference-based massing, not architectural surveys. There is no scale exaggeration or terrain elevation model. See the [model audit](docs/audit-landmark-models.md) for visual, geometry and performance evidence. Devices need WebGL 2; unsupported renderers show an explicit message.

The curated records in [landmarks.ts](src/maps/landmarks.ts) distinguish the city museum at 65 Lý Tự Trọng, the Tuệ Thành/Thiên Hậu temple in Cholon, and the Bến Dược entrance for Củ Chi. Củ Chi is marked as a separate excursion; the cathedral pin is an exterior viewpoint. A map coordinate does not guarantee an open entrance, and the ten sites are not proposed as one walk.

### Walking and motorbike

Valhalla uses `pedestrian` and `motor_scooter` respectively, with `shortest: true`; motor-scooter routing also disables hierarchy pruning. Distance is optimized within the provider's OSM graph and access rules. Requests are limited to latitude `[10.25, 11.4]`, longitude `[106.15, 107.4]`, and 60 km straight-line separation.

Responses contain route geometry, distance, estimated time and maneuvers. English uses upstream instructions. Vietnamese and the other locales translate structured maneuver types, preserving source street names and roundabout exit numbers. There is no live traffic or continuous turn-by-turn position tracking.

### Bus and metro

The committed [EBMS snapshot](public/data/hcm-transit.json) contains 5,707 stops, 311 directed regular-bus variants and two Metro 1 directions. School-only, sightseeing and waterbus services are excluded from this mode. Source flags are handled conservatively: the API labels Văn Thánh “Chưa khai thác”, so local boarding/alighting there is excluded without asserting the real station is closed.

Results now show the line number, headsign, boarding/alighting stop or station, source addresses, stop count and estimated ride/wait times. Transfers distinguish staying at the same stop from walking to another stop. Verified walking legs include expandable street directions; the itinerary opens automatically.

#### What “fastest estimate” means

The objective is **total estimated seconds**, including walking, riding, waiting and station/boarding access:

```text
journey seconds = Σ walk seconds + Σ ride seconds + Σ expected wait + Σ access allowance
```

[EBMS direction metadata](https://apicms.ebms.vn/businfo/getvarsbyroute/1) provides full-line running time; [current timetable summaries](https://apicms.ebms.vn/businfo/gettimetablebyroute/1) provide headway ranges and published operating hours. The snapshot has running times for 312/313 directions and headways for 302/313. Partial rides receive a proportional share of full-line time according to the directed route shape. This is an average approximation, not per-stop arrival data or measured peak-hour speed. Expected wait is half the midpoint headway: an 8–20 minute headway yields 7 minutes. If multiple current summaries apply, the stored range spans them; the app does not select a departure date/calendar.

Missing running times use 18 km/h for buses or 40 km/h for metro. Missing headways use expected waits of 7.5 and 5 minutes respectively. Boarding/access allowances are 30 seconds per bus boarding and 3 minutes per metro boarding, including estimated station circulation. These defaults are explicit assumptions. Affected legs are labeled in the itinerary.

The worker runs a binary-heap, multi-label Dijkstra over physical stops and directed line-position nodes. Labels retain both elapsed time and consumed walking distance; dropping a slower, lower-walking label could incorrectly discard the only feasible connection. A boarding must include a ride before alighting. Ride costs use precomputed shape distances during search, rather than straight stop-to-stop distances corrected only after selection.

Search considers **every stop within 1 km** of each endpoint, transfers within 240 m straight-line separation, at most three boardings/two transfers, and a final 2,400 m walking budget. Verified street legs may be at most 1,400 m at either end or 650 m per transfer. Endpoint offsets of at most 2 m count as the same location. These limits deliberately constrain the candidate graph; walking-only trips are provided by Walking mode.

#### Street verification and optimality limits

[verifyJourney.ts](src/maps/verifyJourney.ts) initially uses straight-line walking lower bounds at 1.35 m/s. It replaces them with Valhalla street distance, geometry, maneuvers and time, then **searches again** so a competing route can overtake the first feasible result. Verified walking time is the greater of provider time and distance / 1.35 m/s; distance is never lower than the endpoint separation. Excessive street detours are blocked. The total walking budget is enforced again using verified costs.

A settled result minimizes this fixed time model within the search constraints. Unverified walking edges remain lower bounds, so the search can stop when no candidate can beat a fully verified incumbent. A request is bounded by 24 new walking checks and 32 searches. If that budget or a provider error interrupts comparison after a feasible candidate exists, the UI says **“Best of the verified journeys”**, not “Fastest estimate”. Without a feasible candidate it reports an error.

**This does not establish the fastest real-world journey or an arrival time.** There are no live vehicle arrivals, traffic, disruption, last-service or departure-calendar checks. Published hours are context, not a promise that a line is operating now. Average headways and proportional running times can mis-rank actual trips; walking-only journeys can also be quicker. The same limitation is visible beside the result and in all six UI languages. Confirm current service and direction before traveling.

Refresh the full public dataset with `node scripts/fetch-transit.mjs`. To enrich an existing snapshot using cached direction metadata and current service summaries, use `node scripts/fetch-transit.mjs --service-only`; this preserves the route snapshot date. The importer throttles requests, resumes caches younger than 24 hours, and does not run during builds.

Run `npm run audit:transit -- --write` for 119 reproducible graph scenarios (all 90 ordered landmark pairs, 24 directed metro pairs and five mixed feeder cases). It checks direction, board/alight indices, stop counts, transfer limits and the walking budget; the detailed report is written to ignored `.tmp/transit-audit.json`. This graph audit does not verify every street connector or current operation. [Transit time tests](tests/transit-time.test.ts) additionally compare 100 generated small networks against an independent exhaustive oracle and exercise waiting, transfers, road-cost re-ranking and bounded-result labels. See [the release audit](docs/audit-transit-time.md) for live-provider and mobile checks.

The map API caches responses for 24 hours and uses MongoDB leases to space upstream requests by about 1.2 seconds per provider, in the order they were asked for. It allows 150 map requests/IP/hour, with 10-second search and 14-second route timeouts. Community providers serve this free, low-traffic demo; higher traffic needs suitable providers or self-hosting.

## Languages and interface

The interface is available in English, Vietnamese, Korean, Simplified Chinese, Japanese and Russian. English is the default and the last choice is remembered. The header and **Menu** change the interface without clearing the current room or reference set.

| Language | Display / body fonts |
| --- | --- |
| English and Vietnamese | Noto Serif Variable, including Vietnamese glyphs |
| Korean | Noto Serif KR Variable |
| Simplified Chinese | Noto Serif SC Variable |
| Japanese | Noto Serif JP Variable |
| Russian | Noto Serif Variable, including Cyrillic |

All typefaces are self-hosted. Unicode-range subsets load only for glyphs that are displayed. Noto Serif supplies Latin/Vietnamese/Cyrillic; language-specific Noto Serif KR/SC/JP covers the other writing systems. Catalog checks cover every locale and interpolation parameter. Vietnamese runtime messages use registered source templates; unexpected messages still receive a safe localized fallback. Footage labels, street/stop names and line headsigns retain their source proper names. Map tile text and browser permission prompts are outside the app's translation catalog.

Headlines use the variable font's narrowest width at its heaviest weight; reading text uses the normal width. The [editable SVG dragon](public/art/dragon.svg) is the user's own drawing from commit `a4ba34b`; it appears on the page transition and, cut from brass paper, on the last page of the book. The [cement tile](public/art/indochine-tiles.svg) paves every page. See the [ornament sources](public/art/README.md).

Mobile inputs are at least 16 px and main controls target 44 px. **Nếp Phố** is a proper name and keeps the Vietnamese-capable serif face in every interface language.

Changing view folds a five-pleat screen across the page; reduced motion switches at once. The browser's Back button, a reload and a copied address all return to the same view and stop. A left swipe over the camera opens Maps. Maps mounts lazily on first visit and stays mounted, preserving endpoints, route and viewport. Leaving the camera stops its tracks; returning does not request permission or resume video by itself.

## Deployment and troubleshooting

GitHub `main` is connected to Vercel project `nosleepclub-hist`. Builds output `dist`; functions run in `sin1` with a 30-second limit. GitHub Actions runs frontend and NodeNext server typechecks, tests, build and dependency audit. Verify CI and the production alias against the same commit, then exercise the database-backed API and capture/train flow. A READY deployment or an HTTP 200 for the HTML shell alone does not establish that those workflows work.

`MONGODB_URI` is a sensitive production server variable. Protected previews do not receive that credential. Atlas M0 is in the separate `NoSleepClub_HIST` test project with a database-scoped read/write user. The owner approved `0.0.0.0/0` network access for this test because Vercel egress IPs vary; TLS and credentials remain required.

CSP limits scripts/fonts to self and allows the model-delivery and selected map hosts. OpenCV requires `unsafe-eval` only in its worker policy. Framing and MIME sniffing are disabled; camera/geolocation are self-only and microphone access is denied. Room-key leakage or compromised browser storage can expose that room. Identity-based accounts, key recovery, an operator console and production service guarantees are not implemented.

| Symptom | Check |
| --- | --- |
| Camera will not start | Use HTTPS or localhost, allow site camera permission, and close other apps using the camera |
| Model is still preparing | First-use downloads require a network connection; backbone startup is separate from recording duration |
| A phone has no references | Open the room QR from **Library**; the generic app QR grants no room access |
| Camera displays `...` | Check lighting, sharpness and visual overlap; add a clearer reference rather than treating a low score as a known place |
| Saving fails | Keep/download the draft, check connectivity and storage limits, then retry; remove unused/pending clips in **Library** |
| Maps are unavailable | Check API health, provider availability and rate limits; try a nearby street point or explicit coordinates |

## References and verification records

* [DINOv2](https://github.com/facebookresearch/dinov2), [Transformers.js](https://huggingface.co/docs/transformers.js/), [OpenCV feature homography](https://docs.opencv.org/4.x/d1/de0/tutorial_py_feature_homography.html)
* [Valhalla API](https://valhalla.github.io/valhalla/api/route/api-reference/), [Photon](https://github.com/komoot/photon), [OSM attribution](https://www.openstreetmap.org/copyright), [OSM France](https://www.openstreetmap.fr/)
* [Technical research](docs/research.md), [recognition validation](docs/validation.md), [five-second audit](docs/audit-five-second.md), [map/UI audit](docs/audit-indochine-maps.md), [localization audit](docs/audit-localization.md), [translation/motion review](docs/translation-review.md), [Vietnamese and README verification](docs/audit-vietnamese-readme.md)

The [typography and map audit](docs/audit-map-redesign.md) covers font glyph rendering, pin-address races, pitched-map interactions, provider failure and graphics-context recovery. Historical audits describe the versions they tested. Current behavior is defined by the code; synthetic tests do not establish real-world recognition accuracy or current transit operation.

The [mobile interaction audit](docs/audit-mobile-interactions.md) records the Dev entry repair, server ESM import failure, restored sketch and interaction test coverage.

The [Nếp Phố interaction audit](docs/audit-nep-pho-interactions.md) covers the new branding/tile repeat, transfer instructions and colour consistency, swipe/tab navigation, camera preparation and retained map state.
