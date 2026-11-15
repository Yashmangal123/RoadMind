# Architecture

ROADMIND (collective road intelligence) + RescueGrid (emergency dispatch) on MongoDB · Express · React · Node · Socket.IO. Everything runs against a **synthetic city ("Rivermark": 290 road segments, a river with three bridges)** — it is a simulation; nothing dispatches real units or controls real signals.

## 1. System overview
```mermaid
flowchart LR
  subgraph Producers
    SIM[Vehicle simulator<br/>135 vehicles] --> SUB
    EXT[External gateway<br/>REST + API key] --> SUB
    STRESS[Stress / chaos generators] --> SUB
  end
  SUB["pipeline.submit()<br/>validate → future/late → dedupe → admission"] --> Q[(bounded queue 20k<br/>+ critical lane)]
  Q -->|40 ms flush, batch 1500| REG[VehicleRegistry.apply<br/>order by ts, seq]
  REG --> INTEL[Intelligence hooks<br/>observations → hazards → risk/edge state]
  REG --> PERS[Batched persister<br/>insertMany + unique index]
  REG --> BC[Broadcaster<br/>dirty set, per-zone rooms]
  INTEL --> DISP[Routing A* · Dispatch · Corridor]
  PERS --> DB[(MongoDB)]
  BC -->|Socket.IO compact rows| UI[React command center]
  DISP --> BC
```


### 1b. Data flow: ingestion → processing → storage → broadcasting
```mermaid
flowchart TB
  A["1 INGEST<br/>simulator · POST /telemetry/ingest[/batch] · stress/chaos"] --> B["2 VALIDATE<br/>schema + ranges, future/late check"]
  B -->|reject: counted by reason| X1[(metrics counters)]
  B --> C["3 DE-DUPLICATE<br/>sourceId|eventId cache (10 min)"]
  C -->|duplicate| X1
  C --> D["4 ADMIT<br/>token bucket per source, bounded queue, critical lane"]
  D -->|queue full → 429 + Retry-After| X1
  D --> E["5 PROCESS (batch every 40 ms)<br/>order by ts then seq, update vehicle state"]
  E --> F["6 DERIVE<br/>observations → hazards → risk map<br/>vehicle alerts, V2V warnings, routing"]
  E --> G["7 STORE (batched insertMany)<br/>TelemetryEvent, RoadObservation, Hazard, Emergency, ..."]
  F --> G
  E --> H["8 BROADCAST (every ~250 ms)<br/>dirty vehicles → compact rows → zone rooms"]
  F --> H
  H --> I["9 CLIENT<br/>rAF batching, mutable map store, ~12 fps canvas"]
  G -. "history query /telemetry/history" .-> J["10 RECONCILE<br/>merge history + live by eventId, order by (ts, seq)"]
  H --> J
```

## 2. Ingestion pipeline & backpressure
Order of checks per event: schema/range validation → future-skew (`MAX_FUTURE_MS`) → too-late (`MAX_LATENESS_MS`) → dedupe on `sourceId|eventId` (10 min window, plus a unique DB index as the second line of defence) → per-source token bucket → queue admission.

| Level | Trigger | Behaviour |
|---|---|---|
| NORMAL | queue < 70 % | everything accepted, all persisted |
| DEGRADED | ≥ 70 % | live state still updated; routine telemetry persisted 1-in-4 (counted as `persistSampledOut`) |
| SATURATED | queue full | new routine events shed with a counted reason; HTTP **429 + Retry-After** |
Critical events (IMPACT, EMERGENCY, SOS, STATUS_CHANGE, FAULT) use a separate lane and are never shed. Late events are persisted flagged `late` but never applied or broadcast; ordering is by event time, then sequence number.

## 3. Socket.IO rooms & authorization
```mermaid
flowchart TD
  C[Client + JWT] -->|handshake verifies JWT| S[Server]
  S --> A{authorizeRoom role, fleet, unit}
  A -->|allowed| R1[city:overview]
  A --> R2["zone:Z-x-y (4×4)"]
  A --> R3[fleet:id]
  A --> R4[vehicle:id]
  A --> R5[dispatch:operations]
  A --> R6[responder:id]
  A --> R7[incident:id]
  A --> R8[metrics:live]
  A -->|denied| X[refused + logged]
```
Authorization is enforced **on the server for every `subscribe`**; hiding a menu item is never the control. Fleet managers can join only their fleets, responders only their own unit/incidents. Hot-path payloads are compact arrays, only for vehicles whose state changed since the last tick (≈250 ms), grouped per zone; the Performance Center reports the bytes saved versus a naive "send every vehicle's full state to everyone" broadcast — explicitly labelled a *counterfactual estimate*.

Row formats: `vehicle:positions {t,z,r:[[id,lat,lon,speed,heading,statusCode,seq,kindCode]]}`, `telemetry:batch` rows `[id,lat,lon,speed,heading,status,seq,accel,temp,vib,fuel,brake,ts]`, `risk:update {t,e:[[edgeId,risk,congestion,trend,kind]]}`.

## 4. Hazard correlation & confidence
Rules turn telemetry into *observations* (harsh brake, rough road, impact, slow-down vs. limit…). Observations on the same road segment are clustered into a hazard whose confidence is a **noisy-OR** with documented factors:

`w_i = 0.45 · severity_i · trust_i · 0.5^(age_i / halfLife) · exp(−d_i² / 2σ²)`
`C = (1 − Π(1 − w_i)) · agreement · 0.75^clearPasses`

- `trust_i` is the reporter's **Sensor Trust Index** (a vehicle that reports implausible data loses trust and stops corroborating).
- `agreement` penalises contradictory reports; `clearPasses` counts vehicles that drove through undisturbed.
```mermaid
stateDiagram-v2
  [*] --> DETECTED
  DETECTED --> UNDER_VERIFICATION: ≥2 distinct vehicles
  UNDER_VERIFICATION --> CORROBORATED: ≥3 vehicles and C ≥ 0.60
  CORROBORATED --> ACTIVE: C ≥ 0.75 or ≥5 vehicles
  ACTIVE --> ACKNOWLEDGED: operator
  ACKNOWLEDGED --> RESOLVED: operator / clear passes
  DETECTED --> EXPIRED: no support
  UNDER_VERIFICATION --> EXPIRED
  ACTIVE --> RESOLVED
```
Every entity carries a monotonic `rev` and an audit `transitions` array (who/when/why). The simulator keeps *ground truth* (WorldConditions) strictly separate from the platform's *belief*, so detection quality is measurable.


### Risk score (explainable, not a probability)
Each road segment has a live **risk score from 0 to 100**, a *heuristic priority* for operators:

`risk = 1 − (1 − hazardRisk) · (1 − 0.6·congestion) · (1 − min(0.5, 0.12·recentReportHeat))`, displayed as `round(100·risk)`.

Bands: **LOW 0–24, MODERATE 25–49, HIGH 50–74, CRITICAL 75–100**. A score of 80 means "high priority by these rules", **not** an 80% probability of an accident. `GET /api/risk/:edgeId` returns the score, band, each component and the formula; the Road Intelligence page shows the same breakdown when you click a road. Segments whose risk comes only from unverified reports are marked "anomaly"; rising segments are marked "emerging" (a labelled heuristic projection).

## 5. Routing, V2V warnings, corridor
A* over the road graph with profiles `shortest | fastest | aware | lowrisk`. `compare()` returns alternatives, each with `hazardIds`, `cost = etaS + riskPenaltyS`; the *aware* profile is chosen on **cost**, not ETA alone. Bridge closures remove edges. Vehicles approaching a corroborated hazard receive a V2V warning, slow down, and may reroute (the effect is measured, not assumed). For an emergency vehicle, an **emergency corridor** is computed along its route: vehicles ahead get a yield advisory and a **simulated green wave** is shown for the signals.

## 6. Emergency triage & dispatch
Priority = base(type) + severity + casualty bonus → P1 ≥ 8, P2 ≥ 6, P3 ≥ 4. Unit score:

`score = 100 · (wE·exp(−ETA/τ) + wS·suitability + wR·routeSafety + wA·readiness)`

ETA comes from the hazard-aware router, so a geographically nearest unit can lose to a farther one whose route avoids a corroborated hazard. Every candidate list is stored with its score breakdown ("Why this decision?"); a manual override requires and records a reason.
```mermaid
stateDiagram-v2
  [*] --> REPORTED
  REPORTED --> TRIAGED
  TRIAGED --> ASSIGNED: unit chosen
  ASSIGNED --> DISPATCHED
  DISPATCHED --> ACKNOWLEDGED
  ACKNOWLEDGED --> EN_ROUTE
  EN_ROUTE --> ON_SCENE
  ON_SCENE --> RESOLVED
  REPORTED --> CANCELLED
  TRIAGED --> CANCELLED
  ASSIGNED --> CANCELLED
  DISPATCHED --> CANCELLED
  EN_ROUTE --> CANCELLED
```
Illegal transitions → 409; duplicate assignment → 409; cancelling cascades to units and the corridor.

## 7. Data model (MongoDB / Mongoose)
```mermaid
erDiagram
  USER
  VEHICLE ||--o{ TELEMETRY_EVENT : emits
  TELEMETRY_EVENT ||--o{ ROAD_OBSERVATION : "yields"
  ROAD_OBSERVATION }o--|| HAZARD : "supports"
  EMERGENCY ||--o{ DISPATCH_ASSIGNMENT : has
  VEHICLE ||--o{ DISPATCH_ASSIGNMENT : "serves"
  DISPATCH_ASSIGNMENT ||--o{ ROUTE_SNAPSHOT : "routes"
  VEHICLE ||--o{ NOTIFICATION : "alerts"
  SCENARIO_RUN
  ANALYTICS_SNAPSHOT
```

Key fields per collection (see `server/src/models/index.js`):

| Collection | Important fields | Indexes |
|---|---|---|
| `TelemetryEvent` | `eventId, sourceId, vehicleId, fleetId, eventType, ts` (event time), `seq, zone, payload{lat,lon,speed,heading,accel,brake,temp,vib,fuel,status,edgeId}, late, rcv` (ingest time) | **unique** `(sourceId,eventId)`; `(vehicleId,ts)`; `(fleetId,ts)`; `(eventType,ts)`; `(zone,ts)`; TTL on `rcv` |
| `RoadObservation` | `obsId, kind, category, vehicleId, ts, lat, lon, edgeId, zone, severity, hazardId, value` | unique `obsId`; `(hazardId,ts)`; `(vehicleId,ts)` |
| `Hazard` | `hazardId, type, state, edgeId, edgeName, zone, location` (GeoJSON), `severity, confidence, vehicleCount, observationCount, clearPasses, firstSeenAt, corroboratedAt, resolvedAt, evidence[], confidenceHistory[], rev` | unique `hazardId`; `(state,createdAt)`; `(zone,state)`; 2dsphere `location` |
| `Emergency` | `emergencyId, category, severity (1–5), casualties, priority, priorityScore, priorityReason[], location, nodeId, edgeId, zone, status, assignedUnits[], recommended (snapshot at triage), transitions[], rev` | unique `emergencyId`; `(status,severity)`; `createdAt`; 2dsphere |
| `DispatchAssignment` | `assignmentId, emergencyId, vehicleId, role, status, recommended, overrideReason, assignedBy, score (breakdown), etaAtDispatchS, route, rerouteCount, transitions[], timings, rev` | unique `assignmentId`; `emergencyId`; `(vehicleId,createdAt)`; `status` |
| `Vehicle` | `vehicleId, fleetId, kind, name, capabilities, depotId, lat, lon, speed, heading, temp, vib, fuel, status, edgeId, zone, lastSeq, lastTs` | unique `vehicleId`; `fleetId`; `(kind,status)`; 2dsphere |
| `User` | `email` (unique), `name, passwordHash` (bcrypt), `role, fleetIds[], vehicleId, active, lastLoginAt` | unique `email` |
| `AnalyticsSnapshot` | `ts, vehicles, moving, avgSpeedKmh, congestionIndex, riskIndex, hazards, emergencies, eventsPerSec, queue, p95Ms, clients` | `ts` |

Index notes: unique `(sourceId,eventId)` on telemetry (DB-level dedupe), `(vehicleId,ts)` for history, TTL on raw telemetry (`HISTORY_TTL_HOURS`) and 2dsphere on hazards/emergencies/vehicles. The development database in the build sandbox was FerretDB, which has no TTL/2dsphere; on real MongoDB/Atlas those indexes are created.


## 7b. Performance optimizations (where each lives)
| Technique | Where | Effect |
|---|---|---|
| Batching | pipeline flush every 40 ms (≤1500 events); persister `insertMany` batches | one pass over many events; far fewer DB round-trips |
| Selective broadcast | broadcaster dirty set; zone/fleet/vehicle rooms | only changed vehicles, only to interested clients |
| Compact payloads | arrays of numbers, not objects; per-zone messages | ~5–8 KB/s per client measured |
| Backpressure | bounded queue, DEGRADED sampling, SATURATED shedding, 429 + Retry-After, critical lane | stays responsive under overload; every drop counted |
| De-duplication and ordering | in-memory 10-min cache + unique DB index; `(ts, seq)` ordering | idempotent ingestion; stale events never overwrite newer state |
| Rate limiting and validation | per-source token bucket, hand-written hot-path validator | protects against malformed and excessive input |
| Client throttling | per-frame store flush, mutable position map, ~12 fps canvas, coalesced React updates | no re-render per telemetry row |
| Windowing | capped merged-event lists (history explorer, vehicle twin) | bounded memory in long sessions |
| Measurement | Performance Center, `/api/metrics`, `simulator/benchmark.js`, `simulator/clients.js` | all claims backed by measured numbers |

## 8. Client
React 18 + Vite. A small external store (`useSyncExternalStore`) receives socket events, batches updates per animation frame and keeps hot vehicle positions in a mutable `Map` that the Leaflet canvas layer reads at ~12 fps with easing — React never re-renders per telemetry row. History fetched over REST is merged with live rows by `eventId`, ordered by `(ts, seq)`. The basemap is the road graph itself (no external tile dependency); a CARTO/OSM tile toggle is optional.

**UI structure.** `App.jsx` renders a shell: `Sidebar` + `Topbar` + a main area. `/` (Command Center) and `/dispatch` (RescueGrid) render `MapPage`: stat strip, Leaflet map, and one tabbed right panel (Activity/Hazards/Incidents/Ask AI/Details). Other pages (`/intelligence`, `/vehicles`, `/history`, `/analytics`, `/lab`, `/performance`, `/hud`, `/users`) scroll in the main area. Live data comes from the external store (`lib/store.js`), view state from `lib/ui.js`; role guards use `lib/nav.js`. The Ask AI tab is a keyword intent matcher over the store, not an LLM.

## 9. Security
JWT (8 h) with bcrypt-hashed passwords; schema validation on all inputs (blocks NoSQL operator injection); helmet; CORS allow-list; login and general rate limits; API-key auth for ingestion with source-spoofing prevention (the key's source overrides the body's `sourceId`); registration disabled by default; RBAC with five roles enforced in REST middleware and socket room authorization.

## 10. Known limits
Single server process holds live state (scale-out needs a Socket.IO adapter and shared state). Simulation only. Not deployed from the build session.
