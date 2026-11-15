# ROADMIND + RESCUEGRID

### Real-Time Road Intelligence & Emergency Response Platform

RoadMind is a real-time vehicle fleet monitoring and road intelligence platform that processes vehicle telemetry, detects road hazards, calculates road risk and provides intelligent emergency response dispatch through RescueGrid.

The system combines real-time vehicle tracking, hazard detection, predictive road intelligence, route optimization and emergency coordination in a unified dashboard.

> **Note:** This is a simulation-based project. The city, vehicles, traffic conditions, emergency dispatch and traffic-signal operations are simulated. The system does not control real vehicles or traffic signals.

WEBSITE LINK - https://roadmind-fq41.onrender.com
---

## 1. Project Overview

RoadMind collects telemetry from simulated vehicles and processes it through a real-time data pipeline.

The platform:
- Monitors vehicle locations and live telemetry.
- Detects road hazards using vehicle observations.
- Correlates reports from multiple vehicles to verify hazards.
- Calculates explainable road risk scores.
- Generates vehicle-to-vehicle (V2V) warnings.
- Provides hazard-aware route optimization.
- Identifies and ranks emergency response units.
- Tracks emergency dispatch and response lifecycle.
- Provides analytics and system performance monitoring.

RescueGrid is the emergency response module integrated into RoadMind.

## 2. Key Features

### Road Intelligence
- Real-time vehicle tracking on an interactive map.
- Vehicle telemetry monitoring.
- Multi-vehicle hazard detection and corroboration.
- Sensor Trust Index for evaluating reporting reliability.
- Road risk heatmap with explainable risk scores.
- V2V hazard warnings and vehicle rerouting.
- Road observation and hazard history.

### RescueGrid – Emergency Response
- Emergency reporting and automatic priority classification.
- Emergency response unit identification.
- Intelligent dispatch based on ETA, suitability, route safety and readiness.
- Explainable unit ranking.
- Emergency assignment and lifecycle tracking.
- Emergency corridor simulation and green-wave visualization.

### Simulation & Analytics
- Synthetic city and road network generation.
- Simulated vehicle movement.
- Traffic and road condition simulation.
- Stress and chaos testing.
- Historical analytics and hazard hotspots.
- Performance monitoring and load testing.

### System & Security
- JWT-based authentication.
- Role-based access control.
- Server-authorized Socket.IO communication rooms.
- API validation and rate limiting.
- Telemetry deduplication and backpressure handling.
- MongoDB persistence.

## 3. Technology Stack

| Component | Technologies |
|---|---|
| Frontend | React.js, Vite, JavaScript |
| Backend | Node.js, Express.js |
| Database | MongoDB, Mongoose |
| Real-time communication | Socket.IO |
| Authentication | JWT, bcrypt |
| Map visualization | Leaflet |
| Analytics visualization | Recharts |
| Testing | Node.js Test Runner, Vitest, Testing Library |
| Deployment | Docker, Docker Compose, Render, Vercel |

## 4. System Architecture

The project follows a full-stack architecture.

1. **Data Generation:** Simulated vehicles generate telemetry events.
2. **Ingestion:** Express APIs receive telemetry from internal and external sources.
3. **Validation:** Events are validated, deduplicated and checked for timestamp consistency.
4. **Processing:** The telemetry pipeline updates vehicle state and derives road observations.
5. **Intelligence:** Hazard detection, confidence calculation and road risk scoring are performed.
6. **Emergency Dispatch:** RescueGrid ranks response units and manages emergency assignments.
7. **Persistence:** Processed events and application data are stored in MongoDB.
8. **Real-Time Broadcasting:** Socket.IO distributes updates to authorized clients.
9. **Visualization:** The React dashboard displays live vehicles, hazards, dispatch information and analytics.

Detailed architecture is available in `docs/architecture.md`.

## 5. Project Structure

```text
roadmind/
│
├── client/                  # React frontend
│   ├── public/
│   ├── src/
│   │   ├── components/      # Reusable UI components
│   │   ├── pages/           # Application pages
│   │   ├── lib/             # State, API and utility logic
│   │   ├── App.jsx
│   │   └── main.jsx
│   └── package.json
│
├── server/                  # Express backend
│   ├── src/
│   │   ├── config/
│   │   ├── middleware/
│   │   ├── models/
│   │   ├── routes/
│   │   ├── services/
│   │   ├── sockets/
│   │   └── utils/
│   ├── test/
│   └── package.json
│
├── simulator/               # Vehicle simulation and load testing
│   ├── loadgen.js
│   ├── clients.js
│   ├── benchmark.js
│   └── smoke.js
│
├── docs/                    # Technical documentation
│   ├── architecture.md
│   ├── api.md
│   ├── demo-script.md
│   └── performance-report.md
│
├── docker-compose.yml
├── render.yaml
├── package.json
├── .env.example
└── README.md
```

## 6. Getting Started

### Prerequisites

Install the following before running the application:

- Node.js 20 or above
- npm
- MongoDB 7 or MongoDB Atlas

Alternatively, Docker and Docker Compose can be used to run the entire application.

### Installation

Clone the repository:

```bash
git clone <YOUR_GITHUB_REPOSITORY_URL>
cd roadmind
```

Install dependencies:

```bash
npm run install:all
```

Configure environment variables:

```bash
cp .env.example .env
```

Update `.env` with your MongoDB connection string and other required configuration.

### Run the application

Start MongoDB separately if you are using a local installation.

Then run:

```bash
npm run dev
```

Open the frontend:

```text
http://localhost:5173
```

The backend runs on port 4000.

### Run using Docker

Alternatively, run the complete application using:

```bash
docker compose up --build
```

Open:

```text
http://localhost:4000
```

## 7. Demo Accounts

When `DEMO_MODE=true`, the application provides the following demo accounts:

| Role | Email | Password |
|---|---|---|
| Admin | admin@roadmind.dev | Admin@123 |
| Dispatcher | dispatcher@roadmind.dev | Dispatch@123 |
| Fleet Manager | fleet@roadmind.dev | Fleet@123 |
| Observer | observer@roadmind.dev | Observer@123 |
| Responder | responder@roadmind.dev | Responder@123 |

These credentials are for local demonstration only. Do not use them in a production deployment.

## 8. Testing

Run backend tests:

```bash
npm --prefix server test
```

Run frontend tests:

```bash
npm --prefix client test
```

Run the end-to-end smoke test against a running server:

```bash
node simulator/smoke.js
```

Run the ingestion benchmark:

```bash
node simulator/benchmark.js
```

## 9. Team Members & Contributions

This project was developed collaboratively by:

| Team Member | Primary Responsibilities |
|---|---|
| **Yash Mangal** | Backend architecture, authentication, telemetry ingestion, validation, database models, road intelligence and hazard detection. |
| **Dhyan Patel** | Frontend development, React components, dashboard, interactive map, analytics visualization, UI design and frontend integration. |
| **Namya Mankad** | Vehicle simulation, road graph and routing, emergency management, RescueGrid dispatch, real-time broadcasting, testing and deployment configuration. |

All team members contributed to system integration, debugging, testing and project development.

## 10. Documentation

For more technical details, refer to:

- `docs/architecture.md` – System architecture and data flow.
- `docs/api.md` – REST API and Socket.IO reference.
- `docs/demo-script.md` – Demonstration workflow.
- `docs/performance-report.md` – Performance testing and results.

## 11. Important Notes

- The city and vehicle movements are simulated.
- Risk scores represent heuristic priority, not actual accident probabilities.
- Emergency dispatch and traffic-signal coordination are simulated.
- A production deployment requires appropriate environment variables, secure credentials and a production MongoDB instance.

---

**RoadMind + RescueGrid**

*Building smarter roads through collective intelligence and intelligent emergency response.*
