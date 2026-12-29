# API Key Switcher · Claude / GPT / Gemini

用一个 **Gateway Key** 调用三家模型。网关已经部署在 Cloudflare Workers 上，应用只需配置网关地址、Key 的值和模型 ID。网关负责选择上游账号、在同一家服务内切换可用的 Key，并按调用方统计用量。

## 第一次使用

| 你现在有什么 | 下一步 |
| --- | --- |
| 我是所有者，准备邀请朋友 | [只授予这个 Worker 的 Editor 权限](ADD-KEYS.md#access)。Editor 也能改代码和现有密钥，只给可信的共同维护者。只需调用模型的人直接领取一个独立 Key 即可。 |
| 已收到 Cloudflare 邀请 | 用受邀邮箱接受邀请，打开 [Cloudflare 控制台](https://dash.cloudflare.com/) 里的 `claude-multi-key-gateway`，按 [网页步骤](ADD-KEYS.md#web) 创建 Key。也可用 [PowerShell 脚本或 Wrangler](ADD-KEYS.md#cli)。 |
| 已有 Gateway Key | 选择 [Python](USING-THE-GATEWAY.md)、[Node.js](#node) 或 [PowerShell / curl](HTTP-EXAMPLES.md)。先列模型，再选一家发一条短消息。无需 Cloudflare 或 GitHub 权限。 |
| 需要停用或更换 Key | [查找对应的 Secret，轮换或撤销](ADD-KEYS.md#revoke)。移除 Cloudflare 成员后，已经发出的 Key 仍然有效。 |

**创建时请先查重。** 在 Worker 的 **Settings → Variables and Secrets** 添加类型为 **Secret** 的 `GATEWAY_KEY_<新名字>`，把随机生成的值保存在密码管理器。重名会使旧值失效。应用把这个**值**存入 `GATEWAY_API_KEY`。仓库里没有线上 Key，正常接入无需运行 `npm run deploy` 或迁移数据库。

## 客户端怎么填

根地址为 `https://claude-multi-key-gateway.yunkangchen2017.workers.dev`。下表适用于会自动拼接接口路径的 SDK 或客户端。使用原始 HTTP 时请看[完整请求示例](HTTP-EXAMPLES.md)。

| 客户端协议 | Base URL | 示例模型 ID |
| --- | --- | --- |
| Anthropic Messages | `https://claude-multi-key-gateway.yunkangchen2017.workers.dev` | `claude-haiku-5-5` |
| OpenAI Responses 或 Chat Completions | `https://claude-multi-key-gateway.yunkangchen2017.workers.dev/openai/v1` | `gpt-6.1-sol` |
| Google Gen AI 原生 | `https://claude-multi-key-gateway.yunkangchen2017.workers.dev/gemini` | `gemini-3.8-flash` |
| Gemini 的 OpenAI 兼容 Chat Completions | `https://claude-multi-key-gateway.yunkangchen2017.workers.dev/gemini/v1beta/openai/` | `gemini-3.8-flash` |

- 三家均填写同一个 Gateway Key。仅支持 OpenAI 格式的客户端可以选 GPT 或 Gemini 兼容入口。Claude 需要原生 Messages 格式。
- 模型权限随上游账号变化。[查询模型列表](HTTP-EXAMPLES.md) 能验证 Key 和路由。生成会消耗共享额度，请先与所有者确认预算。
- [公开用量看板](https://claude-multi-key-gateway.yunkangchen2017.workers.dev/) 可按 Gateway Key 或 App 看用量。名称和 `x-gateway-app` 标签公开可见，避免填写个人信息。不要把 Key 放进网页前端、公开仓库、截图或聊天记录。

<a name="node"></a>

## Node.js 快速调用

如果已经为 Wrangler 安装了 Node.js 22.18 或更新版本，可以直接用官方 SDK。先在同一个终端[设置 `GATEWAY_API_KEY`](USING-THE-GATEWAY.md#setup)，再[检查模型 ID](HTTP-EXAMPLES.md)。在自己的应用目录或独立的空目录安装依赖，避免改动网关项目的依赖。

```sh
npm install @anthropic-ai/sdk openai @google/genai
```

将以下内容保存为 `ask.mjs`。运行 `node ask.mjs claude`、`node ask.mjs gpt` 或 `node ask.mjs gemini`，**选一条即可**。每次会发一条生成请求并使用额度。切换型号可设置 `CLAUDE_MODEL`、`OPENAI_MODEL` 或 `GEMINI_MODEL`。如果设置了 `GATEWAY_BASE_URL`，请确认它指向受信任的网关根地址。

```js
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { GoogleGenAI } from '@google/genai';

const apiKey = process.env.GATEWAY_API_KEY;
if (!apiKey) throw new Error('Set GATEWAY_API_KEY first');
const base = (process.env.GATEWAY_BASE_URL ||
  'https://claude-multi-key-gateway.yunkangchen2017.workers.dev').replace(/\/+$/, '');
const provider = process.argv[2];
const prompt = '请只回复 OK';

if (provider === 'claude') {
  const client = new Anthropic({ apiKey, baseURL: base, maxRetries: 0 });
  const reply = await client.messages.create({
    model: process.env.CLAUDE_MODEL || 'claude-haiku-5-5',
    max_tokens: 1024,
    messages: [{ role: 'user', content: prompt }],
  });
  for (const block of reply.content) {
    if (block.type === 'text') console.log(block.text);
  }
} else if (provider === 'gpt') {
  const client = new OpenAI({ apiKey, baseURL: base + '/openai/v1', maxRetries: 0 });
  const reply = await client.responses.create({
    model: process.env.OPENAI_MODEL || 'gpt-6.1-sol',
    input: prompt,
    max_output_tokens: 1024,
  });
  console.log(reply.output_text);
} else if (provider === 'gemini') {
  const client = new GoogleGenAI({
    apiKey, vertexai: false, apiVersion: 'v1beta',
    httpOptions: { baseUrl: base + '/gemini' },
  });
  const reply = await client.models.generateContent({
    model: process.env.GEMINI_MODEL || 'gemini-3.8-flash',
    contents: prompt,
    config: { maxOutputTokens: 1024 },
  });
  console.log(reply.text);
} else {
  throw new Error('Usage: node ask.mjs <claude|gpt|gemini>');
}
```

本地模拟服务验证过的 SDK 版本为 `@anthropic-ai/sdk@1.23.0`、`openai@7.80.0` 和 `@google/genai@3.12.0`。注意 [Anthropic](https://github.com/anthropics/anthropic-sdk-typescript) 和 [OpenAI](https://github.com/openai/openai-node) 用 `baseURL`，[Google](https://github.com/googleapis/js-genai) 用 `httpOptions.baseUrl`。已有 Chat Completions 客户端可对照 [GPT 和 Gemini 的兼容路径](HTTP-EXAMPLES.md#chat)。运行失败时请看[错误排查](USING-THE-GATEWAY.md#errors)。

---

## Maintainer reference

The deployed Worker supports up to six Anthropic keys, three OpenAI keys and two Gemini keys. Claude and GPT each use the soonest-expiring credit first within their own pool. Review provider terms before pooling or sharing access. For operational history see [HANDOVER.md](HANDOVER.md). For local mocks, tests and releases see [DEVELOPMENT.md](DEVELOPMENT.md).

## On a new computer

For code changes, install Git and Node.js 22.18 or newer, clone this repository and run `npm ci`. Local development uses the fake credentials in [.dev.vars.example](.dev.vars.example). The production Worker continues running independently. For production access, sign in with your own invited account and check the target as described in [the CLI guide](ADD-KEYS.md#cli).

On Windows, `gateway-status.ps1` and `sync-usage.ps1` read `gateway-keys\local.txt`. The **value** must have usage read permission, via `GATEWAY_READ_KEY` or a gateway key named in `GATEWAY_USAGE_READERS` (currently `local`). Renaming an ordinary key file does not grant this permission. `test-gateway.ps1` sends billable Claude requests and needs a model-capable key. Avoid rotating an existing key during setup.

## First-time deploy (Windows PowerShell)

Only needed to create the gateway from scratch in a new Cloudflare account (it already exists). Create the D1 database first (see the end of "Usage tracking"). Open PowerShell inside this folder:

```powershell
npm ci
npx wrangler login
npm run check
npm test
npm run migrate
npx wrangler deploy
npx wrangler secret put GATEWAY_KEY
npx wrangler secret put ANTHROPIC_KEY_1   # and so on for each account, up to ANTHROPIC_KEY_6
npx wrangler secret put NTFY_TOPIC        # optional: phone alerts
```

Each secret command asks you to paste its value privately. Create a **new, strong, random** GATEWAY_KEY; do not use your Anthropic API key as the gateway key. You may need to deploy first so Wrangler can associate secrets with the Worker. `secret put` publishes a new version.

After deployment, copy the `https://...workers.dev` URL shown by Wrangler.

## Multiple gateway keys

`GATEWAY_KEY` is recorded as `main`. Each `GATEWAY_KEY_<NAME>` secret authenticates a separate client. Give each caller a unique name and value. See [creation](ADD-KEYS.md#web), [verification](ADD-KEYS.md#verify) and [revocation](ADD-KEYS.md#revoke). A normal gateway key cannot read `/gateway/status` or `/gateway/usage`. A dedicated `GATEWAY_READ_KEY` can read these endpoints and cannot call models.

## Replace an account key

All six slots are in use. To replace one (revoked or leaked key, another account), paste the new key with `npx wrangler secret put ANTHROPIC_KEY_N`; no deploy or code change is needed. If the account renews on a different day, also change its `CREDIT_EXPIRY_DAY_N` (below) and deploy. A seventh slot needs a small code change (see HANDOVER.md). See [upstream key maintenance](ADD-KEYS.md#owner).

## GPT (OpenAI) key

Up to three OpenAI API keys (separate organizations) can sit beside the Claude keys, with their own entry point in OpenAI's format at `https://<worker>/openai/v1`. See [Python examples](USING-THE-GATEWAY.md) and [HTTP requests](HTTP-EXAMPLES.md#gpt).

- **Set up** each organization separately. Use `npx wrangler secret put OPENAI_API_KEY` for GPT 1, `OPENAI_API_KEY_2` for GPT 2 or `OPENAI_API_KEY_3` for GPT 3. Match the same suffix in `wrangler.jsonc` on `OPENAI_CREDIT_EXPIRY_DAY` (UTC) and `OPENAI_MONTHLY_CREDIT_USD`. Deploy changes to these settings. Only configured secrets participate. See [upstream key maintenance](ADD-KEYS.md#owner).
- **Separate from Claude:** GPT requests only use the GPT keys, and Claude requests never go to them; nothing about `/v1/messages` changes.
- **Failover** tries the soonest-expiring available credit first. A request can move to another GPT key on an account or service error. For `previous_response_id`, `conversation` or `GET /responses/{id}` the gateway also tries the other organizations on a missing response. Estimated credit is for reporting. OpenAI enforces the actual balance. Check automatic recharge and billing settings if you want to avoid paid overages.
- **Supported:** `POST /openai/v1/chat/completions`, `POST /openai/v1/responses` (both with streaming), `POST /openai/v1/responses/input_tokens`, `GET /openai/v1/responses/{id}`, `POST /openai/v1/embeddings`, `GET /openai/v1/models`. Images, audio, files, batches and realtime are not passed through (404).
- **Tracking:** recorded like Claude requests (as GPT 1, GPT 2 or GPT 3), counted toward the global and any per-key spending cap, with phone alerts when the key stops working or comes back. Prices come from OpenAI's pricing page with a built-in fallback. The estimate accounts for cached input, 30-minute and 12-hour cache writes, long prompts, processing tiers, and 2-hour and 8-hour background completion windows. Data-residency uplifts are excluded.
- **Background responses:** the dashboard shows requests awaiting usage under **Last 24 hours**. A response is settled once when a gateway retrieval or the background checker sees final usage. The checker runs on gateway traffic and dashboard refreshes, and the cost is attributed to the key and app that started the request. If final usage or pricing cannot be retrieved, the dashboard reports the cost as unavailable.
- **Streaming Chat Completions** report usage only when asked, so the gateway adds `stream_options: {"include_usage": true}` when the caller didn't set `stream_options`: the stream then ends with one extra chunk that has empty `choices` and the usage (the official SDKs handle it).
- **Key check:** every `KEY_CHECK_INTERVAL_MINUTES`, a one-token embedding request to `OPENAI_CHECK_MODEL` (about $0.00000002) shows on the dashboard whether the key works and has credit.
- Responses carry `x-gateway-backend: gpt-1`, `gpt-2` or `gpt-3`.

## Gemini key

Two Gemini API keys can sit beside the others at `https://<worker>/gemini`, in Google's own formats: the native Gemini API (what the google-genai SDKs use) and Google's OpenAI-compatible endpoint. See [Python examples](USING-THE-GATEWAY.md) and [HTTP requests](HTTP-EXAMPLES.md#gemini).

- **Set up:** `npx wrangler secret put GEMINI_API_KEY` (a key from Google AI Studio whose project has billing set up), then set `GEMINI_MONTHLY_CREDIT_USD` (each monthly grant), `GEMINI_CREDIT_SINCE` (the date of the first grant counted; its day of the month is the grant day) and, for credit that was already there, `GEMINI_EXTRA_CREDITS` (`"amount@expiry, ..."`) in `wrangler.jsonc`, and deploy. See [upstream key maintenance](ADD-KEYS.md#owner).
- **Fixed order.** Set `GEMINI_API_KEY_2` for a second independent credit pool and use the `_2` suffix for its three grant settings. Gemini 1 serves billed requests until its estimated balance is spent or Google returns a credit exhaustion error (402). Gemini 2 then serves requests until the primary has credit again. Rate limits, invalid credentials and network errors do not trigger rotation.
- **Each account has a separate balance.** Google adds the monthly credit on the grant day and each grant expires a year later, so unused credit carries over. The gateway replays the grants, their expiry and the estimated spend (soonest-expiring credit used first; `src/gemini-credit.ts`). When all configured balances reach $0, billed Gemini requests get `429 RESOURCE_EXHAUSTED` ("Gateway stopped Gemini requests …") until the next grant. That is routine, so there is no phone alert; the dashboard shows the Gemini balance at $0. This matters because Google keeps going after promotional credit is used up: a Postpay billing account is charged to its card (a Prepay account stops itself at $0 with a 402, which the gateway also recognises). Today's spend is also kept in memory, so the stop keeps working if recording fails. The dashboard's Gemini block shows each key's balance, the next monthly credit and the part that expires first.
- **Separate from Claude and GPT:** Gemini requests use their own two accounts. It shares the gateway keys, the daily spending cap and per-key caps.
- **Supported:** `POST /gemini/v1beta/models/{model}:generateContent`, `:streamGenerateContent` (with or without `alt=sse`), `:countTokens`, `:embedContent`, `:batchEmbedContents`, `GET /gemini/v1beta/models` (and the same under `/gemini/v1`), plus `POST /gemini/v1beta/openai/chat/completions`, `/embeddings` and `GET /gemini/v1beta/openai/models`. Files, caches, batches, Live and image or video generation are not passed through (404).
- **Gateway key:** sent the way Google's SDKs send an API key (`x-goog-api-key` or `?key=`), or as `Authorization: Bearer` for the OpenAI-compatible endpoint. It is never forwarded: the gateway sends its own Gemini key.
- **Tracking:** recorded as Gemini 1 or Gemini 2, priced from Google's pricing page (its Markdown version, read daily; built-in fallback) with cached input, prompts over the long-context threshold, and the Flex and Priority tiers. Thinking tokens count as output. Not modelled: audio input rates, grounding and tool fees, context-cache storage, and image or video output. Models without a published price (older models such as gemini-2.5-pro, aliases, Gemma, research agents) are counted at the dearest listed rates, so the credit stop errs on the early side instead of counting them as free; their records say so in `usage_json` (`priced`). Streamed OpenAI-format chats get `stream_options.include_usage` added (and are resent without it if Google ever rejects it).
- **Key check:** every `KEY_CHECK_INTERVAL_MINUTES`, a free model list shows whether the key is valid. Google exposes no credit balance; the gateway's own count is what stops it.
- Responses carry `x-gateway-backend: gemini-1` or `gemini-2`.

## Spend soonest-expiring credit first

Monthly Max-plan API credit expires at the end of each billing cycle with no rollover, so the gateway spends the credit that expires soonest first. For each key slot, set the day of the month its credit expires in `wrangler.jsonc` (`CREDIT_EXPIRY_DAY_1` … `_6`, as strings, `"0"` = unknown), then run `npx wrangler deploy`. Find the date in each organization's Console under **Billing → Promotional credits** (shown in UTC).

To see which organization each slot belongs to (compare with **Settings → Organization** in the Console) and the current priority order:

```powershell
powershell -ExecutionPolicy Bypass -File .\gateway-status.ps1
```

`GET /gateway/status` (gateway usage read permission required) returns the same data as JSON. It checks each key with the free model-list endpoint, so it spends no credit.

## Online dashboard and key checks

`https://<worker>/` is a public, live usage dashboard (same layout as `usage\report.html`) that works from any device; the API keeps working at the same address under `/v1/...` and still requires a gateway key. Anyone with the address can see key status, spend, renewal dates, gateway-key and app names, models and recent errors (organization IDs are shortened to 8 characters; no keys or prompts are ever shown), and search engines are told not to index it. The older `/dashboard` address and old `?key=` links redirect to `/`.

Public use is kept cheap: `/dashboard/data` is cached for a minute per Worker instance, and "Check keys now" runs at most one real key check per 5 minutes for everyone, however often it is pressed (each check costs about $0.0002 for six keys). To make the dashboard private again, put a `DASHBOARD_KEY` secret: the page then needs a link with `/?key=<DASHBOARD_KEY>` once, after which an HttpOnly cookie signs the browser in (keep that link in `DASHBOARD_LINK.txt` so `sync-usage.ps1` can read the data).

The page refreshes every minute while it is open and shows a red banner (and a "⚠" in the tab title) when a key can't be used: invalid or revoked key, out of credit, billing problem, or no permission. Each Claude key, including standby ones, is checked with a zero-output request (`max_tokens: 0` to `HEALTH_CHECK_MODEL`, a few input tokens each, recorded as app `(key check)`) at most once per `KEY_CHECK_INTERVAL_MINUTES` (wrangler.jsonc, default 60; e.g. `"480"` for about three times a day), triggered by gateway traffic and by opening the dashboard, plus on demand with "Check keys now" (at most once per 5 minutes). A real request that finds a key revoked or out of credit updates the dashboard (and sends a phone alert) immediately, so the interval only affects how soon problems on standby keys show up. There is no cron trigger because this account's 5 free cron slots are used by other Workers; with Workers Paid, add `"triggers": { "crons": ["0 * * * *"] }` to `wrangler.jsonc` to also check while nothing uses the gateway.

The dashboard shows estimated available credit, balances on unavailable keys, the next renewal, projected unused credit and spend against the 24-hour cap. Keys are listed in three blocks, one per company. Claude and GPT keys show their status, cycle spend, renewal, today's spend and last check. Gemini has its own columns, because its credit is a running balance: the balance, the next monthly credit, the part that expires first, today's spend and last check, with the rules written above them. Usage for the last 7, 30 or 90 days can be grouped by key, model, gateway key or app. The page ends with recent errors and base model prices in USD per million tokens for the configured providers. A view can be bookmarked as `/?days=7&by=model` (`by` accepts `key`, `model`, `client` or `app`).

**Used up vs. down.** A key that runs out of credit after the gateway itself spent (nearly) all of it is routine: the gateway moves to the next key, the row shows a grey "Used up" and a full meter, and nothing else happens. A key counts as *down* (red, in the banner, phone alert) only when it can't be used for another reason: invalid or revoked, a billing problem, no permission, or its credit ran out while the gateway had spent less than 90% of it ("Used up elsewhere", meaning someone used the key or organization outside the gateway). A Gemini row shows its balance instead of a meter, so a used-up key shows $0.

## Spending cap and phone alerts

`DAILY_SPEND_CAP_USD` (current repository setting `"250"`, `"0"` = off) caps estimated spend in any rolling 24 hours (the current UTC hour and the 23 before it, from `usage_hourly`). At the cap, metered Claude, GPT and Gemini requests return `429` ("Gateway spending cap reached …", `retry-after: 900`) until older spending leaves the window; free endpoints keep working. It is a runaway guard: each Worker instance re-reads the total at most once a minute and adds its own requests in between, so in-flight requests can overshoot it slightly. Raise it on days you deliberately want to spend more (e.g. using up credit before a renewal), then `npx wrangler deploy`.

Set `APP_DAILY_SPEND_CAP_USD_<NAME>` in `wrangler.jsonc` to add a rolling limit for one gateway key. For example, `"APP_DAILY_SPEND_CAP_USD_TRAVELSCAPE": "10"` applies a $10 limit to the `travelscape` key across Claude, GPT and Gemini. Unset or `"0"` leaves the key subject only to the global cap. Each budget uses the authenticated key name. The `x-gateway-app` header is a reporting label. Both limits use recorded estimates, so concurrent or pending requests can push spend beyond the configured amount.

Phone notifications go through [ntfy](https://ntfy.sh) when the `NTFY_TOPIC` secret is set (topic saved in `NTFY_TOPIC.txt`; install the ntfy app and subscribe to that topic on server ntfy.sh). They are sent once per change (`alert_state` table): a key becomes unusable (invalid or revoked, billing problem, no permission, or out of credit while the gateway had spent less than 90% of it, meaning it was used elsewhere) or works again; spend in the last 24 hours reaches 80% of the cap, reaches the cap, or falls back below it after being capped. Messages contain key numbers and dollar amounts, never keys or prompts. Anyone who knows the topic name can read them, so keep it private; to change it, put a new `NTFY_TOPIC` secret.

The dashboard reads `usage_daily` (totals per UTC day, key slot, gateway key, app and model, updated with each request; the last 180 days), `usage_hourly` (requests and cost per UTC hour, for the heatmap and the cap) and `key_health`; the gateway estimates each request's cost when it records it (`src/pricing.ts`), and the page splits it by token type with each model's base prices. `sync-usage.ps1` saves the same data into `usage\report.html`; opened on a computer that is online, that file switches to live numbers from the gateway (refreshed every minute) and falls back to the saved snapshot when offline.

## What updates itself, and what can't

- **Prices:** once a day the gateway reads Anthropic's pricing page in its markdown form (`https://platform.claude.com/docs/en/about-claude/pricing.md`; free, no API credit), parses the model price table (including tiers such as Claude Haiku 5.5's higher rate above 100,000 prompt tokens), checks the numbers are plausible, and stores them in the `settings` table. If the page can't be read or looks different, the last good table stays in use and the dashboard footer says so; the built-in table in `src/pricing.ts` is the fallback. Fast mode (2x), US-only inference (1.1x) and web search ($10 per 1,000) remain fixed rules.
- **Models:** once a day each Anthropic key lists its models (Models API, free); the dashboard shows every model with context window, maximum output, price and which keys can use it, and a phone alert announces models that appear later.
- **Rate limits:** every key check reads the `anthropic-ratelimit-*` and `anthropic-workspace-id` response headers (for `HEALTH_CHECK_MODEL`) and stores them in `key_health`. The dashboard doesn't show them; the Console's [Rate limits](https://platform.claude.com/spending/rate-limits) page has each organization's tier and limits.
- **Anthropic's status:** the dashboard reads the public status page (`status.claude.com/api/v2/summary.json`, at most every 5 minutes) and shows the Claude API's state plus any open incidents, so an Anthropic outage can be told apart from a problem with a key.
- **Exact spend:** once a day each key also tries Anthropic's cost report (`/v1/organizations/cost_report`); if it is ever accepted, the dashboard uses Anthropic's figure for that key instead of the estimate. With these keys it returns 401: it needs an Admin API key, which individual accounts can't create.
- **Renewal days and the monthly credit amount:** no Anthropic API exposes credit balances, promotional credits or their expiry (the Admin usage and cost reports need an Admin API key, are unavailable for individual accounts, and report spend only), so these stay in `wrangler.jsonc`. To catch a renewal day that has changed, the recovery notification for a key whose credit comes back on a different UTC day than its configured renewal day says so (or suggests a day if none is set).

## Usage tracking

Every `POST /v1/messages` call is recorded in the `claude-usage` D1 database (binding `USAGE_DB`, schema in `migrations/`): time, key slot, organization, app label, model, status/error type, streaming, token counts (input, output, cache write, cache read), keys skipped, duration, request ID and Anthropic's raw `usage` object. To split usage by project, send an `x-gateway-app: <name>` header (e.g. via the SDK's default headers); it is recorded, never forwarded to Anthropic. Prompts and replies are never stored. Recording happens in the background and never fails or delays a request. Streams pass through unchanged; only the first and last 16 KB are kept in memory to read `message_start` / `message_delta`. If the client disconnects mid-stream, the record has `completed = 0` and the output count may be partial.

To copy the records to this computer and see estimated spend per key in its current credit cycle:

```powershell
powershell -ExecutionPolicy Bypass -File .\sync-usage.ps1
```

It appends new records to `usage\usage.csv` (one row per request; open it in Excel) with the gateway's `est_cost_usd` for each (records from before the gateway priced requests use the table at the top of the script). It then rebuilds `usage\daily.csv`: one row per key per UTC day (days without use included as zeros) with requests, errors, tokens, `est_cost_usd`, and `cycle_to_date_usd`, the running total since that key's last renewal day (`CREDIT_EXPIRY_DAY_N`). The estimates cover traffic through this gateway. The Console's Billing page has the exact balance. `GET /gateway/usage?after_id=N&limit=1000` (gateway usage read permission required) returns the raw rows.

Each sync also saves `usage\report.html`: the online dashboard with a snapshot of its data built in. Opened while the computer is online it shows live numbers; offline, the snapshot.

To sync automatically, register a Windows scheduled task ("Claude gateway usage sync") that runs `auto-sync.ps1` without a window one minute after you sign in and one minute after every unlock (e.g. waking from sleep). The latest run's output is in `usage\last-sync.log`:

```powershell
powershell -ExecutionPolicy Bypass -File .\install-auto-sync.ps1             # install (re-run after moving this folder)
powershell -ExecutionPolicy Bypass -File .\install-auto-sync.ps1 -Uninstall  # remove
```

To recreate the database elsewhere: `npx wrangler d1 create claude-usage`, put its ID in `wrangler.jsonc`, then `npx wrangler d1 migrations apply claude-usage --remote`.

## Routing and caveats

- Keys are tried in order of soonest credit expiry; keys without a configured date come after every dated key, and ties go to the lowest slot. The order is deliberately stable: prompt caches belong to one organization, so keeping traffic on one key keeps cache hits (spreading requests across keys would rebuild the cache in each organization). Gateway tries each configured key in turn when a key can't serve the request: 401 (bad/revoked key), 402 (billing), 403 (no permission), 429 (rate limit / spend cap), 500, 502, 503, 504, 529, and a 400 whose message is about credit balance, spend limits or billing (an organization that ran out of credit). Any other 400 is the request's own fault and is returned immediately.
- A key that reports "credit balance is too low" is recorded in the `key_state` table and tried last by every Worker instance until its renewal date (on renewal day itself, for an hour at a time until the new credit arrives); the record is cleared as soon as the key succeeds again. `GET /gateway/status` shows it as `out_of_credit_until`.
- Keys that just failed with 401/402/other billing errors are tried last for 30 minutes; after a 429, for the `retry-after` time (max 10 minutes). This memory is per Worker instance and best effort.
- `UPSTREAM_ORIGIN` (unset in production) points the gateway at the fake Anthropic API in `dev/` for local testing (see DEVELOPMENT.md).
- Forwarded Claude responses include `x-gateway-backend: N` for slot 1–6. GPT responses identify `gpt-1`, `gpt-2` or `gpt-3` and Gemini responses identify `gemini-1` or `gemini-2`.
- **No credit balance feed**: Anthropic's API doesn't report remaining credit, so routing uses the configured renewal days and the "credit balance is too low" error, and the dashboard's spend figures are estimates of traffic through the gateway.
- **No guarantee against paid usage**: if an organization has purchased credits, auto-reload, or postpaid billing enabled, requests may spend money after promotional credits run out. Configure each Console account accordingly.
- Each provider keeps its own format: Claude only through the native Anthropic endpoints, GPT under `/openai/v1`, Gemini under `/gemini`.
- Native Anthropic endpoints only for Claude: `POST /v1/messages` (including streaming as pass-through), `POST /v1/messages/count_tokens`, `GET /v1/models`, `GET /v1/models/{id}`. Claude models can't be called in OpenAI's format; `/openai/v1/...` uses only the GPT keys. No files, batches, or other endpoints.
- Streaming response body passes through unchanged once the upstream starts returning successfully; the Worker never retries in the middle of a stream.
- Requests with ambiguous fetch/network errors are not retried to avoid duplicate charges.
- Production: add rate limiting/access policies, logging of metadata without secrets, and stronger abuse protection if this gateway is made accessible outside your own trusted applications. Keep GATEWAY_KEY server-side, never in public frontend JavaScript.
- `/health` endpoint is unauthenticated for availability checks.
