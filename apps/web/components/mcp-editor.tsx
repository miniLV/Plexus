"use client";

import { useLanguage } from "@/components/language-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { ChevronDown, Loader2, Plus, SlidersHorizontal, Trash2, X } from "lucide-react";
import { useState } from "react";

type Row = {
  id: string;
  type?: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  httpUrl?: string;
  headers?: Record<string, string>;
  authority: "personal" | "team" | "native";
  effectiveAgents: string[];
  nativeAgents: string[];
  enabledAgents?: string[];
};

const AGENT_LABELS: Record<string, string> = {
  "claude-code": "Claude",
  cursor: "Cursor",
  codex: "Codex",
  "gemini-cli": "Gemini",
  "qwen-code": "Qwen",
  "factory-droid": "Droid",
  deepseek: "DeepSeek",
  opencode: "OpenCode",
  pi: "Pi",
};

const COPY = {
  en: {
    addMcp: "Add MCP",
    cancel: "Cancel",
    formIdPlaceholder: "id (e.g. github)",
    formCommandPlaceholder: "command (e.g. npx)",
    formArgsPlaceholder: "args (space-separated)",
    saveAndSync: "Save and sync",
    requiredIdCommand: "id and command are required",
    duplicateId: (id: string) => `Duplicate id: ${id}`,
    removeFailed: "failed to remove MCP",
    toggleFailed: "failed to toggle MCP",
    errorPrefix: (message: string) => `Error: ${message}`,
    agentOverrides: (count: number) =>
      count > 0 ? `Agent overrides (${count})` : "Agent overrides",
    agentOverridesTitle:
      "MCP servers use one shared config across all installed agents by default. Expand only for per-agent overrides.",
    agentOverridesHint:
      "Per-agent overrides are advanced. The default is one shared config for every installed agent; changes here apply only to the selected agent.",
    customAgentsBadge: "Custom",
    customAgentsTitle: (enabled: number, total: number) =>
      `Enabled for ${enabled} of ${total} installed agent${total === 1 ? "" : "s"}. Expand Agent overrides to change.`,
    idColumn: "ID",
    layerColumn: "Layer",
    commandColumn: "Command",
    actionColumn: "Action",
    emptyStore: "No MCP servers anywhere. Click Add MCP to create one.",
    nativeAuthorityTitle: "Only in agent native config — toggling promotes to personal",
    teamAuthorityTitle: "Authority lives in the team layer (read-only)",
    personalAuthorityTitle: "Managed in your personal Plexus layer",
    notInstalled: (name: string) => `${name} not installed`,
    deleteTitle: "Delete from Plexus and all agents",
    deleteAria: (id: string) => `Delete ${id} from Plexus and all agents`,
    removeDialogTitle: "Remove MCP server?",
    removeDialogDescription: "This removes the server from Plexus and all managed agent configs.",
    commandLabel: "command",
    removeMcp: "Remove MCP",
    removing: "Removing",
    cancelAria: "Cancel MCP removal",
    legendNative:
      "items are still only in the agent's own config. Use Agent overrides to promote them into your personal Plexus store; deleting removes them from the native agent configs too.",
    legendTeam: "items live in the team repo and are read-only here.",
    detailsFsSummary: "How do agent overrides affect the file system?",
    detailsFsP1:
      "Cursor and Factory Droid use a dedicated MCP file symlinked to ~/.config/plexus/.cache/mcp/<agent>.json; Plexus regenerates that cache from the store.",
    detailsFsP2:
      "Claude Code, Codex, Gemini CLI, Qwen Code, DeepSeek Harness, OpenCode, and Pi share MCP files with unrelated auth/history/profile settings, so Plexus rewrites only the MCP section.",
    detailsFsP3:
      "Every agent toggle takes a backup snapshot under ~/.config/plexus/backups/<timestamp>/ first.",
  },
  zh: {
    addMcp: "添加 MCP",
    cancel: "取消",
    formIdPlaceholder: "id（例如 github）",
    formCommandPlaceholder: "command（例如 npx）",
    formArgsPlaceholder: "args（空格分隔）",
    saveAndSync: "保存并同步",
    requiredIdCommand: "id 和 command 必填",
    duplicateId: (id: string) => `id 重复：${id}`,
    removeFailed: "移除 MCP 失败",
    toggleFailed: "切换 MCP 失败",
    errorPrefix: (message: string) => `错误：${message}`,
    agentOverrides: (count: number) => (count > 0 ? `按 Agent 配置（${count}）` : "按 Agent 配置"),
    agentOverridesTitle: "默认所有已安装 Agent 共用同一份配置；仅在需要单独开关时展开。",
    agentOverridesHint:
      "按 Agent 配置属于高级操作。默认所有已安装 Agent 共用同一份配置；这里的改动只影响对应 Agent。",
    customAgentsBadge: "自定义",
    customAgentsTitle: (enabled: number, total: number) =>
      `已对 ${total} 个已安装 Agent 中的 ${enabled} 个启用。展开「按 Agent 配置」可修改。`,
    idColumn: "ID",
    layerColumn: "层级",
    commandColumn: "命令",
    actionColumn: "操作",
    emptyStore: "还没有 MCP 服务，点「添加 MCP」创建一个。",
    nativeAuthorityTitle: "仅存在于 Agent 原生配置——勾选后会提升到个人层",
    teamAuthorityTitle: "由 Team 层管理（只读）",
    personalAuthorityTitle: "由你的个人 Plexus 层管理",
    notInstalled: (name: string) => `${name} 尚未安装`,
    deleteTitle: "从 Plexus 和所有 Agent 中删除",
    deleteAria: (id: string) => `从 Plexus 和所有 Agent 中删除 ${id}`,
    removeDialogTitle: "移除 MCP 服务？",
    removeDialogDescription: "这会把它从 Plexus 和所有受管理的 Agent 配置中移除。",
    commandLabel: "命令",
    removeMcp: "移除 MCP",
    removing: "移除中",
    cancelAria: "取消移除 MCP",
    legendNative:
      "条目目前只存在于 Agent 自己的配置中。展开「按 Agent 配置」勾选后会提升到你的 Plexus 个人 store；删除会同时移除原生 Agent 配置。",
    legendTeam: "条目在 Team 仓库中管理，这里只读。",
    detailsFsSummary: "按 Agent 配置会怎样改动文件系统？",
    detailsFsP1:
      "Cursor 和 Factory Droid 使用专用 MCP 文件，软链到 ~/.config/plexus/.cache/mcp/<agent>.json；Plexus 会从 store 重新生成该缓存。",
    detailsFsP2:
      "Claude Code、Codex、Gemini CLI、Qwen Code、DeepSeek Harness、OpenCode 和 Pi 的 MCP 文件还包含 auth/history/profile 等字段，所以 Plexus 只重写 MCP section。",
    detailsFsP3:
      "每次切换 Agent 前都会先创建备份快照，存放在 ~/.config/plexus/backups/<timestamp>/。",
  },
};

type Copy = (typeof COPY)["en"];

function authorityVariant(a: Row["authority"]): "personal" | "team" | "native" {
  if (a === "team") return "team";
  if (a === "personal") return "personal";
  return "native";
}

function authorityTitle(a: Row["authority"], copy: Copy): string {
  if (a === "team") return copy.teamAuthorityTitle;
  if (a === "native") return copy.nativeAuthorityTitle;
  return copy.personalAuthorityTitle;
}

function mcpCommand(row: Row): string {
  const command = `${row.command} ${(row.args ?? []).join(" ")}`.trim();
  return command || row.url || row.httpUrl || "remote URL server";
}

export function McpEditor({
  title,
  initial,
  agents,
  displayNames,
  installed,
}: {
  title: string;
  initial: Row[];
  agents: string[];
  displayNames: Record<string, string>;
  installed: Record<string, boolean>;
}) {
  const { locale } = useLanguage();
  const copy = COPY[locale];
  const [rows, setRows] = useState<Row[]>(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Row | null>(null);
  const [adding, setAdding] = useState(false);
  const [showAgentOverrides, setShowAgentOverrides] = useState(false);
  const [draft, setDraft] = useState({
    id: "",
    command: "",
    args: "",
    enabledAgents: agents,
  });
  const [msg, setMsg] = useState<string | null>(null);

  const customAgentCount = rows.filter((row) =>
    agents.some((agent) => !row.effectiveAgents.includes(agent)),
  ).length;

  async function reload() {
    const res = await fetch("/api/mcp/effective");
    const data = await res.json();
    setRows(data.rows ?? []);
  }

  async function toggle(row: Row, agent: string, enabled: boolean) {
    if (row.authority === "team") return;
    setBusy(`${row.id}:${agent}`);
    setMsg(null);
    try {
      const res = await fetch(`/api/mcp/${encodeURIComponent(row.id)}/toggle`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agent, enabled }),
      });
      const data = await res.json();
      if (!data.ok) setMsg(copy.errorPrefix(data.message ?? copy.toggleFailed));
      await reload();
    } finally {
      setBusy(null);
    }
  }

  async function addRow() {
    if (!draft.id || !draft.command) {
      setMsg(copy.requiredIdCommand);
      return;
    }
    if (rows.some((r) => r.id === draft.id)) {
      setMsg(copy.duplicateId(draft.id));
      return;
    }
    setBusy("__new__");
    try {
      const res = await fetch("/api/mcp", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          servers: [
            ...rows
              .filter((r) => r.authority === "personal")
              .map((r) => ({
                id: r.id,
                type: r.type,
                command: r.command,
                args: r.args,
                env: r.env,
                url: r.url,
                httpUrl: r.httpUrl,
                headers: r.headers,
                layer: "personal",
                enabledAgents: r.enabledAgents ?? [],
              })),
            {
              id: draft.id,
              command: draft.command,
              args: draft.args.split(/\s+/).filter(Boolean),
              layer: "personal",
              enabledAgents: draft.enabledAgents,
            },
          ],
        }),
      });
      if (!res.ok) {
        setMsg(await res.text());
        return;
      }
      await fetch("/api/sync", { method: "POST" });
      setDraft({ id: "", command: "", args: "", enabledAgents: agents });
      setAdding(false);
      setMsg(null);
      await reload();
    } finally {
      setBusy(null);
    }
  }

  async function removeRow(row: Row) {
    if (row.authority === "team") return;
    setDeleteTarget(row);
  }

  async function confirmRemoveRow() {
    if (!deleteTarget || deleteTarget.authority === "team") return;
    const id = deleteTarget.id;
    setBusy(id);
    try {
      const res = await fetch(`/api/mcp/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setMsg(copy.errorPrefix(data.message ?? copy.removeFailed));
        return;
      }
      setMsg(null);
      setDeleteTarget(null);
      await reload();
    } finally {
      setBusy(null);
    }
  }

  const deleteBusy = deleteTarget ? busy === deleteTarget.id : false;
  const closeDeleteDialog = () => {
    if (!deleteBusy) setDeleteTarget(null);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <h1 className="plexus-display">{title}</h1>
          <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-full border border-plexus-border bg-plexus-surface-2 px-2 text-xs font-medium text-plexus-text-3">
            {rows.length}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {msg && <span className="text-xs text-plexus-err">{msg}</span>}
          <Button
            variant={showAgentOverrides ? "secondary" : "ghost"}
            size="sm"
            className={cn(
              "border border-plexus-border",
              customAgentCount > 0 &&
                !showAgentOverrides &&
                "border-plexus-warn/45 text-plexus-warn hover:border-plexus-warn/70 hover:bg-plexus-warn/10",
            )}
            onClick={() => setShowAgentOverrides((open) => !open)}
            aria-expanded={showAgentOverrides}
            aria-controls="mcp-table"
            title={copy.agentOverridesTitle}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" strokeWidth={1.5} />
            {copy.agentOverrides(customAgentCount)}
            <ChevronDown
              className={cn("h-3.5 w-3.5 transition-transform", showAgentOverrides && "rotate-180")}
              strokeWidth={1.5}
            />
          </Button>
          <Button
            variant={adding ? "ghost" : "secondary"}
            size="sm"
            onClick={() => setAdding(!adding)}
          >
            {adding ? (
              <X className="h-3.5 w-3.5" strokeWidth={1.5} />
            ) : (
              <Plus className="h-3.5 w-3.5" strokeWidth={1.5} />
            )}
            {adding ? copy.cancel : copy.addMcp}
          </Button>
        </div>
      </div>

      {adding && (
        <Card className="space-y-3 border-l-[3px] border-l-plexus-accent p-4">
          <div className="grid grid-cols-2 gap-3">
            <input
              className="h-9 rounded border border-plexus-border bg-plexus-bg px-3 text-sm placeholder:text-plexus-text-mute focus:border-plexus-accent focus:outline-none"
              placeholder={copy.formIdPlaceholder}
              value={draft.id}
              onChange={(e) => setDraft({ ...draft, id: e.target.value })}
            />
            <input
              className="h-9 rounded border border-plexus-border bg-plexus-bg px-3 text-sm placeholder:text-plexus-text-mute focus:border-plexus-accent focus:outline-none"
              placeholder={copy.formCommandPlaceholder}
              value={draft.command}
              onChange={(e) => setDraft({ ...draft, command: e.target.value })}
            />
          </div>
          <input
            className="h-9 w-full rounded border border-plexus-border bg-plexus-bg px-3 font-mono text-sm placeholder:text-plexus-text-mute focus:border-plexus-accent focus:outline-none"
            placeholder={copy.formArgsPlaceholder}
            value={draft.args}
            onChange={(e) => setDraft({ ...draft, args: e.target.value })}
          />
          <Button variant="primary" size="sm" onClick={addRow} disabled={busy === "__new__"}>
            {copy.saveAndSync}
          </Button>
        </Card>
      )}

      {showAgentOverrides && (
        <p className="text-xs leading-relaxed text-plexus-text-3">{copy.agentOverridesHint}</p>
      )}

      <Card className="overflow-x-auto">
        <table
          id="mcp-table"
          className={cn(
            "w-full border-collapse text-sm",
            showAgentOverrides ? "min-w-[1040px]" : "min-w-[780px]",
          )}
        >
          <thead>
            <tr className="border-b border-plexus-border text-left text-[11px] uppercase tracking-[0.10em] text-plexus-text-3">
              <th className="px-4 py-3 font-medium">{copy.idColumn}</th>
              <th className="px-4 py-3 font-medium">{copy.layerColumn}</th>
              <th className="px-4 py-3 font-medium">{copy.commandColumn}</th>
              {showAgentOverrides &&
                agents.map((a) => (
                  <th
                    key={a}
                    className="whitespace-nowrap px-1.5 py-3 text-center text-[10px] font-medium tracking-normal normal-case"
                    title={displayNames[a] ?? a}
                  >
                    {AGENT_LABELS[a] ?? displayNames[a] ?? a}
                  </th>
                ))}
              <th className="sticky right-0 z-10 bg-plexus-surface px-3 py-3 text-center font-medium shadow-[-10px_0_14px_-14px_rgb(0_0_0/0.45)]">
                {copy.actionColumn}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td
                  colSpan={showAgentOverrides ? 4 + agents.length : 4}
                  className="px-4 py-10 text-center text-sm text-plexus-text-3"
                >
                  {copy.emptyStore}
                </td>
              </tr>
            )}
            {rows.map((r) => {
              const customAgents =
                agents.length > 0 && agents.some((agent) => !r.effectiveAgents.includes(agent));
              const enabledAgentCount = agents.filter((agent) =>
                r.effectiveAgents.includes(agent),
              ).length;
              return (
                <tr
                  key={r.id}
                  className="group border-b border-plexus-border/60 last:border-0 hover:bg-plexus-surface-2/40"
                >
                  <td className="min-w-[160px] px-4 py-3 font-mono text-[13px] text-plexus-text">
                    {r.id}
                  </td>
                  <td className="px-4 py-3 align-top">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge
                        variant={authorityVariant(r.authority)}
                        title={authorityTitle(r.authority, copy)}
                      >
                        {r.authority}
                      </Badge>
                      {!showAgentOverrides && customAgents && (
                        <Badge
                          variant="outline"
                          title={copy.customAgentsTitle(enabledAgentCount, agents.length)}
                        >
                          {copy.customAgentsBadge}
                        </Badge>
                      )}
                    </div>
                  </td>
                  <td className="max-w-[560px] px-4 py-3 font-mono text-xs text-plexus-text-3">
                    <span className="break-words" title={mcpCommand(r)}>
                      {mcpCommand(r)}
                    </span>
                  </td>
                  {showAgentOverrides &&
                    agents.map((a) => {
                      const has = r.effectiveAgents.includes(a);
                      const isBusy = busy === `${r.id}:${a}`;
                      const disabled = r.authority === "team" || !installed[a];
                      return (
                        <td key={a} className="px-1.5 py-3 text-center">
                          <input
                            type="checkbox"
                            checked={has}
                            disabled={disabled || isBusy}
                            onChange={(e) => toggle(r, a, e.target.checked)}
                            className="h-4 w-4 cursor-pointer accent-plexus-accent disabled:cursor-not-allowed disabled:opacity-40"
                            title={!installed[a] ? copy.notInstalled(displayNames[a] ?? a) : ""}
                          />
                        </td>
                      );
                    })}
                  <td className="sticky right-0 z-10 bg-plexus-surface px-3 py-3 text-center shadow-[-10px_0_14px_-14px_rgb(0_0_0/0.45)] group-hover:bg-plexus-surface-2">
                    {r.authority !== "team" && (
                      <Button
                        variant="danger"
                        size="icon"
                        className="h-7 w-7"
                        onClick={() => void removeRow(r)}
                        disabled={busy === r.id}
                        title={copy.deleteTitle}
                        aria-label={copy.deleteAria(r.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                      </Button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>

      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-6">
          <button
            type="button"
            aria-label={copy.cancelAria}
            className="absolute inset-0 cursor-default bg-black/65"
            onClick={closeDeleteDialog}
            disabled={deleteBusy}
          />
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="mcp-remove-title"
            aria-describedby="mcp-remove-description"
            className="relative z-10 w-full max-w-md cursor-default overflow-hidden rounded-md border border-plexus-border bg-plexus-surface text-left shadow-lg"
          >
            <div className="flex items-start gap-3 border-b border-plexus-border px-5 py-4">
              <div className="mt-0.5 rounded-md bg-plexus-err/10 p-2 text-plexus-err">
                <Trash2 className="h-4 w-4" strokeWidth={1.5} />
              </div>
              <div className="min-w-0 flex-1">
                <div id="mcp-remove-title" className="text-sm font-semibold text-plexus-text">
                  {copy.removeDialogTitle}
                </div>
                <code className="mt-1 block truncate font-mono text-xs text-plexus-text-3">
                  {deleteTarget.id}
                </code>
              </div>
              <button
                type="button"
                aria-label={copy.cancel}
                onClick={closeDeleteDialog}
                disabled={deleteBusy}
                className="rounded-sm p-1 text-plexus-text-3 hover:bg-plexus-surface-2 hover:text-plexus-text disabled:pointer-events-none disabled:opacity-50"
              >
                <X className="h-4 w-4" strokeWidth={1.5} />
              </button>
            </div>
            <div className="space-y-3 px-5 py-4 text-sm text-plexus-text-2">
              <p id="mcp-remove-description">{copy.removeDialogDescription}</p>
              <div className="rounded-md border border-plexus-border bg-plexus-surface-2/60 px-3 py-2">
                <div className="plexus-eyebrow mb-1">{copy.commandLabel}</div>
                <code
                  className="block truncate font-mono text-xs text-plexus-text-3"
                  title={mcpCommand(deleteTarget)}
                >
                  {mcpCommand(deleteTarget)}
                </code>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-plexus-border bg-plexus-surface-2/40 px-5 py-3">
              <Button variant="ghost" size="sm" onClick={closeDeleteDialog} disabled={deleteBusy}>
                {copy.cancel}
              </Button>
              <Button
                variant="danger-solid"
                size="sm"
                onClick={confirmRemoveRow}
                disabled={deleteBusy}
              >
                {deleteBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.5} />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                )}
                {deleteBusy ? copy.removing : copy.removeMcp}
              </Button>
            </div>
          </div>
        </div>
      )}

      <Card className="space-y-2 px-4 py-3 text-xs leading-relaxed text-plexus-text-3">
        <div>
          <Badge variant="native">native</Badge> {copy.legendNative}{" "}
          <Badge variant="team">team</Badge> {copy.legendTeam}
        </div>
        <details>
          <summary className="cursor-pointer text-plexus-text-2 hover:text-plexus-text">
            {copy.detailsFsSummary}
          </summary>
          <div className="mt-2 space-y-2 leading-relaxed">
            <p>{copy.detailsFsP1}</p>
            <p>{copy.detailsFsP2}</p>
            <p>{copy.detailsFsP3}</p>
          </div>
        </details>
      </Card>
    </div>
  );
}
