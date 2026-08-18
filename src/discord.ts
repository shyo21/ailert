import type { DiscordMessageEcho, DiscordWebhookBody } from "./types";

export interface DiscordSendResult {
  ok: boolean;
  status: number;
  statusText: string;
  /**
   * The created message as Discord echoed it back, or null when the response body was not JSON we
   * could read. Callers that attach components need this: Discord does not reject components it
   * refuses to keep, it returns 200 with them stripped, so the echo is the only evidence of what
   * actually landed.
   */
  message: DiscordMessageEcho | null;
}

export async function sendDiscordWebhook(
  webhookUrl: string,
  body: DiscordWebhookBody,
): Promise<DiscordSendResult> {
  const url = new URL(webhookUrl);
  url.searchParams.set("wait", "true");
  // Without this a plain channel webhook silently drops the `components` field. Set unconditionally:
  // it does nothing to a body that carries no components, and one code path cannot drift from the other.
  url.searchParams.set("with_components", "true");

  const response = await fetch(url.toString(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  let message: DiscordMessageEcho | null = null;
  if (response.ok) {
    try {
      message = await response.json<DiscordMessageEcho>();
    } catch {
      // Leave it null. A caller that cares treats "could not read" as "could not confirm" rather
      // than as "confirmed fine" — see handleNotify.
      message = null;
    }
  }

  return {
    ok: response.ok,
    status: response.status,
    statusText: response.statusText,
    message,
  };
}
