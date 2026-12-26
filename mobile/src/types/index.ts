export interface GaugeSegment {
  from: number;
  color: string;
}

export interface GaugeConfig {
  min: number;
  max: number;
  segments: GaugeSegment[];
}

export interface Sensor {
  id: string;
  name: string;
  type: 'sensor' | 'actuator';
  data_type: 'number' | 'binary';
  unit: string;
  icon: string;
  topic: string;
  command_topic?: string | null;
  gauge_config: GaugeConfig | null;
  discovered_at: string;
  last_seen: string;
  last_value: number | null;
  last_value_text: string | null;
  last_reading: string | null;
}

export interface DiscoveryPayload {
  id: string;
  name: string;
  type: 'sensor' | 'actuator';
  data_type: 'number' | 'binary';
  unit: string;
  icon: string;
  topic: string;
  command_topic?: string;
  gauge?: GaugeConfig | null;
}

export interface Grow {
  id: string;
  name: string;
  description?: string | null;
  strain?: string | null;
  grow_medium: string;
  start_date: string;
  end_date?: string | null;
  status: 'planning' | 'active' | 'completed' | 'archived';
  created_at: string;
  updated_at: string;
  phase_count?: number;
  timepoint_count?: number;
  completed_timepoints?: number;
}

export interface Phase {
  id: string;
  grow_id: string;
  name: string;
  description?: string | null;
  order_index: number;
  start_day: number;
  end_day?: number | null;
  target_values?: string | null;
  check_cadence_hours: number;
  check_times: string;
}

export interface TimepointTemplate {
  id: string;
  phase_id: string;
  title: string;
  type: string;
  description?: string | null;
  required_checks: string;
  order_index: number;
  camera_id?: string | null;
  ai_config?: string | null;
}

export interface Timepoint {
  id: string;
  grow_id: string;
  phase_id?: string | null;
  template_id?: string | null;
  scheduled_at: string;
  completed_at?: string | null;
  title: string;
  description?: string | null;
  type: 'observation' | 'measurement' | 'task' | 'feeding' | 'harvest' | 'photo';
  required_checks: string;
  status: 'pending' | 'completed' | 'skipped' | 'overdue';
  grow_name?: string;
}

export interface TimepointDataEntry {
  id?: string;
  timepoint_id?: string;
  field_name: string;
  field_type?: 'text' | 'number' | 'boolean';
  value_text?: string | null;
  value_number?: number | null;
  unit?: string | null;
  created_at?: string;
}

export interface TimepointDetail extends Timepoint {
  data?: TimepointDataEntry[];
  media?: Media[];
}

export interface GrowDetail extends Grow {
  phases: Phase[];
  templates?: TimepointTemplate[];
  timepoints: Timepoint[];
  media?: Media[];
}

export interface Notification {
  id: string;
  type: 'automation' | 'timepoint' | 'system';
  severity: 'info' | 'warning' | 'critical';
  title: string;
  message: string;
  automation_id?: string | null;
  timepoint_id?: string | null;
  sensor_id?: string | null;
  read: number;
  dismissed: number;
  created_at: string;
}

export interface Automation {
  id: string;
  name: string;
  enabled: number;
  sensor_id: string;
  operator: string;
  threshold: number;
  sustained_seconds: number;
  cooldown_seconds: number;
  last_triggered_at?: string | null;
  trigger_count: number;
  actions: string;
  sensor_name?: string;
  sensor_unit?: string;
}

export interface ActuatorSchedule {
  id: string;
  actuator_id: string;
  name: string;
  enabled: number;
  mode: 'duty_cycle' | 'continuous';
  interval_seconds: number;
  on_seconds: number;
  grow_id?: string | null;
  phase_id?: string | null;
  priority: number;
  actuator_name?: string;
  grow_name?: string | null;
  phase_name?: string | null;
}

export interface Media {
  id: string;
  grow_id?: string | null;
  timepoint_id?: string | null;
  camera_id?: string | null;
  source: 'manual' | 'auto_capture' | 'upload';
  s3_key: string;
  original_name: string;
  mime_type: string;
  size: number;
  caption?: string | null;
  captured_at: string;
}

export interface Camera {
  id: string;
  name: string;
  type: string;
  url?: string | null;
  device_index?: number | null;
  resolution_w?: number;
  resolution_h?: number;
  enabled: number;
  created_at?: string;
}

export interface ExportJob {
  id: string;
  type: string;
  grow_id?: string | null;
  params?: string | null;
  status: 'pending' | 'running' | 'completed' | 'failed';
  s3_key?: string | null;
  row_count?: number | null;
  error?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  created_at?: string;
}

export interface HealthStatus {
  status: string;
  timestamp: string;
}

export interface TelemetryPoint {
  sensor_id?: string;
  value: number | null;
  value_min?: number | null;
  value_max?: number | null;
  value_text?: string | null;
  timestamp: string;
}

export interface AnalyticsHistoryResponse {
  telemetry: TelemetryPoint[];
  sensors?: Array<Pick<Sensor, 'id' | 'name' | 'unit' | 'type'>>;
}

export interface ActuatorCommandResponse {
  ok: boolean;
  actuator: string;
  command_topic: string;
  payload: string;
}

export interface ScheduleToggleResponse {
  id: string;
  enabled: number;
}

export interface OkResponse {
  ok: boolean;
}

export interface GenerateTimepointsResponse {
  generated: number;
  message: string;
}

export interface LoginResponse {
  ok?: boolean;
  token?: string;
  error?: string;
}
