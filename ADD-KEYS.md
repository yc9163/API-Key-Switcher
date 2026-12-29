# 创建、交接和撤销网关 Key

**只想调用模型？** 拿到一个网关 Key 后，直接看 [Claude、GPT 和 Gemini 调用示例](USING-THE-GATEWAY.md)。同一个值可以调用三家已配置的服务，费用计入网关所有者的上游账号。

**要自己创建 Key？** 先接受 [Cloudflare 邀请](#access)，然后任选 [网页](#web) 或 [命令行](#cli) 创建一次，最后 [验证并交接](#verify)。网页方式不需要安装软件或下载仓库。[公开仪表盘](https://claude-multi-key-gateway.yunkangchen2017.workers.dev/) 只能查看用量、检查上游状态，不能创建 Key。

<a name="access"></a>

## 1. 所有者邀请可以管理网关的人

1. 用有 **Super Administrator** 权限的账号登录 [Cloudflare 控制台](https://dash.cloudflare.com/)，进入 **Workers & Pages → claude-multi-key-gateway**。
2. 在 Worker 的概览页点 **Invite**，输入朋友自己的邮箱，选择 **Editor** 后发送邀请。也可以在 **Manage Account → Members → Invite members** 添加权限策略，范围选 **Individual Workers**，仅勾选 `claude-multi-key-gateway`，角色选 **Editor**。
3. 朋友用受邀邮箱登录自己的 Cloudflare 账号并接受邀请。确认在所有者的 Cloudflare 账户下能打开该 Worker。建议双方开启两步验证。无需共享账号密码、Cloudflare API Token、GitHub 写权限、独立 D1 权限或上游密钥。

**只授权给可信的维护者。** 这是管理该 Worker 的 Secret 所需的最低角色。Editor 还能覆盖或删除其他 Secret、修改设置、部署能访问现有密钥和绑定数据库的代码。Cloudflare 不提供只允许新增 `GATEWAY_KEY_*` 的角色。如果只想让朋友使用模型，所有者可以自己完成下面步骤，只交付一个独立网关 Key。

参考 [从 Worker 邀请成员](https://developers.cloudflare.com/changelog/post/2026-09-21-invite-members-to-workers/)、[成员权限管理](https://developers.cloudflare.com/fundamentals/manage-members/manage/) 和 [Workers 权限表](https://developers.cloudflare.com/workers/authorization/workers/)。

<a name="naming"></a>

## 2. 每个应用或使用者分配一个新名字

| 项目 | 示例和规则 |
| --- | --- |
| 用量看板上的名字 | `demo_7f3c` 仅为占位，**请换成自己的唯一名字**。用 1–32 个英文字母、数字或下划线，避开 `main`、`local` 和其他已有名称。 |
| Cloudflare Secret 名 | 给名字加前缀并大写，例如 `GATEWAY_KEY_DEMO_7F3C`。网关将后缀转为小写记录用量。 |
| Secret 值 | 每次单独生成的一串随机字符。**这个值才是应用的 API Key**。保存在密码管理器里，Cloudflare 保存后不再显示原文。 |
| 应用环境变量 | `GATEWAY_API_KEY`。这个名字用于本指南及调用示例，不用在 Cloudflare 添加同名变量。 |

先在 **Settings → Variables and Secrets** 或 `npx wrangler secret list` 核对已有名称。**同名写入会替换旧值，旧客户端会失效。** 不要只改大小写，也不要复用已分配的值。名字和 `x-gateway-app` 标签可能出现在公开看板上，避开邮箱、真实姓名等隐私信息。主 Key 是 `GATEWAY_KEY`，`local` 在当前配置中有读取全部用量明细的权限。

<a name="web"></a>

## 3A. 在 Cloudflare 网页创建

先按[命名规则](#naming)查重。例如 `GATEWAY_KEY_DEMO_7F3C`，请把后缀换成自己的新名字。**编辑已有名称会使旧 Key 失效。**

1. 用密码管理器生成并保存一串 **64 个随机十六进制字符**，或使用同等强度的随机字母数字串。每个 Key 用不同的值。也可以在已安装 Node.js 的私人终端执行下面的命令生成，复制并保存输出。
   ```sh
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
   ```
2. 在 [Cloudflare 控制台](https://dash.cloudflare.com/) 打开 **Workers & Pages → claude-multi-key-gateway → Settings → Variables and Secrets → Add**。
3. **Type** 选 **Secret**，**Variable name** 填第 2 节选好的全新 `GATEWAY_KEY_...`，**Value** 粘贴保存好的随机值。不要选 Text，也不要把值写进 `wrangler.jsonc`。
4. 点 **Deploy**。确认列表中出现新名称，稍等几秒即可 [验证](#verify)。无需另行运行 `wrangler deploy`。

网页和 `wrangler secret put` 都会更新线上 Worker。详见 [Cloudflare Secret 操作说明](https://developers.cloudflare.com/workers/configuration/secrets/)。

<a name="cli"></a>

## 3B. 在自己的电脑上创建

安装 [Git](https://git-scm.com/) 和 [Node.js](https://nodejs.org/) 22.18 或更新版本。在 PowerShell 或 Bash 中运行以下命令。已经下载过仓库就直接进入含 `wrangler.jsonc` 的项目根目录，跳过前两行。Windows 若拦截 npm 或 npx 脚本，可分别使用 `npm.cmd` 和 `npx.cmd`。

```sh
git clone https://github.com/yc9163/API-Key-Switcher.git
cd API-Key-Switcher
npm ci
npx wrangler login
npx wrangler whoami
```

在浏览器中授权自己的 Cloudflare 账号。如果可以访问多个账户，先按 `whoami` 的结果指定**网关所属账户**。将下面的占位文字替换成该账户 ID。此设置只影响当前终端。不要把 D1 数据库 ID 当作账户 ID。

- PowerShell 用 `$env:CLOUDFLARE_ACCOUNT_ID = '网关所属账户ID'`。
- Bash 用 `export CLOUDFLARE_ACCOUNT_ID='网关所属账户ID'`。

运行 `npx wrangler secret list` 检查目标。应该看到已有的 `GATEWAY_KEY`、`GATEWAY_KEY_...` 和上游 Secret 名称。若提示没权限、没有这个 Worker、要创建新 Worker 或名称列表明显不符，先停下核对授权、账户和项目目录。

### Windows PowerShell 自动生成并上传

在**私人终端**中整段运行以下代码。它会随机生成一个名称，检查远端名称和本地文件，然后运行 [创建脚本](new-gateway-key.ps1)。脚本会显示完整 Key，并将它明文写入 Git 已忽略的 `gateway-keys\<名字>.txt`。共享屏幕或开启终端录制时请改用网页。

```powershell
. {
  $keyName = 'app_' + [guid]::NewGuid().ToString('N').Substring(0, 12)
  $keyFile = ".\gateway-keys\$keyName.txt"
  $secrets = npx.cmd wrangler secret list --format json
  if ($LASTEXITCODE -ne 0) { throw 'Cannot list secrets' }
  $names = ($secrets -join "`n" | ConvertFrom-Json -ErrorAction Stop).name
  if ($names -notcontains 'GATEWAY_KEY') { throw 'Check the Cloudflare account and Worker' }
  if ($names -contains "GATEWAY_KEY_$keyName" -or (Test-Path -LiteralPath $keyFile)) {
    throw 'Name already in use'
  }
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\new-gateway-key.ps1 -Name $keyName
  if ($LASTEXITCODE -ne 0) { throw 'Check Cloudflare before retrying' }
  $env:GATEWAY_API_KEY = (Get-Content -LiteralPath $keyFile -Raw -ErrorAction Stop).Trim()
}
```

将 `$keyName` 和脚本生成的 Key 一起存入密码管理器。若上传后写文件失败，先检查线上是否已有该名称。每次重跑整段会分配新名字。接下来直接做 [验证](#verify)。

### macOS、Linux 或 Windows 手动上传

使用密码管理器生成并保存新值，规则同网页方式。下面的命令适用于 Bash 和 PowerShell。**先将示例名替换成已查重的新名字**。

```sh
npx wrangler secret put GATEWAY_KEY_DEMO_7F3C
```

等 Wrangler 提示输入时粘贴随机值并回车。不要把值作为命令行参数。上传成功后用 `npx wrangler secret list` 确认名称。此方式不会生成本地 Key 文件。

<a name="verify"></a>

## 4. 验证并交接

先在当前终端设置 `GATEWAY_API_KEY`。使用上面 PowerShell 自动脚本且仍在原终端就跳过输入步骤。以下测试只读取 Claude 模型列表，不提交生成请求。

**PowerShell** 的隐藏输入和测试如下。

```powershell
$secret = Read-Host 'Gateway Key' -AsSecureString
$env:GATEWAY_API_KEY = [System.Net.NetworkCredential]::new('', $secret).Password
```

```powershell
$env:GATEWAY_BASE_URL = 'https://claude-multi-key-gateway.yunkangchen2017.workers.dev'
$headers = @{ 'x-api-key' = $env:GATEWAY_API_KEY; 'anthropic-version' = '2023-06-01' }
$result = Invoke-RestMethod -Uri "$env:GATEWAY_BASE_URL/v1/models?limit=1" -Headers $headers -ErrorAction Stop
$result.data | Select-Object -First 1 -Property id
```

**Bash** 使用 `curl` 从标准输入读取请求头。

```bash
{
  read -r -s -p 'Gateway Key: ' GATEWAY_API_KEY
  printf '\n'
  export GATEWAY_API_KEY
  export GATEWAY_BASE_URL='https://claude-multi-key-gateway.yunkangchen2017.workers.dev'
  curl -sS -w '\nHTTP %{http_code}\n' "$GATEWAY_BASE_URL/v1/models?limit=1" \
    -H 'anthropic-version: 2023-06-01' -H @- <<EOF
x-api-key: $GATEWAY_API_KEY
EOF
}
```

成功时能看到模型 ID。模型列表可以验证认证和这条路由，不能保证每个模型都有生成额度。接着在同一终端按 [PowerShell 或 curl](HTTP-EXAMPLES.md)、[Python](USING-THE-GATEWAY.md#models) 或 [Node.js](README.md#node) 示例按需测试三家服务。

| 现象 | 处理 |
| --- | --- |
| `401 Invalid gateway key` | 检查 Secret 名前缀、是否已部署、客户端是否使用完整随机值。刚保存时稍等再试。 |
| `403`，涉及 `/gateway/status` 或 `/gateway/usage` | 普通网关 Key 默认没有明细权限。请用模型列表验证。反过来，`GATEWAY_READ_KEY` 只能读取明细，不能调用模型。 |
| `429` 或 `503` | 阅读响应正文，区分上游限流、全局或单 Key 预算、Gemini 余额、预算查询失败和未配置上游。联系所有者确认，避免反复重试。 |

**交付给使用者**时，通过密码管理器的安全分享功能只交付这一个 Key 的值、网关地址和调用指南，另行告知预算及停用联系人。不要共享整个 `gateway-keys` 目录，不要把值放进仓库、截图、网页前端或公开笔记本。用完可关闭终端，或在 Bash 运行 `unset GATEWAY_API_KEY`，在 PowerShell 运行 `Remove-Item Env:GATEWAY_API_KEY`。不再维护时执行 `npx wrangler logout` 退出本机 Wrangler 登录。

<a name="revoke"></a>

## 5. 轮换、撤销与收回权限

- **计划更换**。先创建一个新名字，把使用方迁移到新值，验证后撤销旧 Key。若旧 Key 有单独预算，先让所有者给新名字配置预算。直接替换同名 Secret 会让旧值在变更生效后失效，历史统计仍归入原名。
- **泄露或停用**。在 Worker 的 **Settings → Variables and Secrets** 核对完整名称，删除对应 Secret 并部署。也可在项目目录执行 `npx wrangler secret delete GATEWAY_KEY_DEMO_7F3C`，先把占位名换成要撤销的实际名称。之后用 `npx wrangler secret list` 确认已消失，并确认旧值访问模型列表返回 `401 Invalid gateway key`，再清理本地副本。脚本的 `-Remove` 仅检查 Wrangler 退出码，取消删除也可能被误判为成功并清掉本地文件。
- **朋友不再维护**。所有者在 **Manage Account → Members** 移除对应 Worker 的权限策略，另行清点并撤销不再需要的网关 Key。取消邀请、收回 Editor 权限或退出 Wrangler 都不会自动撤销已签发的 Key。单独删除本地文件也不会停用远端 Key。

<a name="owner"></a>

## 附录 · 所有者维护预算和上游凭据

创建普通网关 Key 到上一步就完成了。下列操作影响整套生产网关。上游 Key 由服务商签发，仅保存在 Worker Secret 中，客户端只拿网关 Key。

| 服务 | Worker Secret | 对应的普通配置 |
| --- | --- | --- |
| [Anthropic Console](https://platform.claude.com/) | `ANTHROPIC_KEY_1` 至 `ANTHROPIC_KEY_6` | `CREDIT_EXPIRY_DAY_1` 至 `CREDIT_EXPIRY_DAY_6`，共用 `MONTHLY_CREDIT_USD` |
| [OpenAI](https://platform.openai.com/api-keys) · GPT 1 | `OPENAI_API_KEY` | `OPENAI_CREDIT_EXPIRY_DAY`、`OPENAI_MONTHLY_CREDIT_USD` |
| OpenAI · GPT 2 | `OPENAI_API_KEY_2` | `OPENAI_CREDIT_EXPIRY_DAY_2`、`OPENAI_MONTHLY_CREDIT_USD_2` |
| OpenAI · GPT 3 | `OPENAI_API_KEY_3` | `OPENAI_CREDIT_EXPIRY_DAY_3`、`OPENAI_MONTHLY_CREDIT_USD_3` |
| [Google AI Studio](https://aistudio.google.com/apikey) · Gemini 1 | `GEMINI_API_KEY` | `GEMINI_CREDIT_SINCE`、`GEMINI_MONTHLY_CREDIT_USD`、`GEMINI_EXTRA_CREDITS` |
| Google AI Studio · Gemini 2 | `GEMINI_API_KEY_2` | `GEMINI_CREDIT_SINCE_2`、`GEMINI_MONTHLY_CREDIT_USD_2`、`GEMINI_EXTRA_CREDITS_2` |

在服务商后台选择正确的组织或项目。更换上游凭据前，先核对账单和额度期限。

- Claude 在对应 Console 组织创建 API Key。若使用赠送额度，在 Billing → Promotional credits 核对 UTC 到期日。例如更换第 4 个账号时，同时核对 `ANTHROPIC_KEY_4` 和 `CREDIT_EXPIRY_DAY_4`。第 7 个账号需要扩展代码。
- GPT 在目标组织的项目下创建 API Key，按表中 GPT 1、GPT 2 或 GPT 3 对应的名称更新。三个位置的额度和到期日独立。请确认新 Key 属于独立的额度池，同一组织的多个 Key 可能共享余额。若只打算用赠送额度，请检查 Claude 和 GPT 账号的自动充值及其他付费设置。
- Gemini 在 AI Studio 选择对应的结算项目，确认预付或后付模式。核对余额和过期时间，防止估算与实际账单有偏差。若首笔记录之前有可用额度，可按 `100@2027-11-17, 40@2027-10-17` 这样的格式补录，避免重复计入每月额度。

### 手动接入 Gemini 2

在仓库根目录确认已登录正确账户，先用 `npx.cmd wrangler secret list` 查重。然后运行下面的命令，在提示后粘贴独立额度账号的 Google AI Studio 密钥。

```powershell
npx.cmd wrangler secret put GEMINI_API_KEY_2
```

Gemini 1 额度耗尽后才使用 Gemini 2。Gemini 1 再次有额度时恢复优先。两个位置分别累计，普通限流、网络错误和无效密钥不会触发切换。Gemini 2 自 2026-12-17 起每月 17 日 UTC 新增 10 美元，每笔有效一年。首笔已包含当前余额，不要再补 10 美元。看板余额是估算值，服务商实际账单可能不同。

### 手动接入 GPT 3

仓库已为 GPT 3 配置每月 100 美元，每月 18 日按 UTC 刷新。确认已部署支持第 3 个位置的版本，并按[命令行步骤](#cli)登录正确的 Cloudflare 账户。在项目目录先用 `npx wrangler secret list` 查重。已存在 `OPENAI_API_KEY_3` 时，再次写入会替换它。

```powershell
npx.cmd wrangler secret put OPENAI_API_KEY_3
```

出现输入提示后再粘贴 OpenAI 官方密钥，按回车。Wrangler 会发布这项变更。打开[网关看板](https://claude-multi-key-gateway.yunkangchen2017.workers.dev/)查看 **GPT 3** 的独立检查结果、额度和下次刷新日。显示 Standby 表示在等待轮到它。上游优先使用最早到期的可用额度，客户端仍用原来的网关 Key 和 `/openai/v1`。实际由第三个账号服务时，响应头为 `x-gateway-backend: gpt-3`。

月额度保持为完整金额。接入前已使用的金额只补记到对应周期的 `usage_daily`，同一笔只记一次。看板显示估算用量，切换依据是上游实际响应。若服务商允许自动充值或后付费，估算余额不会阻止额外费用。

### 更新和验证

1. 在 Cloudflare 编辑对应 Secret，或在项目目录用 `npx wrangler secret put` 加表中的完整名称。保存后检查仪表盘上**对应位置**的健康状态。Claude 和 GPT 各自在本服务内切换上游，模型列表成功可能来自另一个位置。确认切换后在服务商侧撤销旧凭据。只替换 Worker Secret 不会注销服务商处的旧值。
2. [wrangler.jsonc](wrangler.jsonc) 中的配置值均为字符串。Claude 和 GPT 的到期日填 UTC 月内日期，未知填 `"0"`。Gemini 按首笔日期、每月金额及已有余额估算一年期额度，已有余额格式为 `金额@到期日`，多笔用逗号分隔。余额估计耗尽时网关暂停计费请求。实际账单以服务商为准。
3. 仓库中的 `DAILY_SPEND_CAP_USD` 为 `"250"`，三家计费请求共用，线上以实际部署为准。可在 `vars` 里加 `"APP_DAILY_SPEND_CAP_USD_DEMO_7F3C": "10"`，将后缀换成真实名字大写，为该 Key 单独设置 10 美元预算。没有单独配置或为 `"0"` 时只受全局预算等限制。预算基于当前 UTC 小时及之前 23 个小时的已记录估算花费，并发请求和延迟入账可能导致超额。
4. 只有修改普通配置或代码时才需要按 [部署指南](DEVELOPMENT.md) 同步代码、运行检查和测试并部署。控制台改动的同名普通变量可能被下次部署覆盖。增加上游槽位等维护事项见 [交接记录](HANDOVER.md)。
