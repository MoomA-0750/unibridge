"use client";

import { useCallback, useEffect, useState } from "react";
import { fetchProjectActivity, type ProjectActivity, type ProjectActivityJob, type ProjectActivityResponse } from "@/lib/api";
import { hasKey, type MessageKey } from "@/lib/i18n";
import { useT } from "../context/LocaleContext";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// 一覧の画面で、プロジェクトごとの今の様子（Unity・開いている画面・仕事）を出す。
// ★一覧からは、どのプロジェクトがもう開いていて何をしているかが見えなかった（2026-11-18、本人の要望）
// ---------------------------------------------------------------------------

const POLL_MS = 3000;

function elapsed(from: number, now: number): string {
  const s = Math.max(0, Math.round((now - from) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
}

/** 一覧の全部のプロジェクトの様子を、見えている間だけ 3 秒おきに取る */
export function useProjectActivity(ids: string[]): ProjectActivityResponse | null {
  const [data, setData] = useState<ProjectActivityResponse | null>(null);
  const key = ids.join(",");
  const load = useCallback(async () => {
    try {
      const next = await fetchProjectActivity(key ? key.split(",") : []);
      setData((prev) => (prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    } catch {
      // 繋がらないときは前の様子のまま（一覧そのものの失敗は一覧が出す）
    }
  }, [key]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let alive = true;
    const tick = async () => {
      if (!alive) return;
      if (document.visibilityState === "visible") await load();
      if (alive) timer = setTimeout(() => void tick(), POLL_MS);
    };
    void tick();
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);
  return data;
}

/** 1つのプロジェクトの様子の印。何も動いていなければ何も出さない */
export function ProjectActivityLine({ activity }: { activity: ProjectActivity | undefined }) {
  const t = useT();
  const [now, setNow] = useState(() => Date.now());
  const ticking = !!activity && (activity.limit?.state === "closing" || hasRunning(activity));
  useEffect(() => {
    if (!ticking) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [ticking]);
  if (!activity) return null;

  const jobLabel = (j: ProjectActivityJob) => {
    const k = `tasks.job.${j.name}`;
    return hasKey(k) ? t(k as MessageKey) : j.name;
  };
  const describe = (jobs: ProjectActivityJob[]) => {
    const loud = jobs.filter((j) => !j.quiet);
    const active = loud.find((j) => j.state === "active");
    const waiting = loud.filter((j) => j.state === "waiting").length;
    const parts: string[] = [];
    if (active) parts.push([jobLabel(active), active.detail, active.startedAt ? elapsed(active.startedAt, now) : null].filter(Boolean).join(" · "));
    if (waiting > 0) parts.push(t("project.activity.waiting", { count: waiting }));
    return parts.join(" · ");
  };

  const u = activity.unity;
  const items: { key: string; text: string; tone?: "accent" | "warn" }[] = [];
  if (activity.viewers > 0) items.push({ key: "viewers", text: t("project.activity.viewers", { count: activity.viewers }), tone: "accent" });
  if (u && u.state !== "stopped") {
    const stateText = t(`project.activity.unity_${u.state}` as MessageKey);
    items.push({ key: "unity", text: u.mode === "gui" ? `${stateText}（GUI）` : stateText, tone: "accent" });
  }
  if (u) {
    const jobs = describe(u.jobs);
    if (jobs) items.push({ key: "jobs", text: jobs });
  }
  for (const [i, m] of activity.mirrors.entries()) {
    const jobs = describe(m.jobs);
    items.push({ key: `mirror-${i}`, text: t(m.target ? "project.activity.mirror_target" : "project.activity.mirror", { target: m.target ?? "", what: jobs || t(`project.activity.unity_${m.state}` as MessageKey) }) });
  }
  for (const [i, o] of activity.operations.entries()) {
    const k = `tasks.op.${o.kind}`;
    items.push({ key: `op-${i}`, text: `${hasKey(k) ? t(k as MessageKey) : o.kind} · ${o.label} · ${elapsed(o.startedAt, now)}` });
  }
  if (activity.assistant) items.push({ key: "assistant", text: t("project.activity.assistant") });
  if (activity.limit?.state === "closing") {
    items.push({ key: "limit", text: t("project.activity.closing", { sec: Math.max(0, Math.ceil((activity.limit.at - now) / 1000)) }), tone: "warn" });
  } else if (activity.limit?.state === "closed") {
    items.push({ key: "limit", text: t("project.activity.closed"), tone: "warn" });
  }
  if (items.length === 0) return null;

  return (
    <span className={styles.projectActivity}>
      {items.map((it) => (
        <span
          key={it.key}
          className={it.tone === "accent" ? styles.badgeCurrent : it.tone === "warn" ? styles.badgeWarn : styles.badge}
        >
          {it.text}
        </span>
      ))}
    </span>
  );
}

function hasRunning(a: ProjectActivity): boolean {
  return (
    (a.unity?.jobs.some((j) => j.state === "active") ?? false) ||
    a.mirrors.some((m) => m.jobs.some((j) => j.state === "active")) ||
    a.operations.length > 0
  );
}
