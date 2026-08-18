import { COLORS } from "./config";
import { sendDiscordWebhook } from "./discord";
import type { DiscordActionRow, Env, NotifyLevel, NotifyLink, NotifyPayload } from "./types";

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

// Discord's own ceilings for one action row. Exceeding any of them is a 400 from Discord, so the
// sender hears about it here instead.
const MAX_LINKS = 5;
const MAX_LABEL = 80;
const MAX_URL = 512;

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

/** Returns the rejection reason, or null when every entry is usable as a link button. */
function rejectLinks(links: unknown): string | null {
  if (!Array.isArray(links)) return "`links` must be an array when present";
  if (links.length === 0) return "`links` must hold at least one entry when present";
  if (links.length > MAX_LINKS) return `\`links\` holds at most ${MAX_LINKS} entries`;
  for (let i = 0; i < links.length; i++) {
    const link: unknown = links[i];
    if (typeof link !== "object" || link === null) return `\`links[${i}]\` must be an object`;
    const { label, url } = link as Partial<NotifyLink>;
    if (typeof label !== "string" || label.trim() === "") return `\`links[${i}].label\` must be a non-empty string`;
    if (label.length > MAX_LABEL) return `\`links[${i}].label\` is over ${MAX_LABEL} characters`;
    // https only. A link button is something a phone user taps without reading the target first.
    if (typeof url !== "string" || !url.startsWith("https://")) return `\`links[${i}].url\` must be an https:// URL`;
    if (url.length > MAX_URL) return `\`links[${i}].url\` is over ${MAX_URL} characters`;
  }
  return null;
}

/**
 * How many buttons Discord kept, or null when the echo has a shape we cannot count. Null is not
 * "none": it means the send is unconfirmed, which the caller reports rather than treats as success.
 */
function countEchoedButtons(components: unknown): number | null {
  if (components === undefined) return 0; // field absent — Discord kept nothing
  if (!Array.isArray(components)) return null;
  let n = 0;
  for (const row of components) {
    if (typeof row !== "object" || row === null) return null;
    const inner: unknown = (row as { components?: unknown }).components;
    if (inner === undefined) continue;
    if (!Array.isArray(inner)) return null;
    n += inner.length;
  }
  return n;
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
  const { source, level, title, summary, details, links } = payload;
  if (typeof source !== "string" || source.trim() === "") return bad("`source` must be a non-empty string");
  if (typeof title !== "string" || title.trim() === "") return bad("`title` must be a non-empty string");
  if (typeof summary !== "string" || summary.trim() === "") return bad("`summary` must be a non-empty string");
  if (typeof level !== "string" || !Object.hasOwn(LEVELS, level)) {
    return bad(`\`level\` must be one of ${Object.keys(LEVELS).join(" | ")}`);
  }
  if (details !== undefined && typeof details !== "string") return bad("`details` must be a string when present");
  if (links !== undefined) {
    const reason = rejectLinks(links);
    if (reason !== null) return bad(reason);
  }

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

  // One row, in the order the sender listed them. Buttons sit under the whole message rather than
  // inside an embed, so a body long enough to spill into continuation embeds still gets one row.
  const row: DiscordActionRow[] | undefined = links && [
    {
      type: 1,
      components: links.map(({ label, url }) => ({ type: 2 as const, style: 5 as const, label: label.trim(), url })),
    },
  ];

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
    ...(row ? { components: row } : {}),
  });

  if (!result.ok) {
    console.error(`Notify Discord send failed (${source}): ${result.status} ${result.statusText}`);
    return new Response("Discord delivery failed", { status: 502 });
  }

  // The message is posted by now, so a stripped row is not worth a 502 — retrying would post it
  // twice. But it must not pass as a clean send either: the sender moved those URLs out of the body
  // on the promise that they arrive as buttons, and Discord drops components with a 200.
  if (links) {
    const kept = result.message === null ? null : countEchoedButtons(result.message.components);
    const note =
      kept === null
        ? "buttons unconfirmed, could not read Discord's echo"
        : kept !== links.length
          ? `buttons dropped, sent ${links.length} and Discord kept ${kept}`
          : "";
    if (note) {
      console.error(`Notify (${source}): ${note}`);
      return new Response(`OK (${note})`, { status: 200 });
    }
  }
  return new Response("OK", { status: 200 });
}
