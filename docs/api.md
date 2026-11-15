# API reference

Base URL `http://localhost:4000/api`. JSON everywhere. Auth: `Authorization: Bearer <JWT>` (from `POST /auth/login`) except the telemetry ingest endpoints, which use an API key. Errors: `{ "error": "<Name>", "message": "<human text>" }`.

Roles: `ADMIN`, `DISPATCHER`, `FLEET_MANAGER`, `OBSERVER`, `RESPONDER`. Fleet managers only see vehicles of their own fleets (other fleets' vehicles return **404**, not 403, so existence does not leak); responders only see their own unit.

## Auth & users
| Method | Path | Access | Notes |
|---|---|---|---|
| POST | /auth/login | public (rate-limited) | `{email,password}` → `{token,user}`; input is schema-validated (NoSQL-injection objects rejected) |
| POST | /auth/register | disabled unless `ALLOW_REGISTRATION=true` | |
| GET | /auth/me | any | |
| GET | /auth/demo-accounts | public, only when `DEMO_MODE=true` | |
| GET/POST/PATCH | /users, /users/:id | ADMIN | manage users, roles, fleets |

## Telemetry
| Method | Path | Access | Notes |
|---|---|---|---|
| POST | /telemetry/ingest | `x-source-id` + `x-api-key` (or ADMIN JWT) | one event |
| POST | /telemetry/ingest/batch | same | `{"events":[...]}` max `MAX_BATCH_EVENTS` (5000) → 413 above |
| GET | /telemetry/history | any (scoped by role) | filters: `vehicleId, fleetId, eventType, zone (Z-x-y), edgeId, from, to, incidentId`; paging: `limit` (≤5000), `skip`, `order` |

Event wire format:
```json
{ "eventId":"ev-1", "sourceId":"external-gw", "vehicleId":"V-1", "eventType":"TELEMETRY",
  "timestamp":1760000000000, "sequenceNumber":42,
  "payload":{"lat":40.7,"lon":-74.0,"speed":38,"heading":90,"accel":0.2,"brake":0,"temp":84,"vib":0.1,"fuel":70,"status":"MOVING"} }
```
`eventType`: TELEMETRY, HARSH_BRAKE, ROUGH_ROAD, IMPACT, STATUS_CHANGE, SLOW_TRAFFIC, EMERGENCY, SOS, FAULT, HEARTBEAT. IMPACT/EMERGENCY/SOS/STATUS_CHANGE/FAULT are *critical* and are never shed.

Response `202`: `{accepted, rejected, reasons:{code:count}}`. Per-event rejection codes: `bad_*` (validation), `duplicate` (same `sourceId|eventId`), `too_late`, `future`, `rate_limited`, `queue_full`, `source_mismatch`. **429 + `Retry-After`** when nothing could be accepted because of rate-limit/saturation.

## Vehicles
`GET /vehicles` (filters `kind, fleetId`), `GET /vehicles/:id` (live state + digital-twin data), `GET /vehicles/:id/history`.

## Hazards (RoadMind)
`GET /hazards`, `GET /hazards/:id` (contributing observations, confidence breakdown, transitions), `GET /hazards/analytics`, `POST /hazards/:id/acknowledge` and `/resolve` (ADMIN, DISPATCHER).

## Emergencies & dispatch (RescueGrid, simulated)
| Method | Path | Access |
|---|---|---|
| POST | /emergencies | ADMIN, DISPATCHER — triage: priority, severity, casualties, location |
| GET | /emergencies, /emergencies/:id | staff + responder (scoped) |
| PATCH | /emergencies/:id/status | ADMIN, DISPATCHER (cancel/resolve) |
| GET | /dispatch/candidates?emergencyId= | ranked units with score breakdown, ETA, route hazards, alternatives, "why" |
| POST | /dispatch/assign | `{emergencyId, vehicleId, overrideReason?}` — duplicate → 409; override is audited |
| GET | /dispatch/assignments, /dispatch/units | |
| PATCH | /dispatch/:id/status | ACK / EN_ROUTE / ON_SCENE / RESOLVED; illegal transitions → 409; RESPONDER only for their own assignment |

## Simulation, analytics, ops
`GET /city`, `GET /health`, `GET /metrics` (ADMIN/DISPATCHER/OBSERVER), `POST /metrics/reset` (ADMIN).
`/simulation/*` (ADMIN to mutate): `status, start, pause, resume, reset[?hard=true], config, spawn, fault, scenarios, scenarios/:name/trigger, scenarios/cancel, world, stress/start, stress/stop, stress/result`.
`/analytics/*`: `overview, traffic, hazards, emergencies, fleets`, and **`patterns`** (query `rangeMs`, `tzOffsetMin`): hazard hotspots by road segment, hazards by hour, traffic by hour with the peak-congestion hour, most reported problem kinds.

**`GET /risk/:edgeId`** (any authenticated user): explainable risk for a road segment — `{score 0-100, band, meaning, formula, components{hazardRisk,congestion,recentReportHeat}, contributions[], bands}`. The score is a heuristic priority, never an accident probability.

## Socket.IO
Connect with `io(url,{auth:{token}})`. The JWT is verified in the handshake; a client may then `subscribe` to rooms, **each request is authorised server-side** (role + fleet/unit scope) — unauthorised rooms are refused, not merely hidden in the UI.

Rooms: `city:overview`, `zone:Z-x-y` (4×4 grid), `fleet:<id>`, `vehicle:<id>`, `dispatch:operations`, `responder:<id>`, `incident:<id>`, `metrics:live`.

Server→client events (compact arrays on hot paths):
- `vehicle:positions {t, z, r:[[id,lat,lon,speed,heading,statusCode,seq,kindCode]]}` — only dirty vehicles, per zone
- `telemetry:batch` rows `[id,lat,lon,speed,heading,status,seq,accel,temp,vib,fuel,brake,ts]` (vehicle/fleet rooms)
- `risk:update {t, e:[[edgeId,risk,congestion,trend,kind]]}`
- `hazard:*`, `warning:issued`, `vehicle:alert`, `route:updated`, `corridor:update`
- `emergency:created|updated|assigned`, `dispatch:updated`, `scenario:step`, `timeline`, `simulation:status|reset`, `stress:finished`
Client→server: `subscribe`, `unsubscribe`, `client:stats` (render fps/latency for the Performance Center), `ping:rtt`.
