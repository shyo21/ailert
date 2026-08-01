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

// Discord caps a single embed description at 4096 and the sum of all embeds in one message at
// 6000. A report written one-fact-per-line for phone reading outgrows a single embed, so long
// bodies spill into continuation embeds instead of being cut. Accuracy outranks brevity here:
// dropping a source IP or a count to fit is worse than a longer message.
const MAX_TITLE = 200;
const MAX_SUMMARY = 400;
const PER_EMBED = 3800;
const TOTAL_BUDGET = 5400; // leaves room for title and footer inside Discord's 6000

/** Truncate visibly. A silently shortened message reads as a complete one. */
function clip(s: string, max: number, tail: (dropped: number) => string): string {
  return s.length <= max ? s : s.slice(0, max) + tail(s.length - max);
}

/**
 * Split on line boundaries so a bullet never breaks mid-sentence across embeds. A single line
 * longer than one embed still has to go somewhere, so that one is hard-split rather than dropped.
 */
function splitOnLines(s: string, per: number): string[] {
  const out: string[] = [];
  let cur = "";
  for (const line of s.split("\n")) {
    let rest = line;
    while (rest.length > per) {
      if (cur) {
        out.push(cur);
        cur = "";
      }
      out.push(rest.slice(0, per));
      rest = rest.slice(per);
    }
    const joined = cur ? `${cur}\n${rest}` : rest;
    if (joined.length > per) {
      out.push(cur);
      cur = rest;
    } else {
      cur = joined;
    }
  }
  if (cur) out.push(cur);
  return out;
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
  const head = clip(summary.trim(), MAX_SUMMARY, () => " …");
  const rest = details?.trim() ? `\n\n${details.trim()}` : "";

  // Spill past one embed rather than cut. Only the overall Discord ceiling truncates, and when
  // it does the message says how much was dropped.
  const chunks: string[] = [];
  let used = 0;
  let dropped = 0;
  for (const chunk of splitOnLines(head + rest, PER_EMBED)) {
    if (used + chunk.length <= TOTAL_BUDGET) {
      chunks.push(chunk);
      used += chunk.length;
    } else {
      dropped += chunk.length;
    }
  }
  if (dropped > 0) chunks[chunks.length - 1] += `\n…(${dropped}자 생략)`;

  const last = chunks.length - 1;
  const result = await sendDiscordWebhook(env.DISCORD_WEBHOOK_OCI, {
    username: "Homelab",
    embeds: chunks.map((description, i) => ({
      // Title on the first only, footer and timestamp on the last: one message, not N alerts.
      ...(i === 0 ? { title: `${emoji} ${clip(title.trim(), MAX_TITLE, () => "…")}` } : {}),
      description,
      color,
      ...(i === last ? { timestamp: new Date().toISOString(), footer: { text: `ailert · ${source.trim()}` } } : {}),
    })),
  });

  if (!result.ok) {
    console.error(`Notify Discord send failed (${source}): ${result.status} ${result.statusText}`);
    return new Response("Discord delivery failed", { status: 502 });
  }
  return new Response("OK", { status: 200 });
}
