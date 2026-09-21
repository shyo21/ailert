# AGENTS.md

Cloudflare Worker relaying AI service status page updates to Discord.
Two delivery modes: webhook relay (Claude, GitHub) and 2-minute polling
(OpenAI) diffed against KV state.

- **Run locally**: `npm run dev` (`wrangler dev`).
- **Deploy**: `npm run deploy` (`wrangler deploy`).
- **Type-check**: `npm run check` (`tsc --noEmit`).
- **Regenerate bindings**: `npm run cf-typegen` (`wrangler types`).
- **Secrets are Worker secrets, never in the repo.** Set per-service Discord
  webhook URLs with `npx wrangler secret put DISCORD_WEBHOOK_<SERVICE>`.
  Local development uses `.dev.vars`, which is gitignored.
- **Add a service** in `src/config.ts`: `PAGE_CONFIG` for webhook-based
  services, `POLLING_TARGETS` for polled ones.
- Handlers in `src/index.ts`: `fetch` validates the Statuspage payload and
  posts a formatted embed; `scheduled` runs every 2 minutes and pushes only
  new or updated incidents from the latest 10 against `STATUS_STORE` (KV).
