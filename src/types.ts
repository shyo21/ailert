export interface StatuspageMeta {
  unsubscribe: string;
  documentation: string;
}

export interface StatuspagePage {
  id: string;
  status_indicator: string;
  status_description: string;
}

export interface StatuspageComponentUpdate {
  created_at: string;
  new_status: ComponentStatus;
  old_status: ComponentStatus;
  id: string;
  component_id: string;
}

export interface StatuspageComponent {
  created_at: string;
  id: string;
  name: string;
  status: ComponentStatus;
}

export interface StatuspageAffectedComponent {
  code: string;
  name: string;
  old_status: ComponentStatus;
  new_status: ComponentStatus;
}

export interface StatuspageIncidentUpdate {
  id: string;
  incident_id: string;
  status: IncidentStatus;
  body: string;
  created_at: string;
  display_at: string;
  updated_at: string;
  affected_components?: StatuspageAffectedComponent[];
}

export interface StatuspageIncident {
  id: string;
  name: string;
  status: IncidentStatus;
  impact: IncidentImpact;
  shortlink?: string;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
  monitoring_at?: string | null;
  scheduled_for?: string | null;
  scheduled_until?: string | null;
  incident_updates: StatuspageIncidentUpdate[];
  components?: StatuspageComponent[];
}

/** Payload has either `incident` or `component_update` key, never both */
export interface StatuspageWebhookPayload {
  meta: StatuspageMeta;
  page: StatuspagePage;
  incident?: StatuspageIncident;
  component_update?: StatuspageComponentUpdate;
  component?: StatuspageComponent;
}

export type ComponentStatus =
  | "operational"
  | "degraded_performance"
  | "partial_outage"
  | "major_outage"
  | "under_maintenance";

export type IncidentStatus =
  | "investigating"
  | "identified"
  | "monitoring"
  | "resolved"
  | "scheduled"
  | "in_progress"
  | "completed";

export type IncidentImpact = "none" | "minor" | "major" | "critical";

export interface DiscordEmbed {
  title?: string; // omitted on continuation embeds of a long message
  description: string;
  color: number;
  url?: string;
  timestamp?: string;
  footer?: {
    text: string;
    icon_url?: string;
  };
  fields?: DiscordEmbedField[];
}

export interface DiscordEmbedField {
  name: string;
  value: string;
  inline?: boolean;
}

/**
 * A link button (type 2, style 5). Only this kind is available to us: this Worker posts through a
 * plain channel webhook, and Discord lets a non-application-owned webhook carry components only
 * when they need no interaction handler. A link button sends nothing back when clicked, so it
 * qualifies; a custom_id button would be stripped.
 */
export interface DiscordLinkButton {
  type: 2;
  style: 5;
  label: string; // Discord caps this at 80 characters
  url: string;
}

export interface DiscordActionRow {
  type: 1;
  components: DiscordLinkButton[]; // at most 5 per row
}

export interface DiscordWebhookBody {
  username: string;
  embeds: DiscordEmbed[];
  components?: DiscordActionRow[];
}

/** The parts of the created message we read back to confirm what Discord actually kept. */
export interface DiscordMessageEcho {
  components?: unknown[];
}

export interface ServiceConfig {
  name: string;
  statusUrl: string;
  envKey: string;
}

export type WebhookEnvKey = "DISCORD_WEBHOOK_CLAUDE" | "DISCORD_WEBHOOK_GITHUB" | "DISCORD_WEBHOOK_OPENAI";

export interface Env {
  STATUS_STORE: KVNamespace;
  DISCORD_WEBHOOK_CLAUDE: string;
  DISCORD_WEBHOOK_GITHUB: string;
  DISCORD_WEBHOOK_OPENAI: string;
  DISCORD_WEBHOOK_OCI: string;
  OCI_WEBHOOK_SECRET: string;
  STATUSPAGE_WEBHOOK_SECRET: string;
  // OCI Usage API egress polling
  OCI_TENANCY_OCID: string;
  OCI_USER_OCID: string;
  OCI_KEY_FINGERPRINT: string;
  OCI_PRIVATE_KEY_PEM: string;
  OCI_REGION: string;
  // Backup dead-man-switch: heartbeat ingest secret + R2 buckets for out-of-band freshness
  HEARTBEAT_SECRET: string;
  R2_A1: R2Bucket;
  R2_ROUTER: R2Bucket;
}

// ----- Backup dead-man-switch -----

export interface HeartbeatState {
  last: number; // epoch ms of the last ping
  status: "ok" | "fail";
}

export type R2Binding = "R2_A1" | "R2_ROUTER";

export interface HeartbeatCheck {
  name: string; // id used in the ping path and KV key (hb:<name>)
  label: string; // human label in alerts
  maxAgeHours: number; // silence threshold before alerting
}

export interface R2FreshnessTarget {
  name: string; // bucket label in alerts
  binding: R2Binding; // Env R2 binding to list
  keyRe: RegExp; // only well-formed backup object keys count
  maxAgeHours: number; // staleness threshold (uses R2 upload time)
}

// ----- Generic push notification (POST /notify/<HEARTBEAT_SECRET>) -----

export type NotifyLevel = "ok" | "warn" | "critical";

/** One link button the sender wants under the message, e.g. `{label: "2026-08-18 Report", url}`. */
export interface NotifyLink {
  label: string;
  url: string;
}

export interface NotifyPayload {
  source: string; // job id, shown in the embed footer
  level: NotifyLevel; // drives colour and emoji
  title: string;
  summary: string; // the one line worth reading
  details?: string; // optional body, e.g. the items needing action
  links?: NotifyLink[]; // optional link buttons, rendered as one row under the message
}

// ----- OCI Notifications -----

export type OciSeverity = "CRITICAL" | "ERROR" | "WARNING" | "INFO";

export type OciAlarmType =
  | "OK_TO_FIRING"
  | "FIRING_TO_OK"
  | "REPEAT"
  | "RESET"
  | "RESEND";

export interface OciAlarmMetadata {
  id: string;
  status: "FIRING" | "OK" | "SUSPENDED";
  severity: OciSeverity;
  namespace: string;
  query: string;
  totalMetricsFiring: number;
  dimensions?: Array<Record<string, string>>;
  alarmUrl: string;
}

export interface OciNotificationPayload {
  dedupeKey: string;
  title: string;
  body: string;
  type: OciAlarmType;
  severity: OciSeverity;
  timestampEpochMillis: number;
  alarmMetaData: OciAlarmMetadata[];
  version?: number;
}

export interface OciSubscriptionConfirmationPayload {
  ConfirmationURL?: string;
  confirmationURL?: string;
  MessageType?: string;
  TopicId?: string;
}
