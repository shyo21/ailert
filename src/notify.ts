import { COLORS } from "./config";
import { sendDiscordWebhook } from "./discord";
import type { Env, NotifyLevel, NotifyPayload } from "./types";

/**
 * Generic push notification: a job sends a message it wants seen, and this delivers it.
 *
 * Distinct from the heartbeat route next door. A heartbeat is a liveness fact the cron
 * interprets ("did this run?"); this carries content the sender already judged worth
 * reading. Keeping them apart lets a job ping `ok` every day and still report what it
 * found — the dead-man-switch stays a pure staleness detector.
 */

const LEVELS = {
  ok: { color: COLORS.resolved, emoji: "\u{1F7E2}" },
  warn: { color: COLORS.minor, emoji: "\u{1F7E1}" },
  critical: { color: COLORS.critical, emoji: "\u{1F534}" },
} as const satisfies Record<NotifyLevel, { color: number; emoji: string }>;

// Discord caps embeds at title 256 / description 4096, and description holds summary + details.
// Details gets the rest of that budget with headroom: a report split one-fact-per-line for
// phone reading runs longer than the same content as prose, and truncating it defeats the point.
const MAX_TITLE = 200;
const MAX_SUMMARY = 400;
const MAX_DETAILS = 3000;

/** Truncate visibly. A silently shortened message reads as a complete one. */
function clip(s: string, max: number, tail: (dropped: number) => string): string {
  return s.length <= max ? s : s.slice(0, max) + tail(s.length - max);
}

function bad(reason: string): Response {
  return new Response(`Bad Request: ${reason}`, { status: 400 });
}

export async function handleNotify(request: Request, env: Env): Promise<Response> {
  let payload: NotifyPayload;
  try {
    payload = await request.json<NotifyPayload>();
  } catch {
    return bad("body is not JSON");
  }

  // Every field is validated rather than defaulted: a caller that got the shape wrong needs to
  // learn that now, not ship a malformed alert that looks fine in the channel.
  const { source, level, title, summary, details } = payload;
  if (typeof source !== "string" || source.trim() === "") return bad("`source` must be a non-empty string");
  if (typeof title !== "string" || title.trim() === "") return bad("`title` must be a non-empty string");
  if (typeof summary !== "string" || summary.trim() === "") return bad("`summary` must be a non-empty string");
  if (typeof level !== "string" || !Object.hasOwn(LEVELS, level)) {
    return bad(`\`level\` must be one of ${Object.keys(LEVELS).join(" | ")}`);
  }
  if (details !== undefined && typeof details !== "string") return bad("`details` must be a string when present");

  const { color, emoji } = LEVELS[level as NotifyLevel];
  const body = clip(summary.trim(), MAX_SUMMARY, () => " …");
  const extra = details?.trim()
    ? `\n\n${clip(details.trim(), MAX_DETAILS, (n) => `\n…(${n}자 생략)`)}`
    : "";

  const result = await sendDiscordWebhook(env.DISCORD_WEBHOOK_OCI, {
    username: "Homelab",
    embeds: [
      {
        title: `${emoji} ${clip(title.trim(), MAX_TITLE, () => "…")}`,
        description: body + extra,
        color,
        timestamp: new Date().toISOString(),
        footer: { text: `ailert · ${source.trim()}` },
      },
    ],
  });

  if (!result.ok) {
    console.error(`Notify Discord send failed (${source}): ${result.status} ${result.statusText}`);
    return new Response("Discord delivery failed", { status: 502 });
  }
  return new Response("OK", { status: 200 });
}
