import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';

type IndexModule = typeof import('../src/index');
type DatabaseModule = typeof import('../src/database');
type AuthModule = typeof import('../src/routes/auth');
type AutomationsModule = typeof import('../src/automations');
type SchedulerModule = typeof import('../src/scheduler');
type MqttModule = typeof import('../src/mqtt');
type ValidationModule = typeof import('../src/utils/validation');
type LlmModule = typeof import('../src/llm');

const TEST_ACCESS_KEY = 'test-access-key-routes-suite-987654';
const TEST_SESSION_SECRET = 'test-session-secret-routes-suite-abcdef0123456789';

let indexMod: IndexModule;
let database: DatabaseModule;
let authMod: AuthModule;
let automationsMod: AutomationsModule;
let schedulerMod: SchedulerModule;
let mqttMod: MqttModule;
let validationMod: ValidationModule;
let llmMod: LlmModule;

let server: http.Server;
let baseUrl = '';
let authToken = '';

interface ApiResponse<T = Record<string, unknown>> {
  status: number;
  headers: Headers;
  body: T;
  text: string;
}

async function apiRequest<T = Record<string, unknown>>(
  pathname: string,
  options: {
    method?: string;
    body?: unknown;
    token?: string;
    cookie?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<ApiResponse<T>> {
  const headers: Record<string, string> = { ...(options.headers || {}) };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  if (options.cookie) {
    headers.Cookie = options.cookie;
  }

  let bodyStr: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    bodyStr = JSON.stringify(options.body);
  }

  const res = await fetch(`${baseUrl}${pathname}`, {
    method: options.method || 'GET',
    headers,
    body: bodyStr,
  });

  const text = await res.text();
  let parsed: unknown = null;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  return {
    status: res.status,
    headers: res.headers,
    body: parsed as T,
    text,
  };
}

function extractSessionCookie(headers: Headers): { rawHeader: string; pair: string } {
  const setCookieList =
    typeof headers.getSetCookie === 'function'
      ? headers.getSetCookie()
      : [headers.get('set-cookie') || ''].filter(Boolean);

  const rawHeader = setCookieList.find((c) => c.startsWith(`${authMod.COOKIE_NAME}=`)) || '';
  const pair = rawHeader.split(';')[0] || '';
  return { rawHeader, pair };
}

async function fetchBearerToken(): Promise<string> {
  const res = await apiRequest<{ ok: boolean; token?: string }>('/api/auth/login', {
    method: 'POST',
    headers: { 'X-Auth-Mode': 'token' },
    body: { key: TEST_ACCESS_KEY },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(typeof res.body.token, 'string');
  return res.body.token!;
}

function resetInMemoryState(): void {
  database.closeDb();
  process.env.DATABASE_PATH = ':memory:';
  database.getDb();
  automationsMod.invalidateAutomationCache();
  automationsMod.clearSustainedState();
  mqttMod.invalidateActiveGrowCache();
  schedulerMod.resetActuatorStates();
  schedulerMod.reloadSchedules();
  llmMod.clearAiDiscoveryCache();
}

before(async () => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_PATH = ':memory:';
  process.env.ACCESS_KEY = TEST_ACCESS_KEY;
  process.env.SESSION_SECRET = TEST_SESSION_SECRET;
  process.env.DISABLE_RATE_LIMIT = '1';
  delete process.env.AI_BASE_URL;
  delete process.env.AI_API_KEY;
  delete process.env.AI_PROVIDER;
  delete process.env.AI_MODEL;
  delete process.env.AI_TEXT_MODEL;
  delete process.env.OPENAI_BASE_URL;
  delete process.env.OPENAI_API_KEY;
  delete process.env.OLLAMA_HOST;
  delete process.env.OLLAMA_MODEL;
  delete process.env.OLLAMA_TEXT_MODEL;

  indexMod = await import('../src/index');
  database = await import('../src/database');
  authMod = await import('../src/routes/auth');
  automationsMod = await import('../src/automations');
  schedulerMod = await import('../src/scheduler');
  mqttMod = await import('../src/mqtt');
  validationMod = await import('../src/utils/validation');
  llmMod = await import('../src/llm');

  database.getDb();
  const app = indexMod.createApp();
  server = app.listen(0, '127.0.0.1');

  await new Promise<void>((resolve, reject) => {
    server.once('listening', () => resolve());
    server.once('error', (err) => reject(err));
  });

  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
  authToken = await fetchBearerToken();
});

after(async () => {
  if (server) {
    const closePromise = new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
    await closePromise;
  }
  schedulerMod.stopScheduler();
  automationsMod.stopTimepointChecker();
  authMod.clearRevokedTokensForTest();
  database.closeDb();
});

describe('1. Health & Security Headers', () => {
  beforeEach(() => {
    resetInMemoryState();
  });

  it('GET /api/health succeeds unauthenticated with defensive headers and omits X-Powered-By', async () => {
    const res = await apiRequest<{
      status: string;
      db: string;
      mqtt: string;
      uptime_seconds: number;
      timestamp: string;
    }>('/api/health');

    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'ok');
    assert.equal(res.body.db, 'ok');
    assert.equal(typeof res.body.uptime_seconds, 'number');
    assert.equal(typeof res.body.timestamp, 'string');

    assert.equal(res.headers.get('x-powered-by'), null);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN');
  });

  it('rejects unauthenticated requests to protected routes with 401', async () => {
    const sensorsRes = await apiRequest('/api/sensors');
    assert.equal(sensorsRes.status, 401);

    const growsRes = await apiRequest('/api/grows');
    assert.equal(growsRes.status, 401);
  });
});

describe('2. Auth (/login, /verify, /logout, rate limiter)', () => {
  it('rejects wrong access key with 401', async () => {
    const res = await apiRequest('/api/auth/login', {
      method: 'POST',
      body: { key: 'definitely-not-the-right-key' },
    });
    assert.equal(res.status, 401);
  });

  it('web mode login sets HttpOnly pio_session cookie without leaking token in JSON body, and logout revokes it', async () => {
    const loginRes = await apiRequest<{ ok: boolean; token?: string }>('/api/auth/login', {
      method: 'POST',
      body: { key: TEST_ACCESS_KEY },
    });

    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.body.ok, true);
    assert.equal('token' in loginRes.body, false, 'Web login must not leak raw token in JSON body');

    const { rawHeader, pair } = extractSessionCookie(loginRes.headers);
    assert.ok(pair.startsWith('pio_session='), 'Expected pio_session cookie to be set');
    assert.match(rawHeader, /httponly/i, 'Session cookie must have HttpOnly attribute');

    const verifyOk = await apiRequest('/api/auth/verify', { cookie: pair });
    assert.equal(verifyOk.status, 200);

    const logoutRes = await apiRequest('/api/auth/logout', {
      method: 'POST',
      cookie: pair,
    });
    assert.equal(logoutRes.status, 200);

    // Reusing the revoked cookie immediately returns 401.
    const verifyAfterLogout = await apiRequest('/api/auth/verify', { cookie: pair });
    assert.equal(verifyAfterLogout.status, 401);
  });

  it('mobile token mode returns Bearer token that authenticates routes and is immediately revoked on logout', async () => {
    const loginRes = await apiRequest<{ ok: boolean; token?: string }>('/api/auth/login', {
      method: 'POST',
      headers: { 'X-Auth-Mode': 'token' },
      body: { key: TEST_ACCESS_KEY },
    });

    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.body.ok, true);
    assert.equal(typeof loginRes.body.token, 'string');
    const mobileToken = loginRes.body.token!;
    assert.ok(mobileToken.length > 0);

    const verifyOk = await apiRequest('/api/auth/verify', { token: mobileToken });
    assert.equal(verifyOk.status, 200);

    const sensorsOk = await apiRequest('/api/sensors', { token: mobileToken });
    assert.equal(sensorsOk.status, 200);

    const logoutRes = await apiRequest('/api/auth/logout', {
      method: 'POST',
      token: mobileToken,
    });
    assert.equal(logoutRes.status, 200);

    // Reusing the revoked Bearer token immediately returns 401.
    const verifyRevoked = await apiRequest('/api/auth/verify', { token: mobileToken });
    assert.equal(verifyRevoked.status, 401);

    const sensorsRevoked = await apiRequest('/api/sensors', { token: mobileToken });
    assert.equal(sensorsRevoked.status, 401);
  });

  it('rate-limits rapid bad login attempts (>10) with 429 and Retry-After header', async () => {
    const prevDisable = process.env.DISABLE_RATE_LIMIT;
    delete process.env.DISABLE_RATE_LIMIT;
    const isolatedIp = '203.0.113.99';

    try {
      for (let i = 0; i < 10; i++) {
        const res = await apiRequest('/api/auth/login', {
          method: 'POST',
          headers: { 'X-Forwarded-For': isolatedIp },
          body: { key: 'bad-key' },
        });
        assert.equal(res.status, 401, `Attempt ${i + 1} should return 401`);
      }

      const throttled = await apiRequest('/api/auth/login', {
        method: 'POST',
        headers: { 'X-Forwarded-For': isolatedIp },
        body: { key: 'bad-key' },
      });
      assert.equal(throttled.status, 429);

      const retryAfter = throttled.headers.get('retry-after');
      assert.ok(retryAfter !== null, 'Expected Retry-After header on 429 response');
      assert.ok(Number(retryAfter) >= 1, 'Retry-After should be a positive number of seconds');
    } finally {
      if (prevDisable === undefined) {
        delete process.env.DISABLE_RATE_LIMIT;
      } else {
        process.env.DISABLE_RATE_LIMIT = prevDisable;
      }
    }
  });
});

describe('3. Actuators & Schedules Safety', () => {
  beforeEach(() => {
    resetInMemoryState();
    const db = database.getDb();
    db.prepare(`
      INSERT INTO sensors (id, name, type, unit, topic, command_topic)
      VALUES
        ('sensor-temp', 'Tent Temp', 'sensor', '°C', 'airoponic/telemetry/temp', NULL),
        ('act-pump', 'Mist Pump', 'actuator', '', 'airoponic/telemetry/pump', 'pio/cmd/pump'),
        ('act-no-topic', 'Unwired Relay', 'actuator', '', 'airoponic/telemetry/relay', NULL)
    `).run();
  });

  it('POST /api/actuators/:id/command rejects invalid states with 400 and never coerces OFF/false to ON', async () => {
    assert.equal(validationMod.parseBinaryState('OFF'), 'OFF');
    assert.equal(validationMod.parseBinaryState('false'), 'OFF');

    for (const badState of ['maybe', null, '', 2]) {
      const res = await apiRequest('/api/actuators/act-pump/command', {
        method: 'POST',
        token: authToken,
        body: { state: badState },
      });
      assert.equal(res.status, 400, `Expected 400 for invalid state ${String(badState)}`);
    }

    // Valid OFF / "false" states pass validation (reaching actuator/MQTT checks cleanly, never 400 state error).
    for (const offState of ['OFF', 'false', false, 0]) {
      const res = await apiRequest<{ error: string }>('/api/actuators/act-pump/command', {
        method: 'POST',
        token: authToken,
        body: { state: offState },
      });
      assert.equal(res.status, 503, `Expected 503 (MQTT offline) after valid state ${String(offState)}`);
      assert.match(res.body.error, /MQTT not connected/i);
    }

    // Actuator with missing command_topic returns 400 specifically about command topic.
    const noTopicRes = await apiRequest<{ error: string }>('/api/actuators/act-no-topic/command', {
      method: 'POST',
      token: authToken,
      body: { state: 'OFF' },
    });
    assert.equal(noTopicRes.status, 400);
    assert.match(noTopicRes.body.error, /command topic/i);
  });

  it('schedules CRUD validates bounds & actuator type, joins actuator_name, preserves enabled on PUT, and returns 204/404 on DELETE', async () => {
    // Reject interval_seconds: 0
    const badInterval = await apiRequest('/api/schedules', {
      method: 'POST',
      token: authToken,
      body: { actuator_id: 'act-pump', name: 'Bad Interval', interval_seconds: 0, on_seconds: 0 },
    });
    assert.equal(badInterval.status, 400);

    // Reject on_seconds > interval_seconds
    const badDuty = await apiRequest('/api/schedules', {
      method: 'POST',
      token: authToken,
      body: { actuator_id: 'act-pump', name: 'Bad Duty', interval_seconds: 30, on_seconds: 45 },
    });
    assert.equal(badDuty.status, 400);

    // Reject sensor with type='sensor'
    const badTarget = await apiRequest('/api/schedules', {
      method: 'POST',
      token: authToken,
      body: { actuator_id: 'sensor-temp', name: 'Sensor Not Actuator', interval_seconds: 30, on_seconds: 5 },
    });
    assert.equal(badTarget.status, 400);

    // Accept valid actuator schedule (201) with joined actuator_name and enabled=false -> 0
    const createRes = await apiRequest<{
      id: string;
      name: string;
      actuator_name: string;
      enabled: number;
      interval_seconds: number;
      on_seconds: number;
    }>('/api/schedules', {
      method: 'POST',
      token: authToken,
      body: {
        actuator_id: 'act-pump',
        name: 'Root Mist',
        interval_seconds: 60,
        on_seconds: 5,
        enabled: false,
      },
    });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.body.actuator_name, 'Mist Pump');
    assert.equal(createRes.body.enabled, 0);

    // PUT omitting enabled preserves enabled=0
    const updateRes = await apiRequest<{
      id: string;
      name: string;
      enabled: number;
      on_seconds: number;
    }>(`/api/schedules/${createRes.body.id}`, {
      method: 'PUT',
      token: authToken,
      body: { name: 'Root Mist Updated', on_seconds: 10 },
    });
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.body.name, 'Root Mist Updated');
    assert.equal(updateRes.body.on_seconds, 10);
    assert.equal(updateRes.body.enabled, 0, 'PUT omitting enabled must preserve enabled=0');

    // DELETE returns 204, second DELETE returns 404
    const delFirst = await apiRequest(`/api/schedules/${createRes.body.id}`, {
      method: 'DELETE',
      token: authToken,
    });
    assert.equal(delFirst.status, 204);

    const delSecond = await apiRequest(`/api/schedules/${createRes.body.id}`, {
      method: 'DELETE',
      token: authToken,
    });
    assert.equal(delSecond.status, 404);
  });
});

describe('4. Cameras SSRF & Bounds', () => {
  beforeEach(() => {
    resetInMemoryState();
  });

  it('blocks SSRF/file/flag camera URLs and enforces USB device_index and capture schedule bounds', async () => {
    const blockedUrls = [
      'file:///etc/passwd',
      'http://minio:9000/',
      'http://127.0.0.1:3001/',
      '-o/tmp/pwn',
    ];

    for (const url of blockedUrls) {
      const res = await apiRequest('/api/cameras', {
        method: 'POST',
        token: authToken,
        body: { name: 'Blocked Cam', type: 'ip', url },
      });
      assert.equal(res.status, 400, `Expected 400 for blocked camera URL: ${url}`);
    }

    // Allows camera-plants service URL
    const plantsCam = await apiRequest<{ id: string; url: string }>('/api/cameras', {
      method: 'POST',
      token: authToken,
      body: {
        name: 'Plants Cam',
        type: 'ip',
        url: 'http://camera-plants:8080/snapshot',
      },
    });
    assert.equal(plantsCam.status, 201);
    assert.equal(plantsCam.body.url, 'http://camera-plants:8080/snapshot');

    // Allows valid USB camera with device_index: 0
    const usbCam = await apiRequest<{ id: string; device_index: number; url: string | null }>(
      '/api/cameras',
      {
        method: 'POST',
        token: authToken,
        body: { name: 'USB Root Cam', type: 'usb', device_index: 0 },
      },
    );
    assert.equal(usbCam.status, 201);
    assert.equal(usbCam.body.device_index, 0);
    assert.equal(usbCam.body.url, null);

    // Rejects invalid device_index: -1
    const badUsb = await apiRequest('/api/cameras', {
      method: 'POST',
      token: authToken,
      body: { name: 'Bad USB Cam', type: 'usb', device_index: -1 },
    });
    assert.equal(badUsb.status, 400);

    // Rejects capture schedule interval_seconds: 2 (minimum is 10)
    const badSched = await apiRequest(`/api/cameras/${plantsCam.body.id}/schedules`, {
      method: 'POST',
      token: authToken,
      body: { interval_seconds: 2 },
    });
    assert.equal(badSched.status, 400);

    // Accepts valid capture schedule interval_seconds: 60
    const okSched = await apiRequest(`/api/cameras/${plantsCam.body.id}/schedules`, {
      method: 'POST',
      token: authToken,
      body: { interval_seconds: 60 },
    });
    assert.equal(okSched.status, 201);
  });
});

describe('5. Automations Validation', () => {
  beforeEach(() => {
    resetInMemoryState();
    const db = database.getDb();
    db.prepare(`
      INSERT INTO sensors (id, name, type, unit, topic, command_topic)
      VALUES
        ('sensor-ec', 'Reservoir EC', 'sensor', 'mS/cm', 'airoponic/telemetry/ec', NULL),
        ('act-fan', 'Exhaust Fan', 'actuator', '', 'airoponic/telemetry/fan', 'pio/cmd/fan')
    `).run();
  });

  it('rejects unregistered mqtt_command topic and persists cooldown_seconds=0 and boolean enabled=false cleanly', async () => {
    const badTopic = await apiRequest('/api/automations', {
      method: 'POST',
      token: authToken,
      body: {
        name: 'Rogue Command',
        sensor_id: 'sensor-ec',
        operator: '>',
        threshold: 2.5,
        actions: [{ type: 'mqtt_command', topic: 'evil/unregistered/topic', payload: 'ON' }],
      },
    });
    assert.equal(badTopic.status, 400);

    const validRes = await apiRequest<{
      id: string;
      cooldown_seconds: number;
      enabled: number;
      actions: string;
    }>('/api/automations', {
      method: 'POST',
      token: authToken,
      body: {
        name: 'Fan Control',
        sensor_id: 'sensor-ec',
        operator: '>',
        threshold: 2.5,
        cooldown_seconds: 0,
        enabled: false,
        actions: [{ type: 'mqtt_command', topic: 'pio/cmd/fan', payload: 'ON' }],
      },
    });

    assert.equal(validRes.status, 201);
    assert.equal(validRes.body.cooldown_seconds, 0, 'cooldown_seconds: 0 must not fall back to 300');
    assert.equal(validRes.body.enabled, 0, 'boolean enabled: false must be coerced to SQLite 0');

    const getRes = await apiRequest<{ cooldown_seconds: number; enabled: number }>(
      `/api/automations/${validRes.body.id}`,
      { token: authToken },
    );
    assert.equal(getRes.status, 200);
    assert.equal(getRes.body.cooldown_seconds, 0);
    assert.equal(getRes.body.enabled, 0);
  });
});

describe('6. Grows, Phases, Templates & Timepoints', () => {
  beforeEach(() => {
    resetInMemoryState();
  });

  it('validates check_times, enforces template grow scoping, guards default-protocol with 409, generates UTC timepoints, and handles partial timepoint updates & data zero preservation', async () => {
    // Use tomorrow UTC as start_date so all generated timepoints are strictly past the 24h cutoff.
    const day0Date = new Date(Date.now() + 86_400_000);
    const day1Date = new Date(day0Date.getTime() + 86_400_000);
    const day0Iso = day0Date.toISOString().slice(0, 10);
    const day1Iso = day1Date.toISOString().slice(0, 10);

    const growARes = await apiRequest<{ id: string }>('/api/grows', {
      method: 'POST',
      token: authToken,
      body: { name: 'Grow Alpha', start_date: day0Iso, status: 'active' },
    });
    assert.equal(growARes.status, 201);
    const growAId = growARes.body.id;

    const growBRes = await apiRequest<{ id: string }>('/api/grows', {
      method: 'POST',
      token: authToken,
      body: { name: 'Grow Beta', start_date: day0Iso, status: 'active' },
    });
    assert.equal(growBRes.status, 201);
    const growBId = growBRes.body.id;

    // Rejects invalid check_times ['25:00']
    const badPhase = await apiRequest(`/api/grows/${growAId}/phases`, {
      method: 'POST',
      token: authToken,
      body: {
        name: 'Bad Phase',
        start_day: 0,
        end_day: 1,
        check_times: ['25:00'],
      },
    });
    assert.equal(badPhase.status, 400);

    // Create valid phase on Grow A (days 0..1, two UTC check times per day -> 4 slots)
    const phaseARes = await apiRequest<{ id: string }>(`/api/grows/${growAId}/phases`, {
      method: 'POST',
      token: authToken,
      body: {
        name: 'Seedling',
        start_day: 0,
        end_day: 1,
        check_times: ['08:00', '20:30'],
      },
    });
    assert.equal(phaseARes.status, 201);
    const phaseAId = phaseARes.body.id;

    // Create template on Grow A's phase
    const requiredChecks = [{ field_name: 'pH', field_type: 'number', unit: 'pH' }];
    const tplARes = await apiRequest<{ id: string }>(
      `/api/grows/${growAId}/phases/${phaseAId}/templates`,
      {
        method: 'POST',
        token: authToken,
        body: {
          title: 'Daily Measurement',
          type: 'measurement',
          required_checks: requiredChecks,
        },
      },
    );
    assert.equal(tplARes.status, 201);
    const tplAId = tplARes.body.id;

    // Parent-child grow scoping: accessing/modifying Grow A's phase/template under Grow B returns 404
    const crossGet = await apiRequest(`/api/grows/${growBId}/phases/${phaseAId}/templates`, {
      token: authToken,
    });
    assert.equal(crossGet.status, 404);

    const crossPut = await apiRequest(`/api/grows/${growBId}/templates/${tplAId}`, {
      method: 'PUT',
      token: authToken,
      body: { title: 'Hijacked' },
    });
    assert.equal(crossPut.status, 404);

    const crossDelete = await apiRequest(`/api/grows/${growBId}/templates/${tplAId}`, {
      method: 'DELETE',
      token: authToken,
    });
    assert.equal(crossDelete.status, 404);

    // default-protocol succeeds first time, returns 409 second time, succeeds with { force: true }
    const defaultFirst = await apiRequest<{ phases: unknown[]; templates: unknown[] }>(
      `/api/grows/${growBId}/default-protocol`,
      { method: 'POST', token: authToken },
    );
    assert.equal(defaultFirst.status, 201);
    assert.equal(defaultFirst.body.phases.length, 4);

    const defaultSecond = await apiRequest(`/api/grows/${growBId}/default-protocol`, {
      method: 'POST',
      token: authToken,
    });
    assert.equal(defaultSecond.status, 409);

    const defaultForced = await apiRequest<{ phases: unknown[] }>(
      `/api/grows/${growBId}/default-protocol`,
      {
        method: 'POST',
        token: authToken,
        body: { force: true },
      },
    );
    assert.equal(defaultForced.status, 201);
    assert.equal(defaultForced.body.phases.length, 8);

    // generate-timepoints generates exact expected UTC timestamps
    const genRes = await apiRequest<{ generated: number }>(
      `/api/grows/${growAId}/generate-timepoints`,
      { method: 'POST', token: authToken },
    );
    assert.equal(genRes.status, 200);
    assert.equal(genRes.body.generated, 4);

    const tpListRes = await apiRequest<
      Array<{
        id: string;
        scheduled_at: string;
        status: string;
        completed_at: string | null;
        required_checks: string;
      }>
    >(`/api/timepoints?grow_id=${growAId}`, { token: authToken });
    assert.equal(tpListRes.status, 200);
    assert.deepEqual(
      tpListRes.body.map((tp) => tp.scheduled_at),
      [
        `${day0Iso} 08:00:00`,
        `${day0Iso} 20:30:00`,
        `${day1Iso} 08:00:00`,
        `${day1Iso} 20:30:00`,
      ],
    );

    const tpId = tpListRes.body[0].id;

    // Partial PUT { status: 'completed' } sets completed_at and preserves required_checks without double-stringifying
    const completeRes = await apiRequest<{
      status: string;
      completed_at: string | null;
      required_checks: string;
    }>(`/api/timepoints/${tpId}`, {
      method: 'PUT',
      token: authToken,
      body: { status: 'completed' },
    });
    assert.equal(completeRes.status, 200);
    assert.equal(completeRes.body.status, 'completed');
    assert.equal(typeof completeRes.body.completed_at, 'string');
    assert.ok(completeRes.body.completed_at && completeRes.body.completed_at.length > 0);
    const parsedChecksAfterComplete: unknown = JSON.parse(completeRes.body.required_checks);
    assert.ok(
      Array.isArray(parsedChecksAfterComplete),
      'required_checks must remain a single-encoded JSON array',
    );
    assert.deepEqual(parsedChecksAfterComplete, requiredChecks);

    // Reopening { status: 'pending' } clears completed_at to null
    const reopenRes = await apiRequest<{
      status: string;
      completed_at: string | null;
      required_checks: string;
    }>(`/api/timepoints/${tpId}`, {
      method: 'PUT',
      token: authToken,
      body: { status: 'pending' },
    });
    assert.equal(reopenRes.status, 200);
    assert.equal(reopenRes.body.status, 'pending');
    assert.equal(reopenRes.body.completed_at, null);
    assert.deepEqual(JSON.parse(reopenRes.body.required_checks), requiredChecks);

    // POST /api/timepoints/:id/data accepts raw array AND preserves numeric 0
    const rawArrayData = await apiRequest<Array<{ field_name: string; value_number: number | null }>>(
      `/api/timepoints/${tpId}/data`,
      {
        method: 'POST',
        token: authToken,
        body: [{ field_name: 'Drift', field_type: 'number', value_number: 0, unit: 'pH' }],
      },
    );
    assert.equal(rawArrayData.status, 201);
    assert.equal(rawArrayData.body.length, 1);
    assert.equal(rawArrayData.body[0].value_number, 0);

    // POST /api/timepoints/:id/data accepts { entries: [...] } wrapper AND preserves numeric 0
    const wrappedData = await apiRequest<Array<{ field_name: string; value_number: number | null }>>(
      `/api/timepoints/${tpId}/data`,
      {
        method: 'POST',
        token: authToken,
        body: {
          entries: [
            { field_name: 'pH', field_type: 'number', value_number: 5.9, unit: 'pH' },
            { field_name: 'Offset', field_type: 'number', value_number: 0, unit: 'mV' },
          ],
        },
      },
    );
    assert.equal(wrappedData.status, 201);
    assert.equal(wrappedData.body.length, 2);
    assert.equal(wrappedData.body[0].value_number, 5.9);
    assert.equal(wrappedData.body[1].value_number, 0);
  });
});

describe('7. Sensors Telemetry Ordering & Analytics Empty-Sensor Safety', () => {
  beforeEach(() => {
    resetInMemoryState();
  });

  it('analytics endpoints handle zero sensors safely without crashing', async () => {
    const growRes = await apiRequest<{ id: string }>('/api/grows', {
      method: 'POST',
      token: authToken,
      body: { name: 'Empty Sensor Grow', start_date: '2026-12-20', status: 'active' },
    });
    assert.equal(growRes.status, 201);

    const growAnalytics = await apiRequest<{
      grow: { id: string };
      telemetry: unknown[];
      timepoints: unknown[];
      media: unknown[];
    }>(`/api/analytics/grow/${growRes.body.id}`, { token: authToken });
    assert.equal(growAnalytics.status, 200);
    assert.deepEqual(growAnalytics.body.telemetry, []);
    assert.deepEqual(growAnalytics.body.timepoints, []);
    assert.deepEqual(growAnalytics.body.media, []);

    const historyAnalytics = await apiRequest<{ sensors: unknown[]; telemetry: unknown[] }>(
      '/api/analytics/history',
      { token: authToken },
    );
    assert.equal(historyAnalytics.status, 200);
    assert.deepEqual(historyAnalytics.body.sensors, []);
    assert.deepEqual(historyAnalytics.body.telemetry, []);
  });

  it('GET /api/sensors/:id/telemetry?limit=2 returns the 2 LATEST rows in chronological ASC order and rejects invalid resolution', async () => {
    const db = database.getDb();
    db.prepare(`
      INSERT INTO sensors (id, name, type, unit, topic)
      VALUES ('sensor-water', 'Water Temp', 'sensor', '°C', 'airoponic/telemetry/water_temp')
    `).run();

    const insertTelemetry = db.prepare(`
      INSERT INTO telemetry (sensor_id, topic, value, value_text, timestamp)
      VALUES ('sensor-water', 'airoponic/telemetry/water_temp', ?, ?, ?)
    `);

    const rowsToInsert: Array<[number, string]> = [
      [10, '2026-12-24 01:00:00'],
      [20, '2026-12-24 02:00:00'],
      [30, '2026-12-24 03:00:00'],
      [40, '2026-12-24 04:00:00'],
      [50, '2026-12-24 05:00:00'],
    ];
    for (const [val, ts] of rowsToInsert) {
      insertTelemetry.run(val, String(val), ts);
    }

    const latestTwo = await apiRequest<Array<{ value: number; timestamp: string }>>(
      '/api/sensors/sensor-water/telemetry?limit=2',
      { token: authToken },
    );
    assert.equal(latestTwo.status, 200);
    assert.equal(latestTwo.body.length, 2);
    assert.deepEqual(
      latestTwo.body.map((r) => ({ value: r.value, timestamp: r.timestamp })),
      [
        { value: 40, timestamp: '2026-12-24 04:00:00' },
        { value: 50, timestamp: '2026-12-24 05:00:00' },
      ],
    );

    const bogusRes = await apiRequest('/api/sensors/sensor-water/telemetry?resolution=bogus', {
      token: authToken,
    });
    assert.equal(bogusRes.status, 400);
  });
});

describe('8. Push Registration, System Prune Validation & AI Status', () => {
  beforeEach(() => {
    resetInMemoryState();
  });

  it('POST /api/push/register blocks SSRF endpoints, accepts valid Web Push & Expo tokens, and DELETE /unregister returns 204', async () => {
    const ssrfRes = await apiRequest('/api/push/register', {
      method: 'POST',
      token: authToken,
      body: {
        subscription: {
          endpoint: 'http://minio:9000/hook',
          keys: { p256dh: 'test-p256dh', auth: 'test-auth' },
        },
      },
    });
    assert.equal(ssrfRes.status, 400);

    const webEndpoint = 'https://fcm.googleapis.com/fcm/send/test-subscription-abc';
    const webOk = await apiRequest<{ ok: boolean }>('/api/push/register', {
      method: 'POST',
      token: authToken,
      body: {
        subscription: {
          endpoint: webEndpoint,
          keys: { p256dh: 'test-p256dh-key', auth: 'test-auth-key' },
        },
      },
    });
    assert.equal(webOk.status, 200);
    assert.equal(webOk.body.ok, true);

    const expoToken = 'ExponentPushToken[abc123]';
    const expoOk = await apiRequest<{ ok: boolean }>('/api/push/register', {
      method: 'POST',
      token: authToken,
      body: {
        token: expoToken,
        platform: 'ios',
      },
    });
    assert.equal(expoOk.status, 200);
    assert.equal(expoOk.body.ok, true);

    const unregWeb = await apiRequest('/api/push/unregister', {
      method: 'DELETE',
      token: authToken,
      body: { endpoint: webEndpoint },
    });
    assert.equal(unregWeb.status, 204);

    const unregExpo = await apiRequest('/api/push/unregister', {
      method: 'DELETE',
      token: authToken,
      body: { token: expoToken },
    });
    assert.equal(unregExpo.status, 204);

    const remaining = database
      .getDb()
      .prepare('SELECT COUNT(*) as count FROM push_tokens')
      .get() as { count: number };
    assert.equal(remaining.count, 0);
  });

  it('POST /api/system/prune rejects boolean older_than_days=true with 400', async () => {
    const boolPrune = await apiRequest('/api/system/prune', {
      method: 'POST',
      token: authToken,
      body: {
        older_than_days: true,
        telemetry: true,
        dry_run: true,
      },
    });
    assert.equal(boolPrune.status, 400);

    const validDryRun = await apiRequest<{ dry_run: boolean; telemetry_rows: number }>(
      '/api/system/prune',
      {
        method: 'POST',
        token: authToken,
        body: {
          older_than_days: 30,
          telemetry: true,
          dry_run: true,
        },
      },
    );
    assert.equal(validDryRun.status, 200);
    assert.equal(validDryRun.body.dry_run, true);
    assert.equal(validDryRun.body.telemetry_rows, 0);
  });

  it('GET /api/ai/status omits internal host IP in both unconfigured and configured responses', async () => {
    const prevOllama = process.env.OLLAMA_HOST;
    delete process.env.OLLAMA_HOST;

    let stubServer: http.Server | null = null;
    try {
      const unconfigured = await apiRequest<Record<string, unknown>>('/api/ai/status', {
        token: authToken,
      });
      assert.equal(unconfigured.status, 200);
      assert.equal(unconfigured.body.configured, false);
      assert.equal('host' in unconfigured.body, false, 'Unconfigured status must omit host');

      // Spin up an ephemeral loopback stub for Ollama /api/tags to verify connected status also omits host.
      stubServer = http.createServer((req, res) => {
        if (req.url === '/api/tags') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              models: [{ name: 'llava:latest', size: 4_000_000_000, modified_at: '2026-12-24T00:00:00Z' }],
            }),
          );
          return;
        }
        res.writeHead(404);
        res.end();
      });

      await new Promise<void>((resolve, reject) => {
        stubServer!.listen(0, '127.0.0.1', () => resolve());
        stubServer!.once('error', reject);
      });

      const stubAddr = stubServer.address() as AddressInfo;
      const stubHostUrl = `http://127.0.0.1:${stubAddr.port}`;
      process.env.OLLAMA_HOST = stubHostUrl;

      const configured = await apiRequest<Record<string, unknown>>('/api/ai/status', {
        token: authToken,
      });
      assert.equal(configured.status, 200);
      assert.equal(configured.body.configured, true);
      assert.equal(configured.body.connected, true);
      assert.equal('host' in configured.body, false, 'Connected status must omit internal host');
      assert.equal(
        configured.text.includes('127.0.0.1'),
        false,
        'AI status JSON must not leak internal Ollama host IP',
      );
    } finally {
      if (stubServer) {
        const stubClose = new Promise<void>((resolve, reject) => {
          stubServer!.close((err) => (err ? reject(err) : resolve()));
        });
        if (typeof stubServer.closeAllConnections === 'function') {
          stubServer.closeAllConnections();
        }
        await stubClose;
      }
      if (prevOllama === undefined) {
        delete process.env.OLLAMA_HOST;
      } else {
        process.env.OLLAMA_HOST = prevOllama;
      }
      llmMod.clearAiDiscoveryCache();
    }
  });

  it('GET /api/ai/status auto-detects OpenAI-compatible /v1/models, resolves single loaded model, sends Bearer key, and omits host', async () => {
    const savedEnv = {
      AI_BASE_URL: process.env.AI_BASE_URL,
      AI_API_KEY: process.env.AI_API_KEY,
      AI_PROVIDER: process.env.AI_PROVIDER,
      AI_MODEL: process.env.AI_MODEL,
      AI_TEXT_MODEL: process.env.AI_TEXT_MODEL,
      OLLAMA_HOST: process.env.OLLAMA_HOST,
      OLLAMA_MODEL: process.env.OLLAMA_MODEL,
      OLLAMA_TEXT_MODEL: process.env.OLLAMA_TEXT_MODEL,
    };

    delete process.env.AI_PROVIDER;
    delete process.env.AI_MODEL;
    delete process.env.AI_TEXT_MODEL;
    delete process.env.OLLAMA_HOST;
    process.env.OLLAMA_MODEL = 'llava';
    process.env.OLLAMA_TEXT_MODEL = 'llama3.1';
    process.env.AI_API_KEY = 'stub-openai-bearer-key';

    const seenPaths: string[] = [];
    const seenAuthHeaders: Array<string | undefined> = [];
    let stubServer: http.Server | null = null;

    try {
      stubServer = http.createServer((req, res) => {
        seenPaths.push(req.url || '');
        seenAuthHeaders.push(req.headers.authorization);
        if (req.url === '/v1/models') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              object: 'list',
              data: [
                {
                  id: 'single-vlm-model',
                  created: 1735000000,
                  context_length: 262144,
                  architecture: { input_modalities: ['text', 'image'] },
                },
              ],
            }),
          );
          return;
        }
        res.writeHead(404);
        res.end();
      });

      await new Promise<void>((resolve, reject) => {
        stubServer!.listen(0, '127.0.0.1', () => resolve());
        stubServer!.once('error', reject);
      });

      const stubAddr = stubServer.address() as AddressInfo;
      const stubHostUrl = `http://127.0.0.1:${stubAddr.port}`;
      process.env.AI_BASE_URL = stubHostUrl;
      llmMod.clearAiDiscoveryCache();

      const statusRes = await apiRequest<{
        configured: boolean;
        connected: boolean;
        provider: string | null;
        default_model: string;
        text_model: string;
        vision_model: string;
        models: Array<{
          name: string;
          size: number;
          vision?: boolean;
          context_length?: number;
        }>;
      }>('/api/ai/status', { token: authToken });

      assert.equal(statusRes.status, 200);
      assert.equal(statusRes.body.configured, true);
      assert.equal(statusRes.body.connected, true);
      assert.equal(statusRes.body.provider, 'openai');
      assert.equal(statusRes.body.default_model, 'single-vlm-model');
      assert.equal(statusRes.body.text_model, 'single-vlm-model');
      assert.equal(statusRes.body.vision_model, 'single-vlm-model');
      assert.equal(statusRes.body.models.length, 1);
      assert.equal(statusRes.body.models[0].name, 'single-vlm-model');
      assert.equal(statusRes.body.models[0].vision, true);
      assert.equal(statusRes.body.models[0].context_length, 262144);
      assert.equal('host' in statusRes.body, false, 'OpenAI status must omit internal host');
      assert.equal(statusRes.text.includes('127.0.0.1'), false, 'Status must not leak host IP');
      assert.equal(
        statusRes.text.includes('stub-openai-bearer-key'),
        false,
        'Status must not leak AI_API_KEY',
      );
      assert.equal(seenPaths[0], '/v1/models');
      assert.equal(seenAuthHeaders[0], 'Bearer stub-openai-bearer-key');

      // Also verify URL normalization when AI_BASE_URL already ends with /v1 (no /v1/v1 double prefix).
      process.env.AI_BASE_URL = `${stubHostUrl}/v1`;
      llmMod.clearAiDiscoveryCache();
      const v1StatusRes = await apiRequest<{ connected: boolean; provider: string | null }>(
        '/api/ai/status',
        { token: authToken },
      );
      assert.equal(v1StatusRes.status, 200);
      assert.equal(v1StatusRes.body.connected, true);
      assert.equal(v1StatusRes.body.provider, 'openai');
      assert.equal(seenPaths[1], '/v1/models');
    } finally {
      if (stubServer) {
        const stubClose = new Promise<void>((resolve, reject) => {
          stubServer!.close((err) => (err ? reject(err) : resolve()));
        });
        if (typeof stubServer.closeAllConnections === 'function') {
          stubServer.closeAllConnections();
        }
        await stubClose;
      }
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) {
          delete process.env[k];
        } else {
          process.env[k] = v;
        }
      }
      llmMod.clearAiDiscoveryCache();
    }
  });

  it('POST /api/ai/chat routes through OpenAI-compatible /v1/chat/completions with auto-resolved model and persists conversation', async () => {
    const savedEnv = {
      AI_BASE_URL: process.env.AI_BASE_URL,
      AI_API_KEY: process.env.AI_API_KEY,
      AI_PROVIDER: process.env.AI_PROVIDER,
      AI_MODEL: process.env.AI_MODEL,
      AI_TEXT_MODEL: process.env.AI_TEXT_MODEL,
      OLLAMA_HOST: process.env.OLLAMA_HOST,
    };

    delete process.env.AI_API_KEY;
    delete process.env.AI_PROVIDER;
    delete process.env.AI_MODEL;
    delete process.env.AI_TEXT_MODEL;
    delete process.env.OLLAMA_HOST;

    const captured: { url: string; payload: Record<string, unknown> | null } = {
      url: '',
      payload: null,
    };
    let stubServer: http.Server | null = null;

    try {
      stubServer = http.createServer((req, res) => {
        if (req.method === 'GET' && req.url === '/v1/models') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              object: 'list',
              data: [
                {
                  id: 'single-vlm-model',
                  context_length: 262144,
                  architecture: { input_modalities: ['text', 'image'] },
                },
              ],
            }),
          );
          return;
        }

        if (req.method === 'POST' && req.url === '/v1/chat/completions') {
          captured.url = req.url;
          const chunks: Buffer[] = [];
          req.on('data', (chunk: Buffer) => chunks.push(chunk));
          req.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            captured.payload = JSON.parse(raw) as Record<string, unknown>;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                id: 'chatcmpl-test-1',
                object: 'chat.completion',
                model: 'single-vlm-model',
                choices: [
                  {
                    index: 0,
                    message: {
                      role: 'assistant',
                      content: 'Reservoir pH looks stable at 5.8. Keep current misting schedule.',
                    },
                    finish_reason: 'stop',
                  },
                ],
              }),
            );
          });
          return;
        }

        res.writeHead(404);
        res.end();
      });

      await new Promise<void>((resolve, reject) => {
        stubServer!.listen(0, '127.0.0.1', () => resolve());
        stubServer!.once('error', reject);
      });

      const stubAddr = stubServer.address() as AddressInfo;
      process.env.AI_BASE_URL = `http://127.0.0.1:${stubAddr.port}`;
      llmMod.clearAiDiscoveryCache();

      const chatRes = await apiRequest<{
        response: string;
        model: string;
        provider: string;
        conversation_id: string;
        message_id: string;
      }>('/api/ai/chat', {
        method: 'POST',
        token: authToken,
        body: { message: 'How does my aeroponic tent look today?' },
      });

      assert.equal(chatRes.status, 200);
      assert.equal(captured.url, '/v1/chat/completions');
      assert.ok(captured.payload !== null, 'Expected stub to capture /v1/chat/completions body');
      assert.equal(captured.payload.model, 'single-vlm-model');
      assert.equal(captured.payload.stream, false);
      assert.ok(Array.isArray(captured.payload.messages));

      assert.equal(
        chatRes.body.response,
        'Reservoir pH looks stable at 5.8. Keep current misting schedule.',
      );
      assert.equal(chatRes.body.model, 'single-vlm-model');
      assert.equal(chatRes.body.provider, 'openai');
      assert.equal(typeof chatRes.body.message_id, 'string');
      assert.ok(chatRes.body.message_id.length > 0);
      assert.equal(typeof chatRes.body.conversation_id, 'string');
      assert.ok(chatRes.body.conversation_id.length > 0);

      // Verify conversation & messages persisted cleanly in SQLite.
      const convRes = await apiRequest<{
        id: string;
        model: string | null;
        messages: Array<{ id: string; role: string; content: string; model: string | null }>;
      }>(`/api/ai/conversations/${chatRes.body.conversation_id}`, { token: authToken });

      assert.equal(convRes.status, 200);
      assert.equal(convRes.body.id, chatRes.body.conversation_id);
      assert.equal(convRes.body.model, 'single-vlm-model');
      assert.equal(convRes.body.messages.length, 2);
      assert.equal(convRes.body.messages[0].role, 'user');
      assert.equal(convRes.body.messages[0].content, 'How does my aeroponic tent look today?');
      assert.equal(convRes.body.messages[1].role, 'assistant');
      assert.equal(convRes.body.messages[1].id, chatRes.body.message_id);
      assert.equal(convRes.body.messages[1].model, 'single-vlm-model');
      assert.equal(
        convRes.body.messages[1].content,
        'Reservoir pH looks stable at 5.8. Keep current misting schedule.',
      );
    } finally {
      if (stubServer) {
        const stubClose = new Promise<void>((resolve, reject) => {
          stubServer!.close((err) => (err ? reject(err) : resolve()));
        });
        if (typeof stubServer.closeAllConnections === 'function') {
          stubServer.closeAllConnections();
        }
        await stubClose;
      }
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) {
          delete process.env[k];
        } else {
          process.env[k] = v;
        }
      }
      llmMod.clearAiDiscoveryCache();
    }
  });
});
