# Handover

The one place to pick this project up on another computer, by the owner or by Claude Code: where every piece lives,
what production looks like right now, how to handle the usual situations, what was decided and why, and what is left.
How the code works is in [DEVELOPMENT.md](DEVELOPMENT.md); what the gateway does is in [README.md](README.md).

**Keep this file current.** Claude Code's memory of this project stays on the computer it ran on, so anything worth
knowing next time (a new key, a changed renewal day, a decision, a new idea) belongs here, committed and pushed.

## Where everything lives

| What | Where | If it's lost |
|---|---|---|
| Code, settings (`wrangler.jsonc`), docs | This repository: https://github.com/yc9163/API-Key-Switcher (public) | — |
| The running gateway | Cloudflare Worker `claude-multi-key-gateway` (workers.dev subdomain `yunkangchen2017`); `npx wrangler login` to manage it | Redeploy from this repo |
| Usage history | Cloudflare D1 database `claude-usage`. Nothing is ever deleted from it | — |
| Anthropic keys | Cloudflare secrets `ANTHROPIC_KEY_1` … `_6` | Create a new key in that Console organization and `npx wrangler secret put ANTHROPIC_KEY_N` |
| GPT (OpenAI) keys | Cloudflare secrets `OPENAI_API_KEY`, `OPENAI_API_KEY_2` and `OPENAI_API_KEY_3` | Create a key in the matching organization at platform.openai.com and [update only that Secret](ADD-KEYS.md#owner) |
| Gemini keys | `GEMINI_API_KEY` and `GEMINI_API_KEY_2` | Use Google AI Studio and update the matching Secret. |
| Gateway keys | Cloudflare secrets `GATEWAY_KEY` (`main`) and `GATEWAY_KEY_<NAME>`; the values also sit wherever each one is used (the apps, `gateway-keys\` on a PC) | Put a new value under the same name; the old value stops working |
| Phone-alert topic | Cloudflare secret `NTFY_TOPIC`, plus `NTFY_TOPIC.txt` on the first PC | Put a new `NTFY_TOPIC` and subscribe the phone to it |
| `usage\` CSVs and `report.html` | On each Windows PC that runs `sync-usage.ps1`; copies of D1 | The first sync on a new PC downloads everything again |
| Automatic usage sync | A scheduled task on each Windows PC (`install-auto-sync.ps1`) | Install it again |

## Access for a new teammate

- **API caller.** Share a unique gateway key privately and link the [SDK guide](USING-THE-GATEWAY.md) or [HTTP examples](HTTP-EXAMPLES.md). No account membership is needed. The dashboard exposes usage labels, so keep them anonymous.
- **Trusted key issuer.** [Invite their own Cloudflare identity](ADD-KEYS.md#access) as Editor on `claude-multi-key-gateway` only. They can change existing secrets and deploy code that has access to the Worker’s bindings. No GitHub write access, separate D1 access or provider credentials are needed to issue keys. Review [offboarding](ADD-KEYS.md#revoke) separately for membership and issued keys.
- **Code contributor.** Local tests use mock credentials. Grant repository write permission only if the contributor needs to push directly. Never share an owner's login.

## Current state (2026-12-29)

- Gateway and public dashboard: https://claude-multi-key-gateway.yunkangchen2017.workers.dev/
- D1 `claude-usage`, id `8ceef542-1ceb-494c-9153-233b464e6a02`, all migrations up to `0008` applied.
- The same Cloudflare account holds the owner's other projects (D1 databases `dayhelper`, `avalon-roundtable`,
  `soniq-agent`, `manyou-data`, and other Workers that use all 5 free cron slots). Don't touch them.

### Anthropic keys

The dashboard, alerts, status API and new exports label slots 1?6 as Claude 1?6. Numeric slots and secret names are unchanged.

Six Claude Max 20x accounts, each its own Console organization with $200 of API credit per billing cycle, expiring at
the end of the cycle with no rollover. Each organization is Start tier: 4,000 RPM, 2M input and 400K output tokens per
minute on Claude Opus 5.5, and a $500/month Console spend cap. All six could use the same 13 models at the last check.

Keys 1 and 4 were replaced on 2026-12-09 with keys from two new accounts (the old ones answered 401 from
2026-11-19), with new renewal days. Key 1 answered 401 again on 2026-12-17 and was replaced the same day (same organization).
Key 3 ran out of credit on 2026-12-16 (a Kaggle job) and renews on the 23rd; its unrecorded spend was booked as a
`(manual adjustment)` row (see History).

| Slot | Credit renews (day of month, UTC) | Organization (first 8 characters) |
|---|---|---|
| 1 | 28 | `8710c762` |
| 2 | 9 | `41dba6f8` |
| 3 | 23 | `222b3a46` |
| 4 | 27 | `66e1c693` |
| 5 | 27 | `ee483867` |
| 6 | 24 | `01d4ae70` |

Requests go to the key whose credit expires soonest, so the order rotates through the month. On 2026-11-11 it was
3, 4, 6, 5, 1, 2. `gateway-status.ps1` or the dashboard shows the live order.

### GPT (OpenAI) keys

Served separately in OpenAI's format at `/openai/v1` (README, "GPT (OpenAI) key"), soonest-expiring credit first with
failover between the configured GPT keys:

| Key | Slot | Credit | Renews (UTC) | Organization (first 8) | Added |
|---|---|---|---|---|---|
| GPT 1 (`OPENAI_API_KEY`) | 100 | $200 a month ($100 until 2026-12-16) | 17th | `user-jno` | 2026-11-19 |
| GPT 2 (`OPENAI_API_KEY_2`) | 101 | $200 a month (US$174 was left of the cycle starting 2026-12-13; the $26 used before is a manual adjustment) | 13th | `user-bmv` | 2026-12-17 |
| GPT 3 (`OPENAI_API_KEY_3`) | 102 | $100 a month, $27 used before joining in the cycle starting 2026-12-18 | 18th | — | Manual secret entry by owner |

Auto-recharge was off on GPT 1 and GPT 2 at last check. Verify billing separately for GPT 3.

### Gemini key

Gemini 2 (slot 201) is the reserve. The $10 balance on 2026-12-29 is the first $10 grant dated 2026-12-17. Each 17th UTC adds $10, with each grant valid for one year. Keep `GEMINI_EXTRA_CREDITS_2` empty to avoid counting the opening grant twice. Use independent billing accounts.

Added on 2026-12-17: the first Gemini key at `/gemini` (README, "Gemini key"). Google adds $100 on the 17th of every
month and each grant expires a year later, so unused credit carries over (the owner, 2026-12-17). The gateway keeps
that balance from the first grant counted (`GEMINI_CREDIT_SINCE` "2026-12-17", assumed to be the first) and stops
billed Gemini requests at $0. If there was credit from before, it goes in `GEMINI_EXTRA_CREDITS`. The owner added the `GEMINI_API_KEY` secret on
2026-12-17.

### Gateway keys

| Name | Secret | Used by |
|---|---|---|
| `main` | `GATEWAY_KEY` | The owner's apps. Rotated by the owner on 2026-10-28 and not stored on any PC |
| `local` | `GATEWAY_KEY_LOCAL` | The PowerShell scripts on the first PC (`gateway-keys\local.txt`) |
| `phone` | `GATEWAY_KEY_PHONE` | The owner's phone (`gateway-keys\phone.txt` on the first PC) |
| `travelscape` | `GATEWAY_KEY_TRAVELSCAPE` | An app of the owner's; the value isn't stored on the first PC |
| `kaggle` | `GATEWAY_KEY_KAGGLE` | The owner's Kaggle notebooks (created 2026-12-16; `gateway-keys\kaggle.txt` on the first PC) |
| `jobpilot`, `myapp`, `fuel`, `ai_human_kiosk` | `GATEWAY_KEY_<NAME>` | The owner's apps, added outside these notes |
| `tft` | `GATEWAY_KEY_TFT` | An agent of the owner's (created 2026-12-17; `gateway-keys\tft.txt` on the first PC; usage guide: [USING-THE-GATEWAY.md](USING-THE-GATEWAY.md)) |

Secret name snapshot (2026-12-17): `ANTHROPIC_KEY_1`–`6`, `GATEWAY_KEY`, `GATEWAY_KEY_AI_HUMAN_KIOSK`, `GATEWAY_KEY_FUEL`,
`GATEWAY_KEY_JOBPILOT`, `GATEWAY_KEY_KAGGLE`, `GATEWAY_KEY_LOCAL`, `GATEWAY_KEY_MYAPP`, `GATEWAY_KEY_PHONE`, `GATEWAY_KEY_TFT`,
`GATEWAY_KEY_TRAVELSCAPE`, `NTFY_TOPIC`, `OPENAI_API_KEY`, `OPENAI_API_KEY_2`, `GEMINI_API_KEY`.
`DASHBOARD_KEY` is deliberately absent (public dashboard).

### Settings

In `wrangler.jsonc`: renewal days as above, `MONTHLY_CREDIT_USD` 200, key checks every 60 minutes with
`claude-opus-5-5` (GPT: a one-token embedding with `text-embedding-3-small`), spending cap $250 per rolling 24 hours (raised from $100
in the Cloudflare dashboard on 2026-12-16) shared by Claude, GPT and Gemini, GPT and Gemini credit settings as above.

## On a new computer

These steps are for code maintainers. To issue a gateway key on the existing Worker, follow [ADD-KEYS.md](ADD-KEYS.md) instead.

1. Install Node.js 22.18 or newer and Git.
2. Clone with `git clone https://github.com/yc9163/API-Key-Switcher.git`, then `cd API-Key-Switcher` and `npm ci`.
3. Use your own GitHub identity and verified noreply address when contributing to this public repository.
4. For production access, use `npx wrangler login`, then `npx wrangler whoami`. [Check the selected account](ADD-KEYS.md#cli) before `npx wrangler secret list`. The list changes as keys are issued or revoked.
5. Check the project locally with `npm run check`, `npm test` and `npx wrangler deploy --dry-run`.
6. Run the local mock as described in [DEVELOPMENT.md](DEVELOPMENT.md). It needs no real keys.
7. For the optional Windows usage sync, see [reader permissions](README.md#on-a-new-computer) before scheduling it.

Every time: `git pull` before working, `git push` after deploying. `npm run deploy` publishes whatever this computer has.
That holds for one-line settings changes too: a renewal day or the cap edited on a stale copy would deploy old code.

## Common situations

| Situation | What to do |
|---|---|
| A key runs out of credit | Nothing. The gateway moves to the next key, the dashboard shows a grey "Used up" with a full meter (no banner, no alert), and it returns by itself at renewal. If it ran out while the gateway had spent under 90% of it, it shows red "Used up elsewhere" and the phone gets an alert: the key or organization was used outside the gateway |
| Phone alert: credit came back on a different day than configured | That key's renewal day changed. `git pull`, edit `CREDIT_EXPIRY_DAY_N` in `wrangler.jsonc`, `npm run deploy`, update the table above, commit, push |
| Requests get `429 Gateway spending cap reached` | The shared rolling cap has been reached (currently $250 in `wrangler.jsonc`). It clears as older spending leaves the window. To spend more on purpose, e.g. before a renewal, `git pull`, raise `DAILY_SPEND_CAP_USD`, deploy, push, and lower it again afterwards |
| Replace an Anthropic key (revoked, leaked, another account) | `npx wrangler secret put ANTHROPIC_KEY_N`, then "Check keys now" on the dashboard. Console side (turn off auto-reload!): [upstream keys](ADD-KEYS.md#owner) |
| A seventh account | Code change: `SLOTS` and `Env` in `src/shared.ts`, a `CREDIT_EXPIRY_DAY_7` in `wrangler.jsonc`, then test against the mock |
| Give an app, device or person access | Add a gateway key: [create a key](ADD-KEYS.md#web). Revoke it by deleting the secret |
| Rotate `main` | `npx wrangler secret put GATEWAY_KEY`, then update the apps that use it |
| Gemini requests get `429 RESOURCE_EXHAUSTED` "Gateway stopped Gemini requests" | The estimated balance is used up. It resumes when the next monthly grant arrives. If Google's billing page shows more credit than the dashboard (say, credit from before 2026-12-17), add it as `GEMINI_EXTRA_CREDITS` and deploy; anything past Google's credit is charged to the card |
| Gemini's grant amount or day changes, or its key changes | `GEMINI_MONTHLY_CREDIT_USD` / `GEMINI_CREDIT_SINCE` in `wrangler.jsonc` and deploy; `npx wrangler secret put GEMINI_API_KEY`. Append `_2` to all three names for Gemini 2. [upstream keys](ADD-KEYS.md#owner) |
| A GPT key runs out of credit | GPT requests move to the next available GPT key. When all are exhausted the request fails (OpenAI's `429 credit_balance_exhausted`). Grey "Used up" on the dashboard, alert only if it ran out with under 90% spent through the gateway. Claude is not affected |
| Replace a GPT key, or its credit or renewal day changes | Use `npx wrangler secret put` with the matching Secret. Apply the same suffix (none, `_2` or `_3`) to `OPENAI_MONTHLY_CREDIT_USD` and `OPENAI_CREDIT_EXPIRY_DAY` in `wrangler.jsonc`, then test, deploy and push any config changes. [upstream keys](ADD-KEYS.md#owner) |
| Alerts on a new phone | Install ntfy and subscribe to the topic on server `ntfy.sh`. The topic name is shown in the ntfy app of a phone that's already subscribed (or in `NTFY_TOPIC.txt` on the first PC); if none has it, make a new random one, `npx wrangler secret put NTFY_TOPIC`, and subscribe every phone to it |
| Make the dashboard private | `npx wrangler secret put DASHBOARD_KEY` (README, "Online dashboard") |
| A deploy broke something | `npx wrangler deployments list` shows recent deployments (a `secret put` also creates one); `npx wrangler rollback <version-id>` returns to the one before the bad deploy. Migrations are additive, so older code still works. Then fix, deploy, push |
| `npm run migrate` fails with "A request to the Cloudflare API … failed" | Run it again until the migration shows ✅, before deploying |
| Dashboard footer says prices couldn't be updated | Anthropic changed its pricing page. The last good prices stay in use; fix `parsePricing` in `src/pricing.ts`, with a test |
| See what the Worker is doing | `npx wrangler tail` shows live requests and errors (no request bodies) |

## Decisions and why

- **Native Anthropic API only, no LiteLLM.** A local LiteLLM setup was tried first and dropped: a Worker is always on,
  needs no PC running, and passes any model through unchanged.
- **Spend the soonest-expiring credit first, in a fixed order.** Credit doesn't roll over. Ties go to the lowest slot
  instead of spreading traffic, because prompt caches belong to one organization: spreading requests out would rebuild
  the cache in every organization.
- **Renewal days and the $200 are settings, not looked up.** No Anthropic API exposes credit balances or expiry dates.
  The Admin API needs an Admin key, which individual organizations can't create, and the cost report returned 401 on
  all six keys. Verified on 2026-11-04; don't spend time on it again. The gateway does use every API it can get: prices
  (pricing page), models, rate limits (response headers, kept in `key_health`), and Anthropic's status page.
- **No cron.** The account's 5 free cron slots are used by other Workers, so key checks, price updates and model
  discovery run when gateway traffic or the dashboard triggers them. Workers Paid would allow a cron trigger.
- **Key checks hourly.** The owner said hourly, or even two or three times a day, is enough. A real request that hits a
  broken key reports it immediately anyway. A check costs about $0.0002 for all six keys.
- **Public dashboard (owner's choice).** It's kept cheap to abuse: data cached for a minute, "Check keys now" at most once
  per 5 minutes for everyone, organization IDs shortened, no keys or prompts, not indexed.
- **Shared spending cap.** The owner raised it from $100 to $250 on 2026-12-16. It uses estimated spend for the current UTC hour and the previous 23 hours.
- **A key that Anthropic says is out of credit shows a full meter**, with a note that some credit was used outside the
  gateway (owner's request), even when the gateway's own estimate is lower.
- **The dashboard shows projected unused credit as an overall estimate.** Each Claude and GPT row shows cycle spend and its renewal date.
- **One dashboard block per company (owner's choice, 2026-12-29).** Gemini credit adds up instead of resetting, so its block has its
  own columns (Balance, Next credit, Expires first) and explains them. The tier and RPM under each Claude key were removed at the
  owner's request; the limits are still recorded in `key_health`. On 2026-12-30 the owner also removed the "Models your keys can use"
  list and the "Anthropic API operational" label, and put Model prices above Recent errors. Open Anthropic incidents still show a notice.
- **Per-key budgets are optional.** Use `APP_DAILY_SPEND_CAP_USD_<NAME>` for an app. `GATEWAY_USAGE_READERS` includes `local` for Windows sync. A dedicated `GATEWAY_READ_KEY` can also read usage and status.
- **GPT background usage is settled once**, using the original caller metadata. The dashboard shows pending and unavailable costs, estimated available credit, and provider base prices. Migration `0008` adds the background response table and the index for app budgets.
- **UTC days everywhere**, matching the Console and when credit expires.
- **Scripts have their own `local` gateway key.** Rotating `main` once silently broke the automatic sync for a week.
- **Only token counts and costs are recorded**, never prompts or replies. Phone alerts are in Chinese.
- **GPT is a separate entry point, not a fallback (owner's choice, 2026-11-19).** Apps call it in OpenAI's format at
  `/openai/v1`. Translating Claude requests to GPT when Claude credit runs out was offered and declined: different
  models, tool formats and caching make the answers differ. It shares the gateway keys, the spending cap, the
  dashboard and alerts. Slots `100`, `101` and `102` belong to GPT 1, GPT 2 and GPT 3, even when a secret is absent.
- **Gemini is a separate entry point that stops at its credit (owner's choice, 2026-12-17).** Same pattern as GPT
  (slot `200`, `/gemini`, Google's native and OpenAI-compatible formats). Unlike OpenAI, Google keeps charging the card
  after promotional credit runs out, so the gateway stops billed Gemini requests once its own estimated balance
  (monthly grants that each last a year, soonest-expiring spent first) reaches $0. Today's spend is also kept in
  memory, so the stop holds even when D1 writes fail (see 2026-12-16). Models
  missing from Google's pricing page (24 of the 52 the key could use on 2026-12-17, e.g. gemini-2.5-pro) count at the
  dearest listed rates, so they can't slip past the stop at $0.
- **Free credit only, no paid top-ups (owner's choice, 2026-12-29).** When credit is gone, requests fail until the next
  credit arrives. One known limitation is therefore left alone: `GEMINI_EXTRA_CREDITS` added after a Gemini key has run out
  takes effect only at that key's next monthly grant.
- **Running out is not "down" (owner's choice, 2026-12-17).** Credit used up through the gateway is routine: grey "Used up",
  full meter, no banner, no alert. Down (red, banner, alert) means the key can't be used: invalid or revoked, billing,
  no permission, or credit gone while the gateway had spent under 90% of it. Gemini's row shows its balance, not a meter.
- **Only billed requests clear an out-of-credit mark** for GPT and Gemini: model lists and token counts work without
  credit, and used to send a false "back to normal" alert.
- **Streamed Chat Completions get `stream_options.include_usage` added** when the caller didn't set it; without it
  OpenAI reports no usage and the spend (and the cap) would miss those requests.

## Facts about Anthropic, OpenAI and Google worth knowing

- Max-plan API credit can't be used by Claude Code. Don't set `ANTHROPIC_API_KEY` or `ANTHROPIC_BASE_URL` globally on a
  machine that runs Claude Code.
- A new Max subscription must be 7 days old before its API credit can be claimed (claude.ai → Settings → Billing → API
  credits, linked to a Console organization).
- If auto-reload or a payment method is enabled in a Console organization, requests can spend real money after the
  credit runs out, and the gateway won't move to another key. Keep both off.
- `max_tokens: 0` requests are accepted and cost only the input tokens, so the gateway uses them as key checks.
- OpenAI: a key without credit gets `429` with code `credit_balance_exhausted` (older: `insufficient_quota`) on every
  billed endpoint; spend and usage limits are `429` with `*_spend_limit_exceeded` / `*_usage_limit_exceeded`, whose
  type can still read `insufficient_quota`. Its pricing page has a markdown version
  (`developers.openai.com/api/docs/pricing.md`, append `.md` to any docs page). Normal API keys can't read the credit
  balance either.
- Google (Gemini API): a Prepay billing account stops all keys with `402` at $0; a Postpay account keeps charging the
  card after promotional credit. Bad keys get `400 API_KEY_INVALID`; limits are `429 RESOURCE_EXHAUSTED`. Usage is in
  `usageMetadata` (cached tokens are part of `promptTokenCount`; thinking is billed as output). Docs pages have
  Markdown versions at `<page>.md.txt`, including the pricing page.
- Cloudflare D1 on the free plan allows 100,000 rows written per day **for the whole account** (all of the owner's
  databases). The gateway writes about six rows per request, so roughly 16,000 requests in a UTC day fill it; after
  that every write fails until midnight UTC (error code 7500). `npx wrangler d1 info claude-usage` shows the last 24
  hours.

## Open items and ideas

- An early Console screenshot showed one organization's credit expiring on the 11th, which matches no configured day.
  Worth a look at each organization's Billing → Promotional credits page. If a key's credit comes back on another day,
  its recovery alert says so.
- Some of the owner's traffic has no `x-gateway-app` header: a Haiku app that pre-warms a 10–24K-token prompt cache every
  few minutes. Tagging it would split it out on the dashboard. Its refresh interval should stay under 5 minutes, or each
  warm-up writes the cache again.
- GPT: OpenAI's Costs API (`/v1/organization/costs`) would give exact GPT spend, but needs an Admin key (`sk-admin-…`).
  Dedicated images, audio, files and batch endpoints are outside the current routes.
- Offered but not built:
  - a phone reminder a few days before a key renews with much credit left, so it gets used;
  - Message Batches passthrough (50% cheaper, but a batch must stay on the key that created it);
  - local-time days in `daily.csv`;
  - a cron trigger, if the account moves to Workers Paid.

## History

- **2026-10-28:** gateway deployed with keys 1–3; soonest-expiry routing; usage recorded in D1; the CSV sync and its
  scheduled task.
- **2026-11-04:**
  - named gateway keys, and keys 4–6;
  - the online dashboard, made public and moved to `/`;
  - the spending cap, phone alerts and the heatmap;
  - hourly key checks;
  - automatic prices and model discovery, the status page, rate limits and tier.
- **2026-11-11:** code published to GitHub, with the local mock, tests, DEVELOPMENT.md and this handover.
- **2026-11-19:** GPT (OpenAI) key support: `/openai/v1` entry point, OpenAI prices read daily, GPT on the dashboard
  and in alerts (deployed that day; GPT credit settings deployed 2026-11-25).
- **2026-12-17:** GPT key 2 added (failover between GPT keys; stored responses go to the key that made them).
- **2026-12-17:** Gemini key support (`/gemini`, stop at a $0 balance of $100 monthly grants that last a year); tested live with the real
  key (native and OpenAI-compatible). Key 1 replaced again. Key 3's spend lost on 2026-12-16 booked as a
  $178.07 `(manual adjustment)` (Key 3 shows $200 of $200). Live spending cap ($250) copied into `wrangler.jsonc`.
- **2026-12-16:** GPT credit raised to $200 a month. A Kaggle job ran ~26,000 requests in a day: D1's daily write
  limit filled, recording and the spending caps stopped working, and Key 3 was used up unseen.
- **2026-12-09:** keys 1 and 4 replaced (new accounts, renewing on the 28th and 27th).
- **2026-12-03:** deployed app budgets, restricted usage reads, GPT background reconciliation, and the dashboard's available credit and model prices. Applied D1 migration `0008`.
- **2026-12-21** Added instructions for scoped Worker access, gateway key handoff and three-provider examples. Documentation only.
- **2026-12-29** Deployed support for GPT 3. The $27 opening spend was recorded and verified once in `usage_daily` (day `2026-12-18`, slot `102`, empty client, app `(manual adjustment)`, model `(used before the gateway)`). Do not reapply it when entering or replacing the secret. This leaves $73 before new calls. It drops out of the cycle total on 2027-01-18 UTC and creates no request or hourly spend. The monthly grant stays at $100. The owner enters `OPENAI_API_KEY_3` privately, which activates the slot.
- **2026-12-29** Added Gemini 2 for manual secret entry. Slot 200 stays first until its credit runs out, then slot 201 serves billed requests. The original usage remains on slot 200.
- **2026-12-29** Dashboard keys split into Claude, GPT and Gemini blocks, with the Gemini credit rules explained on the page. Removed the tier and RPM line.
