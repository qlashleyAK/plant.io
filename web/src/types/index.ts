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

export interface TelemetryPoint {
  value: number | null;
  value_min?: number | null;
  value_max?: number | null;
  value_text?: string | null;
  timestamp: string;
  sensor_id?: string;
}

export interface Grow {
  id: string;
  name: string;
  description: string | null;
  strain: string | null;
  grow_medium: string;
  start_date: string;
  end_date: string | null;
  status: 'planning' | 'active' | 'completed' | 'archived';
  created_at: string;
  updated_at: string;
  timepoint_count?: number;
  completed_timepoints?: number;
  phase_count?: number;
}

export interface ProtocolPhase {
  id: string;
  grow_id: string;
  name: string;
  description: string | null;
  order_index: number;
  start_day: number;
  end_day: number | null;
  target_values: string | null;
  check_cadence_hours: number;
  check_times: string;
  created_at: string;
}

export interface CheckField {
  field_name: string;
  field_type: 'text' | 'number' | 'boolean' | 'photo';
  unit: string;
}

export interface AiReviewConfig {
  enabled: boolean;
  prompt?: string;
  temperature?: number;
  include_visual?: boolean;
  telemetry_hours?: number[];
  notify?: boolean;
}

export interface TimepointTemplate {
  id: string;
  phase_id: string;
  title: string;
  type: 'observation' | 'measurement' | 'task' | 'feeding' | 'harvest' | 'photo';
  description: string | null;
  required_checks: string;
  order_index: number;
  camera_id: string | null;
  ai_config: string | null;
  created_at: string;
}

export interface Timepoint {
  id: string;
  grow_id: string;
  grow_name?: string;
  phase_id: string | null;
  template_id: string | null;
  scheduled_at: string;
  completed_at: string | null;
  title: string;
  description: string | null;
  type: 'observation' | 'measurement' | 'task' | 'feeding' | 'harvest' | 'photo';
  required_checks: string;
  status: 'pending' | 'completed' | 'skipped' | 'overdue';
  camera_id?: string | null;
  ai_config?: string | null;
  created_at: string;
}

export interface TimepointData {
  id: string;
  timepoint_id: string;
  field_name: string;
  field_type: 'text' | 'number' | 'boolean' | 'photo' | 'video' | 'file';
  value_text: string | null;
  value_number: number | null;
  unit: string | null;
  created_at: string;
}

export interface TimepointDetail extends Timepoint {
  data: TimepointData[];
  media?: Media[];
}

export interface Media {
  id: string;
  grow_id: string | null;
  timepoint_id: string | null;
  observation_id?: string | null;
  camera_id: string | null;
  source: 'manual' | 'auto_capture' | 'upload';
  s3_key: string;
  s3_bucket: string;
  original_name: string;
  mime_type: string;
  size: number;
  width: number | null;
  height: number | null;
  caption: string | null;
  tags: string | null;
  checksum_sha256?: string | null;
  capture_settings?: string | null;
  trigger_type?: string | null;
  trigger_id?: string | null;
  schema_version?: number;
  captured_at: string;
  created_at: string;
}

export interface Camera {
  id: string;
  name: string;
  type: 'usb' | 'ip' | 'rtsp' | 'mjpeg';
  url: string | null;
  device_index: number | null;
  resolution_w: number;
  resolution_h: number;
  enabled: number;
  created_at: string;
}

export interface CaptureSchedule {
  id: string;
  camera_id: string;
  grow_id: string | null;
  interval_seconds: number;
  enabled: number;
  last_capture_at: string | null;
  next_capture_at: string | null;
  created_at: string;
}

export interface ActuatorSchedule {
  id: string;
  actuator_id: string;
  actuator_name: string;
  name: string;
  enabled: number;
  mode: 'duty_cycle' | 'continuous';
  interval_seconds: number;
  on_seconds: number;
  grow_id: string | null;
  grow_name: string | null;
  phase_id: string | null;
  phase_name: string | null;
  priority: number;
  created_at?: string;
  updated_at?: string;
}

export interface ExportJob {
  id: string;
  type: 'telemetry_csv' | 'full_dataset' | 'media_manifest';
  grow_id: string | null;
  status: 'pending' | 'running' | 'completed' | 'failed';
  params: string | null;
  s3_key: string | null;
  row_count: number | null;
  error: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
}

export interface AutomationAction {
  type: 'mqtt_command' | 'notification' | 'capture';
  topic?: string | null;
  payload?: string;
  severity?: 'info' | 'warning' | 'critical';
  message?: string;
  camera_id?: string;
  grow_id?: string;
}

export interface Automation {
  id: string;
  name: string;
  enabled: number;
  sensor_id: string;
  sensor_name?: string;
  sensor_unit?: string;
  operator: '<' | '<=' | '>' | '>=' | '==' | '!=';
  threshold: number;
  sustained_seconds: number;
  cooldown_seconds: number;
  last_triggered_at: string | null;
  trigger_count: number;
  actions: string;
  created_at: string;
}

export interface Notification {
  id: string;
  type: 'automation' | 'timepoint' | 'system' | 'ai_review';
  severity: 'info' | 'warning' | 'critical';
  title: string;
  message: string;
  automation_id: string | null;
  timepoint_id: string | null;
  sensor_id: string | null;
  read: number;
  dismissed: number;
  created_at: string;
}

export interface GrowDetail extends Grow {
  phases: ProtocolPhase[];
  templates: TimepointTemplate[];
  timepoints: Timepoint[];
  media: Media[];
}

export interface AiModelInfo {
  name: string;
  size_gb?: number | null;
  modified?: string;
  vision?: boolean;
  context_length?: number;
}

export interface AiStatus {
  configured: boolean;
  connected?: boolean;
  provider?: 'openai' | 'ollama' | null;
  host?: string;
  default_model?: string;
  text_model?: string;
  models?: AiModelInfo[];
  error?: string;
  message?: string;
}

export interface AiProposal {
  type: 'automation_update' | 'actuator_schedule_update' | 'protocol_note';
  automation_id?: string;
  schedule_id?: string;
  grow_id?: string;
  note?: string;
  changes?: Record<string, unknown>;
  rationale?: string;
  applied_at?: string;
  audit?: Record<string, unknown>;
  _index?: number;
}

export interface AiMessageAttachment {
  type: 'media';
  id: string;
  s3_key?: string;
  mime_type?: string;
  captured_at?: string;
}

export interface AiMessageContext {
  grow_id?: string | null;
  day?: number | null;
  phase?: string | null;
  attachment_count?: number;
  had_vision?: boolean;
  attachments?: AiMessageAttachment[];
  proposals?: AiProposal[];
}

export interface AiMessage {
  id: string;
  conversation_id?: string;
  role: 'user' | 'assistant';
  content: string;
  model?: string | null;
  duration_ms?: number | null;
  context?: string | AiMessageContext | null;
  created_at: string;
}

export interface AiConversation {
  id: string;
  grow_id?: string | null;
  media_id?: string | null;
  title: string;
  model?: string | null;
  created_at: string;
  updated_at: string;
  message_count?: number;
}

export interface AiConversationDetail extends AiConversation {
  messages: AiMessage[];
}

export interface AnalyticsHistorySensorMeta {
  id: string;
  name: string;
  unit: string;
  type: 'sensor' | 'actuator';
}

export interface AnalyticsHistoryResponse {
  telemetry: TelemetryPoint[];
  sensors?: AnalyticsHistorySensorMeta[];
}

export interface AnalyticsGrowResponse {
  grow: Grow;
  telemetry: TelemetryPoint[];
  timepoints: Timepoint[];
  media: Media[];
}
