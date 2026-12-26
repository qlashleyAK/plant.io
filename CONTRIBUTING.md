# Contributing

Thanks for the interest — plant.io started as a personal aeroponics build and is
open for anyone to self-host, inspect, and extend.

## Ways to Help

- **Bug reports**: open an issue with your host hardware (e.g., Raspberry Pi model),
  sensor/camera setup, relevant service logs (`docker compose logs api`), and
  expected vs. actual behavior.
- **Sensor & hardware support**: Node-RED publishes retained discovery metadata to
  `pio/discovery/<sensor_id>`. Adding a new sensor type only requires a Node-RED
  flow that applies appropriate deadband filtering (`rbe`) and publishes the
  documented discovery shape — the API and dashboard pick it up automatically.
- **Features & fixes**: bug fixes, UI improvements, test coverage, and documentation
  improvements are all welcome.

## Development Workflow

1. Fork the repository and create a feature branch from `main`.
2. Keep changes scoped: one focused feature or fix per pull request.
3. Match the existing code style (strict TypeScript without `any`, clean error
   handling, no stray debug logging or unrelated reformatting).
4. Run the local verification checks before opening a PR:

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

GitHub Actions (`.github/workflows/ci.yml`) runs these checks plus a secret/config
leak scan on every pull request.

## Hardware Safety & Secret Hygiene Rules

- **Never commit secrets or personal config**: no real `.env` files, Cloudflare
  Tunnel tokens, private LAN IPs (`192.168.*`), personal emails, keystores,
  `mosquitto/config/passwd`, or Tuya device dumps.
- **Preserve Node-RED hardware safeguards**: any changes to `nodered/flows.json`
  must keep generic device serials (`-1`), clamped analog ranges, `rbe` deadband
  filtering, strict `ON`/`OFF` command validation, post-confirm telemetry, and the
  misting relay failsafe watchdog.
