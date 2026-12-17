# Using the gateway (for apps and coding agents)

One address gives you Claude, GPT and Gemini, each in its provider's own API format, with a **gateway key** in place
of the provider's API key. The gateway picks the real key, fails over between Claude keys, records usage per gateway
key, and enforces spending caps. How it works inside: [README.md](README.md).

Base address: `https://claude-multi-key-gateway.yunkangchen2017.workers.dev`

## The gateway key

- You get your own gateway key from the owner (each app or agent has one, e.g. `tft`). On the owner's PC it is in
  `gateway-keys\<name>.txt` in this folder.
- Put it in an environment variable or an untracked `.env` file, e.g. `GATEWAY_API_KEY`. Never commit it, print it,
  log it or put it in a public notebook. If it leaks, the owner revokes it with
  `new-gateway-key.ps1 -Name <name> -Remove`.
- Send it wherever the SDK sends its API key: `x-api-key` (Anthropic), `Authorization: Bearer` (OpenAI and the
  OpenAI-compatible Gemini endpoint), `x-goog-api-key` or `?key=` (Gemini).
- Optional: label requests with an `x-gateway-app: <project>` header to split usage on the dashboard.

## Claude (Anthropic Messages API)

Base URL is the address itself (the SDK adds `/v1/messages`). Default model `claude-opus-5-5`; also
`claude-sonnet-5-5`, `claude-haiku-5-5`, `claude-fable-5-1` and the others listed on the dashboard.

```python
import os
from anthropic import Anthropic
client = Anthropic(api_key=os.environ["GATEWAY_API_KEY"],
                   base_url="https://claude-multi-key-gateway.yunkangchen2017.workers.dev",
                   default_headers={"x-gateway-app": "tft"})
msg = client.messages.create(model="claude-opus-5-5", max_tokens=16000,
                             messages=[{"role": "user", "content": "Hello"}])
```

Supported: `POST /v1/messages` (streaming too), `POST /v1/messages/count_tokens`, `GET /v1/models`. Not passed through:
Message Batches, Files, Skills, Managed Agents.

Current Claude API rules that trip up older code: Claude Opus 5.5 always thinks (`thinking: {"type": "disabled"}` and
`budget_tokens` return 400; lower `output_config.effort` instead, default `medium`); `tool_choice` `any`/`tool` returns
400 on Opus 5.5 and Sonnet 5.5; no assistant prefill; with the newer SDKs, `temperature`/`top_p`/`top_k` return 400.

## GPT (OpenAI format)

Base URL `.../openai/v1`. Models such as `gpt-6.1-sol`, `gpt-6-luna`, `gpt-6.2-astra`.

```python
from openai import OpenAI
client = OpenAI(api_key=os.environ["GATEWAY_API_KEY"],
                base_url="https://claude-multi-key-gateway.yunkangchen2017.workers.dev/openai/v1")
reply = client.responses.create(model="gpt-6.1-sol", input="Hello")
```

Supported: chat completions, responses (streaming and background), `responses/input_tokens`, `responses/{id}`,
embeddings, models. There are two GPT keys behind the gateway: it switches between them by itself, and continuing a
stored response (`previous_response_id`) reaches the key that created it, so you don't need to do anything special. Not passed through: images, audio, files, batches, realtime.

## Gemini (Google's formats)

Native API (google-genai SDK) at `.../gemini`; OpenAI-compatible at `.../gemini/v1beta/openai/`. Models such as
`gemini-3.8-flash`, `gemini-3.5-flash-lite`, `gemini-4-carbon` (some older names, e.g. `gemini-2.5-flash-lite`, are
closed to new accounts; Google's error names the replacement).

```python
from google import genai
client = genai.Client(api_key=os.environ["GATEWAY_API_KEY"],
                      http_options={"base_url": "https://claude-multi-key-gateway.yunkangchen2017.workers.dev/gemini"})
reply = client.models.generate_content(model="gemini-3.8-flash", contents="Hello")
```

Supported: `generateContent`, `streamGenerateContent`, `countTokens`, `embedContent`, `batchEmbedContents`, model
lists, and the OpenAI-compatible chat completions and embeddings. Not passed through: files, caches, batches, Live,
image and video generation.

## Limits and errors to handle

| Response | Meaning | What to do |
|---|---|---|
| `401` "Invalid gateway key" | Wrong or revoked gateway key | Check `GATEWAY_API_KEY`; ask the owner |
| `429` "Gateway spending cap reached" | All apps together spent the daily cap (rolling 24 hours) | Wait (`retry-after`); don't retry in a loop |
| `429` "Spending cap reached for gateway key …" | Your key's own daily cap | Wait, or ask the owner to raise it |
| `429` "Gateway stopped Gemini requests" | The Gemini credit balance is at $0 | Use Claude or GPT until the next monthly grant |
| `429`/`529`/`5xx` from the provider | Rate limit or overload | Back off and retry; Claude requests already fail over between keys |

- **Volume:** the gateway's usage database (Cloudflare's free plan) records about 16,000 requests a day for the whole
  account. Past that, recording and the spending caps stop working until midnight UTC (this happened on 2026-12-16
  with a 26,000-request job). Keep batch jobs well under that, and ask the owner before running more than a few
  thousand requests a day.
- **Don't** set `ANTHROPIC_BASE_URL` or `ANTHROPIC_API_KEY` globally on a machine that runs Claude Code: the Max-plan
  credit behind the gateway can't be used by Claude Code.
- Usage and spend per gateway key are on the public dashboard at the base address.
