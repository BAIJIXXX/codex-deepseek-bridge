# 调用与验收

用现成的 Node.js 和可信的 DeepSeek Harness CLI。已在 Windows 的 Node 24、DSH 0.2.1-rc.2 上做本机模拟验证。以下命令适用于 PowerShell，`$f` 指向本技能的 `scripts/flash.mjs` 绝对路径，在任务临时目录运行。

## 任务单

每批一个目标。上下文放一份，把项目规则和判断标准写入 `task`。给每项一个唯一字符串 ID。可在本地另存 ID 到文件、行号或记录的映射。只发足够区分该项的片段。

```json
{
  "task": "按直接现象给每条问题归类。禁止推断根因，无法区分就返回 null。",
  "choices": ["资源缺失", "连接异常", "显示异常"],
  "quote": true,
  "maxTokens": 384,
  "items": [
    ["L12", "打开设置后图标变成空白方块"],
    ["L39", "无法加载图标，文件不存在"],
    ["L52", "打开设置后图标变成空白方块"],
    ["L64", "加载失败"]
  ]
}
```

| 字段 | 用法 |
|---|---|
| `task`, `items` | 必填。任务最多 1200 个 UTF-16 码元，1 至 256 个 `[本地ID,正文]`。整份模型输入文本最多 32768 个 UTF-8 字节。 |
| `context` | 可选共享资料，如接口签名、术语表或短示例。最多 6000 个 UTF-16 码元。 |
| `choices` | 可选的 2 至 32 个短标签。省略时返回自由文本。 |
| `quote` | 设为 `true` 要求每个有效结果附该条正文中连续的短引文。脚本检查原文包含关系，Codex 判断是否支持结论。 |
| `maxChars` | 每个结果的字符上限，默认 160，最多 4096。 |
| `maxTokens` | 整批输出上限，64 至 4096，省略时按去重后条数和输出形式估算。按预算调小。 |

同文异义的材料要把区分条件放进各自正文。输入很大时按语义边界切批，保留相同的规则、示例和标签顺序。直接从数据源抽取字段，只让 Codex 看统计、必要样本和疑点。若抽取规则已经能得到答案，直接使用本地结果。

编程任务也可只委派草稿。例如 Codex 先确定函数契约与预期值，本地提取已核准的用例，Flash 按样例写断言。下面展示任务单形状，两条简单用例实际可在本地完成。

```json
{
  "task": "每条场景写一行 Python 断言，保留给定预期值，禁止附解释。",
  "context": "函数 normalize_label(text)。示例 assert normalize_label('  hi  ') == 'hi'",
  "maxChars": 100,
  "items": [["c1", "输入全为空格，预期空字符串"], ["c2", "输入 A 后跟两个空格再跟 B，预期 A B"]]
}
```

核对调用、参数和预期值，检查有没有遗漏、弱化断言或引入额外行为。仅把审过的代码纳入现有测试流程，不把返回的字符串直接交给解释器。

## 命令

```powershell
node $f plan job.json
# 以下仅在外发及费用已获授权、审过任务单后运行。TAG 换成本次 plan 的 tag。
node $f send job.json TAG result.json
```

- `plan` 全程离线，检查常见密钥特征、数据格式、去重和大小。它无法判断隐私与授权。`tag` 用来匹配任务单，不能代替授权。`savedTextBytes` 只统计省去的重复正文。`splitSuggested` 表示按条数粗估可能超出输出预算，先考虑缩短答案或减少批量。不要自动提高上限。
- `send` 默认用进程已有的 `DEEPSEEK_API_KEY`。已获授权使用 Harness 保存的 **API 密钥** 时可在命令末尾加 `--stored`。该模式只核对文件版本头，密钥由 DSH 解析。桌面登录不保证有可用的 API 密钥。不要查看密钥、索要明文、加载项目 .env 或把密钥写进命令。
- `node $f doctor` 或 `node $f doctor --stored` 仅用模拟凭据与本机回环服务。按需诊断即可。`send` 自动先做该检查，再启动临时 headless 会话，指定 `deepseek-official / deepseek-flash`，关闭思考、工具和自动重试。正式调用 90 秒超时。模拟检查不验证余额、联网或真实模型质量。
- 使用可信的 `DSH_BIN` 绝对路径或 PATH 里的 dsh。Windows 也会查找桌面版附带的命令，包括 `E:\dsh\resources\runtime\cli\bin\dsh.cmd`。命令不可用时不要自行安装、改全局设置或切换到 Pro。

## 处理回执

标准输出只给摘要。文件中的 `results` 是 `[原ID,结果]`，启用引文时加第三列。`review` 是 `[原ID,原因]`。漏项、重复、越界标签、无效引文和不确定项都要复核。`ready` 仅表示格式校验通过。`partial` 可先利用合格行，`review` 表示全部待处理。把需要的字段读入本地程序，避免把原始明细全部带回对话。

运行 `node $f sample job.json result.json`，可在末尾指定 1 到 12 条，默认 4 条。它离线核对批次、ID 覆盖和重复项一致性，给出各标签及待复核原因的计数。抽样优先覆盖少见类别和较长文本，每条包含本地 ID、原文片段、结果和可选引文。省略号表示显示截短，核对时按原始 ID 查全文。

抽样不能证明所有条目都正确。即使引文“网络已断开”与原文完全一致，模型仍可能把它错分为“资源缺失”。检查标签与证据的关系，发现此类问题要查同类项。相同正文的修正应回填到所有对应 ID。

若用户指定手动交接，`node $f plan job.json prompt.txt` 只生成交接文本。拿到对应的纯文本答案后运行 `node $f accept job.json TAG reply.txt result.json`。手动回执没有可信模型或用量信息。不能把离线演练说成真实委派。

| 情况 | 处理 |
|---|---|
| `PLAN_CHANGED`、`BATCH_MISMATCH`、`UNKNOWN_INDEX` | 对照任务单与答复，不猜行号。数据变化后重新评估。 |
| `POSSIBLE_SECRET`、`INPUT_TOO_LARGE` | 本地脱敏、缩减或接手。不要绕过检查。 |
| `NO_ENV_KEY`、`NO_STORED_CREDENTIAL_FILE`、`UNSUPPORTED_STORE_FORMAT`、`NO_TRUSTED_DSH`、`PROBE_FAILED` | 尚未向真实模型发单。使用已有的获授权途径，或在本地完成。不要改写旧凭据文件。 |
| `OUTPUT_EXISTS` | 按 tag 检查旧结果，避免换文件名重发同一批。 |
| `DSH_*`、`UNEXPECTED_DSH_RUN`、`rejected`、中断或超时 | 可能已计费。正式调用失败时尽量保留简短回执。不要自动重跑或把失败当成空结果。 |
| `BAD_REPORT*`、`INCONSISTENT_DUPLICATE` | 结果文件与任务单不一致。停止使用该结果，按原始材料复核。 |

接口依据可按需见 [Harness headless](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/headless/README.zh.md) 和 [本地凭据提供方](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/credentials/credentials-local/README.zh.md)。版本变化以本机模拟检查为准。
