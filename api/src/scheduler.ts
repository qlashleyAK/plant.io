import { getDb } from './database';
import { getMqttClient } from './mqtt';
import { parseUtcTimestamp } from './utils/time';

export interface Schedule {
  id: string;
  actuator_id: string;
  name: string;
  enabled: number;
  mode: 'duty_cycle' | 'continuous';
  interval_seconds: number;
  on_seconds: number;
  grow_id: string | null;
  phase_id: string | null;
  priority: number;
  command_topic: string;
}

interface ActuatorState {
  on: boolean;
  scheduleId: string | null;
  commandTopic: string;
}

interface GrowRow {
  status: string;
  start_date: string;
}

interface PhaseRow {
  start_day: number;
  end_day: number | null;
}

const GROW_PHASE_CACHE_TTL_MS = 15_000;

const actuatorStates = new Map<string, ActuatorState>();
const growCache = new Map<string, { value: GrowRow | null; expiresAt: number }>();
const phaseCache = new Map<string, { value: PhaseRow | null; expiresAt: number }>();

let scheduleCache: Schedule[] = [];
let tickHandle: ReturnType<typeof setInterval> | null = null;

function clearGrowPhaseCaches(): void {
  growCache.clear();
  phaseCache.clear();
}

function getGrowCached(growId: string, now: number): GrowRow | null {
  const cached = growCache.get(growId);
  if (cached && now < cached.expiresAt) {
    return cached.value;
  }
  const db = getDb();
  const row =
    (db.prepare('SELECT status, start_date FROM grows WHERE id = ?').get(growId) as
      | GrowRow
      | undefined) || null;
  growCache.set(growId, { value: row, expiresAt: now + GROW_PHASE_CACHE_TTL_MS });
  return row;
}

function getPhaseCached(phaseId: string, now: number): PhaseRow | null {
  const cached = phaseCache.get(phaseId);
  if (cached && now < cached.expiresAt) {
    return cached.value;
  }
  const db = getDb();
  const row =
    (db.prepare('SELECT start_day, end_day FROM protocol_phases WHERE id = ?').get(phaseId) as
      | PhaseRow
      | undefined) || null;
  phaseCache.set(phaseId, { value: row, expiresAt: now + GROW_PHASE_CACHE_TTL_MS });
  return row;
}

function queryActuatorCommandTopic(actuatorId: string): string {
  const db = getDb();
  const row = db
    .prepare("SELECT command_topic FROM sensors WHERE id = ? AND type = 'actuator'")
    .get(actuatorId) as { command_topic: string | null } | undefined;
  return row?.command_topic?.trim() || '';
}

export function reloadSchedules(): void {
  clearGrowPhaseCaches();
  const db = getDb();
  scheduleCache = db
    .prepare(`
      SELECT s.*, sen.command_topic
      FROM actuator_schedules s
      JOIN sensors sen ON sen.id = s.actuator_id
      WHERE s.enabled = 1
        AND sen.type = 'actuator'
        AND sen.command_topic IS NOT NULL
        AND trim(sen.command_topic) != ''
      ORDER BY s.priority DESC, s.created_at ASC
    `)
    .all() as Schedule[];
  console.log(`[Scheduler] Loaded ${scheduleCache.length} active schedules`);
}

export function resetActuatorStates(): void {
  actuatorStates.clear();
}

export function notifyManualActuatorCommand(
  actuatorId: string,
  on: boolean,
  commandTopic: string,
): void {
  actuatorStates.set(actuatorId, {
    on,
    scheduleId: null,
    commandTopic: commandTopic.trim(),
  });
}

function isScheduleActive(sched: Schedule, now: number): boolean {
  if (!sched.grow_id) return true;

  const grow = getGrowCached(sched.grow_id, now);
  if (!grow || grow.status !== 'active') return false;

  if (!sched.phase_id) return true;

  const phase = getPhaseCached(sched.phase_id, now);
  if (!phase) return false;

  const startMs = parseUtcTimestamp(grow.start_date);
  if (!Number.isFinite(startMs)) return false;

  const daysSinceStart = Math.floor((now - startMs) / 86_400_000);
  return (
    daysSinceStart >= phase.start_day &&
    (phase.end_day == null || daysSinceStart <= phase.end_day)
  );
}

export function getActiveScheduleForActuator(actuatorId: string): Schedule | null {
  const now = Date.now();
  for (const sched of scheduleCache) {
    if (sched.actuator_id !== actuatorId) continue;
    if (isScheduleActive(sched, now)) {
      return sched;
    }
  }
  return null;
}

function publishCommand(commandTopic: string, on: boolean): boolean {
  const topic = commandTopic.trim();
  if (!topic) return false;
  const client = getMqttClient();
  if (!client?.connected) return false;
  client.publish(topic, on ? 'ON' : 'OFF', { qos: 1 });
  return true;
}

function tick(): void {
  try {
    const now = Date.now();
    const activeByActuator = new Map<string, Schedule>();

    for (const sched of scheduleCache) {
      if (activeByActuator.has(sched.actuator_id)) continue;
      if (isScheduleActive(sched, now)) {
        activeByActuator.set(sched.actuator_id, sched);
      }
    }

    for (const [actuatorId, sched] of activeByActuator) {
      let desiredOn: boolean;

      if (sched.mode === 'continuous') {
        desiredOn = true;
      } else if (!Number.isFinite(sched.interval_seconds) || sched.interval_seconds <= 0) {
        desiredOn = false;
      } else if (!Number.isFinite(sched.on_seconds) || sched.on_seconds <= 0) {
        desiredOn = false;
      } else if (sched.on_seconds >= sched.interval_seconds) {
        desiredOn = true;
      } else {
        const cycleMs = sched.interval_seconds * 1000;
        const onMs = sched.on_seconds * 1000;
        const elapsed = now % cycleMs;
        desiredOn = elapsed < onMs;
      }

      const prev = actuatorStates.get(actuatorId);
      if (
        !prev ||
        prev.on !== desiredOn ||
        prev.scheduleId !== sched.id ||
        prev.commandTopic !== sched.command_topic
      ) {
        const published = publishCommand(sched.command_topic, desiredOn);
        if (published) {
          actuatorStates.set(actuatorId, {
            on: desiredOn,
            scheduleId: sched.id,
            commandTopic: sched.command_topic,
          });
        }
      }
    }

    // Fail-safe: turn OFF any actuator whose previously active schedule was disabled, deleted, or expired.
    for (const [actuatorId, state] of actuatorStates) {
      if (!activeByActuator.has(actuatorId) && state.scheduleId !== null) {
        const resolvedTopic =
          state.commandTopic ||
          scheduleCache.find((s) => s.actuator_id === actuatorId)?.command_topic ||
          queryActuatorCommandTopic(actuatorId);

        if (!resolvedTopic) {
          console.warn(
            `[Scheduler] Cannot send fail-safe OFF for actuator "${actuatorId}": no command_topic available`,
          );
          actuatorStates.set(actuatorId, {
            on: false,
            scheduleId: null,
            commandTopic: '',
          });
          continue;
        }

        const published = publishCommand(resolvedTopic, false);
        if (published) {
          actuatorStates.set(actuatorId, {
            on: false,
            scheduleId: null,
            commandTopic: resolvedTopic,
          });
        }
      }
    }
  } catch (err) {
    console.error(
      '[Scheduler] Tick error:',
      err instanceof Error ? err.message : String(err),
    );
  }
}

export function startScheduler(): void {
  reloadSchedules();
  if (tickHandle) clearInterval(tickHandle);
  tickHandle = setInterval(tick, 1000);
  console.log('[Scheduler] Started (1s tick)');
}

export function stopScheduler(): void {
  if (tickHandle) {
    clearInterval(tickHandle);
    tickHandle = null;
  }
}
