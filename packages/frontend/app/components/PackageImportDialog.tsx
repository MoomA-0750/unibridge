"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  fetchJobState,
  fetchPackageContents,
  importDownload,
  submitPackageImportJob,
  type PackageContents,
  type PackageContentsItem,
  type PackageSelection,
} from "@/lib/api";
import { awaitJobDone } from "@/lib/jobs";
import { notifyAssetsChanged } from "@/lib/assets-changed";
import { toast } from "@/lib/toast";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import { FileIcon } from "./FileIcon";
import { Icon } from "./Icon";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// .unitypackage（zip なら中の .unitypackage すべて）を取り込む画面。Unity の「Import Unity Package」と同じく、
// 先に中身を木で見せて取り込むものを選ばせ（既定は全部、まだ無いものに NEW）、
// 取り込み中は包みごとの進み具合（順番待ち・取り込み中の経過時間・Unity の最後のログ）を出す
// ---------------------------------------------------------------------------

type Node = {
  name: string;
  path: string;
  item: PackageContentsItem | null;
  children: Node[];
};

/** パスから木を組む（フォルダの項目が包みに無くても、途中のフォルダは作る） */
function buildTree(items: PackageContentsItem[]): Node[] {
  const root: Node = { name: "", path: "", item: null, children: [] };
  const index = new Map<string, Node>([["", root]]);
  const ensure = (p: string): Node => {
    const hit = index.get(p);
    if (hit) return hit;
    const parentPath = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
    const node: Node = { name: p.slice(p.lastIndexOf("/") + 1), path: p, item: null, children: [] };
    ensure(parentPath).children.push(node);
    index.set(p, node);
    return node;
  };
  for (const it of items) ensure(it.path).item = it;
  const sort = (n: Node) => {
    n.children.sort((a, b) => {
      const af = a.children.length > 0 || !!a.item?.folder;
      const bf = b.children.length > 0 || !!b.item?.folder;
      return af === bf ? a.name.localeCompare(b.name) : af ? -1 : 1;
    });
    n.children.forEach(sort);
  };
  sort(root);
  // 1つしか子の無いフォルダ（Assets だけ、など）はそのまま出す（Unity と同じ）
  return root.children;
}

function guidsUnder(n: Node): string[] {
  const out: string[] = [];
  const walk = (x: Node) => {
    if (x.item) out.push(x.item.guid);
    x.children.forEach(walk);
  };
  walk(n);
  return out;
}

function formatBytes(n: number | null): string {
  if (n === null) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

type JobView = {
  id: string;
  name: string;
  state: "waiting" | "active" | "completed" | "failed";
  since?: number;
  /** Unity が取り込みを始めた件数（始める前は null。ログの「Importing N items」から読む） */
  importing?: number | null;
  /** 読んだログの行数（次はここから後だけ取る） */
  logsRead?: number;
};

export function PackageImportDialog({
  source,
  path,
  name,
  beforeImport,
  onClose,
  onImported,
}: {
  source: "download" | "project";
  path: string;
  name: string;
  /** 取り込む直前にすること（管理画面で、取り込む先のプロジェクトを選択中にする） */
  beforeImport?: () => Promise<void>;
  onClose: () => void;
  onImported?: () => void;
}) {
  const t = useT();
  const [contents, setContents] = useState<PackageContents | null>(null);
  const [error, setError] = useState<unknown>(null);
  /** 選んでいるもの。`包みの番号:GUID` */
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [phase, setPhase] = useState<"choose" | "running" | "done">("choose");
  const [jobs, setJobs] = useState<JobView[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const running = phase === "running";

  useEffect(() => {
    let alive = true;
    fetchPackageContents(source, path)
      .then((c) => {
        if (!alive) return;
        setContents(c);
        // 既定は、まだ無いものと中身が変わったもの（Unity と同じく、同じものは外しておく）
        setPicked(
          new Set(c.packages.flatMap((p, i) => p.items.filter((it) => it.status !== "same").map((it) => `${i}:${it.guid}`))),
        );
      })
      .catch((e) => alive && setError(e));
    return () => {
      alive = false;
    };
  }, [source, path]);

  const trees = useMemo(() => contents?.packages.map((p) => buildTree(p.items)) ?? [], [contents]);
  const total = contents?.packages.reduce((n, p) => n + p.items.length, 0) ?? 0;
  const count = (st: PackageContentsItem["status"]) =>
    contents?.packages.reduce((n, p) => n + p.items.filter((i) => i.status === st).length, 0) ?? 0;
  const newCount = count("new");
  const changedCount = count("changed");
  const sameCount = count("same");

  // 取り込み中: ジョブの様子を見に行く（終わりの判定は awaitJobDone に任せる）
  const jobsRef = useRef<JobView[]>([]);
  useEffect(() => {
    jobsRef.current = jobs;
  }, [jobs]);
  useEffect(() => {
    if (!running) return;
    // ★1秒おきの setInterval(async) だと、応えが遅いときに問い合わせが重なり、古い返事が後から
    //   届いていた。前の回が終わってから次を待つ。閉じた後は書き込まない（2026-11-15）
    let alive = true;
    let timer: number | undefined;
    const tick = async () => {
      setNow(Date.now());
      const polled = await Promise.all(
        jobsRef.current.map(async (j) => {
          if (j.state === "completed" || j.state === "failed") return j;
          try {
            // ★件数が分かったらログは要らない。それまでも、前に読んだ行より後だけを取る
            //   （1秒おきにログ全文を取っていた）
            const known = j.importing != null;
            const s = await fetchJobState(j.id, known ? { logs: false } : { logsSince: j.logsRead ?? 0 });
            const m = (s.logs ?? []).map((l) => /Importing (\d+) items/.exec(l)).find(Boolean);
            return {
              ...j,
              state: s.state === "active" ? ("active" as const) : j.state,
              since: s.processedOn ?? j.since,
              importing: m ? Number(m[1]) : j.importing,
              logsRead: s.logCount ?? j.logsRead,
            };
          } catch {
            return j;
          }
        }),
      );
      if (!alive) return;
      // ★待っている間に終わった（awaitJobDone が completed にした）ものを、古い様子で上書きしない
      setJobs((prev) =>
        prev.map((j) => {
          if (j.state === "completed" || j.state === "failed") return j;
          return polled.find((x) => x.id === j.id) ?? j;
        }),
      );
      timer = window.setTimeout(() => void tick(), 1000);
    };
    timer = window.setTimeout(() => void tick(), 1000);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [running]);

  const toggle = (pkg: number, guids: string[], on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      for (const g of guids) {
        const k = `${pkg}:${g}`;
        if (on) next.add(k);
        else next.delete(k);
      }
      return next;
    });

  const setAll = (on: boolean) =>
    setPicked(on ? new Set(contents?.packages.flatMap((p, i) => p.items.map((it) => `${i}:${it.guid}`))) : new Set());

  const start = async () => {
    if (!contents) return;
    const select: PackageSelection = {};
    contents.packages.forEach((p, i) => {
      select[String(i)] = p.items.filter((it) => picked.has(`${i}:${it.guid}`)).map((it) => it.guid);
    });
    const everything = picked.size === total;
    setError(null);
    setPhase("running");
    try {
      await beforeImport?.();
      const res =
        source === "download"
          ? await importDownload(path, everything ? undefined : select)
          : await submitPackageImportJob(path, everything ? undefined : select);
      const list = res.jobs ?? [{ id: String(res.id), name }];
      setJobs(list.map((j) => ({ id: j.id, name: j.name, state: "waiting" })));
      for (const j of list) {
        try {
          await awaitJobDone(j.id, "files.import_failed");
          setJobs((prev) => prev.map((x) => (x.id === j.id ? { ...x, state: "completed" } : x)));
        } catch (e) {
          setJobs((prev) => prev.map((x) => (x.id === j.id ? { ...x, state: "failed" } : x)));
          throw e;
        }
      }
      notifyAssetsChanged();
      onImported?.();
      // 終わったら閉じて、画面の下で知らせる（開いたままだと終わったのか分かりにくかった）
      toast(t("import.done", { name }));
      onClose();
    } catch (e) {
      setError(e);
      notifyAssetsChanged();
      setPhase("done");
    }
  };

  const renderNode = (pkg: number, n: Node, depth: number): React.ReactNode => {
    const guids = guidsUnder(n);
    const on = guids.filter((g) => picked.has(`${pkg}:${g}`)).length;
    const isFolder = n.children.length > 0 || !!n.item?.folder;
    const key = `${pkg}:${n.path}`;
    const open = !closed.has(key);
    const status = n.item?.status ?? null;
    return (
      <li key={key}>
        <div className={styles.importRow} style={{ paddingLeft: depth * 16 }}>
          {isFolder ? (
            <button
              type="button"
              className={styles.importFold}
              aria-label={n.name}
              aria-expanded={open}
              onClick={() =>
                setClosed((prev) => {
                  const next = new Set(prev);
                  if (open) next.add(key);
                  else next.delete(key);
                  return next;
                })
              }
            >
              <Icon name={open ? "chevronDown" : "chevronRight"} size={12} />
            </button>
          ) : (
            <span className={styles.importFold} />
          )}
          <label className={styles.importLabel}>
            <input
              type="checkbox"
              checked={guids.length > 0 && on === guids.length}
              ref={(el) => {
                if (el) el.indeterminate = on > 0 && on < guids.length;
              }}
              disabled={guids.length === 0}
              onChange={(e) => toggle(pkg, guids, e.target.checked)}
            />
            <FileIcon entry={{ name: n.name, type: isFolder ? "directory" : "file", ext: null, path: n.path, size: null, lastModified: "" }} />
            <span className={status === "same" ? styles.importNameSame : styles.importName}>{n.name}</span>
            {status === "new" && <span className={styles.importNew}>NEW</span>}
            {status === "changed" && (
              <span className={styles.importChanged} title={t("import.changed_title")}>
                {t("import.changed")}
              </span>
            )}
            {n.item?.existingPath && n.item.existingPath !== n.item.path && (
              <span className={styles.importMoved} title={n.item.existingPath}>
                {t("import.moved")}
              </span>
            )}
          </label>
          {!isFolder && <span className={styles.importSize}>{formatBytes(n.item?.size ?? null)}</span>}
        </div>
        {isFolder && open && n.children.length > 0 && (
          <ul className={styles.importTree}>{n.children.map((c) => renderNode(pkg, c, depth + 1))}</ul>
        )}
      </li>
    );
  };

  const elapsed = (since?: number) => (since ? Math.max(0, Math.round((now - since) / 1000)) : 0);

  return createPortal(
    <div className={styles.modalOverlay} onClick={running ? undefined : onClose}>
      <div className={`${styles.modal} ${styles.importDialog}`} role="dialog" aria-modal="true" aria-labelledby="import-title" onClick={(e) => e.stopPropagation()}>
        <h2 className={styles.modalTitle} id="import-title">
          {t("import.title", { name })}
        </h2>

        {phase === "choose" && (
          <>
            {!contents && !error && <p className={styles.muted}>{t("import.reading")}</p>}
            {contents && (
              <>
                <p className={styles.muted}>
                  {t("import.summary", { total, picked: picked.size, fresh: newCount, changed: changedCount, same: sameCount })}
                  {contents.project ? ` ${t("import.into", { project: contents.project })}` : ""}
                </p>
                {newCount + changedCount === 0 && <p>{t("import.nothing_new")}</p>}
                <div className={styles.importTreeBox}>
                  {contents.packages.map((p, i) => (
                    <div key={i}>
                      {contents.packages.length > 1 && <div className={styles.importPackageName}>{p.name}</div>}
                      <ul className={styles.importTree}>{trees[i].map((n) => renderNode(i, n, 0))}</ul>
                    </div>
                  ))}
                </div>
              </>
            )}
          </>
        )}

        {phase !== "choose" && (
          <ul className={styles.importJobs}>
            {jobs.length === 0 && running && <li className={styles.muted}>{t("import.preparing")}</li>}
            {jobs.map((j) => (
              <li key={j.id} className={styles.importJob}>
                <div className={styles.importJobHead}>
                  <span className={styles.importName}>{j.name}</span>
                  <span className={styles.muted}>
                    {j.state === "waiting"
                      ? t("import.waiting")
                      : j.state === "active"
                        ? j.importing
                          ? t("import.active", { count: j.importing, seconds: elapsed(j.since) })
                          : t("import.starting", { seconds: elapsed(j.since) })
                        : j.state === "completed"
                          ? t("import.completed")
                          : t("import.failed")}
                  </span>
                </div>
                {(j.state === "waiting" || j.state === "active") && (
                  <span className={styles.browserDownloadProgress}>
                    <span className={styles.browserDownloadProgressUnknown} />
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}

        {error !== null && <ErrorNotice error={error} />}
        {phase === "done" && !error && <p>{t("import.done", { name })}</p>}

        <div className={styles.modalActions}>
          {phase === "choose" && (
            <>
              <button type="button" className={`${styles.button} ${styles.buttonSm}`} disabled={!contents} onClick={() => setAll(true)}>
                {t("import.all")}
              </button>
              <button type="button" className={`${styles.button} ${styles.buttonSm}`} disabled={!contents} onClick={() => setAll(false)}>
                {t("import.none")}
              </button>
              <span className={styles.importSpacer} />
              <button type="button" className={styles.button} onClick={onClose}>
                {t("downloads.cancel")}
              </button>
              <button type="button" className={styles.modalPrimary} disabled={!contents || picked.size === 0} onClick={() => void start()}>
                {t("import.start")}
              </button>
            </>
          )}
          {running && (
            <button type="button" className={styles.button} onClick={onClose}>
              {t("import.background")}
            </button>
          )}
          {phase === "done" && (
            <button type="button" className={styles.modalPrimary} onClick={onClose}>
              {t("common.close")}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
