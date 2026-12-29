# 拿到一个 Gateway Key，调用 Claude、GPT 和 Gemini

用一个 **Gateway Key** 就能调用三家模型。调用时不需要 Cloudflare 或 GitHub 权限，也不需要服务商原始 Key。还没拿到 Key 的朋友请先看[创建和管理 Key](ADD-KEYS.md)。

- 只想在应用里填配置，直接看下面的表。
- 想用终端发请求，见 [PowerShell 和 curl 示例](HTTP-EXAMPLES.md)。使用 JavaScript 见 [Node.js 示例](README.md#node)。
- 想用 Python，先[设置环境变量](#setup)，再[列出可用模型](#models)。生成示例可选 [Claude](#claude)、[GPT](#gpt)、[Gemini 原生](#gemini) 或 [Gemini 兼容接口](#chat)。

## 应用里怎么填

API Key 一栏填网关 Key 的完整值。先选对协议，再复制对应的 **Base URL**。下表适用于会自动拼接请求路径的客户端。只接受完整请求 URL 的工具请用 [HTTP 示例](HTTP-EXAMPLES.md)。

| 客户端协议 | Base URL | 模型 ID 示例 |
|---|---|---|
| Claude · Anthropic Messages | `https://claude-multi-key-gateway.yunkangchen2017.workers.dev` | `claude-haiku-5-5` |
| GPT · OpenAI Responses 或 Chat Completions | `https://claude-multi-key-gateway.yunkangchen2017.workers.dev/openai/v1` | `gpt-6.1-sol` |
| Gemini · Google Gen AI SDK | `https://claude-multi-key-gateway.yunkangchen2017.workers.dev/gemini` | `gemini-3.8-flash` |
| Gemini · OpenAI Chat Completions | `https://claude-multi-key-gateway.yunkangchen2017.workers.dev/gemini/v1beta/openai/` | `gemini-3.8-flash` |

如果应用只支持 OpenAI Chat Completions，可以选 GPT 或 Gemini 兼容接口。Claude 需要支持 Anthropic Messages 的客户端。切换服务商时要同时换地址、协议和模型。网关不会自动跨服务商切换。

<a name="setup"></a>

## 1. 在本机设置 Key

如果已经在同一终端设置了 `GATEWAY_API_KEY`，直接到[第 2 步](#models)。否则从以下方式中选一种。变量只在当前终端及其子进程中生效，用完关闭终端。脚本创建的 Key 保存在运行脚本的那台电脑的 `gateway-keys/<名称>.txt`，克隆仓库不会带上它。

**Windows PowerShell** 在仓库根目录运行。把 `demo_7f3c` 换成自己的文件名。

```powershell
$env:GATEWAY_API_KEY = (Get-Content -Raw -LiteralPath '.\gateway-keys\demo_7f3c.txt' -ErrorAction Stop).Trim()
```

如果是从密码管理器拿到的值，改用下面两行，在提示框里粘贴 Key。

```powershell
$secret = Read-Host 'Gateway Key' -AsSecureString
$env:GATEWAY_API_KEY = [System.Net.NetworkCredential]::new('', $secret).Password
```

**macOS 或 Linux（Bash）** 在提示后粘贴 Key，输入不会回显。

```bash
{
  read -r -s -p 'Gateway Key: ' GATEWAY_API_KEY
  echo
  export GATEWAY_API_KEY
}
```

- 示例默认连接上表中的网关。自建部署可设置 `GATEWAY_BASE_URL` 为自己的可信网关根地址，不含 `/v1`、`/openai` 或 `/gemini`。所有示例都会把 Key 发到该地址。
- 请勿把 Key 写进源码、日志、URL、浏览器前端或公开笔记本。生产环境请将 Key 保存在服务端的密钥管理工具里。泄露后立即通知管理员[撤销或轮换](ADD-KEYS.md#revoke)。
- 在使用 Claude Code 的电脑上，避免全局改动 `ANTHROPIC_API_KEY` 或 `ANTHROPIC_BASE_URL`，以免影响原有登录和计费。

<a name="models"></a>

## 2. 先验证 Key 和模型

以下脚本只获取三家的模型列表，不生成内容。用 Python 3.11 或更高版本，把代码保存成 UTF-8 编码的 `list_models.py`，在上一步的终端运行 `python list_models.py`。macOS 或 Linux 上可将 `python` 换成 `python3`。

```python
import json
import os
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

base = os.getenv("GATEWAY_BASE_URL", "https://claude-multi-key-gateway.yunkangchen2017.workers.dev").rstrip("/")
key = os.environ["GATEWAY_API_KEY"]
checks = [
    ("Claude", "/v1/models", {"x-api-key": key, "anthropic-version": "2023-06-01"}),
    ("GPT", "/openai/v1/models", {"Authorization": f"Bearer {key}"}),
    ("Gemini", "/gemini/v1beta/models", {"x-goog-api-key": key}),
]
for provider, path, headers in checks:
    try:
        with urlopen(Request(base + path, headers=headers), timeout=30) as response:
            data = json.load(response)
    except HTTPError as exc:
        print(provider, "HTTP", exc.code)
        continue
    except URLError as exc:
        print(provider, exc.reason)
        continue
    if provider == "Gemini":
        ids = [m["name"].removeprefix("models/") for m in data["models"]
               if "supportedGenerationMethods" not in m or "generateContent" in m["supportedGenerationMethods"]]
    else:
        ids = [m["id"] for m in data["data"]]
    print(provider, "HTTP 200", *sorted(ids))
```

每家返回 `HTTP 200` 和模型 ID，说明该入口的鉴权和模型查询成功。这里只展示首批结果。列表里可能有专用模型，也可能有模型受账号权限或额度限制，最终以实际调用为准。Gemini 返回支持的方法时，脚本会筛选支持 `generateContent` 的模型。调用时去掉 `models/` 前缀。

可以在当前终端设置 `CLAUDE_MODEL`、`OPENAI_MODEL` 或 `GEMINI_MODEL` 覆盖下方示例的默认型号。例如在列表中看到 `claude-sonnet-5-5` 后，用 PowerShell 运行 `$env:CLAUDE_MODEL = 'claude-sonnet-5-5'`，或在 Bash 中运行 `export CLAUDE_MODEL=claude-sonnet-5-5`。三家的模型列表会变化，[看板](https://claude-multi-key-gateway.yunkangchen2017.workers.dev/)上的价格表不能保证有调用权限。

## 3. 发一条真实请求

**以下每次生成都会使用共享额度。** 先选一家测试。

1. 在项目的 Python 虚拟环境里运行 `python -m pip install -U anthropic openai google-genai`，也可以只装对应小节所需的包。
2. 把所选示例单独保存为 `try_gateway.py`，在同一个终端运行 `python try_gateway.py`。正常会打印模型回复。遇到错误请看[常见问题](#errors)。

本地模拟测试使用了 `anthropic==2.23.0`、`openai==3.74.1` 和 `google-genai==3.12.0`。如果新版 SDK 行为变化，可以用这些版本复现请求格式。

<a name="claude"></a>

### Claude · Anthropic Messages

安装 [anthropic](https://github.com/anthropics/anthropic-sdk-python)。SDK 会拼接 `/v1/messages`，并添加鉴权头和 `anthropic-version`。网关接受 `x-api-key` 或 `Authorization: Bearer`。

```python
import os
from anthropic import Anthropic

base = os.getenv("GATEWAY_BASE_URL", "https://claude-multi-key-gateway.yunkangchen2017.workers.dev").rstrip("/")
client = Anthropic(api_key=os.environ["GATEWAY_API_KEY"], base_url=base, max_retries=0)
reply = client.messages.create(
    model=os.getenv("CLAUDE_MODEL", "claude-haiku-5-5"),
    max_tokens=1024,
    messages=[{"role": "user", "content": "请只回复 OK"}],
)
print("".join(block.text for block in reply.content if block.type == "text"))
```

回复可能包含思考块，示例只取文本块。[Haiku 5.5 的思考会计入输出上限](https://platform.claude.com/docs/en/build-with-claude/effort)。遇到 `stop_reason="max_tokens"` 且没有文本时，可适当提高上限。迁移旧代码时先去掉 `budget_tokens`、强制工具选择、预填助手回复和采样参数，确认目标模型和 API 版本支持后再逐项添加。

<a name="gpt"></a>

### GPT · OpenAI Responses

安装 [openai](https://github.com/openai/openai-python)。SDK 使用 `Authorization: Bearer`，发往 `/openai/v1/responses`。

```python
import os
from openai import OpenAI

base = os.getenv("GATEWAY_BASE_URL", "https://claude-multi-key-gateway.yunkangchen2017.workers.dev").rstrip("/")
client = OpenAI(api_key=os.environ["GATEWAY_API_KEY"], base_url=base + "/openai/v1", max_retries=0)
model = os.getenv("OPENAI_MODEL", "gpt-6.1-sol")
reply = client.responses.create(model=model, input="请只回复 OK", max_output_tokens=1024)
print(reply.output_text)
```

已有 Chat Completions 应用时，保留上面的初始化和 `model`，将最后两行替换为下面这段，走 `/openai/v1/chat/completions`。使用 [GPT-6.1 Sol 的工具调用](https://developers.openai.com/api/docs/models/gpt-6.1-sol) 时请选择 Responses。

```python
reply = client.chat.completions.create(
    model=model,
    messages=[{"role": "user", "content": "请只回复 OK"}],
    max_completion_tokens=1024,
)
print(reply.choices[0].message.content)
```

<a name="gemini"></a>

### Gemini · Google 原生接口

安装 [google-genai](https://github.com/googleapis/python-genai)。这里显式使用 Gemini Developer API 的 `v1beta` 和 `generate_content`，通过 `x-goog-api-key` 调用 `/gemini/v1beta/models/{model}:generateContent`。

```python
import os
from google import genai

base = os.getenv("GATEWAY_BASE_URL", "https://claude-multi-key-gateway.yunkangchen2017.workers.dev").rstrip("/")
client = genai.Client(
    vertexai=False,
    api_key=os.environ["GATEWAY_API_KEY"],
    http_options={"base_url": base + "/gemini", "api_version": "v1beta"},
)
reply = client.models.generate_content(
    model=os.getenv("GEMINI_MODEL", "gemini-3.8-flash"),
    contents="请只回复 OK",
    config={"max_output_tokens": 1024},
)
print(reply.text)
```

<a name="chat"></a>

### Gemini · OpenAI 兼容接口

安装 [openai](https://github.com/openai/openai-python)。这里使用 [Google 的 Chat Completions 兼容接口](https://ai.google.dev/gemini-api/docs/openai)，请求发往 `/gemini/v1beta/openai/chat/completions`。这个入口不支持 `client.responses.create()`。

```python
import os
from openai import OpenAI

base = os.getenv("GATEWAY_BASE_URL", "https://claude-multi-key-gateway.yunkangchen2017.workers.dev").rstrip("/")
client = OpenAI(
    api_key=os.environ["GATEWAY_API_KEY"],
    base_url=base + "/gemini/v1beta/openai/",
    max_retries=0,
)
reply = client.chat.completions.create(
    model=os.getenv("GEMINI_MODEL", "gemini-3.8-flash"),
    messages=[{"role": "user", "content": "请只回复 OK"}],
    max_tokens=1024,
)
print(reply.choices[0].message.content)
```

## 4. 更多接口和用量

| 服务 | 网关还支持 | 未开放的接口示例 |
|---|---|---|
| Claude | Messages 流式输出、`count_tokens`、模型详情 | Message Batches、Files、Skills、Managed Agents |
| GPT | Responses 和 Chat 流式输出、后台 Responses、`responses/input_tokens`、`GET responses/{id}`、embeddings、模型详情 | Images、Audio、Files、Batches、Realtime |
| Gemini 原生 | `v1` 和 `v1beta` 下的 `streamGenerateContent`、`countTokens`、`embedContent`、`batchEmbedContents`、模型详情 | Interactions、Files、Caches、Batches、Live |
| Gemini 兼容 | Chat 流式输出、embeddings、模型列表和详情 | Responses |

- Claude 和 GPT 各自在同一家服务商的上游 Key 间切换。查询或续接已保存的 OpenAI 回复时，保留响应 ID，网关会尝试匹配原账号。Gemini 1 和 Gemini 2 分别累计额度。计费请求优先使用 Gemini 1，额度用完才切换到 Gemini 2。主账号重新有额度后自动优先使用它。
- 三家计费请求共享网关的滚动 24 小时预算，也受管理员为当前 Key 单独设置的上限约束。并发、未结算的后台任务或数据库配额耗尽都可能让估算值偏离实际费用。跑大批量任务前请联系管理员。
- [按 Key 查看用量](https://claude-multi-key-gateway.yunkangchen2017.workers.dev/?days=7&by=client)。也可以加 `x-gateway-app` 请求头区分项目，例如在 `Anthropic(...)` 或 `OpenAI(...)` 中增加 `default_headers={"x-gateway-app": "demo"}`。项目标签只用于统计。公开看板能看到 Key 名称、标签、模型和用量，避免使用姓名、邮箱或机密内容。

<a name="errors"></a>

## 5. 常见问题

| 现象 | 怎么处理 |
|---|---|
| `KeyError: 'GATEWAY_API_KEY'` | 回到设置变量的终端，确认用它启动了 Python。普通 Python 脚本不会自动读取 `.env` |
| `401 Invalid gateway key` | 确认填了完整的值，检查是否刚被替换或撤销。不要填 Secret 名称或 Cloudflare Token |
| `403 Gateway usage read permission required` | 普通 Key 没有 `/gateway/status`、`/gateway/usage` 的读取权限。改用第 2 步验证 |
| `403 This key only has gateway usage read permission` | 这是用量只读 Key，请向管理员申请调用模型的 Key |
| `400`、`404` 或 `405` | 对照上表核对 Base URL、协议、模型 ID 和请求参数。留意重复的 `/v1/v1`，Claude 手写 HTTP 还要传 `anthropic-version` |
| `413` | 减少请求体大小，网关上限为 32 MB（32,000,000 字节） |
| `429 Gateway spending cap reached` 或 `Spending cap reached for gateway key` | 分别为共享或单 Key 上限。按 `Retry-After` 等待旧花费移出窗口，必要时联系管理员 |
| `429 Gateway stopped Gemini requests` | Gemini 估算余额已用完，等待新额度或主动改用其他服务商 |
| 上游限流、`529` 或 `5xx` | 先查看看板状态，再退避重试。连接中断时上游可能已经处理请求，直接重发可能重复扣费 |

需要排查时，只提供服务商、模型、请求路径、时间和脱敏错误。请勿发送 Key、完整请求头或带凭据的截图。
