"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  SCAN_OTHER_KEY,
  boothImageUrl,
  fetchLibraryScan,
  fetchLibraryScanGroup,
  fetchLibraryState,
  startLibraryScan,
  type LibraryItemState,
  type LibraryScanAsset,
  type LibraryScanGroup,
  type LibraryScanGroupDetail,
  type LibraryScanSummary,
} from "@/lib/api";
import { toast } from "@/lib/toast";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import ui from "../ui.module.css";
import styles from "./ProjectByItemView.module.css";

// ---------------------------------------------------------------------------
// Project パネルの「品ごと」の見え方。ライブラリ（BOOTH の買った物）の品ごとに、プロジェクトの
// 中のアセットを今のパスでまとめる。ファイルは動かさない（unitypackage で更新するとき困らないように）。
// 突き合わせは backend（booth/library-scan.ts）が包みの GUID とプロジェクトの .meta の GUID で行い、
// ここは前回の結果を出して「調べ直す」で裏の仕事を起こす。押した物は onReveal で本物の場所へ飛ぶ
// ---------------------------------------------------------------------------

const SHOW_MAX = 500;

export function ProjectByItemView({
  projectId,
  onReveal,
  locationPicker,
}: {
  projectId: string;
  /** アセットを押した。フォルダの見え方に切り替えてその物を光らせる */
  onReveal: (path: string) => void;
  locationPicker?: React.ReactNode;
}) {
  const t = useT();
  const [summary, setSummary] = useState<LibraryScanSummary | null>(null);
  const [items, setItems] = useState<Map<string, LibraryItemState>>(new Map());
  const [error, setError] = useState<unknown>(null);
  const [scanning, setScanning] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // （プロジェクトが変われば、呼ぶ側の key で作り直される）
  useEffect(() => {
    fetchLibraryScan(projectId).then(
      (s) => alive.current && setSummary(s),
      (e) => alive.current && setError(e),
    );
  }, [projectId]);

  useEffect(() => {
    fetchLibraryState().then(
      (s) => alive.current && setItems(new Map(s.items.map((i) => [i.key, i]))),
      () => undefined,
    );
  }, []);

  const rescan = useCallback(async () => {
    setScanning(true);
    setError(null);
    const before = summary?.at ?? null;
    try {
      await startLibraryScan(projectId);
      // 終わりは結果の時刻が変わったことで分かる（進み具合は「裏の仕事」に出る）
      for (let i = 0; i < 600 && alive.current; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        const s = await fetchLibraryScan(projectId);
        if (s.at !== before) {
          if (alive.current) setSummary(s);
          break;
        }
      }
    } catch (e) {
      if (alive.current) {
        setError(e);
        toast(String(e instanceof Error ? e.message : e));
      }
    } finally {
      if (alive.current) setScanning(false);
    }
  }, [projectId, summary?.at]);

  const groups = summary?.groups ?? [];
  const at = summary?.at ? new Date(summary.at).toLocaleString() : null;

  return (
    <div className={styles.root}>
      <div className={styles.bar}>
        {locationPicker}
        <button type="button" className={ui.button} disabled={scanning} onClick={() => void rescan()}>
          {scanning ? t("library.scan.scanning") : t("library.scan.rescan")}
        </button>
      </div>
      <div className={styles.status}>
        {at ? t("library.scan.at", { at, packages: summary?.packageCount ?? 0 }) : summary ? t("library.scan.never") : t("library.loading")}
      </div>
      {error != null && <ErrorNotice error={error} />}
      {summary?.at != null && groups.length === 0 && (summary.otherCount ?? 0) === 0 && <div className={styles.status}>{t("library.scan.none")}</div>}
      <ul className={styles.list}>
        {groups.map((g) => (
          <GroupRow
            key={`${g.key}:${summary?.at}`}
            projectId={projectId}
            group={g}
            item={g.kind === "item" ? items.get(g.key) : undefined}
            open={open === g.key}
            onToggle={() => setOpen(open === g.key ? null : g.key)}
            onReveal={onReveal}
          />
        ))}
        {(summary?.otherCount ?? 0) > 0 && (
          <OtherRow key={`other:${summary?.at}`} projectId={projectId} count={summary?.otherCount ?? 0} open={open === SCAN_OTHER_KEY} onToggle={() => setOpen(open === SCAN_OTHER_KEY ? null : SCAN_OTHER_KEY)} onReveal={onReveal} />
        )}
      </ul>
    </div>
  );
}

function GroupRow({
  projectId,
  group: g,
  item,
  open,
  onToggle,
  onReveal,
}: {
  projectId: string;
  group: LibraryScanGroup;
  item: LibraryItemState | undefined;
  open: boolean;
  onToggle: () => void;
  onReveal: (path: string) => void;
}) {
  const t = useT();
  const [detail, setDetail] = useState<LibraryScanGroupDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (!open || detail) return;
    fetchLibraryScanGroup(projectId, g.key).then(
      (d) => setDetail(d as LibraryScanGroupDetail),
      (e) => setError(e),
    );
  }, [open, detail, projectId, g.key]);

  const name = g.kind === "item" ? item?.name || g.key : g.key;
  return (
    <li className={`${styles.row} ${g.status === "partial" ? styles.partial : ""}`}>
      <button type="button" className={styles.head} aria-expanded={open} onClick={onToggle}>
        {item?.thumbnail ? <img className={styles.thumb} src={boothImageUrl(item.thumbnail)} alt="" loading="lazy" decoding="async" /> : <span className={styles.thumb} />}
        <span className={styles.main}>
          <span className={styles.name} title={name}>{name}</span>
          <span className={styles.sub}>
            {g.kind === "file" && <span>{t("library.scan.loose")}</span>}
            {g.status === "partial" && <span className={styles.badge}>{t("library.scan.partial")}</span>}
            {g.shared > 0 && <span className={styles.badge}>{t("library.scan.shared", { n: g.shared })}</span>}
            {g.moved > 0 && <span className={styles.badge}>{t("library.scan.moved", { n: g.moved })}</span>}
            {g.missing > 0 && <span className={styles.badge}>{t("library.scan.missing", { n: g.missing })}</span>}
            <span className={styles.badge}>{t("library.scan.guess")}</span>
          </span>
        </span>
        <span className={styles.count}>{t("library.scan.count", { present: g.present, total: g.total })}</span>
      </button>
      {open && (
        <div className={styles.detail}>
          <div className={styles.missing}>{t("library.scan.package", { name: g.bestPackage })}</div>
          {error != null && <ErrorNotice error={error} />}
          {detail && <AssetList paths={detail.assets} onReveal={onReveal} />}
          {detail && detail.missing.length > 0 && (
            <>
              <div className={styles.folder}>{t("library.scan.missing_title")}</div>
              {detail.missing.slice(0, SHOW_MAX).map((m) => (
                <div key={m.guid} className={`${styles.missing} ${styles.assetName}`} title={m.packagePath}>
                  {m.packagePath}
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </li>
  );
}

function OtherRow({ projectId, count, open, onToggle, onReveal }: { projectId: string; count: number; open: boolean; onToggle: () => void; onReveal: (path: string) => void }) {
  const t = useT();
  const [paths, setPaths] = useState<string[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (!open || paths) return;
    fetchLibraryScanGroup(projectId, SCAN_OTHER_KEY).then(
      (d) => setPaths((d as { other: string[] }).other),
      (e) => setError(e),
    );
  }, [open, paths, projectId]);
  const assets = useMemo<LibraryScanAsset[]>(() => (paths ?? []).slice(0, SHOW_MAX).map((p) => ({ guid: p, path: p, packagePath: p, moved: false, shared: false })), [paths]);
  return (
    <li className={styles.row}>
      <button type="button" className={styles.head} aria-expanded={open} onClick={onToggle}>
        <span className={styles.thumb} />
        <span className={styles.main}>
          <span className={styles.name}>{t("library.scan.other")}</span>
        </span>
        <span className={styles.count}>{count}</span>
      </button>
      {open && (
        <div className={styles.detail}>
          {error != null && <ErrorNotice error={error} />}
          <AssetList paths={assets} onReveal={onReveal} />
          {paths && paths.length > SHOW_MAX && <div className={styles.missing}>{t("library.scan.more", { n: paths.length - SHOW_MAX })}</div>}
        </div>
      )}
    </li>
  );
}

/** 今のパスを、フォルダごとの見出しの下に並べる。押すと本物の場所へ飛ぶ */
function AssetList({ paths, onReveal }: { paths: LibraryScanAsset[]; onReveal: (path: string) => void }) {
  const t = useT();
  const shown = paths.slice(0, SHOW_MAX);
  const rows: React.ReactNode[] = [];
  let lastDir: string | null = null;
  for (const a of shown) {
    const i = a.path.lastIndexOf("/");
    const dir = i < 0 ? "" : a.path.slice(0, i);
    if (dir !== lastDir) {
      rows.push(<div key={`d:${dir}:${a.guid}`} className={styles.folder} title={dir}>{dir || "/"}</div>);
      lastDir = dir;
    }
    rows.push(
      <button key={a.guid} type="button" className={styles.asset} title={t("library.scan.reveal")} onClick={() => onReveal(a.path)}>
        <span className={styles.assetName}>{a.path.slice(i + 1)}</span>
        {a.shared && <span className={styles.badge}>{t("library.scan.shared_one")}</span>}
        {a.moved && <span className={styles.badge}>{t("library.scan.moved_one")}</span>}
      </button>,
    );
  }
  if (paths.length > SHOW_MAX) rows.push(<div key="more" className={styles.missing}>{t("library.scan.more", { n: paths.length - SHOW_MAX })}</div>);
  return <>{rows}</>;
}
