# Demo script (≈ 5 minutes)

**Setup:** server + client running, log in as `admin@roadmind.dev / Admin@123`. Everything shown is a **simulation** — no real dispatch, no real signal control, and the city is synthetic (a river city with three bridges).

1. **Command Center (30 s).** Sidebar on the left, five stat cards on top, the live map, and one right-hand panel (Activity · Hazards · Ask RoadMind · Details). Vehicles move and roads glow by heuristic risk. Try **Ask RoadMind** (a rule-based assistant over live data, not an LLM) ("City summary", "Top hazards") and press **Ctrl/⌘ K** to jump to anything. Point out: compact rows, only changed vehicles are sent, per-zone rooms.
2. **Let the Demo Conductor drive** (bottom-right button, ADMIN). It runs the flagship scenario **"From Road Hazard to Emergency Response"** step by step, auto-advancing when the system state actually changes:
   1. Vehicles hit a pothole/rough patch on **Central Bridge** → individual observations.
   2. Hazard goes DETECTED → UNDER_VERIFICATION → **CORROBORATED** as more vehicles agree (confidence from the noisy-OR formula; see Intelligence page for the breakdown).
   3. Vehicles approaching get a **V2V warning**, slow down and **reroute** (measured on the Analytics page).
   4. A crash is reported → emergency **triaged** (priority P1–P3).
   5. **Dispatch** ranks units: the geographically nearest ambulance is *not* picked, because its shortest route crosses the corroborated hazard; the hazard-aware ETA of another unit is lower. Open **"Why this decision?"** and the "Decision at dispatch time" card.
   6. Unit goes DISPATCHED → ACK → EN_ROUTE → ON_SCENE → RESOLVED; the **emergency corridor** clears vehicles ahead and a simulated green-wave runs.
3. **Digital twin (Vehicles page).** Pick a vehicle: live state, trail, history merged with live telemetry (de-duplicated, ordered by time then sequence).
4. **Sensor Trust & chaos (Simulation Lab).** Inject a faulty sensor → its Sensor Trust Index drops and it no longer corroborates hazards. Run the Chaos Injector (duplicates / late / invalid events) and show the integrity counters: nothing corrupts state.
5. **Performance Center.** Start a stress test; show real measured throughput, p50/p95/p99 processing latency, queue depth, DEGRADED/SATURATED behaviour, event-loop lag, and the *bandwidth saved vs naive full-state broadcast* (labelled as a counterfactual estimate).
6. **History + live (History Explorer).** Choose a vehicle (e.g. `BUS-01`), pick a time window, press *Fetch history*: rows come from MongoDB, then live events keep appending. The counters show history rows, live rows and duplicates ignored. Filter by zone, road segment or event type; export CSV.
7. **Explainable risk (Road Intelligence).** Click a road in *Live risk hotspots*: the score (0–100, band) is broken down into hazard, congestion and recent-report contributions with the formula. Say clearly: it is a heuristic priority, not an accident probability.
8. **Patterns (Analytics).** Show frequent-hazard roads, most reported problems, peak traffic hours and vehicle activity.
9. **Security.** Log in as `fleet@roadmind.dev`: only own fleets' vehicles are visible; `responder@roadmind.dev`: only own unit and HUD.

Fallback if anything misbehaves: Simulation Lab → Reset, then trigger the `combined` scenario directly.
