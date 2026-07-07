import { sendDiscordWebhook } from "../discord";
import { signOciRequest } from "../oci/signer";
import type { Env } from "../types";

// Month-to-date PAYG cost thresholds, in the ACCOUNT billing currency (SGD for this tenancy — the
// same currency the OCI Budget uses). Always Free steady state is 0, so the first tier is an early
// "any charge appeared" signal; higher tiers escalate. Complements the OCI Budget email alert on the
// Discord side (Budget alerts can only email — they cannot target the ONS Topic, and OCI Monitoring
// has no cost metric — so this is the correct path: reuse the daily Usage API poll with queryType=COST).
interface Tier {
  amount: number;
  label: string;
  color: number;
}

const TIERS: Tier[] = [
  { amount: 0.01, label: "청구 발생", color: 0xfaa72a }, // yellow — first ≥0.01 charge (earlier than Budget)
  { amount: 1, label: "누적 1 이상", color: 0xe86235 }, // orange — Budget guard level
  { amount: 5, label: "누적 5 이상", color: 0xe04343 }, // red
];

interface CostItem {
  "computed-amount"?: number;
  computedAmount?: number;
  currency?: string;
  service?: string;
}

interface CostResponse {
  items?: CostItem[];
}

function fmtIsoNoMillis(d: Date): string {
  // OCI requires ISO 8601 without millis: "2026-07-01T00:00:00Z"
  return d.toISOString().replace(/\.\d+Z$/, "Z");
}

export async function pollOciCost(env: Env): Promise<void> {
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  // Usage API has ~24h billing lag, so bound the window at start-of-today (UTC).
  const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

  const requestBody = JSON.stringify({
    tenantId: env.OCI_TENANCY_OCID,
    timeUsageStarted: fmtIsoNoMillis(monthStart),
    timeUsageEnded: fmtIsoNoMillis(todayStart),
    granularity: "MONTHLY",
    queryType: "COST",
    groupBy: ["service"],
  });

  const url = `https://usageapi.${env.OCI_REGION}.oci.oraclecloud.com/20200107/usage`;

  let headers: Record<string, string>;
  try {
    headers = await signOciRequest({
      method: "POST",
      url,
      body: requestBody,
      privateKeyPem: env.OCI_PRIVATE_KEY_PEM,
      tenancy: env.OCI_TENANCY_OCID,
      user: env.OCI_USER_OCID,
      fingerprint: env.OCI_KEY_FINGERPRINT,
    });
  } catch (e) {
    console.error("OCI cost request signing failed:", e);
    return;
  }

  const res = await fetch(url, { method: "POST", headers, body: requestBody });
  if (!res.ok) {
    const text = await res.text();
    console.error(`OCI Usage API (COST) ${res.status}: ${text.slice(0, 500)}`);
    return;
  }

  const data = await res.json<CostResponse>();
  let total = 0;
  let currency = "";
  const byService: Array<{ service: string; amount: number }> = [];
  for (const item of data.items ?? []) {
    const amt = item["computed-amount"] ?? item.computedAmount ?? 0;
    total += amt;
    if (!currency && item.currency) currency = item.currency;
    if (amt !== 0) byService.push({ service: item.service ?? "?", amount: amt }); // keep credits (negatives) so breakdown reconciles with total
  }

  const monthKey = monthStart.toISOString().slice(0, 7); // YYYY-MM
  const stateKey = `cost:${monthKey}:last-tier`;
  const lastTier = parseFloat((await env.STATUS_STORE.get(stateKey)) ?? "0");

  // Highest tier crossed that has not yet been alerted this month.
  let crossedTier: Tier | null = null;
  for (const t of TIERS) {
    if (total >= t.amount && t.amount > lastTier) {
      crossedTier = t;
    }
  }

  console.log(
    `oci-cost: month=${monthKey} total=${total.toFixed(4)} ${currency || "?"} lastTier=${lastTier} crossed=${crossedTier?.amount ?? "-"}`,
  );

  if (!crossedTier) return;

  const cur = currency || "?";
  const breakdown = byService.length
    ? byService.map((s) => `- ${s.service}: ${s.amount.toFixed(2)} ${cur}`).join("\n")
    : "(서비스별 분해 없음)";

  const result = await sendDiscordWebhook(env.DISCORD_WEBHOOK_OCI, {
    username: "OCI Cost",
    embeds: [
      {
        title: `💸 OCI PAYG 청구 — ${crossedTier.label} (${total.toFixed(2)} ${cur})`,
        description:
          `이번 달(${monthKey}) 누적 청구: **${total.toFixed(2)} ${cur}**.\n` +
          `Always Free 정상 상태는 0 — 의도치 않은 PAYG 청구인지 콘솔 Cost Analysis 확인.\n\n` +
          breakdown,
        color: crossedTier.color,
        timestamp: now.toISOString(),
        footer: { text: "OCI Usage API (COST) · ailert" },
      },
    ],
  });

  if (!result.ok) {
    console.error(`OCI cost Discord send failed: ${result.status} ${result.statusText}`);
    return;
  }

  // Persist the crossed tier only after a delivered alert (so a transient send failure re-alerts next tick).
  await env.STATUS_STORE.put(stateKey, String(crossedTier.amount));
}
