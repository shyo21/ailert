import type {
  ComponentStatus,
  HeartbeatCheck,
  IncidentImpact,
  IncidentStatus,
  R2FreshnessTarget,
  ServiceConfig,
} from "./types";

export const PAGE_CONFIG: Record<string, ServiceConfig> = {
  "tymt9n04zgry": {
    name: "Claude",
    statusUrl: "https://status.claude.com",
    envKey: "DISCORD_WEBHOOK_CLAUDE",
  },
  "kctbh9vrtdwd": {
    name: "GitHub",
    statusUrl: "https://www.githubstatus.com",
    envKey: "DISCORD_WEBHOOK_GITHUB",
  },
};

export const POLLING_TARGETS = [
  {
    name: "OpenAI",
    statusUrl: "https://status.openai.com",
    apiUrl: "https://status.openai.com/api/v2/incidents.json",
    envKey: "DISCORD_WEBHOOK_OPENAI" as const,
    kvPrefix: "openai",
  },
];

// Backup dead-man-switch. Both jobs run daily (~03:00/03:30 UTC), so a fresh signal is <24h old;
// 26h gives grace before flagging silence/staleness.
export const HEARTBEAT_CHECKS: HeartbeatCheck[] = [
  { name: "a1-backup", label: "a1 host backup", maxAgeHours: 26 },
  // One check per router: a1's pickup pings router-pickup-<name> for each, so one router's success
  // never hides the other's silence.
  { name: "router-pickup-home", label: "home router config backup", maxAgeHours: 26 },
  { name: "router-pickup-sejong", label: "sejong router config backup", maxAgeHours: 26 },
  // Daily host check on a1, 09:00 KST (00:00 UTC). Pure liveness: it pings `ok` whatever the
  // check concludes, because the findings ride the /notify route as a daily digest instead.
  // An alert here therefore means the job stopped running, not that the host is unhealthy.
  // The `fail` ping is still wired to the unit's OnFailure=, so a crash mid-run does alert.
  { name: "a1-daily", label: "a1 daily check", maxAgeHours: 26 },
];

export const R2_FRESHNESS_TARGETS: R2FreshnessTarget[] = [
  { name: "a1-backup-homelab", binding: "R2_A1", keyRe: /^a1-\d{8}-\d{6}\.tar\.zst\.age$/, maxAgeHours: 26 },
  // Both routers share one bucket, each under its own prefix; a target only counts its own prefix.
  {
    name: "router-config-backup-homelab/home",
    binding: "R2_ROUTER",
    keyRe: /^home\/router-\d{8}-\d{6}\.tar\.zst\.age$/,
    maxAgeHours: 26,
  },
  {
    name: "router-config-backup-homelab/sejong",
    binding: "R2_ROUTER",
    keyRe: /^sejong\/router-\d{8}-\d{6}\.tar\.zst\.age$/,
    maxAgeHours: 26,
  },
];

export const COLORS = {
  critical: 0xe04343,
  major: 0xe86235,
  minor: 0xfaa72a,
  resolved: 0x76ad2a,
  maintenance: 0x2c84db,
  neutral: 0x87867f,
} as const;

export function getIncidentColor(impact: IncidentImpact, status: IncidentStatus): number {
  if (status === "resolved" || status === "completed") return COLORS.resolved;
  if (status === "scheduled" || status === "in_progress") return COLORS.maintenance;

  switch (impact) {
    case "critical":
      return COLORS.critical;
    case "major":
      return COLORS.major;
    case "minor":
      return COLORS.minor;
    case "none":
      return COLORS.neutral;
  }
}

export function getComponentColor(status: ComponentStatus): number {
  switch (status) {
    case "operational":
      return COLORS.resolved;
    case "degraded_performance":
      return COLORS.minor;
    case "partial_outage":
      return COLORS.major;
    case "major_outage":
      return COLORS.critical;
    case "under_maintenance":
      return COLORS.maintenance;
  }
}

const INCIDENT_STATUS_LABEL: Record<IncidentStatus, string> = {
  investigating: "Investigating",
  identified: "Identified",
  monitoring: "Monitoring",
  resolved: "Resolved",
  scheduled: "Scheduled",
  in_progress: "In Progress",
  completed: "Completed",
};

const COMPONENT_STATUS_LABEL: Record<ComponentStatus, string> = {
  operational: "Operational",
  degraded_performance: "Degraded Performance",
  partial_outage: "Partial Outage",
  major_outage: "Major Outage",
  under_maintenance: "Under Maintenance",
};

const INCIDENT_STATUS_EMOJI: Record<IncidentStatus, string> = {
  investigating: "\u{1F50D}",
  identified: "\u{1F4CB}",
  monitoring: "\u{1F440}",
  resolved: "\u2705",
  scheduled: "\u{1F4C5}",
  in_progress: "\u{1F6E0}\uFE0F",
  completed: "\u2705",
};

const COMPONENT_STATUS_EMOJI: Record<ComponentStatus, string> = {
  operational: "\u{1F7E2}",
  degraded_performance: "\u{1F7E1}",
  partial_outage: "\u{1F7E0}",
  major_outage: "\u{1F534}",
  under_maintenance: "\u{1F535}",
};

export function getIncidentStatusLabel(status: IncidentStatus): string {
  return `${INCIDENT_STATUS_EMOJI[status]} ${INCIDENT_STATUS_LABEL[status]}`;
}

export function getComponentStatusLabel(status: ComponentStatus): string {
  return `${COMPONENT_STATUS_EMOJI[status]} ${COMPONENT_STATUS_LABEL[status]}`;
}
