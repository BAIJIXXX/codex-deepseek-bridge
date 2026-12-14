# Codex DeepSeek Bridge

让 Codex 通过 DeepSeek Harness 把重复、可独立核验的语义工作交给 Flash。适合批量归类、摘取原文证据、短改写和测试草稿。检索与统计优先用本地脚本，复杂判断和最终验收由 Codex 负责。

目标是减少 Codex 读写的上下文。Flash 也会消耗 token，实际总费用取决于批量、输出长度与返工量。

## 使用

需要 Node.js 和 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)。本项目在 Windows、Node 24 和 DSH 0.2.1-rc.2 上通过了本地模拟测试，未验证线上模型的回答质量。

将仓库作为一个 Codex 技能目录使用。若要安装到个人技能目录，可在 PowerShell 中运行以下命令，然后重新打开 Codex。

~~~powershell
git clone https://github.com/BAIJIXXX/codex-deepseek-bridge.git "$HOME/.codex/skills/deepseek-flash"
~~~

示例请求

> 用 $deepseek-flash 把这些已脱敏的反馈按现象归类。允许将必要片段交给 DeepSeek Flash，最多调用一次，不确定的由你复核。

## 不付费的本地检查

在仓库根目录运行。若 dsh 不在 PATH，可将 DSH_BIN 设为可信启动器的绝对路径。

~~~powershell
node scripts/flash.mjs doctor
~~~

该命令使用虚构凭据和本机模拟服务检查模型、工具、上下文和输出上限。它无法验证真实密钥、余额或网络。

| 命令 | 用途 |
| --- | --- |
| plan | 离线检查任务单，合并重复正文并计算批次标识 |
| send | 通过 DSH 向 DeepSeek 发送指定批次，可能产生费用 |
| accept | 离线校验已有的手动回执 |
| sample | 在本地抽查不同正文和结果 |

只有 send 会请求真实模型。默认使用环境变量 DEEPSEEK_API_KEY，也可显式选择 --stored 让 DSH 使用已保存的 API 密钥。只发送获准外发的内容。自动检测无法识别所有敏感信息，引用原文也不能保证分类正确。

参阅 [技能指令](SKILL.md) 与 [任务单、命令和故障处理](references/dispatch.md)。

## 许可证

[MIT](LICENSE)
