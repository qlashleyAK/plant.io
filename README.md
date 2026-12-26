# plant.io

Self-hosted aeroponic monitoring, control, automation, and electronic lab notebook platform. Designed to run on a Raspberry Pi (or any Docker host) alongside Node-RED, collecting telemetry from Phidget devices (and other I2C/GPIO/serial/Modbus sensors) via MQTT, with a modern React PWA dashboard, live aeroponic digital twin, threshold automations, actuator schedules, automated image capture, S3 media storage, optional Ollama AI grow assistant, and structured grow tracking for ML dataset generation.

## Screenshots

| Dashboard & control | Automation & devices | Analysis & operations |
|---|---|---|
| ![Live telemetry](screenshots/telemetry-live.jpg) | ![Automations](screenshots/automations.jpg) | ![Historical analysis](screenshots/historical-analysis.jpg) |
| ![Actuators](screenshots/actuators.jpg) | ![Cameras](screenshots/cameras.jpg) | ![Discovered devices](screenshots/discovered-devices.jpg) |
| ![Aeroponic digital twin](screenshots/aeroponic-digital-twin.jpg) | ![Notifications](screenshots/notifications.jpg) | ![Settings storage and retention](screenshots/settings-storage.jpg) |
| ![Actuator status and pH chart](screenshots/dashboard-actuators-ph-chart.jpg) | | |

<details><summary>Grow management, AI & data</summary>

| Grow protocol | Grow AI assistant | Data export |
|---|---|---|
| ![Actually Lettuce protocol](screenshots/actually-lettuce-protocol.jpg) | ![Actually Lettuce AI assistant](screenshots/actually-lettuce-ai-assistant.jpg) | ![Data export](screenshots/data-export.jpg) |

| Storage and AI/Ollama | Retention policy and maintenance | |
|---|---|---|
| ![Storage and AI/Ollama settings](screenshots/storage-ai-ollama.jpg) | ![Retention policy](screenshots/retention-policy.jpg) | |

</details>

## Architecture

```
┌───────────────┐     ┌──────────────┐     ┌──────────────┐
│   Phidget /   │────▶│   Node-RED   │────▶│  Mosquitto   │
│   Sensors &   │◀────│  (pipelines  │◀────│ MQTT Broker  │
│   Actuators   │     │ + failsafes) │     │ (1883 / 9001)│
└───────────────┘     └──────────────┘     └──────┬───────┘
                                                  │
                       ┌──────────────────────────┼───────────────────┐
                       │                          │                   │
                       ▼                          ▼                   │
                ┌──────────────┐          ┌──────────────┐            │
                │ plant.io API │◀──REST───│ plant.io Web │◀───────────┘
                │ (Express +   │          │  (Nginx +    │ (WS via /mqtt)
                │  SQLite +    │          │  React PWA)  │
                │  Automations)│          └──────▲───────┘
                └──────┬───────┘                 │
                       │                  ┌──────┴───────┐
         ┌─────────────┼───────────┐      │ cloudflared  │ (optional
         ▼             ▼           ▼      │   Tunnel     │  --profile tunnel)
  ┌────────────┐ ┌──────────┐ ┌────────┐  └──────────────┘
  │   MinIO    │ │ Capture  │ │ Ollama │ (optional external AI host)
  │ (S3 media) │ │ Service  │ └────────┘
  └────────────┘ └────▲─────┘
                      │
              ┌───────┴────────┐
              │ camera-plants  │ (optional --profile cameras,
              │ camera-roots   │  internal network only)
              └────────────────┘
```

### Services (Docker Compose)

| Service | Host Port / Profile | Description |
|---|---|---|
| `mosquitto` | `127.0.0.1:1883` (core) | MQTT broker (`9001` WebSocket stays internal behind Nginx `/mqtt`) |
| `minio` | `127.0.0.1:9000`, `127.0.0.1:9090` (core) | S3-compatible object store + admin console for images & exports |
| `nodered` | `127.0.0.1:1880` (core) | Node-RED flow editor with Phidget22 nodes & hardware failsafes (also proxied behind auth at `/nodered/`) |
| `api` | `127.0.0.1:3001` (core) | Express REST API, MQTT subscriber, SQLite persistence, automations, actuator scheduler, Web Push & AI assistant |
| `capture` | internal only (core) | Scheduled & event-triggered image capture from USB/IP/RTSP/MJPEG cameras |
| `web` | `0.0.0.0:${WEB_PORT:-3000}` (core) | Nginx reverse proxy (cookie auth subrequest) + React PWA dashboard |
| `camera-plants` | internal only (`--profile cameras`) | `ustreamer` MJPEG feed for canopy USB webcam |
| `camera-roots` | internal only (`--profile cameras`) | `ustreamer` MJPEG feed for root-zone USB webcam |
| `cloudflared` | outbound only (`--profile tunnel`) | Optional Cloudflare Zero Trust tunnel exposing `web` over HTTPS |

### Auto-Discovery

Node-RED publishes retained messages to `pio/discovery/<sensor_id>` containing sensor/actuator metadata (name, unit, type, gauge config, MQTT topics). Both the API and the React frontend subscribe automatically — new sensors and actuators appear in the dashboard without frontend code changes.

## Quick Start

### Prerequisites

- Docker & Docker Compose v2
- (Optional, on Raspberry Pi) Phidget VINT hub connected over USB and/or V4L2 USB cameras

### 1. Configure environment secrets

```bash
cp .env.example .env
```

Edit `.env` and replace the placeholder secrets:

```bash
# Generate strong random values for ACCESS_KEY, SESSION_SECRET, and MinIO credentials:
openssl rand -hex 24   # -> ACCESS_KEY
openssl rand -hex 32   # -> SESSION_SECRET
openssl rand -hex 20   # -> MINIO_ROOT_PASSWORD and S3_SECRET_KEY (use the same value)

# Optional: generate Web Push VAPID keys for browser notifications:
npx web-push generate-vapid-keys
```

> **Note:** Leave `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` and `OLLAMA_HOST` empty for local development if you do not need Web Push or AI reviews yet.

### 2. Start the stack

Core services (dashboard, API, MQTT, MinIO, Node-RED, capture):

```bash
docker compose up -d
```

With optional USB cameras (`CAMERA_PLANTS_DEVICE` / `CAMERA_ROOTS_DEVICE` configured in `.env`):

```bash
docker compose --profile cameras up -d
```

With optional Cloudflare Tunnel (`CLOUDFLARE_TUNNEL_TOKEN` configured in `.env`):

```bash
docker compose --profile tunnel up -d
```

Or combine both profiles:

```bash
docker compose --profile cameras --profile tunnel up -d
```

### 3. Open the services

- **Dashboard**: `http://localhost:3000` (sign in with `ACCESS_KEY` from `.env`)
- **Node-RED**: `http://localhost:3000/nodered/` (authenticated via Nginx) or `http://127.0.0.1:1880` locally
- **MinIO Console**: `http://127.0.0.1:9090` (credentials from `.env`)

### Local Development (without Docker)

Run Mosquitto on `:1883` and MinIO on `:9000`, export the required variables from `.env`, then start the Node services:

```bash
# Terminal 1: API
cd api && npm ci && npm run dev

# Terminal 2: Web
cd web && npm ci && npm run dev

# Terminal 3: Capture service
cd capture && npm ci && npm run dev
```

## Features

### Real-Time Dashboard & Auto-Discovery
- Auto-discovered sensor gauges with color-coded threshold bands and live WebSocket updates
- Actuator status tiles and interactive relay controls
- Click any sensor to inspect time-series charts across 30m, 1h, 6h, 24h, and 7d windows
- Automatic MQTT WebSocket reconnection behind Nginx authentication

### Aeroponic Digital Twin
- Interactive visual schematic mapping live reservoir level, circuit pressure, pH, solution temperature, tent climate, misting relays, aeration pumps, and return flow onto your physical system

### Actuator Control, Schedules & Hardware Safety
- Manual relay overrides and repeating misting / pump schedules (interval & duty-cycle scheduling)
- Node-RED command router enforces strict topic/payload validation (`ON`/`OFF` only), confirms Phidget hardware writes before publishing retained state telemetry, logs hardware faults via `catch` nodes, and arms an independent **120-second continuous-ON failsafe watchdog** on `mister1` and `mister2`

### Automations
- Rule engine evaluating live telemetry thresholds with cooldown windows
- Actions include MQTT actuator commands, on-demand camera capture triggers, and in-app/push alerts

### Historical Analysis
- Multi-sensor overlay charts with preset ranges (1h → 90d) and custom date pickers
- Auto-scaling aggregation resolution (raw → minute → hour → day) with min/max bands
- One-click CSV export from any chart view

### Automated Image Capture & Camera Streams
- Supports USB webcams (`camera-plants` / `camera-roots` via `ustreamer`), IP cameras, RTSP streams, and MJPEG feeds
- Per-camera capture schedules linked to active grows, stored in MinIO S3 with MQTT capture events

### Lab Notebook (Grow Manager)
- Track grows with strain, medium, protocol phases (e.g., Germination → Vegetative → Harvest), scheduled timepoints, structured measurements, free-form observations, and attached media galleries

### AI Grow Assistant (Optional Ollama Integration)
- Connects to a self-hosted Ollama instance (`OLLAMA_HOST`, `OLLAMA_MODEL`, `OLLAMA_TEXT_MODEL`)
- Vision analysis of plant/root captures combined with live telemetry and grow history
- Interactive assistant with structured action proposals for review before execution

### Push Notifications
- Real-time in-app notification feed over MQTT (`pio/notifications`)
- Optional Web Push (VAPID) notifications delivered via the PWA service worker

### Storage & Retention Management
- Storage usage breakdown across SQLite telemetry and MinIO S3 media buckets
- Configurable retention policies and on-demand database maintenance / pruning

### Data Export for ML Pipelines
- **Telemetry CSV**: sensor readings with timestamps, filterable by sensor and date range
- **Full Dataset**: combined telemetry + grow timepoint measurements
- **Media Manifest**: inventory of captures with S3 keys, camera IDs, timestamps, and grow linkage

### Mobile App & Android TWA
- **Expo Mobile App (`mobile/`)**: React Native client with live telemetry, controls, and push notifications
- **Android TWA (`twa/`)**: Fullscreen Trusted Web Activity wrapper powered by `androidbrowserhelper` (see [twa/README.md](twa/README.md))

## MQTT Topic Convention

```
airoponic/telemetry/<sensor_id>/<measurement>  # Retained sensor readings & confirmed actuator state
airoponic/command/<actuator_id>/set            # Actuator control commands ("ON" / "OFF")
pio/discovery/<device_id>                      # Retained auto-discovery configs
pio/status/<service>                           # Retained online/offline LWT status
pio/notifications                              # Automation / AI / system alerts
pio/capture/trigger                            # On-demand image capture trigger
pio/capture/<camera_id>                        # Capture completion events
```

## Adding New Sensors

1. Wire the sensor in Node-RED (using `rbe` deadband filtering to avoid database flooding)
2. Publish readings to `airoponic/telemetry/<your_sensor>/<metric>` via `pio_telemetry_mqtt`
3. Add a discovery entry to the `plant.io Discovery` tab function node
4. Deploy — the API and dashboard pick up the new sensor automatically

## Security Posture

- **Loopback-by-default internal ports**: `mosquitto` (`1883`), `minio` (`9000`/`9090`), `nodered` (`1880`), and `api` (`3001`) bind to `127.0.0.1` on the host; `web` (`3000`) is the authenticated entrypoint.
- **Zero unauthenticated camera or WebSocket exposure**: `mosquitto` port `9001` and `camera-*` MJPEG streams (`8080`) stay strictly on the internal Docker network.
- **Non-privileged Node-RED**: runs with `no-new-privileges:true` and scoped USB device access (`device_cgroup_rules`) instead of `privileged: true`.
- **Mosquitto Auth & ACLs**: see `mosquitto/config/mosquitto.conf` and `mosquitto/config/acl.example` to enable `password_file` and least-privilege topic ACLs before exposing port `1883` to your LAN.
- **No committed secrets**: `.env`, keystores, certificates, `mosquitto/config/passwd`, and Tuya dumps are gitignored and checked in CI. See [SECURITY.md](SECURITY.md) for deployment hardening and vulnerability reporting.

## Testing & Verification

```bash
# API
cd api && npm ci && npm run typecheck && npm run build && npm test

# Capture
cd capture && npm ci && npm run typecheck && npm run build && npm test

# Web
cd web && npm ci && npm run typecheck && npm run build && npm test

# Mobile
cd mobile && npm ci && npm run typecheck

# Infrastructure & flows
bash -n camera/entrypoint.sh nodered/entrypoint.sh
node -e "JSON.parse(require('fs').readFileSync('nodered/flows.json','utf8'))"
docker compose --env-file .env.example config --quiet
```

## File Structure

```
├── docker-compose.yml               # Core services + optional cameras & tunnel profiles
├── .env.example                     # Documented environment template
├── .github/workflows/ci.yml         # Secret scan, typecheck, build, test & infra CI
├── mosquitto/config/
│   ├── mosquitto.conf               # MQTT & WebSocket broker config
│   └── acl.example                  # Least-privilege MQTT ACL template
├── nodered/
│   ├── Dockerfile                   # Pinned Node-RED image with Phidget22 & smooth nodes
│   ├── entrypoint.sh                # First-boot flow seeding (preserves user edits)
│   └── flows.json                   # Telemetry pipelines, discovery & safety failsafes
├── api/src/
│   ├── index.ts                     # Express server & health endpoint
│   ├── database.ts                  # SQLite schema & migrations
│   ├── mqtt.ts                      # MQTT subscriber & telemetry ingestion
│   ├── automations.ts               # Threshold automation engine
│   ├── scheduler.ts                 # Actuator interval/duty scheduler
│   ├── ai-review.ts                 # Optional Ollama vision/text review worker
│   ├── push.ts                      # Web Push (VAPID) delivery
│   ├── storage.ts                   # Storage stats & retention maintenance
│   ├── s3.ts                        # MinIO / S3 client utilities
│   └── routes/                      # REST endpoints (auth, sensors, grows, cameras, ai, etc.)
├── capture/src/index.ts             # Scheduled & triggered camera capture service
├── camera/                          # ustreamer USB webcam container (optional profile)
├── web/
│   ├── nginx.conf                   # Auth subrequest reverse proxy (API, MQTT WS, Node-RED)
│   └── src/                         # React PWA (Dashboard, Digital Twin, History, AI, Lab Notebook)
├── mobile/                          # Expo React Native mobile app
├── twa/                             # Android Trusted Web Activity wrapper
└── data/                            # Persistent SQLite volume (gitignored)
```
