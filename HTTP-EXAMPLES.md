# 用 PowerShell 或 curl 调用网关

[领用或创建 Key](ADD-KEYS.md) · [Python SDK](USING-THE-GATEWAY.md) · [Node.js](README.md#node) · [常见错误](USING-THE-GATEWAY.md#errors) · [按 Key 查看用量](https://claude-multi-key-gateway.yunkangchen2017.workers.dev/?days=7&by=client)

不需要安装 Python 或克隆仓库。先在自己的电脑上选择一种终端，完成第 1、2 步。然后在**同一终端**选 [Claude](#claude)、[GPT](#gpt) 或 [Gemini](#gemini) 发一条请求。已有 OpenAI 格式的应用可直接看 [Chat Completions](#chat)。以下例子都用同一个网关 Key。

## 1. 设置地址和 Key

如果刚按创建指南设置过 `GATEWAY_API_KEY`，以下命令会沿用该值。否则请在提示后粘贴随机值。不要粘贴 `GATEWAY_KEY_...` 这个变量名。仅使用你信任的网关地址。

**Windows PowerShell**（含 Windows PowerShell 5.1）

```powershell
$base = 'https://claude-multi-key-gateway.yunkangchen2017.workers.dev'
if (-not $env:GATEWAY_API_KEY) {
  $secret = Read-Host 'Gateway Key' -AsSecureString
  $env:GATEWAY_API_KEY = [System.Net.NetworkCredential]::new('', $secret).Password
}
$claude = @{ 'x-api-key' = $env:GATEWAY_API_KEY; 'anthropic-version' = '2023-06-01' }
$bearer = @{ Authorization = "Bearer $env:GATEWAY_API_KEY" }
$google = @{ 'x-goog-api-key' = $env:GATEWAY_API_KEY }
```

**macOS、Linux 或 Git Bash**（用 Bash 和 curl 7.55 或更新版本）

```bash
base='https://claude-multi-key-gateway.yunkangchen2017.workers.dev'
if [[ -z "$GATEWAY_API_KEY" ]]; then
  read -r -s -p 'Gateway Key: ' GATEWAY_API_KEY
  printf '\n'
fi
export GATEWAY_API_KEY

gateway_request() {
  local auth
  case "$1" in
    claude) auth="x-api-key: $GATEWAY_API_KEY" ;;
    openai) auth="Authorization: Bearer $GATEWAY_API_KEY" ;;
    gemini) auth="x-goog-api-key: $GATEWAY_API_KEY" ;;
    *) return 2 ;;
  esac
  shift
  printf '%s\n' "$auth" | curl -sS -H @- -H 'Content-Type: application/json' \
    -w '\nHTTP %{http_code}\n' "$@"
}
```

Bash 的 `gateway_request` 通过标准输入把鉴权头交给 curl。`openai` 表示使用 Bearer 认证，也适用于 Gemini 兼容接口。请勿开启命令追踪或 curl 的详细日志。

<a name="models"></a>

## 2. 查模型，验证 Key

这三条 GET 请求都不生成内容。可以只运行目标服务的那一行。

**PowerShell**

```powershell
(Invoke-RestMethod "$base/v1/models" -Headers $claude).data.id
(Invoke-RestMethod "$base/openai/v1/models" -Headers $bearer).data.id
(Invoke-RestMethod "$base/gemini/v1beta/models" -Headers $google).models.name
```

**Bash**

```bash
gateway_request claude "$base/v1/models" -H 'anthropic-version: 2023-06-01'
gateway_request openai "$base/openai/v1/models"
gateway_request gemini "$base/gemini/v1beta/models"
```

成功时返回 `HTTP 200` 和模型列表。PowerShell 只打印 ID。Claude 和 GPT 看 `data[].id`，Gemini 看 `models[].name`，选择支持 `generateContent` 的模型。示例只读第一页，**列表可访问不代表所有型号都能生成**。例如 GPT 列表中的 embedding 模型不能用来聊天。`/health` 和公开看板不验证 Key。

**以下 POST 请求会消耗共享额度。** 示例请模型回复 OK。需要更换模型时，在 JSON 的 `model` 字段或 Gemini 原生请求的 URL 中替换 ID。示例输入使用 ASCII，以便在旧版 PowerShell 中直接运行。含中文的 JSON 可用 `-Body ([Text.Encoding]::UTF8.GetBytes($body))` 发送。

<a name="claude"></a>

## 3. Claude · Messages

[Anthropic Messages](https://platform.claude.com/docs/en/api/messages/create) 需要 `anthropic-version` 和 `max_tokens`。回复里的 `content` 可能还包括思考块，提取 `type=text` 的内容。

```powershell
$body = '{"model":"claude-haiku-5-5","max_tokens":1024,"messages":[{"role":"user","content":"Reply only OK."}]}'
$r = Invoke-RestMethod "$base/v1/messages" -Method Post -Headers $claude -ContentType 'application/json' -Body $body
$r.content | Where-Object type -eq 'text' | Select-Object -ExpandProperty text
```

```bash
gateway_request claude "$base/v1/messages" -H 'anthropic-version: 2023-06-01' \
  -d '{"model":"claude-haiku-5-5","max_tokens":1024,"messages":[{"role":"user","content":"Reply only OK."}]}'
```

<a name="gpt"></a>

## 4. GPT · Responses

[OpenAI Responses](https://developers.openai.com/api/reference/resources/responses/methods/create) 接受 `input`。原始 JSON 中的文本在 `output` 里的消息块中。Python SDK 的 `reply.output_text` 是便捷属性。

```powershell
$body = '{"model":"gpt-6.1-sol","input":"Reply only OK.","max_output_tokens":1024}'
$r = Invoke-RestMethod "$base/openai/v1/responses" -Method Post -Headers $bearer -ContentType 'application/json' -Body $body
$r.output | Where-Object type -eq 'message' | ForEach-Object { $_.content } | Where-Object type -eq 'output_text' | Select-Object -ExpandProperty text
```

```bash
gateway_request openai "$base/openai/v1/responses" \
  -d '{"model":"gpt-6.1-sol","input":"Reply only OK.","max_output_tokens":1024}'
```

<a name="gemini"></a>

## 5. Gemini · generateContent

[Gemini 原生接口](https://ai.google.dev/api/generate-content) 的模型名在路径里。若模型列表返回 `models/gemini-3.8-flash`，路径里只保留一次 `models/`。回复见 `candidates[].content.parts[].text`。

```powershell
$body = '{"contents":[{"role":"user","parts":[{"text":"Reply only OK."}]}],"generationConfig":{"maxOutputTokens":1024}}'
$r = Invoke-RestMethod "$base/gemini/v1beta/models/gemini-3.8-flash:generateContent" -Method Post -Headers $google -ContentType 'application/json' -Body $body
$r.candidates[0].content.parts.text
```

```bash
gateway_request gemini "$base/gemini/v1beta/models/gemini-3.8-flash:generateContent" \
  -d '{"contents":[{"role":"user","parts":[{"text":"Reply only OK."}]}],"generationConfig":{"maxOutputTokens":1024}}'
```

<a name="chat"></a>

## 6. 已有 Chat Completions 客户端

下面演示 [Gemini 的 OpenAI 兼容入口](https://ai.google.dev/gemini-api/docs/openai)。改用 GPT 时，把路径换成 `/openai/v1/chat/completions`，把模型换成支持 Chat 的 GPT 型号，并将 `max_tokens` 改为 `max_completion_tokens`。两者都使用 Bearer 认证，读取 `choices[0].message.content`。Gemini 兼容入口不支持 Responses。

```powershell
$body = '{"model":"gemini-3.8-flash","messages":[{"role":"user","content":"Reply only OK."}],"max_tokens":1024}'
$r = Invoke-RestMethod "$base/gemini/v1beta/openai/chat/completions" -Method Post -Headers $bearer -ContentType 'application/json' -Body $body
$r.choices[0].message.content
```

```bash
gateway_request openai "$base/gemini/v1beta/openai/chat/completions" \
  -d '{"model":"gemini-3.8-flash","messages":[{"role":"user","content":"Reply only OK."}],"max_tokens":1024}'
```

如果没有显示文本，PowerShell 可运行 `$r | ConvertTo-Json -Depth 20` 检查返回的状态、停止原因和用量。Bash 直接显示整个 JSON。遇到 `401`、`404` 或 `429` 时请看[常见问题](USING-THE-GATEWAY.md#errors)，不要反复发送生成请求。用完关闭终端，清除本次会话中的 Key 和请求头。
