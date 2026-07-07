import { COLORS, HEARTBEAT_CHECKS, R2_FRESHNESS_TARGETS } from "./config";
import { sendDiscordWebhook } from "./discord";
import type { Env, HeartbeatState } from "./types";

const HB_PREFIX = "hb:";
const ALERTED = ":alerted";
const HOUR_MS = 3_600_000;

/** Ingest a heartbeat ping from a backup job. `fail` records an explicit failure. */
export async function recordHeartbeat(env: Env, check: string, fail: boolean): Promise<Response> {
  if (!HEARTBEAT_CHECKS.some((c) => c.name === check)) {
    return new Response("Unknown check", { status: 404 });
  }
  const state: HeartbeatState = { last: Date.now(), status: fail ? "fail" : "ok" };
  await env.STATUS_STORE.put(HB_PREFIX + check, JSON.stringify(state));
  return new Response("OK", { status: 200 });
}

async function alert(env: Env, title: string, description: string, color: number): Promise<void> {
  const r = await sendDiscordWebhook(env.DISCORD_WEBHOOK_OCI, {
    username: "Backup Watch",
    embeds: [
      { title, description, color, timestamp: new Date().toISOString(), footer: { text: "ailert · dead-man-switch" } },
    ],
  });
  if (!r.ok) console.error(`Backup-watch Discord send failed: ${r.status} ${r.statusText}`);
}

/**
 * Cron: dead-man-switch. Alert when a backup job's success ping goes silent past its
 * threshold, or when it explicitly reported failure. De-duped via an :alerted flag, with a
 * recovery notice once a check goes healthy again. A check with no ping ever recorded is
 * skipped (no baseline) — the independent R2 freshness check backstops a never-wired heartbeat.
 */
export async function checkHeartbeats(env: Env): Promise<void> {
  const now = Date.now();
  for (const c of HEARTBEAT_CHECKS) {
    const raw = await env.STATUS_STORE.get(HB_PREFIX + c.name);
    if (!raw) {
      console.log(`heartbeat ${c.name}: no state yet (skipping)`);
      continue;
    }
    const state = JSON.parse(raw) as HeartbeatState;
    const ageH = (now - state.last) / HOUR_MS;
    const bad = state.status === "fail" || ageH > c.maxAgeHours;
    const reason =
      state.status === "fail"
        ? "마지막 실행이 FAIL 보고"
        : `${ageH.toFixed(1)}h 동안 성공 신호 없음 (> ${c.maxAgeHours}h)`;

    const alertedKey = HB_PREFIX + c.name + ALERTED;
    const alerted = (await env.STATUS_STORE.get(alertedKey)) === "1";

    console.log(`heartbeat ${c.name}: age=${ageH.toFixed(1)}h status=${state.status} bad=${bad} alerted=${alerted}`);

    if (bad && !alerted) {
      await alert(
        env,
        `🔴 백업 무음/실패: ${c.label}`,
        `\`${c.name}\` — ${reason}.\n마지막 신호: ${new Date(state.last).toISOString()}`,
        COLORS.critical,
      );
      await env.STATUS_STORE.put(alertedKey, "1");
    } else if (!bad && alerted) {
      await alert(env, `✅ 백업 복구: ${c.label}`, `\`${c.name}\` — 정상 신호 복귀 (${ageH.toFixed(1)}h 전).`, COLORS.resolved);
      await env.STATUS_STORE.delete(alertedKey);
    }
  }
}

/**
 * Cron: out-of-band R2 freshness. Independent of the a1/router jobs and their clocks — checks
 * the newest backup object's R2 upload time per bucket. Complements the in-band freshness gate
 * (object NAME timestamp) and the heartbeat pings: catches a silently-missing upload even if a
 * job's own signal is wrong. A transient list error is skipped, never flips state.
 */
export async function checkR2Freshness(env: Env): Promise<void> {
  const now = Date.now();
  for (const t of R2_FRESHNESS_TARGETS) {
    const bucket = env[t.binding];
    const alertedKey = `r2fresh:${t.name}${ALERTED}`;
    const alerted = (await env.STATUS_STORE.get(alertedKey)) === "1";

    let newest = 0;
    let count = 0;
    let cursor: string | undefined;
    try {
      do {
        const listing = await bucket.list({ cursor });
        for (const obj of listing.objects) {
          if (!t.keyRe.test(obj.key)) continue;
          count++;
          const up = obj.uploaded.getTime();
          if (up > newest) newest = up;
        }
        cursor = listing.truncated ? listing.cursor : undefined;
      } while (cursor);
    } catch (e) {
      console.error(`R2 freshness list failed for ${t.name}:`, e);
      continue; // transient — do not flip state on a list error
    }

    const ageH = count > 0 ? (now - newest) / HOUR_MS : Infinity;
    const bad = count === 0 || ageH > t.maxAgeHours;
    const reason = count === 0 ? "버킷에 백업 객체 없음" : `최신 객체가 ${ageH.toFixed(1)}h 전 업로드 (> ${t.maxAgeHours}h)`;

    console.log(`r2fresh ${t.name}: count=${count} ageH=${count > 0 ? ageH.toFixed(1) : "-"} bad=${bad} alerted=${alerted}`);

    if (bad && !alerted) {
      await alert(env, `🔴 R2 백업 stale: ${t.name}`, `out-of-band 검사 — ${reason}.`, COLORS.critical);
      await env.STATUS_STORE.put(alertedKey, "1");
    } else if (!bad && alerted) {
      await alert(env, `✅ R2 백업 정상: ${t.name}`, `최신 객체 신선 (${ageH.toFixed(1)}h 전).`, COLORS.resolved);
      await env.STATUS_STORE.delete(alertedKey);
    }
  }
}
