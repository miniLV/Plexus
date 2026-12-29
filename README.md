<h1 align="center">Plexus</h1>

<p align="center">
  <strong>把 Rules、MCP Servers 和 Skills 统一到一份本地配置，再同步到所有 AI 编程工具。</strong>
</p>

<p align="center">
  本地 dashboard + macOS 菜单栏 / Windows、Linux 托盘 App。<br />
  支持 Claude Code、Cursor、Codex、Gemini CLI、Qwen Code、Factory Droid、DeepSeek Harness、OpenCode 和 Pi。
</p>

<p align="center">
  <a href="https://github.com/miniLV/Plexus/releases/latest">Latest Release</a> ·
  <a href="https://minilv.github.io/Plexus/">Homepage</a> ·
  <a href="https://minilv.github.io/Plexus/guides.html">Guides</a> ·
  <strong>简体中文</strong> · <a href="./README.en.md">English</a>
</p>

<p align="center">
  <code>npx -y plexus-agent-config@latest start</code>
</p>

<p align="center">
  <a href="https://github.com/miniLV/Plexus/actions/workflows/ci.yml">
    <img alt="CI" src="https://github.com/miniLV/Plexus/actions/workflows/ci.yml/badge.svg" />
  </a>
  <a href="https://github.com/miniLV/Plexus/releases">
    <img alt="Release" src="https://img.shields.io/github/v/release/miniLV/Plexus?include_prereleases" />
  </a>
  <a href="https://www.npmjs.com/package/plexus-agent-config">
    <img alt="npm" src="https://img.shields.io/npm/v/plexus-agent-config" />
  </a>
  <a href="./LICENSE">
    <img alt="License" src="https://img.shields.io/github/license/miniLV/Plexus" />
  </a>
  <img alt="Local first" src="https://img.shields.io/badge/local--first-yes-2ea043" />
</p>

<p align="center">
  <img src="docs/assets/readme/dashboard.png" alt="Plexus dashboard" width="860" />
</p>

## 一键更新 Skill

从 Skill Market 安装的 Skill 会记录来源。打开 **Skills → Market updates**，查看当前/最新版本和本地修改，点一次 **Update all**：Plexus 先快照旧版本，再替换 Plexus store 里的副本，并同步到所有已启用且已安装的 Agent。表格显示当前版本与最新版本，Agent 开关默认收在 **按 Agent 配置** 里。

<p align="center">
  <img src="docs/assets/readme/skill-updates.png" alt="Plexus Skills 页面：当前/最新版本、Update 与 Update all" width="860" />
</p>

1. 打开 **Skills**；桌面 App 也可从菜单栏 / 托盘的 **Skills** 进入。
2. 在 **Market updates** 查看状态：**Update available** 直接更新；**Local modified** 会先确认。
3. 点 **Update all**；旧版本自动进入 **Backups**，可恢复。

<p align="center">
  <img src="docs/assets/readme/skill-updates-result.png" alt="Plexus Skills 页面：全部更新完成" width="860" />
</p>

| 状态 | 含义 |
| --- | --- |
| **Update available** | 上游有新版本，可直接更新 |
| **Local modified** | 本地有修改；确认后更新，或 CLI `--force` |
| **Up to date** | 已是最新 |
| **Untracked** | team / native-only / 手动技能；team 技能用 `plexus pull && plexus sync` 更新 |
| **Check failed** | 无法检查上游；只报告错误，不写入 |

- 本地修改默认不覆盖；`Update all` 只强制覆盖确认框中列出的技能，CLI 用 `--force` 显式覆盖。
- 只更新从 Market 安装的单技能仓库，不做后台定时检查；`plexus skills check` 只扫描 personal store。

```bash
plexus skills check
plexus skills update <id>
plexus skills update --all
plexus skills update --all --force
```

## Plexus 能做什么

Plexus 以 `~/.config/plexus/` 为本机 canonical store：`team/` 来自共享 Git repo，`personal/` 覆盖同名项。Rules、MCP Servers 和 Skills 会投射到各工具的原生路径；写入原生文件前自动快照，共享 MCP 文件只 partial-write。

| 能力 | 作用 |
| --- | --- |
| Rules | 一份基线同步到 `CLAUDE.md`、`AGENTS.md`、`GEMINI.md` 等原生指令文件 |
| MCP Servers | 把 team / personal 的 MCP 同步到每个 Agent 的原生格式 |
| Skills | 从 Skill Market 安装，并链接或复制到所有已启用 Agent |
| Skill Updates | 展示当前/最新版本，检查上游和本地修改，一键更新，快照后同步 |
| Team Layer | 订阅 Git repo，分发团队 rules、MCP 和 skills |
| Mirror | 从一个 Agent 预览并复制有效配置到其他 Agent |
| Backups | 写入前自动快照，可在 dashboard 恢复 |
| Desktop App | macOS 菜单栏 / Windows、Linux 托盘，复用同一 dashboard 和 store |

Plexus 不执行 MCP Server，也不托管模型。

## 快速开始

需要 Node.js `^20.19.0 || >=22.12.0`。直接运行顶部命令，或 `npm install -g plexus-agent-config` 后执行 `plexus`；打开 <http://localhost:7777>。

首次使用点击 **同步到所有配置（Share config everywhere）**：Plexus 会检测已安装的 Agent、合并已有配置并展示预览，写入前自动创建快照。桌面 App 无需 Node，安装包见 [Latest Release](https://github.com/miniLV/Plexus/releases/latest)。

## 支持的 Agent

| Agent | Rules 目标 | MCP 目标 | Skills 目标 | MCP 写入方式 |
| --- | --- | --- | --- | --- |
| Claude Code | `~/.claude/CLAUDE.md` | `~/.claude.json` | `~/.claude/skills/` | partial write |
| Cursor | `~/.cursor/AGENTS.md` | `~/.cursor/mcp.json` | `~/.cursor/skills/` | symlink or copy |
| Codex | `~/.codex/AGENTS.md` | `~/.codex/config.toml` | `~/.codex/skills/` | partial write |
| Gemini CLI | `~/.gemini/GEMINI.md` | `~/.gemini/settings.json` | `~/.gemini/skills/` | partial write |
| Qwen Code | `~/.qwen/QWEN.md` | `~/.qwen/settings.json` | `~/.qwen/skills/` | partial write |
| Factory Droid | `~/.factory/AGENTS.md` | `~/.factory/mcp.json` | `~/.factory/skills/` | symlink or copy |
| DeepSeek Harness | `~/.dsh/AGENTS.md` | `~/.dsh/mcp.json` | `~/.dsh/skills/` | partial write |
| OpenCode | `~/.config/opencode/AGENTS.md` | `~/.config/opencode/opencode.json` | `~/.config/opencode/skills/` | partial write |
| Pi | `~/.pi/agent/AGENTS.md` | `~/.pi/agent/mcp.json` | `~/.pi/agent/skills/` | partial write |

Partial write 只重写 MCP section，保留同一文件里由 Agent 自己管理的 auth、history、profile 和 settings。专用 MCP 文件使用 symlink 或 copy，覆盖前会 quarantine 原文件。

Settings → Agent Catalog 还提供 Windsurf、Kiro、VS Code Copilot、Cline、Roo Code、Continue 等 manual preset；没有 native adapter 的工具可以登记自定义 instruction file 作为 custom agent（目前用于查看、编辑、备份）。

## MCP Servers

MCP 和 Skills 一样默认统一配置：所有已安装 Agent 共用同一份 MCP；需要单独开关时展开 **按 Agent 配置**，非统一分配会保留 **自定义** 标记。MCP 没有上游版本来源，所以这里不提供 Update，只做添加、删除和按 Agent 开关。

<p align="center">
  <img src="docs/assets/readme/mcp.png" alt="Plexus MCP Servers" width="860" />
</p>

## Skill Market

**Skill Market** 按 GitHub 星标浏览、搜索和分页社区 Skills，一键安装到 personal store；安装会记录来源并同步到所有已启用 Agent。Plexus 只接受单技能仓库：`SKILL.md` 必须有合法 frontmatter 和非空 `name`，资源路径不能越界。

<p align="center">
  <img src="docs/assets/readme/market.png" alt="Plexus Skill Market" width="860" />
</p>

市场和更新检查使用 GitHub API；设置 `GITHUB_TOKEN` / `GH_TOKEN` 可提高限额。

## 桌面 App

Tauri 2 外壳使用系统 WebView，启动或复用同一个本地 dashboard server，界面与浏览器版一致，canonical store 仍是 `~/.config/plexus/`。桌面端自带 Node 20 运行时和 Next.js standalone dashboard，不要求系统安装 Node；macOS 12+，Windows 需要 WebView2，Linux 需要 WebKitGTK。macOS 菜单栏 / Windows、Linux 托盘提供 Open Plexus、Skills、Skill Market、Rules、MCP Servers、Quit；macOS 菜单栏还有 **Check for Updates…**，按需使用 Sparkle 检查并安装更新（不后台自动检查）。关闭窗口会隐藏到托盘，单实例运行。

| 平台 | 产物 |
| --- | --- |
| macOS | arm64 / x64 `.dmg` + `.zip`，另有 `appcast-<arch>.xml` 更新源 |
| Windows | x64 `setup.exe` |
| Linux | x64 `.AppImage` + `.deb` |

桌面 App 不通过 npm 发布，从 [Latest Release](https://github.com/miniLV/Plexus/releases/latest) 下载；v0.0.20 起 Release 附带桌面产物，v0.0.23 起桌面端使用 Tauri 构建，macOS arm64 zip 从 v0.0.22 的 144.4 MB 降到 39.8 MB。macOS 更新源和 EdDSA 更新签名由仓库的 `SPARKLE_PRIVATE_KEY` 生成；当前没有配置 Apple Tauri 签名凭据时 macOS 仍为 ad-hoc、Windows 未签名，可能触发 Gatekeeper / SmartScreen 警告。构建、Sparkle 密钥、Apple 签名环境变量、各平台体积对比与手动 smoke checklist 见 [docs/desktop-release.md](./docs/desktop-release.md)。

## CLI

```text
plexus                       start the dashboard
plexus start [port] [-p <port>] [--dev|--prod] [--host <host>]
plexus detect                list detected agents
plexus join <url>            clone a team config repo into ~/.config/plexus/team
plexus pull                  pull the configured team repo
plexus sync                  union Plexus + native config and apply to enabled agents
plexus sync --prefer codex   use Codex only to resolve native-native conflicts
plexus skills check [id] [--json]        check market-installed skills for updates
plexus skills update <id> [--force]      update one skill and sync its enabled agents
plexus skills update --all [--force]     update every eligible skill
plexus status                show team subscription and sync status
plexus help
```

## 安全模型

- Plexus 是 local-first，不执行 MCP Server，不发送遥测。
- 写入 Agent 原生文件前会自动创建 snapshot，可在 **Backups** 恢复。
- 共享 MCP 文件采用 partial-write；专用 MCP 文件使用 symlink 或 copy，覆盖前先 quarantine。
- Skill 更新保护本地修改，先快照再替换并同步；不会走 share-all 导入或合并 Agent 原生配置。
- Debug 只返回 metadata；导入的 MCP `env` 以明文保存在本地 personal store，不要把未脱敏的 personal layer 推到团队 repo。

## 开发

```bash
npm ci
npm run dev          # dashboard on :7777
npm run verify       # Biome + 单元测试 + 构建（不含 Tauri 编译）
npm run test:e2e     # 需先 npm run build 并安装 Playwright Chromium

# 桌面端（Tauri）：开发、打包、Rust 测试
npm run dev:desktop
npm run dist:desktop
npm run test:desktop:rust

# macOS 打包需要 Sparkle 更新签名
# export SPARKLE_PRIVATE_KEY="$(cat sparkle_private_key.txt)"
# npm run dist:desktop -- --mac --arm64 --dir
```

桌面端打包、依赖、签名和手动 smoke checklist 见 [docs/desktop-release.md](./docs/desktop-release.md)；仓库结构与开发约定见 [CLAUDE.md](./CLAUDE.md)。

## 当前范围

Plexus 仍在快速迭代，以下是当前边界：

- Skill 更新只覆盖 personal store 中从 Skill Market 安装的单技能仓库；team / native-only / 手动技能不参与，多技能仓库暂不支持，也没有后台定时更新。
- 只管理用户级配置；project-level skills 和 MCP 暂不支持。
- 桌面 App 使用 Tauri 2 + 系统 WebView，复用现有 dashboard 和 store：macOS 已内置 Sparkle 手动更新检查（**Check for Updates…**），关闭了后台自动检查和自动安装；Windows 更新方案待定（WinSparkle / 官方 Tauri updater），暂无独立紧凑菜单栏面板和开机自启。Apple Tauri 签名凭据未配置时产物为 ad-hoc / unsigned。
- Windows 为 best-effort；CI 已覆盖 Windows verify 与 E2E，但四平台桌面安装包尚未逐平台手动启动 smoke。Team 的 PR proposal 和 custom agent 的完整适配仍在后续。

## License

[Apache-2.0](./LICENSE)
