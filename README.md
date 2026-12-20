# RoadMind + RescueGrid

**A real-time road-intelligence and emergency-dispatch platform: a streaming telemetry pipeline, crowd-sourced hazard detection, hazard-aware A\* routing, and explainable dispatch, all running against a simulated city.**

[![CI](https://github.com/Yashmangal123/RoadMind/actions/workflows/ci.yml/badge.svg)](https://github.com/Yashmangal123/RoadMind/actions/workflows/ci.yml)
![Node](https://img.shields.io/badge/node-%E2%89%A520-339933?logo=node.js&logoColor=white)
![React](https://img.shields.io/badge/react-18-61DAFB?logo=react&logoColor=black)
![MongoDB](https://img.shields.io/badge/mongodb-7-47A248?logo=mongodb&logoColor=white)
![Socket.IO](https://img.shields.io/badge/socket.io-4-010101?logo=socket.io)

**Live demo:** https://roadmind-fq41.onrender.com. It runs on a free tier, so the **first load takes about a minute** while the server wakes up. Demo logins are listed [below](#demo-accounts).

> Everything is simulated: the city ("Rivermark", 290 road segments, a river with three bridges), the 135 vehicles, the emergencies and the traffic signals. Nothing controls real vehicles or dispatches real units.

<!-- SCREENSHOTS: save PNGs in docs/screenshots/ with the names below, then delete this comment line and the closing one so the table renders.
| Command Center | RescueGrid dispatch ("Why this decision?") |
|---|---|
| ![Command Center: live map, vehicles, risk-coloured roads](docs/screenshots/command-center.png) | ![Dispatch: ranked units with score breakdown](docs/screenshots/dispatch.png) |
| **Road Intelligence: hazard evidence and confidence** | **Performance Center: live throughput and latency** |
| ![Road intelligence](docs/screenshots/intelligence.png) | ![Performance center](docs/screenshots/performance.png) |
-->

---

## What it does, in one flow

1. Vehicles stream telemetry (position, speed, braking, vibration, impacts) into an **ingestion pipeline** that validates, de-duplicates and orders events, and applies **backpressure** when overloaded.
2. Readings are turned into **road observations**, such as a hard brake or a vibration spike. Observations from *different* vehicles on the same road are **fused into a hazard** whose confidence grows as independent reports agree, weighted by each vehicle's **Sensor Trust Index**.
3. Corroborated hazards feed a live **road-risk map** and **hazard-aware A\* routing**. Vehicles heading toward a hazard get a (simulated) V2V warning and reroute.
4. When an emergency is reported, **RescueGrid** triages it (P1–P4) and ranks every response unit by ETA, suitability, route safety and readiness. It often picks a unit that is *not* the nearest, and explains why.
5. Everything reaches the React dashboard over **Socket.IO rooms that the server authorizes per role**, sending only the vehicles that changed, in compact rows.

## Engineering highlights

| Area | What's implemented | Where |
|---|---|---|
| **Stream processing** | Schema validation, future/late-event rejection, de-duplication on `(sourceId, eventId)`, ordering by event time then sequence number, sequence-gap detection | [`pipeline.js`](server/src/services/telemetry/pipeline.js), [`vehicleRegistry.js`](server/src/services/telemetry/vehicleRegistry.js) |
| **Backpressure** | Bounded queue with NORMAL / DEGRADED / SATURATED levels, per-source token bucket, HTTP `429 + Retry-After`, and a separate **critical lane** (impact/SOS) that is never shed | [`pipeline.js`](server/src/services/telemetry/pipeline.js) |
| **Sensor fusion** | Noisy-OR confidence over independent reports with recency decay, distance kernel, contradiction penalty and per-vehicle trust; hazard lifecycle state machine | [`hazardEngine.js`](server/src/services/intelligence/hazardEngine.js), [`confidence.js`](server/src/services/intelligence/confidence.js) |
| **Graph algorithms** | A\* with four cost profiles (shortest / fastest / hazard-aware / low-risk). Every alternative is re-priced under live conditions so the UI can say *why* a route lost | [`router.js`](server/src/services/routing/router.js) |
| **Decision system** | Weighted unit scoring `100·(wE·e^(−ETA/τ) + wS·suit + wR·safety + wA·ready)`, priority-dependent weights, audited manual override, emergency corridor | [`dispatchService.js`](server/src/services/dispatch/dispatchService.js), [`scoring.js`](server/src/services/dispatch/scoring.js) |
| **Real-time fan-out** | Dirty-set batching every 250 ms, per-zone rooms, compact array rows, emits skipped for empty rooms | [`broadcaster.js`](server/src/sockets/broadcaster.js) |
| **Security** | JWT + bcrypt, 5 roles, room access authorized on the server for every subscribe, zod validation, rate limiting, helmet, constant-time API-key comparison | [`rooms.js`](server/src/sockets/rooms.js), [`middleware/`](server/src/middleware) |
| **Persistence** | Batched `insertMany` with one write in flight at a time, a unique index as the second dedupe guard, TTL on raw telemetry, bounded buffer that drops and counts routine (never critical) events under overload | [`persister.js`](server/src/services/telemetry/persister.js), [`models/`](server/src/models/index.js) |

### Measured performance

From [`docs/performance-report.md`](docs/performance-report.md). Load generator and server ran on the **same 2-vCPU machine**, so these are lower bounds rather than limits.

| Scenario | Result |
|---|---|
| In-process ingestion (persistence off) | **~23,000 events/s sustained**, 0 shed, processing p99 ≈ 32 ms (most of it is the deliberate 40 ms batch interval) |
| HTTP batch ingestion | 8,000 events/s offered, 0 × 429, request p99 = 16 ms |
| Concurrent WebSocket clients | **1,000 authenticated clients**, 0 failures; delivery p95 ≈ 300 ms at 500 clients |
| Chaos run (5% duplicate, 3% invalid, 3% late) | All bad events rejected and counted, vehicle state never corrupted |

## Architecture

```mermaid
flowchart LR
  subgraph Producers
    SIM[Vehicle simulator<br/>135 vehicles] --> SUB
    EXT[External gateway<br/>REST + API key] --> SUB
    STRESS[Stress / chaos<br/>generators] --> SUB
  end
  SUB["submit()<br/>validate → late/future → dedupe → token bucket"] --> Q[(bounded queue<br/>+ critical lane)]
  Q -->|batch every 40 ms| REG[Vehicle state<br/>ordered by ts, seq]
  REG --> INTEL[Observations → hazards<br/>→ risk map]
  INTEL --> DISP[A* routing · dispatch<br/>· corridor]
  REG --> PERS[Batched persister] --> DB[(MongoDB)]
  REG --> BC[Broadcaster<br/>dirty set, zone rooms]
  DISP --> BC
  BC -->|Socket.IO compact rows| UI[React dashboard]
```

Deeper dives cover the confidence formula, state machines, data model and room-authorization matrix ([`docs/architecture.md`](docs/architecture.md)), the REST and Socket.IO reference ([`docs/api.md`](docs/api.md)), and a 5-minute walkthrough ([`docs/demo-script.md`](docs/demo-script.md)).

### Design decisions worth asking about

- **Why a separate critical lane?** Under overload, dropping a position update costs nothing because the next one replaces it. Dropping an impact or SOS event loses an emergency. So the lanes have different shedding rules.
- **Why noisy-OR for confidence?** Each report is treated as independent, imperfect evidence. Three weak reports from three different cars should outweigh ten reports from one car with a faulty sensor, which is why repeat reports from one vehicle are collapsed and each report is weighted by trust.
- **Why re-price every route under live conditions?** "Shortest" and "hazard-aware" routes are only comparable when both are priced with the same model. That's what lets dispatch *explain* why the nearest ambulance lost.
- **Why is vehicle state in memory?** Live state is hot and rebuilt from the stream, and MongoDB keeps history and audit. The trade-off is that the server runs as a **single instance**. Scaling out would need a Socket.IO adapter plus shared state (for example Redis).

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | React 18, Vite, React Router, Leaflet + canvas overlay, Recharts |
| Backend | Node.js 20+, Express 5, Socket.IO 4, zod |
| Data | MongoDB 7 / Mongoose |
| Auth | JWT, bcrypt, role-based access control |
| Testing | `node:test` (unit + integration against real MongoDB), Vitest + Testing Library |
| Ops | Docker (multi-stage), Docker Compose, GitHub Actions CI, Render / Vercel |

## Getting started

### Option A: Docker (one command)

```bash
git clone https://github.com/Yashmangal123/RoadMind.git
cd RoadMind
docker compose up --build
# open http://localhost:4000
```

### Option B: Local development

Prerequisites: Node.js 20+ and either MongoDB 7 or nothing (an in-memory MongoDB is included).

```bash
git clone https://github.com/Yashmangal123/RoadMind.git
cd RoadMind
npm run install:all
cp .env.example .env

# terminal 1: throw-away in-memory MongoDB (skip if you run your own)
npm --prefix server run db:memory

# terminal 2: API on :4000 and Vite dev server on :5173
npm run dev
# open http://localhost:5173
```

### Demo accounts

Seeded when `DEMO_MODE=true` (the default). **Turn it off for any real deployment.**

| Role | Email | Password | Sees |
|---|---|---|---|
| Admin | admin@roadmind.dev | Admin@123 | Everything, including the Simulation Lab and the Demo Conductor |
| Dispatcher | dispatcher@roadmind.dev | Dispatch@123 | RescueGrid dispatch |
| Fleet manager | fleet@roadmind.dev | Fleet@123 | Only their own two fleets |
| Observer | observer@roadmind.dev | Observer@123 | Read-only command center |
| Responder | responder@roadmind.dev | Responder@123 | Only ambulance AMB-01 and its HUD |

Log in as **Admin** and press the **Demo Conductor** button (bottom right). It runs the full "road hazard → emergency response" scenario step by step.

## Testing

```bash
npm --prefix server run test:unit          # fast, no database
npm --prefix server run test:integration   # boots the real app against MongoDB (TEST_MONGO_URI, default localhost)
npm --prefix client test                   # Vitest + Testing Library
node simulator/smoke.js                    # end-to-end smoke test against a running server
node simulator/benchmark.js                # regenerates docs/performance-report.md
```

Integration tests skip with a message when no MongoDB is reachable. CI sets `REQUIRE_TEST_DB=1` and runs them against a real `mongo:7` service, so they can't be skipped silently there. CI also builds the client and the Docker image on every push and pull request.

## Project structure

```text
server/src/
  services/telemetry/     ingestion pipeline, vehicle state, persistence
  services/intelligence/  observations, hazard fusion, trust, risk map, V2V warnings
  services/routing/       road graph state + A* router
  services/dispatch/      RescueGrid unit scoring, assignment, corridor
  services/emergencies/   triage + lifecycle state machine
  services/simulation/    city simulator, scenarios, stress/chaos generators
  sockets/                Socket.IO auth, room authorization, broadcaster
  routes/ middleware/ models/ config/
client/src/
  components/ pages/      dashboard, map, dispatch workspace, analytics
  lib/                    store, socket reconciliation, canvas map overlay
simulator/                load generator, socket client load test, benchmark, smoke test
docs/                     architecture, API, demo script, performance report
```

## Limitations (stated honestly)

- **Single instance.** Live vehicle state lives in process memory. Horizontal scaling needs a Socket.IO adapter and shared state.
- **Risk scores are heuristic priorities**, not accident probabilities.
- **The benchmark is on shared hardware.** The load generator competed with the server for the same 2 vCPUs, and the persistence figures came from a MongoDB-compatible stand-in, not Atlas.
- The in-app "Ask RoadMind" assistant is a **rule-based intent matcher** over live data, not a language model.

## Team

| Member | Primary responsibilities |
|---|---|
| **Yash Mangal** | Backend architecture, authentication, telemetry ingestion, validation, database models, road intelligence and hazard detection |
| **Dhyan Patel** | Frontend, React components, dashboard, interactive map, analytics visualization, UI design |
| **Namya Mankad** | Vehicle simulation, road graph and routing, emergency management, RescueGrid dispatch, real-time broadcasting, testing and deployment |
