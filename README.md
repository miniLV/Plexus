<h1 align="center">Plexus</h1>

<p align="center">
  <strong>Plexus Agent Config - local Claude Code, Cursor, Codex, Gemini CLI, Qwen Code, DeepSeek Harness, and OpenCode config sync.</strong>
</p>

<p align="center">
  <strong>一个本地控制台，把 Rules、MCP Servers 和 Skills 同步到你常用的 AI 编程工具。</strong>
</p>

<p align="center">
  先导入你已经配置好的 Claude Code、Cursor、Codex、Gemini CLI、Qwen Code、DeepSeek Harness、OpenCode 等工具，再用一次点击同步到其他 Agent。
</p>

<p align="center">
  <a href="https://github.com/miniLV/Plexus/releases/latest">Latest Release</a> ·
  <a href="https://minilv.github.io/Plexus/">Homepage</a> ·
  <strong>简体中文</strong> · <a href="./README.en.md">English</a>
</p>

<p align="center">
  <code>npx -y plexus-agent-config@latest start</code>
</p>

<p align="center">
  场景指南：
  <a href="https://minilv.github.io/Plexus/guides.html">Guides</a> ·
  <a href="https://minilv.github.io/Plexus/how-to-sync-ai-agent-configs-without-drift-zh.html">中文场景说明</a> ·
  <a href="https://minilv.github.io/Plexus/how-to-sync-claude-code-and-cursor-configs.html">Claude Code / Cursor Config</a> ·
  <a href="https://minilv.github.io/Plexus/how-to-sync-claude-code-and-codex-skills-mcp.html">Claude Code / Codex Skills + MCP</a> ·
  <a href="https://minilv.github.io/Plexus/how-to-keep-claude-md-and-agents-md-in-sync.html">CLAUDE.md / AGENTS.md</a>
</p>

<p align="center">
  适合已经同时使用 Claude Code、Cursor、Codex、Gemini CLI、Qwen Code、DeepSeek Harness 或 OpenCode，并且已经开始被配置漂移折腾的人。
</p>

<p align="center">
  local-first · 写回前自动 snapshot · 对共享原生配置使用 partial-write，而不是整文件覆盖
</p>

<p align="center">
  如果 Plexus 帮你少维护几份重复的 Agent 配置，欢迎点个 Star，让更多多 Agent 用户看到它。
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

## 新功能：一键更新 Skill，所有 Agent 直接生效

从 Skill Market 安装的 Skill 现在可以集中更新：在 **技能（Skills）→ 市场更新（Market updates）** 面板查看上游更新和本地修改，点一次 **全部更新（Update all）**。Plexus 会先把旧版本快照到 **备份（Backups）**，替换 `~/.config/plexus/` 里的 canonical 副本，并自动同步到所有已启用且已安装的 Agent——Claude Code、Cursor、Codex、Gemini CLI、Qwen Code、Factory Droid、DeepSeek Harness 和 OpenCode，不需要再逐个打开每个工具的目录去更新。

<p align="center">
  <img src="docs/assets/readme/skill-updates.png" alt="Plexus Skills 页面：市场更新面板与全部更新按钮" width="860" />
</p>

图中展示了 5 个已安装 Agent 的示例；所有已启用且已安装的 Agent 都会在更新后自动同步。

### 怎么用

1. 打开 **技能（Skills）** 页面；桌面 App 可以直接从菜单栏 / 托盘的 **Skills** 进入，打开的是同一个页面。
2. 在 **市场更新（Market updates）** 面板查看状态：**可更新** 的 Skill 可以直接更新；**本地已修改** 的 Skill 会先弹出确认，说明技能名以及上游是否也有更新。
3. 点 **全部更新（Update all）**。如果会覆盖本地修改，Plexus 会列出受影响的 Skill 并要求确认；确认后更新所有可更新的 Skill。
4. 更新会写入 Plexus 的 canonical store，并自动同步到所有已启用且已安装的 Agent。旧版本和涉及的原生文件都会保存在 **备份（Backups）** 页面，可随时恢复。

点 **全部更新** 完成后，状态变为「已是最新」，更新结果会显示在面板中：

<p align="center">
  <img src="docs/assets/readme/skill-updates-result.png" alt="Plexus Skills 页面：全部更新后的结果" width="860" />
</p>

也可以直接从 CLI 检查并更新：

```bash
npx -y plexus-agent-config@latest skills check
npx -y plexus-agent-config@latest skills update --all
```

本地修改保护、`--force` 的边界、备份与安全保证、未跟踪 Skill 的处理等细节见下文「[技能更新](#技能更新)」。桌面 App 安装包见 [Latest Release](https://github.com/miniLV/Plexus/releases/latest)。

---

## 为什么需要 Plexus？

现在的 AI 编程工作很少只用一个工具。你可能用 Claude Code 做规划，用 Cursor 写代码，用 Codex 跑自动化，再偶尔切到 Gemini CLI、Qwen Code、DeepSeek Harness、OpenCode、Windsurf 或 Kiro。问题是，每个工具都有自己的配置文件、MCP 格式、Skill 目录和指令文件。

于是每次有一个好用配置，都要重复做几遍：

- 把同一个 MCP Server 复制到多个 agent 的原生配置里
- 让 `CLAUDE.md` 和 `AGENTS.md` 保持一致
- 在不同工具的 skill / prompt 目录里维护相似文件夹
- 出问题后很难知道到底改了哪里
- 想回滚一次同步，又担心覆盖掉 auth、history 或个人设置

Plexus 的目标很简单：给这些工具一个本地的 single source of truth。

## 30 秒看懂

如果你同时使用 Claude Code、Cursor、Codex、Gemini CLI、Qwen Code、DeepSeek Harness 或 OpenCode，并且已经厌倦了在五六个地方手动维护同一份配置，Plexus 就是为这个场景做的。

它会把 `~/.config/plexus/` 作为本机 canonical store，同时扫描各个 agent 的原生配置，把 Plexus store 和 native-only 配置取并集合并。同 ID 内容不同才需要你选择保留哪个版本；普通同步不需要选择 source。每次写入原生文件前都会创建 snapshot，后悔了可以从 Backups 页面恢复。除了浏览器里的 dashboard，Plexus 还包含桌面 App（macOS 菜单栏 / Windows、Linux 系统托盘），打开的是同一个本地服务与 store（构建与产物见下文「桌面 App」）。

## Plexus 能做什么？

| 能力 | Plexus 管什么 |
| --- | --- |
| 全局规则 | 在 `~/.config/plexus/personal/rules/global.md` 维护一份基线，投射到 `CLAUDE.md` 和 `AGENTS.md` |
| MCP Servers | 把团队层和个人层的 MCP 同步到每个 agent 的原生格式 |
| Skills | 把 Markdown skill bundle 链接或复制到各 agent 的 skill 目录 |
| Skill Market | 按 GitHub 星标排行浏览社区技能，一键安装到 personal store 并同步，同时记录来源以便后续更新 |
| 技能更新 | 检查从 Skill Market 安装的技能是否有上游更新或本地修改；一键更新，保护本地修改、备份并同步到所有已启用的 Agent |
| Mirror | 从一个 agent 选择有效配置，预览差异后同步到其他 agent |
| Backups | 每次写入原生文件前自动 snapshot，并支持从 dashboard 恢复 |
| Team Layer | 订阅一个 Git repo，分发团队认可的 MCP 和 skills |
| 桌面 App | Electron 外壳，提供 macOS 菜单栏 / Windows、Linux 系统托盘入口，复用同一个 dashboard 和 `~/.config/plexus/` store |

Plexus 不运行 MCP Server。它是一个本地 dashboard（以及复用同一套服务的桌面 App），用来安全地编辑、同步和回滚配置。

## 一张图看懂同步模型

Plexus 不要求所有 AI 工具改成同一种格式。它只在本机维护一份 canonical config，然后按文件类型选择最合适的投射方式：Rules 和 Skills 优先软链接，MCP 对专用文件使用 cache symlink，对共享文件使用 partial-write。

<p align="center">
  <img src="docs/assets/readme/config-sharing-map.png" alt="Plexus config sharing architecture map" width="860" />
</p>

这张图也可以在本地 dashboard 里打开：`/architecture/config-sharing-map.html`。

Agent Catalog 和手动新增入口在 **Settings -> Agent Catalog**。如果一个新工具还不在内置列表里，可以点 **Add agent** 先登记它的 instruction file；Plexus 会负责查看、编辑和备份，后续再逐步补齐 MCP / Skills adapter。

## 快速开始

需要 Node.js `^20.19.0 || >=22.12.0`（`.nvmrc` 固定为 `20.19.6`）。

Plexus 现在通过一个 npm 包发布，内部的 core 和 web dashboard 已经随包带上，不需要分别安装多个包。

```bash
npm install -g plexus-agent-config
plexus
```

打开 [http://localhost:7777](http://localhost:7777)。

不想全局安装也可以直接运行：

```bash
npx -y plexus-agent-config@latest start
```

也可以先检查 Plexus 能识别哪些 agent：

```bash
plexus detect
```

想从菜单栏或系统托盘直接打开？桌面 App 复用同一个 dashboard 和 `~/.config/plexus/` store；平台产物、安装方式和当前限制见下文「桌面 App」。

### 从源码运行

```bash
git clone https://github.com/miniLV/Plexus.git
cd Plexus
npm ci
npm run dev
```

打开 [http://localhost:7777](http://localhost:7777)。

第一次使用时，只需要点 Dashboard 右上角的 **Share config everywhere**：

1. Plexus 会检测已安装的 Agent，并把 Plexus store、native Rules、MCP Servers 和 Skills 合并成并集。
2. 页面会展示 smart-merge preview；只有同 ID 不同内容时才进入冲突处理。
3. Plexus 会把配置应用到 enabled agents，并在写入原生文件前创建 snapshot。

如果想用本地 CLI：

```bash
npm run link
plexus
```

移除本地链接：

```bash
npm run unlink
```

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

Partial write 表示 Plexus 只重写 MCP section，保留同一个文件里由 agent 自己管理的 auth、history、profile 和 settings。

Settings 里还有 Agent Catalog，会列出 Windsurf、Kiro、VS Code Copilot、Cline、Roo Code、Kilo Code、Continue、Aider、Amp、OpenHands、Zed AI 等常见工具。没有 native adapter 的工具会作为 manual preset 展示，用户可以一键把它们注册成 custom agent 来追踪 instruction file。

手动新增入口在 **Settings -> Agent Catalog -> Add agent**。这适合新工具还没出现在内置列表、或者你的工具路径和预设不同的情况。

## 工作原理

Plexus 把 canonical config 放在 `~/.config/plexus/`：

```text
~/.config/plexus/
├── config.yaml
├── team/
├── personal/
│   ├── mcp/servers.yaml
│   ├── rules/global.md
│   └── skills/<id>/
│       ├── SKILL.md
│       └── .plexus.json    # enabledAgents + market source metadata
├── desktop/                # 桌面 App 的 Electron profile
├── .cache/mcp/
└── backups/
```

`team/` 层设计为来自共享 Git repo。`personal/` 层属于本机用户，并且会覆盖同 ID 的 team entry。

从 Skill Market 安装的技能会在 `.plexus.json` 里记录 GitHub 来源（repo、ref、commit、`SKILL.md` 路径和 bundle fingerprint），`SKILL.md` 本身保持 agent 原生的 frontmatter。桌面 App 的 Chromium profile 也放在同一个 Plexus 目录下（`desktop/`），不会创建第二份配置存储。

对于 Cursor、Factory Droid 这类单用途 MCP 文件，Plexus 会优先使用 symlink。对于 `~/.claude.json`、`~/.codex/config.toml`、`~/.gemini/settings.json`、`~/.qwen/settings.json`、`~/.dsh/mcp.json` 和 `~/.config/opencode/opencode.json` 这种共享原生文件，Plexus 只 partial-write MCP section。

## Team Starter Repo

可以直接用 [miniLV/agent-primer](https://github.com/miniLV/agent-primer) 作为第一份团队基线。它包含：

- `rules/global.md`：共享的 agent 行为准则
- `skills/<id>/SKILL.md`：团队可复用 skills
- `mcp/servers.yaml`：团队认可的 MCP servers

```bash
plexus join https://github.com/miniLV/agent-primer.git
plexus pull
plexus sync
```

也可以在 dashboard 里操作：打开 **Team**，点击 **使用 agent-primer**，再点击 **加入**。如果这个 repo 是 private，确保本机 GitHub credential 可用，或者改用 SSH URL：`git@github.com:miniLV/agent-primer.git`。

这条命令会把 `agent-primer` clone 到 `~/.config/plexus/team/`。之后 Plexus 会把它当作 team layer，再叠加你本机的 `~/.config/plexus/personal/`：

```text
agent-primer repo
  rules/global.md        -> Plexus Team Rules
  skills/*/SKILL.md      -> Plexus Team Skills
  mcp/servers.yaml       -> Plexus Team MCP

local machine
  ~/.config/plexus/team/     # git clone of agent-primer
  ~/.config/plexus/personal/ # your overrides, secrets, local paths
```

举个例子：团队把 `code-review` skill 加进 `agent-primer`，所有成员只需要执行 `plexus pull && plexus sync`，这个 skill 就会进入 Claude Code、Cursor、Codex 等已启用 agent 的 skill 目录。团队把 `github` MCP 留成 optional placeholder；个人需要时，在 Plexus 的 MCP 页面启用它，并在 personal layer 里补自己的 token。

注意：team repo 里的 MCP 如果依赖个人 token、本机路径或数据库连接，应该先保持 placeholder / optional，再由个人在 `~/.config/plexus/personal/` 里覆盖或补全。

## Skill Market

打开 **Skill Market**，可以浏览来自 GitHub 社区的 Agent Skills，按星标排行，并支持自由搜索和翻页（最多 5 页）。点一个技能的 **Install**，Plexus 会：

1. 下载该 repo 的 tarball 并解压到临时目录；
2. 找到 `SKILL.md`（优先根目录），读取 frontmatter 作为技能名称和描述；
3. 把 `SKILL.md` 以及同目录的 `scripts/`、`references/`、`assets/` 等资源写进 `~/.config/plexus/personal/skills/<repo>/`，并在 `.plexus.json` 记录来源（repo、ref、commit、`SKILL.md` 路径和 bundle fingerprint）；
4. 在写入原生文件前创建 snapshot，然后同步到所有已启用 agent。

一次安装即可在所有支持的 agent（Claude Code、Cursor、Codex、Gemini CLI、Qwen Code、Factory Droid、DeepSeek Harness、OpenCode）里通用。

<p align="center">
  <img src="docs/assets/readme/market.png" alt="Plexus skill market" width="860" />
</p>

已经安装过的技能会显示 **Installed**。如果某个 repo 不是单技能仓库（没有 `SKILL.md`、包含多个技能，或 `SKILL.md` 缺少可用的 YAML frontmatter / 非空 `name`），安装会返回清晰的提示而不会写坏配置。安装还会拒绝所选 `SKILL.md` 或同目录资源通过 symlink 解析到下载仓库之外的 bundle。

安装后可以在 dashboard 的 **技能（Skills）** 页面 **市场更新** 面板检查上游更新，也可以用 CLI 的 `plexus skills check` / `plexus skills update`；完整流程见下文「技能更新」。

市场浏览和更新检查都使用 GitHub API。未配置 token 时有速率限制；设置 `GITHUB_TOKEN` / `GH_TOKEN`（或让本机 `gh` 已登录）即可自动提高限额。

## 技能更新

从 **Skill Market** 安装的技能会记录 GitHub 来源，因此 Plexus 可以检查上游是否有新提交，并判断你在 `~/.config/plexus/personal/skills/<id>/` 里的副本是否被改过。只有 personal store 中记录了来源的技能才可更新：

- **可更新（tracked）**：从 Skill Market 安装并记录了来源的单技能仓库。
- **未跟踪（untracked）**：team layer 里的技能、只存在于某个 agent 原生目录的技能，以及手动创建或导入、没有来源记录的 personal 技能。它们在 **技能（Skills）** 页面显示为 **Untracked** 并说明原因，不提供更新操作。
  - team 技能由团队 repo 管理，更新方式是 `plexus pull` 后再同步（`plexus sync`）。
  - native-only 和手动技能没有市场来源；正常同步仍然会处理 store 与原生目录之间的投射。
  - `plexus skills check` 只扫描 personal store，team 和 native-only 行不会出现在 CLI 输出里。

检查会对比安装时记录的 commit 与上游 ref（未记录 ref 时使用仓库默认分支）的当前 commit，并对比当前 bundle 与安装时记录的 bundle fingerprint。如果安装时没能记录 commit（例如 GitHub API 短暂失败），检查会下载并校验该上游版本，对比暂存后的 bundle fingerprint，而不是直接假设有更新：干净且内容未变的技能会报告 **Up to date**，上游内容确实不同才报告 **Update available**。状态包括：**Update available**、**Local modified**（本地文件与记录指纹不一致，即使上游没变也会报本地修改）、**Up to date**、**Untracked** 和 **Check failed**（repo 被删除或改名、ref 不存在、GitHub 限流或来源路径无效等；检查失败只报告错误，不写入任何文件）。

### 本地修改保护与强制更新

Plexus 不会静默覆盖你在 personal store 里的修改：

- 本地有修改的技能（且检查成功）：`plexus skills update <id>` 会拒绝更新并提示使用 `--force`；`plexus skills update --all` 会跳过它们（除非显式传 `--force`）。Dashboard 里这些行显示 **Local modified**，需要点击 **Update…**（上游也有更新时）或 **Reset…**（上游未变时）并在确认框中确认；单个技能的确认框会说明技能名以及上游是否也有变化。**Update all** 如果可能覆盖本地修改，也会先弹出确认并列出受影响的技能。
- 传入 `--force` / 在确认框中继续后，本地修改会被上游版本替换；即使上游本身没有新 commit，也会用当前上游内容重置本地副本。在浏览器路径中，**全部更新**只会强制覆盖确认框中点名列出的本地修改技能；检查时看起来干净、之后才被编辑的技能仍会按本地修改跳过。CLI 保留 `plexus skills update --all --force` 作为显式的强制开关。
- 上游有更新且本地无修改的技能可以直接更新。

### 更新过程与安全保证

一次更新会：

1. 解析记录的 repo / ref，下载对应 commit；
2. 只读取安装时记录的 `source.path`（不重新猜测仓库结构），校验 `SKILL.md` 的 frontmatter；
3. 替换整个 canonical bundle（移除上游已删除的旧文件），保留原有的 `enabledAgents`，并更新 `.plexus.json` 里的 commit、fingerprint 和安装时间；
4. 在替换前把旧的 canonical bundle 和原生 agent 文件快照到 `~/.config/plexus/backups/`；
5. 通过正常的 store → agents 同步分发给已启用且已安装的 agent。更新不会走 share-all 导入流程，不会从 agent 原生配置导入或合并内容。

下载、校验、暂存或备份失败时，store 和 agent 原生文件都保持原样。如果 store 已替换但随后同步某个 agent 失败，结果会标记为 `sync-failed`，并保留 backup 路径（以及可用的逐 agent 结果），方便重试或恢复。

### 触发入口

Dashboard 里，**技能（Skills）** 页面的 **市场更新（Market updates）** 面板会在加载和点击 **刷新状态** 时检查更新，展示状态徽标、commit 提示、单行更新操作和 **全部更新**；原有的新增、删除、启停和 Sync 按钮保持不变。

CLI：

```bash
plexus skills check                  # 检查 personal store 中所有技能
plexus skills check code-review      # 只检查一个技能
plexus skills check --json           # 输出原始 JSON
plexus skills update code-review     # 更新一个技能
plexus skills update code-review --force
plexus skills update --all           # 更新所有可更新技能
plexus skills update --all --force
```

`check` 只在检查本身失败时返回非零退出码（发现可用更新仍返回 0）；单个 `update` 在被拒绝或失败时返回非零，`update --all` 在任一技能更新失败时返回非零（跳过本地修改或未跟踪技能不算失败），且单个技能失败不会中断其余技能。`--json` 输出 core 的原始结果；`--all` 会汇总 updated / unchanged / failed / skipped，并对同步失败的技能打印 backup 路径和按 agent 的结果（单个 `update` 成功时也会打印 backup 路径和每个 agent 的结果）。

技能更新目前只覆盖单技能仓库，且不会在后台定时运行：检查发生在打开或刷新技能页面、以及运行 CLI 时。多技能仓库仍会被安装流程拒绝；在加入来源记录之前安装的旧技能会被视为未跟踪。

## 桌面 App

Plexus 还包含一个 Electron 桌面 App：它是现有 dashboard 的外壳，启动或复用同一个本地 Plexus dashboard server，在主窗口里加载同一套 dashboard UI。它不会创建第二份 store，也不重复实现同步或技能更新逻辑：canonical store 仍然是 `~/.config/plexus/`，Skills、Skill Market、Rules、MCP、Backups、Team、Settings 和技能更新入口都和浏览器版本一致。Electron 自己的 Chromium profile 也放在这个 Plexus 目录下：`~/.config/plexus/desktop/`。

### 入口与窗口行为

- macOS 在菜单栏显示 template 图标；Windows 和 Linux 在系统托盘显示图标。
- 菜单项：**Open Plexus**、**Skills**、**Skill Market**、**Rules**、**MCP Servers**、**Quit Plexus**。点击条目会打开或聚焦主窗口，并跳到对应 dashboard 路由。
- 关闭窗口默认隐藏到菜单栏 / 托盘，不退出 App；再次从菜单栏 / 托盘打开，或重新启动 App 时，会聚焦已有窗口，而不是启动第二个实例。
- **Quit Plexus**（macOS 上也可用 Cmd+Q）会停止桌面 App 自己启动的 dashboard server 并释放端口。如果它复用了你已经在运行的外部 Plexus server，退出桌面 App 不会停止那个外部 server。
- 默认优先使用 `7777` 端口；被占用时向后尝试空闲端口（最多检查 20 个端口，仍不可用则使用系统分配的端口）。如果扫描到已有的 Plexus server，会直接复用。
- 托盘是 best-effort：在没有托盘 / AppIndicator 支持的主机（例如无头环境）上，App 会记录失败并继续运行，窗口和 dashboard 仍然可用。

### 安装与发布产物

桌面 App 不通过 npm 发布。桌面产物由 release workflow 在推送 `vX.Y.Z` tag（或手动 dispatch 现有 tag）时构建，并在 verify、E2E、npm 发布等步骤通过后附加到对应的 GitHub Release，同时附带 `SHA256SUMS.txt`：

| 平台 | 架构 | 产物 |
| --- | --- | --- |
| macOS | arm64 / x64 | `Plexus-<version>-mac-arm64.dmg`、`.zip`；`Plexus-<version>-mac-x64.dmg`、`.zip` |
| Windows | x64 | `Plexus-<version>-win-x64-setup.exe`（NSIS installer） |
| Linux | x64 | `Plexus-<version>-linux-x86_64.AppImage`、`Plexus-<version>-linux-amd64.deb` |

**产物可用性：** 从 v0.0.20 起，桌面流水线会把安装包附加到对应的 GitHub Release；更早的版本（包括 v0.0.19）不包含这些文件。安装前请确认对应 Release 的 Assets 中有适合你平台的安装包；如果没有，可以本地构建。

安装方式：

- **macOS**：打开 `.dmg`（或解压 `.zip`），把 `Plexus.app` 拖进 `/Applications` 后启动。
- **Windows**：运行 `Plexus-<version>-win-x64-setup.exe` 完成 NSIS 安装。
- **Linux**：AppImage 执行 `chmod +x` 后运行；deb 用 `sudo apt install ./Plexus-<version>-linux-amd64.deb` 安装，再从应用菜单启动。

**签名是条件启用的，不是默认保证：** 配置了仓库 secrets 时，release 会做 macOS Developer ID 签名 / notarization 和 Windows 签名；当前仓库没有配置这些 secrets，所以本地和 CI 产物是 macOS ad-hoc 签名、Windows 未签名版本，可能触发 Gatekeeper 或 SmartScreen 警告。安装步骤、签名 secrets、本地测试说明和手动 smoke checklist 见 [docs/desktop-release.md](./docs/desktop-release.md)。

### 本地构建与开发

打包后的 App 自带 CLI 和 Next.js dashboard（通过 Electron 自带的 Node runtime 运行），终端用户不需要安装 Node.js，也不需要克隆仓库。从源码构建需要 Node.js `^20.19.0 || >=22.12.0`，并在仓库根目录执行 `npm ci`：

```bash
npm ci

# 开发 / 本地启动（Electron 会启动或复用 dashboard server）
npm run dev:desktop      # 构建 desktop TypeScript 后以 dev 模式启动 Electron
npm run start:desktop    # 优先使用已有生产构建启动 Electron

# 本地打包：产物写入 apps/desktop/release/
npm run dist:desktop                          # 当前平台 + host 架构
npm run dist:desktop -- --mac --arm64         # macOS arm64 dmg + zip
npm run dist:desktop -- --mac --x64           # macOS x64（在 Intel Mac 上构建）
npm run dist:desktop -- --win --x64           # Windows x64 NSIS installer
npm run dist:desktop -- --linux --x64         # Linux x64 AppImage + deb
npm run dist:desktop -- --mac --arm64 --dir   # 未打包的 .app，便于本地 smoke
```

`npm run dist:desktop -- <args>` 只构建和打包，不会上传或发布（`--publish never`）；打包版只运行生产输出，`--dev` 在打包版中会被忽略。可发布的跨平台产物由 release workflow 在各自原生 runner 上构建；在别的系统上交叉打包只适合做配置检查，原生依赖可能与目标平台不匹配。

### 当前范围与限制

- 桌面 App 是现有 dashboard 的外壳，不包含独立的紧凑菜单栏面板（后续单独跟进）。
- 不提供 launch at login / 开机自启，也没有内置自动更新；升级方式是安装新的 release 产物。
- Project-level skill workspaces（项目级技能工作区）不在本次 release 范围内；Plexus 仍只管理用户级配置（project-scoped MCP 文件也暂不支持）。
- Windows 的 Plexus core 支持仍是 best-effort；macOS arm64 打包产物已做过本地启动 smoke（单实例锁另有基于开发构建的自动化 Electron smoke 覆盖，托盘交互仍在手动 checklist 中），macOS x64、Windows 和 Linux 的打包产物由 release matrix 构建，尚未在这些平台上手动完成端到端 smoke。完整检查项见 [docs/desktop-release.md](./docs/desktop-release.md) 的手动 smoke checklist。
- 无托盘支持的环境中可能看不到托盘图标；签名 / notarization 取决于 secrets，配置前产物是 ad-hoc / unsigned。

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

- Plexus 是 local-first。
- Plexus 不执行 MCP Server。
- 每次写入 agent 原生文件前都会创建 snapshot。
- 共享配置文件采用 partial-write，只改 Plexus 管理的 MCP section。
- 专用 MCP 文件优先使用 symlink/copy，写入前会 quarantine 原文件。
- 技能更新默认不覆盖本地修改；确认或 `--force` 后才会替换，并在替换前 snapshot 旧的 canonical bundle 和原生 agent 文件。
- 技能更新只从记录的上游来源读取 `source.path`，并通过 store → agents 同步分发；不会走 share-all 导入或合并 agent 原生配置。
- 桌面 App 复用 `~/.config/plexus/` 和同一套 dashboard/API，不创建第二份 store；Electron Chromium profile 也位于 `~/.config/plexus/desktop/`。
- Debug snapshots 只返回 metadata，不返回文件内容。
- 导入的 MCP `env` 会以明文存在本地 personal store。
- 不要在没有审查和脱敏的情况下，把 `~/.config/plexus/personal/` 推到团队 repo。

## 开发

需要 Node.js `^20.19.0 || >=22.12.0`（`.nvmrc` 固定为 `20.19.6`）。

```bash
npm ci
npm run verify
```

`npm run verify` 包含 Biome 检查、core / CLI / web / desktop / scripts 的单元测试和所有 workspace 构建。常用命令：

```bash
npm run check
npm run test:core
npm run test:cli
npm run test:web
npm run test:desktop
npm run build --workspace=plexus-agent-config-core
npm run build --workspace=plexus-agent-config-web
```

浏览器级技能更新流和 Electron smoke 测试（`npm run test:e2e`）不在 `verify` 内：先执行 `npm run build` 并安装 Playwright Chromium，再运行测试；Linux 无头环境需要 `xvfb-run -a`。桌面端构建与打包命令见上文「桌面 App」以及 [docs/desktop-release.md](./docs/desktop-release.md)。

## 当前状态

Plexus 仍处于 alpha 阶段。本地工作流已经可以用于日常使用，桌面 App 的构建与发布流水线也已就绪，但仍有一些限制：

- 技能更新只覆盖 personal store 中从 Skill Market 安装的单技能仓库；team / native-only / 手动创建的技能没有来源记录，不参与市场更新；多技能仓库暂不支持；没有后台定时更新。
- Project-level skill workspaces（项目级技能工作区）不在本次 release 范围内；project-scoped MCP 文件也暂不管理。
- 桌面 App 是现有 dashboard 的外壳：暂无独立的紧凑菜单栏面板、launch at login / 开机自启或内置自动更新；签名 / notarization 取决于 secrets（当前产物为 ad-hoc / unsigned）。
- Windows 支持仍未验证：Plexus core 对 Windows 是 best-effort，桌面产物在 Windows / Linux 上也尚未手动完成端到端 smoke。
- Dashboard 里的 team config PR proposal 还没做
- Custom agents 目前只是 instruction-file registry records
- Rules apply 当前只覆盖内置 agents

## License

[Apache-2.0](./LICENSE)
