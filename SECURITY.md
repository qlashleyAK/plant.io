# Security Policy

## Reporting a Vulnerability

Please report security vulnerabilities **privately** — do not open public GitHub
issues or pull requests for undisclosed security flaws.

1. Open a private report via **GitHub Security Advisories**:
   **Repository -> Security -> Advisories -> Report a vulnerability**.
2. Include a concise description of the affected component, reproduction steps or
   proof-of-concept, potential impact, and any suggested remediation.
3. Please avoid submitting raw automated scanner dumps without verified impact.

### Response Expectations

- **Acknowledgement**: within 3 business days.
- **Triage & status updates**: regular updates as a fix is developed and verified.
- **Coordinated disclosure**: we will credit reporters (if desired) once a fix is
  released and users have had reasonable time to update.

## Supported Versions

Security fixes are applied to the latest `main` branch.

## Hardened Deployment Checklist

- **Use unique, strong secrets in `.env`**: generate random values for `ACCESS_KEY`,
  `SESSION_SECRET`, `MINIO_ROOT_PASSWORD`, and `S3_SECRET_KEY`. Never commit `.env`,
  `.pem`/`.key`/`.keystore`/`.jks` files, `mosquitto/config/passwd`, or Tuya device
  dumps (`devices.json`, `tinytuya.json`, etc.).
- **Keep internal ports on loopback**: by default `docker-compose.yml` binds
  Mosquitto (`1883`), MinIO (`9000`/`9090`), Node-RED (`1880`), and the API (`3001`)
  to `127.0.0.1`, and keeps Mosquitto WebSocket (`9001`) and `camera-*` MJPEG streams
  strictly on the internal Docker network.
- **Enable MQTT authentication before LAN exposure**: `allow_anonymous true` is only
  acceptable while port `1883` is bound to `127.0.0.1`. Before setting
  `MQTT_BIND_ADDR=0.0.0.0`, generate `mosquitto/config/passwd` with `mosquitto_passwd`,
  copy `mosquitto/config/acl.example` to `mosquitto/config/acl`, and set
  `allow_anonymous false`.
- **Use TLS for remote access**: terminate HTTPS via Cloudflare Tunnel (`--profile tunnel`)
  or a TLS reverse proxy, and set `COOKIE_SECURE=true` in `.env`.
- **Rotate compromised tokens immediately**: if a Cloudflare Tunnel token, VAPID private
  key, or session secret is ever exposed, revoke and regenerate it immediately.
- **Hardware safety**: do not re-enable `privileged: true` on Node-RED, and preserve the
  command validation and 120-second misting auto-shutoff watchdog in `nodered/flows.json`.
