"use client";

import { useLanguage } from "@/components/language-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { Locale } from "@/lib/i18n";
import {
  type BatchUpdateOutcome,
  type SingleUpdateOutcome,
  type SkillUpdateLookup,
  type SkillUpdateRowView,
  buildSkillUpdateView,
  parseBatchUpdateOutcome,
  parseSingleUpdateOutcome,
  planSkillUpdate,
  planUpdateAll,
  shortCommit,
} from "@/lib/skill-updates";
import { cn } from "@/lib/utils";
import {
  ArrowDownToLine,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import Link from "next/link";
import type { SkillUpdateCheck } from "plexus-agent-config-core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type Row = {
  id: string;
  name: string;
  description?: string;
  authority: "personal" | "team" | "native";
  effectiveAgents: string[];
  nativeAgents: string[];
  enabledAgents?: string[];
};

type UpdateFeedback = {
  tone: "ok" | "warn" | "err";
  message: string;
  details: string[];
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
};

const COPY = {
  en: {
    uniqueSkills: (count: number) => `${count} unique skill${count === 1 ? "" : "s"}`,
    inPersonalStore: (count: number) => `${count} in personal store`,
    nativeOnly: (count: number) => `${count} native-only`,
    filterPlaceholder: "Filter skill…",
    agentOverrides: (count: number) =>
      count > 0 ? `Agent overrides (${count})` : "Agent overrides",
    agentOverridesTitle:
      "Skills use one shared config across all installed agents by default. Expand only for per-agent overrides.",
    agentOverridesHint:
      "Per-agent overrides are advanced. The default is one shared config for every installed agent; changes here apply only to the selected agent.",
    customAgentsBadge: "Custom",
    customAgentsTitle: (enabled: number, total: number) =>
      `Enabled for ${enabled} of ${total} installed agent${total === 1 ? "" : "s"}. Expand Agent overrides to change.`,
    addSkill: "Add Skill",
    cancel: "Cancel",
    saveAndSync: "Save and sync",
    formIdPlaceholder: "id (folder-safe, e.g. code-review)",
    formNamePlaceholder: "name (display)",
    formDescriptionPlaceholder: "description (optional)",
    formBodyPlaceholder: "SKILL.md body (markdown). Frontmatter is generated automatically.",
    requiredIdName: "id and name are required",
    saveFailed: "failed to save skill",
    deleteFailed: "failed to delete skill",
    toggleFailed: "failed to toggle skill",
    errorPrefix: (message: string) => `Error: ${message}`,
    deleteConfirm: (id: string) => `Delete skill "${id}"?`,
    deleteTitle: "Delete skill",
    deleteAria: (id: string) => `Delete skill ${id}`,
    notInstalled: (name: string) => `${name} not installed`,
    skillColumn: "Skill",
    layerColumn: "Layer",
    currentColumn: "Current",
    latestColumn: "Latest",
    actionColumn: "Action",
    emptyStore: "No skills found in any agent or in your store.",
    emptyFilter: "No skills match your filter.",
    updatesTitle: "Market updates",
    updatesDescription:
      "Checks market-installed skills against their recorded GitHub source and local edits. Updates replace the Plexus copy and sync enabled agents; local changes always require confirmation.",
    refreshStatus: "Refresh status",
    checkingShort: "Checking…",
    checkingUpdates: "Checking market sources for updates…",
    updateAll: (count: number) => (count > 0 ? `Update all (${count})` : "Update all"),
    updatingAll: "Updating…",
    updateAllTitle: "Update every eligible skill.",
    updateAllHintLoading: "Checking update status…",
    updateAllHintNone: "No market-backed skills need an update right now.",
    updateAllHintModified: (count: number) =>
      `Overwrites local changes in ${count} skill${count === 1 ? "" : "s"} after confirmation.`,
    updateAllHintBusy: "Wait for the current action to finish.",
    summaryUpdateAvailable: (count: number) => `${count} update${count === 1 ? "" : "s"} available`,
    summaryModified: (count: number) => `${count} locally modified`,
    summaryUpToDate: (count: number) => `${count} up to date`,
    summaryUntracked: (count: number) => `${count} untracked`,
    summaryCheckFailed: (count: number) => `${count} check failed`,
    checkedAt: (time: string) => `Checked ${time}`,
    noTrackedSkills: "No market-tracked skills yet.",
    openMarket: "Open Skill Market",
    checkFailedTitle: "Could not check skill updates",
    checkFailedFallback: "The update check request failed.",
    retry: "Retry",
    statusChecking: "Checking…",
    statusUpdateAvailable: "Update available",
    statusModified: "Local modified",
    statusUpToDate: "Up to date",
    statusUntracked: "Untracked",
    statusCheckFailed: "Check failed",
    hintUntrackedTeam: "Managed by the team repo — update it with the team.",
    hintUntrackedNative: "Native-only — no market source recorded.",
    hintUntrackedNoSource: "No market source — install it from the Skill Market to enable updates.",
    hintCheckFailed: "Update status unavailable.",
    httpStatusError: (status: number) => `Request failed (HTTP ${status}).`,
    update: "Update",
    updateConfirm: "Update…",
    reset: "Reset…",
    updating: "Updating…",
    updateAria: (id: string) => `Update skill ${id}`,
    updateTitle: "Update this skill from its recorded source.",
    updateModifiedTitle: "Local modifications found — confirmation is required before overwriting.",
    resetTitle: "Replace local modifications with the recorded upstream version.",
    confirmOverwriteSkill: (label: string, upstreamMoved: boolean) =>
      upstreamMoved
        ? `"${label}" has local modifications, and the upstream source has newer changes.\n\nUpdating replaces your local changes with the latest upstream version. Plexus saves a backup first, then syncs enabled agents.\n\nContinue?`
        : `"${label}" has local modifications.\n\nUpdating replaces your local changes with the recorded upstream version. Plexus saves a backup first, then syncs enabled agents.\n\nContinue?`,
    confirmOverwriteAll: (labels: string[]) =>
      `Local modifications will be overwritten in:\n${labels.map((label) => `  • ${label}`).join("\n")}\n\n"Update all" replaces these local changes with the upstream versions and updates every eligible skill. Plexus saves a backup first.\n\nContinue?`,
    feedbackUpdated: (label: string, commit: string) =>
      commit ? `Updated ${label} to ${commit}.` : `Updated ${label}.`,
    feedbackUnchanged: (label: string) => `${label} is already up to date.`,
    feedbackSyncFailed: (label: string) =>
      `${label} was updated in the Plexus store, but syncing agents failed.`,
    feedbackUpdateFailed: (label: string) => `Could not update ${label}.`,
    feedbackSyncedAgents: (count: number) => `Synced ${count} agent${count === 1 ? "" : "s"}.`,
    feedbackBackupSaved: "Previous version backed up.",
    feedbackUpdateAll: (
      updated: number,
      unchanged: number,
      skippedModified: number,
      skippedUntracked: number,
    ) =>
      `Updated ${updated} skill${updated === 1 ? "" : "s"} · ${unchanged} up to date · ${skippedModified} skipped (local modifications) · ${skippedUntracked} untracked skipped.`,
    feedbackUpdateAllPartial: (updated: number, failed: number) =>
      `Updated ${updated} skill${updated === 1 ? "" : "s"}, but ${failed} failed.`,
    feedbackUpdateAllFailed: "Could not update skills.",
    feedbackFailedLine: (label: string, error: string) => `${label} — ${error}`,
    feedbackSyncFailedLine: (label: string, error: string) =>
      `${label} — saved to the store, but agent sync failed: ${error}`,
    feedbackSkippedModifiedLine: (label: string) => `${label} — skipped (local modifications)`,
    unknownError: "unknown error",
    legendNative:
      "skills are still only in the agent's own folder. Use Agent overrides to promote them into your personal Plexus store.",
    legendTeam: "skills are read-only here — propose changes via PR.",
    legendUpdates:
      "Updates cover market-installed skills in your personal store. Local edits always require confirmation, and the previous bundle is backed up first.",
    detailsFsSummary: "How do agent overrides affect the file system?",
    detailsFsP1:
      "The skill folder is written into ~/.config/plexus/personal/skills/<id>/ (the canonical Plexus copy). Each enabled agent gets a symlink from its own skills directory to that folder, so all agents read the same SKILL.md.",
    detailsFsP2:
      "Toggling a skill off removes the symlink from that agent only; the Plexus copy stays. Other agents still see it.",
    detailsFsP3: "Every toggle takes a backup snapshot first.",
    detailsUpdatesSummary: "How do skill updates work?",
    detailsUpdatesP1:
      "Only skills installed from the Skill Market record a GitHub source (repo, ref, commit, SKILL.md path) and a bundle fingerprint. Plexus compares the installed commit with the tracked branch and the current bundle with the recorded fingerprint; when an install could not record a commit, it compares the upstream bundle contents instead of assuming an update.",
    detailsUpdatesP2:
      "An update downloads the recorded SKILL.md path from the resolved commit, validates it, replaces the whole Plexus bundle, snapshots the previous bundle and agent files under Backups, then syncs enabled agents.",
    detailsUpdatesP3:
      "Team, native-only, and manually created skills have no recorded source, so the Market cannot update them. Use the Sync action for a full store → agents refresh at any time.",
  },
  zh: {
    uniqueSkills: (count: number) => `${count} 个技能`,
    inPersonalStore: (count: number) => `个人 store 中 ${count} 个`,
    nativeOnly: (count: number) => `仅原生 ${count} 个`,
    filterPlaceholder: "筛选技能…",
    agentOverrides: (count: number) => (count > 0 ? `按 Agent 配置（${count}）` : "按 Agent 配置"),
    agentOverridesTitle: "默认所有已安装 Agent 共用同一份配置；仅在需要单独开关时展开。",
    agentOverridesHint:
      "按 Agent 配置属于高级操作。默认所有已安装 Agent 共用同一份配置；这里的改动只影响对应 Agent。",
    customAgentsBadge: "自定义",
    customAgentsTitle: (enabled: number, total: number) =>
      `已对 ${total} 个已安装 Agent 中的 ${enabled} 个启用。展开「按 Agent 配置」可修改。`,
    addSkill: "添加技能",
    cancel: "取消",
    saveAndSync: "保存并同步",
    formIdPlaceholder: "id（可用于文件夹名，例如 code-review）",
    formNamePlaceholder: "名称（展示用）",
    formDescriptionPlaceholder: "描述（可选）",
    formBodyPlaceholder: "SKILL.md 正文（Markdown）。Frontmatter 会自动生成。",
    requiredIdName: "id 和名称必填",
    saveFailed: "保存技能失败",
    deleteFailed: "删除技能失败",
    toggleFailed: "切换技能失败",
    errorPrefix: (message: string) => `错误：${message}`,
    deleteConfirm: (id: string) => `确定删除技能「${id}」吗？`,
    deleteTitle: "删除技能",
    deleteAria: (id: string) => `删除技能 ${id}`,
    notInstalled: (name: string) => `${name} 尚未安装`,
    skillColumn: "技能",
    layerColumn: "层级",
    currentColumn: "当前版本",
    latestColumn: "最新版本",
    actionColumn: "操作",
    emptyStore: "任何 Agent 和 Plexus store 里都没有找到技能。",
    emptyFilter: "没有匹配筛选条件的技能。",
    updatesTitle: "市场更新",
    updatesDescription:
      "对比从市场安装的技能与其 GitHub 来源和本地修改。更新会替换 Plexus 里的副本并同步已启用的 Agent；本地修改需要确认后才会覆盖。",
    refreshStatus: "刷新状态",
    checkingShort: "检查中…",
    checkingUpdates: "正在检查市场上游更新…",
    updateAll: (count: number) => (count > 0 ? `全部更新（${count}）` : "全部更新"),
    updatingAll: "更新中…",
    updateAllTitle: "更新所有可更新的技能。",
    updateAllHintLoading: "正在检查更新状态…",
    updateAllHintNone: "当前没有需要更新的市场技能。",
    updateAllHintModified: (count: number) => `确认后会覆盖 ${count} 个技能的本地修改。`,
    updateAllHintBusy: "请等待当前操作完成。",
    summaryUpdateAvailable: (count: number) => `${count} 个可更新`,
    summaryModified: (count: number) => `${count} 个有本地修改`,
    summaryUpToDate: (count: number) => `${count} 个已是最新`,
    summaryUntracked: (count: number) => `${count} 个未跟踪`,
    summaryCheckFailed: (count: number) => `${count} 个检查失败`,
    checkedAt: (time: string) => `检查于 ${time}`,
    noTrackedSkills: "还没有可跟踪的市场技能。",
    openMarket: "打开技能市场",
    checkFailedTitle: "无法检查技能更新",
    checkFailedFallback: "更新检查请求失败。",
    retry: "重试",
    statusChecking: "检查中…",
    statusUpdateAvailable: "可更新",
    statusModified: "本地已修改",
    statusUpToDate: "已是最新",
    statusUntracked: "未跟踪",
    statusCheckFailed: "检查失败",
    hintUntrackedTeam: "由 Team 仓库管理——请通过团队仓库更新。",
    hintUntrackedNative: "仅原生存在——没有市场来源记录。",
    hintUntrackedNoSource: "没有市场来源——从技能市场安装后才能更新。",
    hintCheckFailed: "无法获取更新状态。",
    httpStatusError: (status: number) => `请求失败（HTTP ${status}）。`,
    update: "更新",
    updateConfirm: "更新…",
    reset: "重置…",
    updating: "更新中…",
    updateAria: (id: string) => `更新技能 ${id}`,
    updateTitle: "从记录的来源更新这个技能。",
    updateModifiedTitle: "检测到本地修改——覆盖前需要确认。",
    resetTitle: "用已记录的上游版本替换本地修改。",
    confirmOverwriteSkill: (label: string, upstreamMoved: boolean) =>
      upstreamMoved
        ? `「${label}」有本地修改，同时上游也有更新。\n\n继续更新会用最新上游版本替换你的本地修改。Plexus 会先保存备份，再同步到已启用的 Agent。\n\n确定继续吗？`
        : `「${label}」有本地修改。\n\n继续更新会用已记录的上游版本替换你的本地修改。Plexus 会先保存备份，再同步到已启用的 Agent。\n\n确定继续吗？`,
    confirmOverwriteAll: (labels: string[]) =>
      `以下技能的本地修改将被覆盖：\n${labels.map((label) => `  • ${label}`).join("\n")}\n\n「全部更新」会用上游版本替换这些本地修改，并更新所有可更新的技能。Plexus 会先保存备份。\n\n确定继续吗？`,
    feedbackUpdated: (label: string, commit: string) =>
      commit ? `已把 ${label} 更新到 ${commit}。` : `已更新 ${label}。`,
    feedbackUnchanged: (label: string) => `${label} 已是最新。`,
    feedbackSyncFailed: (label: string) => `${label} 已更新到 Plexus store，但同步 Agent 失败。`,
    feedbackUpdateFailed: (label: string) => `无法更新 ${label}。`,
    feedbackSyncedAgents: (count: number) => `已同步 ${count} 个 Agent。`,
    feedbackBackupSaved: "旧版本已备份。",
    feedbackUpdateAll: (
      updated: number,
      unchanged: number,
      skippedModified: number,
      skippedUntracked: number,
    ) =>
      `已更新 ${updated} 个技能 · ${unchanged} 个已是最新 · ${skippedModified} 个因本地修改跳过 · ${skippedUntracked} 个未跟踪跳过。`,
    feedbackUpdateAllPartial: (updated: number, failed: number) =>
      `已更新 ${updated} 个技能，但有 ${failed} 个失败。`,
    feedbackUpdateAllFailed: "无法更新技能。",
    feedbackFailedLine: (label: string, error: string) => `${label} — ${error}`,
    feedbackSyncFailedLine: (label: string, error: string) =>
      `${label} — 已写入 store，但同步 Agent 失败：${error}`,
    feedbackSkippedModifiedLine: (label: string) => `${label} — 因本地修改跳过`,
    unknownError: "未知错误",
    legendNative:
      "技能目前只存在于 Agent 自己的目录；展开「按 Agent 配置」勾选后会提升到你的 Plexus 个人 store。",
    legendTeam: "技能在这里只读——请通过 PR 提交修改。",
    legendUpdates:
      "更新只覆盖个人 store 中从市场安装的技能；覆盖本地修改前一定需要确认，并会先为旧 bundle 做快照。",
    detailsFsSummary: "按 Agent 配置会怎样改动文件系统？",
    detailsFsP1:
      "技能目录会写入 ~/.config/plexus/personal/skills/<id>/（Plexus 的规范副本）。每个启用的 Agent 会从自己的 skills 目录软链接到该目录，因此所有 Agent 读取同一份 SKILL.md。",
    detailsFsP2:
      "取消勾选只会移除该 Agent 的软链接，Plexus 里的副本仍然保留，其他 Agent 依然能看到它。",
    detailsFsP3: "每次勾选变化前都会先生成备份快照。",
    detailsUpdatesSummary: "技能更新是怎么工作的？",
    detailsUpdatesP1:
      "只有从技能市场安装的技能才会记录 GitHub 来源（repo、ref、commit、SKILL.md 路径）和 bundle 指纹。Plexus 会对比已安装 commit 与跟踪分支，以及当前 bundle 与记录的指纹；如果安装时没能记录 commit，则会对比上游 bundle 内容，而不是直接判定有更新。",
    detailsUpdatesP2:
      "更新时会从解析出的 commit 下载记录的 SKILL.md 路径，校验后整体替换 Plexus 里的 bundle，在「备份」中保存旧 bundle 和 Agent 文件快照，再同步到已启用的 Agent。",
    detailsUpdatesP3:
      "Team、native-only 以及手动创建的技能没有记录来源，因此市场无法更新它们。随时可以使用仪表盘的同步动作做完整的 store → agents 同步。",
  },
};

type Copy = (typeof COPY)["en"];

function authorityVariant(a: Row["authority"]): "personal" | "team" | "native" {
  if (a === "team") return "team";
  if (a === "personal") return "personal";
  return "native";
}

function rowLabel(row: { id: string; name?: string }): string {
  return row.name && row.name !== row.id ? `${row.name} (${row.id})` : row.id;
}

function formatCheckedAt(iso: string | undefined, locale: Locale): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(locale === "zh" ? "zh-CN" : "en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function VersionValue({ commit }: { commit?: string }) {
  if (!commit) return <span className="text-plexus-text-3">—</span>;
  return (
    <code className="font-mono text-xs text-plexus-text-2" title={commit}>
      {shortCommit(commit)}
    </code>
  );
}

function CurrentVersionCell({ view, copy }: { view?: SkillUpdateRowView; copy: Copy }) {
  return (
    <td className="px-4 py-3 align-top">
      <div className="flex min-w-[84px] flex-col items-start gap-1">
        <VersionValue commit={view?.installedCommit} />
        {view?.localModified && (
          <Badge variant="danger" className="gap-1 whitespace-nowrap">
            <Pencil className="h-3 w-3" strokeWidth={1.7} />
            {copy.statusModified}
          </Badge>
        )}
      </div>
    </td>
  );
}

function latestCommit(view: SkillUpdateRowView | undefined): string | undefined {
  if (!view) return undefined;
  if (view.status === "loading" || view.status === "untracked" || view.status === "check-failed") {
    return undefined;
  }
  return view.upstreamCommit ?? view.installedCommit;
}

function latestStatusBadge(view: SkillUpdateRowView, copy: Copy) {
  if (view.status === "loading") {
    return (
      <Badge variant="outline" className="gap-1">
        <Loader2 className="h-3 w-3 animate-spin" strokeWidth={1.5} />
        {copy.statusChecking}
      </Badge>
    );
  }
  if (view.status === "untracked") {
    return <Badge variant="native">{copy.statusUntracked}</Badge>;
  }
  if (view.status === "check-failed") {
    return (
      <Badge variant="danger" className="gap-1 whitespace-nowrap">
        <CircleAlert className="h-3 w-3" strokeWidth={1.7} />
        {copy.statusCheckFailed}
      </Badge>
    );
  }
  if (view.status === "up-to-date") {
    return (
      <Badge variant="synced" className="gap-1 whitespace-nowrap">
        <CheckCircle2 className="h-3 w-3" strokeWidth={1.7} />
        {copy.statusUpToDate}
      </Badge>
    );
  }
  if (view.updateAvailable || view.status === "update-available") {
    return (
      <Badge variant="divergent" className="gap-1 whitespace-nowrap">
        <ArrowDownToLine className="h-3 w-3" strokeWidth={1.7} />
        {copy.statusUpdateAvailable}
      </Badge>
    );
  }
  return null;
}

function latestVersionHint(
  view: SkillUpdateRowView,
  copy: Copy,
): { text: string; tone: "muted" | "err"; title: string } | null {
  if (view.status === "untracked") {
    const text =
      view.untrackedReason === "team"
        ? copy.hintUntrackedTeam
        : view.untrackedReason === "native"
          ? copy.hintUntrackedNative
          : copy.hintUntrackedNoSource;
    return { text, tone: "muted", title: text };
  }
  if (view.status === "check-failed") {
    const text = view.error ?? copy.hintCheckFailed;
    return { text, tone: "err", title: view.error ?? text };
  }
  return null;
}

function LatestVersionCell({ view, copy }: { view?: SkillUpdateRowView; copy: Copy }) {
  if (!view) {
    return (
      <td className="px-4 py-3 align-top">
        <div className="flex min-w-[100px] flex-col items-start gap-1">
          <VersionValue />
          <Badge variant="native">{copy.statusUntracked}</Badge>
        </div>
      </td>
    );
  }
  const hint = latestVersionHint(view, copy);
  return (
    <td className="px-4 py-3 align-top">
      <div className="flex min-w-[100px] max-w-[260px] flex-col items-start gap-1">
        <VersionValue commit={latestCommit(view)} />
        {latestStatusBadge(view, copy)}
        {hint && (
          <span
            className={cn(
              "text-[11px] leading-snug",
              hint.tone === "err"
                ? "line-clamp-2 break-words text-plexus-err"
                : "text-plexus-text-3",
            )}
            title={hint.title}
          >
            {hint.text}
          </span>
        )}
      </div>
    </td>
  );
}

function buildSingleFeedback(
  outcome: SingleUpdateOutcome,
  label: string,
  copy: Copy,
): UpdateFeedback {
  const details: string[] = [];
  if (outcome.status === "updated") {
    if (outcome.syncedAgents.length > 0) {
      details.push(copy.feedbackSyncedAgents(outcome.syncedAgents.length));
    }
    if (outcome.backup) details.push(copy.feedbackBackupSaved);
    return {
      tone: "ok",
      message: copy.feedbackUpdated(label, shortCommit(outcome.commit)),
      details,
    };
  }
  if (outcome.status === "unchanged") {
    return { tone: "ok", message: copy.feedbackUnchanged(label), details: [] };
  }
  const syncDetail = outcome.syncErrors.length > 0 ? outcome.syncErrors.join("; ") : undefined;
  if (outcome.status === "sync-failed") {
    details.push(outcome.error ?? syncDetail ?? copy.unknownError);
    if (outcome.backup) details.push(copy.feedbackBackupSaved);
    return { tone: "warn", message: copy.feedbackSyncFailed(label), details };
  }
  details.push(outcome.error ?? syncDetail ?? copy.unknownError);
  return { tone: "err", message: copy.feedbackUpdateFailed(label), details };
}

function buildBatchFeedback(outcome: BatchUpdateOutcome, copy: Copy): UpdateFeedback {
  const details: string[] = [];
  if (outcome.error) details.push(outcome.error);
  for (const failure of outcome.failed) {
    details.push(
      copy.feedbackFailedLine(failure.name ?? failure.id, failure.error ?? copy.unknownError),
    );
  }
  for (const failure of outcome.syncFailed) {
    details.push(
      copy.feedbackSyncFailedLine(failure.name ?? failure.id, failure.error ?? copy.unknownError),
    );
  }
  for (const skipped of outcome.skippedModified) {
    details.push(copy.feedbackSkippedModifiedLine(skipped.name ?? skipped.id));
  }

  const failedCount = outcome.failed.length + outcome.syncFailed.length;
  if (outcome.error && failedCount === 0 && outcome.updated.length === 0) {
    return { tone: "err", message: copy.feedbackUpdateAllFailed, details };
  }
  if (failedCount > 0) {
    return {
      tone: outcome.updated.length > 0 ? "warn" : "err",
      message:
        outcome.updated.length > 0
          ? copy.feedbackUpdateAllPartial(outcome.updated.length, failedCount)
          : copy.feedbackUpdateAllFailed,
      details,
    };
  }
  return {
    tone: outcome.skippedModified.length > 0 ? "warn" : "ok",
    message: copy.feedbackUpdateAll(
      outcome.updated.length,
      outcome.unchanged.length,
      outcome.skippedModified.length,
      outcome.skippedNoSource.length,
    ),
    details,
  };
}

export function SkillsEditor({
  initial,
  agents,
  displayNames,
  installed,
}: {
  initial: Row[];
  agents: string[];
  displayNames: Record<string, string>;
  installed: Record<string, boolean>;
}) {
  const { locale } = useLanguage();
  const copy = COPY[locale];

  const [rows, setRows] = useState<Row[]>(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({
    id: "",
    name: "",
    description: "",
    body: "",
    layer: "personal" as const,
    enabledAgents: agents,
  });
  const [msg, setMsg] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [showAgentOverrides, setShowAgentOverrides] = useState(false);
  const [updateLookup, setUpdateLookup] = useState<SkillUpdateLookup>({ state: "loading" });
  const [updating, setUpdating] = useState<string | null>(null);
  const [updateFeedback, setUpdateFeedback] = useState<UpdateFeedback | null>(null);
  const checksRequestId = useRef(0);

  const checking = updateLookup.state === "loading";
  const updatesBusy = updating !== null;
  const httpStatusError = copy.httpStatusError;

  const refreshChecks = useCallback(async () => {
    const requestId = ++checksRequestId.current;
    setUpdateLookup({ state: "loading" });
    try {
      const res = await fetch("/api/skills/updates", { cache: "no-store" });
      const data = (await res.json().catch(() => null)) as {
        skills?: unknown;
        checkedAt?: unknown;
        error?: unknown;
      } | null;
      if (requestId !== checksRequestId.current) return;
      if (!res.ok || !data || typeof data.error === "string" || !Array.isArray(data.skills)) {
        setUpdateLookup({
          state: "error",
          message: typeof data?.error === "string" ? data.error : httpStatusError(res.status),
        });
        return;
      }
      setUpdateLookup({
        state: "ready",
        checks: data.skills as SkillUpdateCheck[],
        checkedAt: typeof data.checkedAt === "string" ? data.checkedAt : undefined,
      });
    } catch (err) {
      if (requestId !== checksRequestId.current) return;
      setUpdateLookup({
        state: "error",
        message: err instanceof Error ? err.message : undefined,
      });
    }
  }, [httpStatusError]);

  useEffect(() => {
    void refreshChecks();
  }, [refreshChecks]);

  const view = useMemo(() => buildSkillUpdateView(rows, updateLookup), [rows, updateLookup]);
  const updateAllPlan = useMemo(() => planUpdateAll(view.summary), [view.summary]);
  const customAgentCount = useMemo(
    () => rows.filter((row) => agents.some((agent) => !row.effectiveAgents.includes(agent))).length,
    [rows, agents],
  );

  let updateAllTitle = copy.updateAllTitle;
  if (updating === "__all__") updateAllTitle = copy.updatingAll;
  else if (updatesBusy || busy !== null) updateAllTitle = copy.updateAllHintBusy;
  else if (updateAllPlan.kind === "none") {
    updateAllTitle =
      updateAllPlan.reason === "loading" ? copy.updateAllHintLoading : copy.updateAllHintNone;
  } else if (updateAllPlan.force) {
    updateAllTitle = copy.updateAllHintModified(updateAllPlan.confirmationIds.length);
  }

  const checkedTime = formatCheckedAt(view.checkedAt, locale);

  async function reload() {
    try {
      const res = await fetch("/api/skills/effective");
      const data = await res.json();
      if (Array.isArray(data.rows)) setRows(data.rows);
    } catch {
      // Keep the current rows; the action result is reported separately.
    }
  }

  async function toggle(row: Row, agent: string, enabled: boolean) {
    if (row.authority === "team") return;
    setBusy(`${row.id}:${agent}`);
    setMsg(null);
    try {
      const res = await fetch(`/api/skills/${encodeURIComponent(row.id)}/toggle`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agent, enabled }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        error?: string;
      };
      if (!data.ok) setMsg(copy.errorPrefix(data.message ?? data.error ?? copy.toggleFailed));
      // Toggling a native-only row promotes it into the personal store, which
      // changes its update tracking, so re-check statuses after a promotion.
      if (row.authority === "native" && data.ok) {
        await Promise.all([reload(), refreshChecks()]);
      } else {
        await reload();
      }
    } finally {
      setBusy(null);
    }
  }

  async function removeRow(row: Row) {
    if (row.authority === "team") return;
    if (!window.confirm(copy.deleteConfirm(row.id))) return;
    setBusy(row.id);
    setMsg(null);
    try {
      const res = await fetch(`/api/skills/${encodeURIComponent(row.id)}`, {
        method: "DELETE",
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setMsg(copy.errorPrefix(data.message ?? data.error ?? copy.deleteFailed));
        return;
      }
      await Promise.all([reload(), refreshChecks()]);
    } finally {
      setBusy(null);
    }
  }

  async function addSkill() {
    if (!draft.id || !draft.name) {
      setMsg(copy.requiredIdName);
      return;
    }
    setBusy("__new__");
    setMsg(null);
    try {
      const res = await fetch("/api/skills", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(draft),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { error?: string } | null;
        setMsg(copy.errorPrefix(payload?.error ?? copy.saveFailed));
        return;
      }
      await fetch("/api/sync", { method: "POST" });
      setDraft({
        id: "",
        name: "",
        description: "",
        body: "",
        layer: "personal",
        enabledAgents: agents,
      });
      setAdding(false);
      await Promise.all([reload(), refreshChecks()]);
    } finally {
      setBusy(null);
    }
  }

  function handleRefresh() {
    setUpdateFeedback(null);
    void refreshChecks();
  }

  async function updateSkill(row: Row, rowView: SkillUpdateRowView) {
    const plan = planSkillUpdate(rowView);
    if (plan.kind !== "update") return;
    const label = rowLabel(row);
    if (plan.force && !window.confirm(copy.confirmOverwriteSkill(label, rowView.updateAvailable))) {
      return;
    }
    setUpdating(row.id);
    setUpdateFeedback(null);
    setMsg(null);
    try {
      const res = await fetch("/api/skills/updates", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(plan.force ? { id: plan.id, force: true } : { id: plan.id }),
      });
      const payload = await res.json().catch(() => ({ error: copy.httpStatusError(res.status) }));
      const outcome = parseSingleUpdateOutcome(payload, plan.id);
      setUpdateFeedback(buildSingleFeedback(outcome, label, copy));
      await Promise.all([reload(), refreshChecks()]);
    } catch (err) {
      setUpdateFeedback({
        tone: "err",
        message: copy.feedbackUpdateFailed(label),
        details: [err instanceof Error ? err.message : String(err)],
      });
    } finally {
      setUpdating(null);
    }
  }

  async function updateAll() {
    const plan = planUpdateAll(view.summary);
    if (plan.kind !== "update-all") return;
    if (plan.force) {
      const labels = plan.confirmationIds.map((id) =>
        rowLabel(rows.find((row) => row.id === id) ?? { id }),
      );
      if (!window.confirm(copy.confirmOverwriteAll(labels))) return;
    }
    setUpdating("__all__");
    setUpdateFeedback(null);
    setMsg(null);
    try {
      // Force only the skills whose local edits the user explicitly confirmed;
      // the API rejects a blanket `{ all: true, force: true }`, so a clean skill
      // edited after the check still hits the local-modification guard.
      const res = await fetch("/api/skills/updates", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          plan.force ? { all: true, forceIds: plan.confirmationIds } : { all: true },
        ),
      });
      const payload = await res.json().catch(() => ({ error: copy.httpStatusError(res.status) }));
      const outcome = parseBatchUpdateOutcome(payload);
      setUpdateFeedback(buildBatchFeedback(outcome, copy));
      await Promise.all([reload(), refreshChecks()]);
    } catch (err) {
      setUpdateFeedback({
        tone: "err",
        message: copy.feedbackUpdateAllFailed,
        details: [err instanceof Error ? err.message : String(err)],
      });
    } finally {
      setUpdating(null);
    }
  }

  const visible = filter
    ? rows.filter(
        (r) =>
          r.id.toLowerCase().includes(filter.toLowerCase()) ||
          r.name.toLowerCase().includes(filter.toLowerCase()),
      )
    : rows;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs tracking-[0.02em] text-plexus-text-3">
          {copy.uniqueSkills(rows.length)} ·{" "}
          {copy.inPersonalStore(rows.filter((r) => r.authority === "personal").length)} ·{" "}
          {copy.nativeOnly(rows.filter((r) => r.authority === "native").length)}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search
              className="-translate-y-1/2 absolute top-1/2 left-2.5 h-3.5 w-3.5 text-plexus-text-mute"
              strokeWidth={1.5}
            />
            <input
              className="h-8 w-52 rounded border border-plexus-border bg-plexus-surface-2 pr-3 pl-8 text-xs placeholder:text-plexus-text-mute focus:border-plexus-accent focus:outline-none"
              placeholder={copy.filterPlaceholder}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          </div>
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
            aria-controls="skills-table"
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
            disabled={updatesBusy}
          >
            {adding ? (
              <X className="h-3.5 w-3.5" strokeWidth={1.5} />
            ) : (
              <Plus className="h-3.5 w-3.5" strokeWidth={1.5} />
            )}
            {adding ? copy.cancel : copy.addSkill}
          </Button>
        </div>
      </div>

      <Card className="space-y-3 px-4 py-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <RefreshCw className="h-3.5 w-3.5 text-plexus-accent" strokeWidth={1.7} />
              <span className="text-sm font-medium text-plexus-text">{copy.updatesTitle}</span>
              {checking && (
                <span className="inline-flex items-center gap-1.5 text-xs text-plexus-text-3">
                  <Loader2 className="h-3 w-3 animate-spin" strokeWidth={1.5} />
                  {copy.checkingShort}
                </span>
              )}
            </div>
            <p className="max-w-2xl text-xs leading-relaxed text-plexus-text-3">
              {copy.updatesDescription}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={handleRefresh}
              disabled={checking || updatesBusy || busy !== null}
            >
              <RefreshCw
                className={cn("h-3.5 w-3.5", checking && "animate-spin")}
                strokeWidth={1.5}
              />
              {copy.refreshStatus}
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => void updateAll()}
              disabled={updateAllPlan.kind === "none" || updatesBusy || busy !== null}
              title={updateAllTitle}
            >
              {updating === "__all__" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.5} />
              ) : (
                <ArrowDownToLine className="h-3.5 w-3.5" strokeWidth={1.5} />
              )}
              {updating === "__all__"
                ? copy.updatingAll
                : copy.updateAll(view.summary.updateAllIds.length)}
            </Button>
          </div>
        </div>

        {updateLookup.state === "loading" && (
          <div className="flex items-center gap-2 text-xs text-plexus-text-3">
            <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.5} />
            {copy.checkingUpdates}
          </div>
        )}

        {updateLookup.state === "ready" && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-plexus-text-3">
            {view.summary.updateAvailable > 0 && (
              <Badge variant="divergent">
                {copy.summaryUpdateAvailable(view.summary.updateAvailable)}
              </Badge>
            )}
            {view.summary.modified > 0 && (
              <Badge variant="danger">{copy.summaryModified(view.summary.modified)}</Badge>
            )}
            {view.summary.upToDate > 0 && (
              <Badge variant="synced">{copy.summaryUpToDate(view.summary.upToDate)}</Badge>
            )}
            {view.summary.untracked > 0 && (
              <Badge variant="native">{copy.summaryUntracked(view.summary.untracked)}</Badge>
            )}
            {view.summary.checkFailed > 0 && (
              <Badge variant="danger">{copy.summaryCheckFailed(view.summary.checkFailed)}</Badge>
            )}
            {view.summary.tracked === 0 && (
              <span>
                {copy.noTrackedSkills}{" "}
                <Link href="/market" className="text-plexus-accent hover:underline">
                  {copy.openMarket}
                </Link>
              </span>
            )}
            {checkedTime && <span>{copy.checkedAt(checkedTime)}</span>}
          </div>
        )}

        {updateLookup.state === "error" && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-plexus-err/35 bg-plexus-err/10 px-3 py-2 text-xs text-plexus-text-2">
            <span>
              <span className="font-medium text-plexus-err">{copy.checkFailedTitle}.</span>{" "}
              {updateLookup.message || copy.checkFailedFallback}
            </span>
            <Button variant="secondary" size="sm" onClick={handleRefresh} disabled={checking}>
              {copy.retry}
            </Button>
          </div>
        )}

        {updateFeedback && (
          <output
            className={cn(
              "block rounded border px-3 py-2 text-xs leading-relaxed text-plexus-text-2",
              updateFeedback.tone === "ok" && "border-plexus-ok/35 bg-plexus-ok/10",
              updateFeedback.tone === "warn" && "border-plexus-warn/40 bg-plexus-warn/10",
              updateFeedback.tone === "err" && "border-plexus-err/40 bg-plexus-err/10",
            )}
          >
            <span className="block font-medium text-plexus-text">{updateFeedback.message}</span>
            {updateFeedback.details.length > 0 && (
              <span className="mt-1 block space-y-0.5">
                {updateFeedback.details.map((detail) => (
                  <span key={detail} className="block">
                    • {detail}
                  </span>
                ))}
              </span>
            )}
          </output>
        )}
      </Card>

      {adding && (
        <Card className="space-y-3 border-l-[3px] border-l-plexus-accent p-4">
          <div className="grid grid-cols-2 gap-3">
            <input
              className="h-9 rounded border border-plexus-border bg-plexus-bg px-3 text-sm placeholder:text-plexus-text-mute focus:border-plexus-accent focus:outline-none"
              placeholder={copy.formIdPlaceholder}
              value={draft.id}
              onChange={(e) =>
                setDraft({ ...draft, id: e.target.value.replace(/[^a-z0-9-_]/gi, "-") })
              }
            />
            <input
              className="h-9 rounded border border-plexus-border bg-plexus-bg px-3 text-sm placeholder:text-plexus-text-mute focus:border-plexus-accent focus:outline-none"
              placeholder={copy.formNamePlaceholder}
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </div>
          <input
            className="h-9 w-full rounded border border-plexus-border bg-plexus-bg px-3 text-sm placeholder:text-plexus-text-mute focus:border-plexus-accent focus:outline-none"
            placeholder={copy.formDescriptionPlaceholder}
            value={draft.description}
            onChange={(e) => setDraft({ ...draft, description: e.target.value })}
          />
          <textarea
            className="h-48 w-full rounded border border-plexus-border bg-plexus-bg px-3 py-2 font-mono text-xs placeholder:text-plexus-text-mute focus:border-plexus-accent focus:outline-none"
            placeholder={copy.formBodyPlaceholder}
            value={draft.body}
            onChange={(e) => setDraft({ ...draft, body: e.target.value })}
          />
          <Button
            variant="primary"
            size="sm"
            onClick={() => void addSkill()}
            disabled={busy === "__new__" || updatesBusy}
          >
            {copy.saveAndSync}
          </Button>
        </Card>
      )}

      {showAgentOverrides && (
        <p className="text-xs leading-relaxed text-plexus-text-3">{copy.agentOverridesHint}</p>
      )}

      <Card className="overflow-x-auto">
        <table
          id="skills-table"
          className={cn(
            "w-full border-collapse text-sm",
            showAgentOverrides ? "min-w-[1040px]" : "min-w-[820px]",
          )}
        >
          <thead>
            <tr className="border-b border-plexus-border text-left text-[11px] uppercase tracking-[0.10em] text-plexus-text-3">
              <th className="px-4 py-3 font-medium">{copy.skillColumn}</th>
              <th className="px-4 py-3 font-medium">{copy.layerColumn}</th>
              <th className="whitespace-nowrap px-4 py-3 font-medium">{copy.currentColumn}</th>
              <th className="whitespace-nowrap px-4 py-3 font-medium">{copy.latestColumn}</th>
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
            {visible.length === 0 && (
              <tr>
                <td
                  colSpan={showAgentOverrides ? 5 + agents.length : 5}
                  className="px-4 py-10 text-center text-sm text-plexus-text-3"
                >
                  {rows.length === 0 ? copy.emptyStore : copy.emptyFilter}
                </td>
              </tr>
            )}
            {visible.map((r) => {
              const showFolderId = r.name !== r.id;
              const rowView = view.byId[r.id];
              const resetOnly = Boolean(rowView?.requiresConfirmation && !rowView.updateAvailable);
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
                  <td className="min-w-[240px] px-4 py-3">
                    <div
                      className={
                        showFolderId
                          ? "truncate text-sm font-medium text-plexus-text"
                          : "truncate font-mono text-[13px] text-plexus-text"
                      }
                      title={r.name}
                    >
                      {r.name}
                    </div>
                    {showFolderId && (
                      <code className="mt-1 block truncate font-mono text-xs text-plexus-text-3">
                        {r.id}
                      </code>
                    )}
                  </td>
                  <td className="px-4 py-3 align-top">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant={authorityVariant(r.authority)}>{r.authority}</Badge>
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
                  <CurrentVersionCell view={rowView} copy={copy} />
                  <LatestVersionCell view={rowView} copy={copy} />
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
                            disabled={disabled || isBusy || updatesBusy}
                            onChange={(e) => toggle(r, a, e.target.checked)}
                            className="h-4 w-4 cursor-pointer accent-plexus-accent disabled:cursor-not-allowed disabled:opacity-40"
                            title={!installed[a] ? copy.notInstalled(displayNames[a] ?? a) : ""}
                          />
                        </td>
                      );
                    })}
                  <td className="sticky right-0 z-10 bg-plexus-surface px-3 py-3 text-center shadow-[-10px_0_14px_-14px_rgb(0_0_0/0.45)] group-hover:bg-plexus-surface-2">
                    <div className="flex items-center justify-center gap-1.5">
                      {rowView?.canUpdate && (
                        <Button
                          variant="secondary"
                          size="sm"
                          className={cn(
                            rowView.requiresConfirmation
                              ? "border-plexus-warn/45 text-plexus-warn hover:border-plexus-warn/70 hover:bg-plexus-warn/10"
                              : "border-plexus-accent/35 text-plexus-text hover:border-plexus-accent/60",
                          )}
                          onClick={() => void updateSkill(r, rowView)}
                          disabled={updatesBusy || busy !== null}
                          title={
                            updatesBusy
                              ? copy.updateAllHintBusy
                              : resetOnly
                                ? copy.resetTitle
                                : rowView.requiresConfirmation
                                  ? copy.updateModifiedTitle
                                  : copy.updateTitle
                          }
                          aria-label={copy.updateAria(r.id)}
                        >
                          {updating === r.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.5} />
                          ) : (
                            <ArrowDownToLine className="h-3.5 w-3.5" strokeWidth={1.5} />
                          )}
                          {updating === r.id
                            ? copy.updating
                            : resetOnly
                              ? copy.reset
                              : rowView.requiresConfirmation
                                ? copy.updateConfirm
                                : copy.update}
                        </Button>
                      )}
                      {r.authority !== "team" && (
                        <Button
                          variant="danger"
                          size="icon"
                          className="h-7 w-7"
                          onClick={() => void removeRow(r)}
                          disabled={busy === r.id || updatesBusy}
                          title={copy.deleteTitle}
                          aria-label={copy.deleteAria(r.id)}
                        >
                          <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>

      <Card className="space-y-2 px-4 py-3 text-xs leading-relaxed text-plexus-text-3">
        <div>
          <Badge variant="native">native</Badge> {copy.legendNative}{" "}
          <Badge variant="team">team</Badge> {copy.legendTeam}
        </div>
        <div>{copy.legendUpdates}</div>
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
        <details>
          <summary className="cursor-pointer text-plexus-text-2 hover:text-plexus-text">
            {copy.detailsUpdatesSummary}
          </summary>
          <div className="mt-2 space-y-2 leading-relaxed">
            <p>{copy.detailsUpdatesP1}</p>
            <p>{copy.detailsUpdatesP2}</p>
            <p>{copy.detailsUpdatesP3}</p>
          </div>
        </details>
      </Card>
    </div>
  );
}
