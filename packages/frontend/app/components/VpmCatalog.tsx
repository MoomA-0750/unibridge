"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchVpmCatalog } from "@/lib/api";
import { applyRangeSelection } from "@/lib/rangeSelect";
import { streamSSE } from "@/lib/sse";
import { fetchOperations, operationStreamPath } from "@/lib/operations";
import { notifyPackagesChanged, onPackagesChanged } from "@/lib/events";
import type { VpmCatalogPackage, VpmCatalogResponse } from "@/lib/types";
import { ErrorNotice } from "./ErrorNotice";
import { useLocale, useT } from "../context/LocaleContext";
import { PanelActivity } from "./PanelActivity";
import { useSearchShortcut } from "./useSearchShortcut";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// 「追加」ビュー = 登録済みリポジトリの中にある、入れられるもの。
//
// **ここでは更新可否を言わない。** 版を比べているのは vrc-get（「インストール済み」
// 側の数字）だけで、こちらはリポジトリJSONを読んでいるだけ。同じ画面に
// 別の仕組みで作った「更新可能」を並べると、どちらが本当か分からなくなる。
// ---------------------------------------------------------------------------

const ALL_REGISTRIES = "";

/** 入れられない理由（印があれば訳す） */
function pkgReason(pkg: { reason?: string; reasonCode?: "prerelease_only" }, t: ReturnType<typeof useT>): string | undefined {
  return pkg.reasonCode === "prerelease_only" ? t("vpm.catalog.prerelease_only") : pkg.reason;
}

export function VpmCatalog({
  disabled,
}: {
  /** 「インストール済み」側が操作中。同時にvrc-getを走らせない */
  disabled: boolean;
}) {
  const { t, tReason } = useLocale();
  const [catalog, setCatalog] = useState<VpmCatalogResponse | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [query, setQuery] = useState("");
  const [registryUrl, setRegistryUrl] = useState(ALL_REGISTRIES);
  const [showInstalled, setShowInstalled] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  /** Shift+クリックの起点（最後に押した行） */
  const anchor = useRef<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  useSearchShortcut(rootRef);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetchVpmCatalog();
      setCatalog(res);
      // 入ったものは選択から外す（選んだままだと次に押した時に入れ直そうとする）
      if (!res.vrcgetMissing) {
        const selectable = new Set(
          res.packages.filter((p) => !p.installed).map((p) => p.id)
        );
        setSelected((prev) => new Set([...prev].filter((id) => selectable.has(id))));
      }
    } catch (e) {
      setError(e);
    }
  }, []);

  useEffect(() => {
    // マウント時のデータ取得。eslint-config-nextの`set-state-in-effect`は
    // 標準的なfetch-on-mountパターンも一律で検知するため無効化する
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  // 「インストール済み」側で入れたり消したりすると、こちらの印はその場で嘘になる。
  // パネルを2枚開いている時も同じ（自分が出した知らせでも読み直して構わない）。
  //
  // **直前の結果もここで消す。** 「1件を追加しました」は、その後に別の画面で
  // 消されたら残しておく意味が無い（実測: 2枚目のパネルで削除したあとも
  // 1枚目に出たままだった）。自分の操作の結果は notify の**後**に書くので消えない
  useEffect(
    () =>
      onPackagesChanged(() => {
        setResult(null);
        setFailure(null);
        void load();
      }),
    [load]
  );

  const packages = useMemo(
    () => (catalog && !catalog.vrcgetMissing ? catalog.packages : []),
    [catalog]
  );
  const registries = catalog && !catalog.vrcgetMissing ? catalog.registries : [];
  // **読めなかったリポジトリは0件ではない。** 黙って除くと、探しているものが
  // 見つからない理由が画面から消える
  const unreadable = registries.filter((r) => r.packageCount === null);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return packages.filter((p) => {
      if (!showInstalled && p.installed) return false;
      if (registryUrl !== ALL_REGISTRIES && p.registryUrl !== registryUrl) return false;
      if (!q) return true;
      return (
        p.displayName.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        (p.description?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [packages, query, registryUrl, showInstalled]);

  // 範囲に入れるのは**今表示されていて、かつ選べる行**だけ（Q24）。
  // 入っているもの・プレリリースしか無いものは飛び越える
  const selectableKeys = useMemo(
    () => visible.filter((p) => !p.installed && p.installable).map((p) => p.id),
    [visible],
  );

  const toggle = (id: string, checked: boolean, withShift: boolean) => {
    // 起点は setSelected を呼ぶ前に読む（理由は `GitPanel.tsx` の同じ場所）
    const from = withShift ? anchor.current : null;
    setSelected((prev) => applyRangeSelection(prev, selectableKeys, from, id, checked));
    anchor.current = id;
  };

  type InstallManyDone = {
    success: boolean;
    error?: string;
    installed?: string[];
    failed?: { id: string; error: string }[];
    skipped?: { id: string; by: string }[];
  };
  /** まとめてインストールの結果の文面（押した画面と、更新後に記録から出し直すときで同じ） */
  const describeDone = (done: InstallManyDone): { message: string | null; failure: string | null } => {
    let message: string | null = null;
    let failure: string | null = null;
    const installedCount = done.installed?.length ?? 0;
    const skipped = done.skipped ?? [];
    if (done.success) {
      message =
        t("vpm.catalog.installed_n", { count: installedCount }) +
        // **依存として一緒に入った分は、自分では入れていない。**
        // 数が合わないまま黙ると「押したのに入っていない」に見える
        (skipped.length > 0 ? t("vpm.catalog.installed_deps", { ids: skipped.map((x) => x.id).join(", ") }) : "");
    } else {
      failure = done.error ? tReason(done.error) : t("vpm.catalog.install_failed");
      // 全部失敗とは限らない。入った分は入ったと言う
      if (installedCount > 0) message = t("vpm.catalog.partial", { count: installedCount });
    }
    return { message, failure };
  };

  // ★ページを更新したあと、まとめてインストールの続き・終わって間もない結果を出す
  //   （入れている最中に更新すると、終わっても結果の文が出なかった）
  const describeRef = useRef(describeDone);
  useEffect(() => {
    describeRef.current = describeDone;
  });
  useEffect(() => {
    let alive = true;
    const show = (done: InstallManyDone) => {
      const r = describeRef.current(done);
      setResult(r.message);
      setFailure(r.failure);
    };
    void (async () => {
      const ops = await fetchOperations("vpm").catch(() => []);
      const op = ops.find((o) => o.label.startsWith("install ") && (o.finishedAt === null || (o.done as InstallManyDone | null)?.installed));
      if (!alive || !op) return;
      if (op.finishedAt === null) {
        setBusy(true);
        let last: InstallManyDone | null = null;
        try {
          for await (const evt of streamSSE(operationStreamPath(op.id), { method: "GET" })) {
            if (evt.event === "done" && alive) {
              const d = JSON.parse(evt.data) as InstallManyDone;
              if (d.installed) last = d;
            }
          }
          // 結果の文面は知らせを流したあとに書く（購読側で消しているため）
          if (alive) notifyPackagesChanged();
          if (alive && last) show(last);
        } catch {
          // 続きが読めなくても、操作そのものは backend で進んでいる
        } finally {
          if (alive) setBusy(false);
        }
      } else if (Date.now() - op.finishedAt < 10 * 60_000 && op.done) {
        show(op.done as InstallManyDone);
      }
    })();
    return () => {
      alive = false;
    };
    // 開いたときに1回だけ
  }, []);

  const installSelected = async () => {
    if (selected.size === 0) return;
    setBusy(true);
    setFailure(null);
    setResult(null);
    setError(null);
    // 結果の文面は知らせを流したあとに書く（購読側で消しているため）
    let message: string | null = null;
    let failureMessage: string | null = null;

    try {
      for await (const evt of streamSSE("/api/vpm/install-many", {
        method: "POST",
        body: { packageIds: [...selected] },
      })) {
        // ログ行はbackendが集約バスへ流している。ここでは結果だけを見る
        if (evt.event !== "done") continue;
        const r = describeDone(JSON.parse(evt.data) as InstallManyDone);
        message = r.message;
        failureMessage = r.failure;
      }
      setSelected(new Set());
      // **読み直しは知らせに一本化する。** 自分もこれを購読しているので
      // ここで直接 load() も呼ぶと2回読むし、「インストール済み」側と
      // 他のVPMパネルにも同じ合図で届く
      notifyPackagesChanged();
      setResult(message);
      setFailure(failureMessage);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const locked = busy || disabled;

  return (
    <div className={styles.vpmCatalog} ref={rootRef}>
      <div className={styles.vpmCatalogToolbar}>
        <input
          type="search"
          data-search
          className={styles.logSearch}
          placeholder={t("vpm.catalog.search")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select className={styles.field} value={registryUrl} onChange={(e) => setRegistryUrl(e.target.value)}>
          <option value={ALL_REGISTRIES}>{t("vpm.catalog.all_registries")}</option>
          {registries.map((r) => (
            <option key={r.url} value={r.url}>
              {r.name}
              {r.packageCount === null
                ? t("vpm.catalog.count_unknown")
                : t("vpm.catalog.count", { count: r.packageCount })}
            </option>
          ))}
        </select>
        <label className={styles.settingsChoice}>
          <input
            type="checkbox"
            checked={showInstalled}
            onChange={(e) => setShowInstalled(e.target.checked)}
          />
          {t("vpm.catalog.show_installed")}
        </label>
      </div>

      {error ? <ErrorNotice error={error} onRetry={() => void load()} /> : null}

      {unreadable.length > 0 && (
        <p className={styles.settingsWarn}>
          {t("vpm.catalog.unreadable", {
            names: unreadable.map((r) => r.name).join(", "),
            detail:
              unreadable[0].errorCode === "fetch_failed"
                ? t("vpm.catalog.fetch_failed", { url: unreadable[0].url })
                : (unreadable[0].error ?? ""),
          })}
        </p>
      )}

      <PanelActivity
        running={busy}
        runningLabel={t("vpm.catalog.installing", { count: selected.size })}
        failure={failure}
      />
      {result && <p className={styles.muted}>{result}</p>}

      {!catalog && !error && <p className={styles.muted}>{t("common.loading")}</p>}

      {catalog && !catalog.vrcgetMissing && visible.length === 0 && (
        <p className={styles.muted}>
          {packages.length === 0
            ? t("vpm.catalog.empty")
            : showInstalled
              ? t("vpm.catalog.no_match")
              : t("vpm.catalog.no_match_uninstalled")}
        </p>
      )}

      {visible.length > 0 && (
        <ul className={styles.fileList}>
          {visible.map((pkg) => (
            <CatalogRow
              key={pkg.id}
              pkg={pkg}
              checked={selected.has(pkg.id)}
              disabled={locked}
              onToggle={(checked, withShift) => toggle(pkg.id, checked, withShift)}
            />
          ))}
        </ul>
      )}

      {/*
        選べる行が1つも無い時にボタンだけ残すと、押せないボタンを見せるだけになる。
        Gitパネルと同じく、選んだ数をボタンに出す
      */}
      {selected.size > 0 && (
        <div className={styles.vpmCatalogActions}>
          {/* ★選んだものを名前で出す。検索を変えると一覧から消えて、何を選んだか見えなかった */}
          <span className={styles.muted}>
            {t("vpm.catalog.selected_names", {
              names: packages
                .filter((p) => selected.has(p.id))
                .map((p) => p.displayName || p.id)
                .join(", "),
            })}
          </span>
          <button
            type="button"
            className={styles.uploadButton}
            onClick={() => void installSelected()}
            disabled={locked}
          >
            {t("vpm.catalog.install_selected", { count: selected.size })}
          </button>
          <button
            type="button"
            className={styles.fileDownloadLink}
            onClick={() => setSelected(new Set())}
            disabled={locked}
          >
            {t("vpm.catalog.clear_selection")}
          </button>
        </div>
      )}
    </div>
  );
}

function CatalogRow({
  pkg,
  checked,
  disabled,
  onToggle,
}: {
  pkg: VpmCatalogPackage;
  checked: boolean;
  disabled: boolean;
  onToggle: (checked: boolean, withShift: boolean) => void;
}) {
  const t = useT();
  // 入っているもの・プレリリースしか無いものは選べない。
  // **行ごと消さずに理由を出す**（消すと「リポジトリに無い」のと区別が付かない）
  const selectable = !pkg.installed && pkg.installable;
  // Shiftが押されていたかはclickでしか読めない（`lib/rangeSelect.ts` の頭）
  const shiftHeld = useRef(false);

  return (
    <li className={styles.fileRow}>
      <label className={styles.gitFileLabel}>
        <input
          type="checkbox"
          checked={checked}
          // Shift+クリックで範囲選択（Q24）
          onClick={(e) => {
            shiftHeld.current = e.shiftKey;
          }}
          onChange={(e) => onToggle(e.target.checked, shiftHeld.current)}
          disabled={disabled || !selectable}
          title={
            selectable ? undefined : (pkgReason(pkg, t) ?? t("vpm.catalog.already_installed"))
          }
        />
        <span className={styles.vpmCatalogText}>
          <span className={styles.fileRowButton} title={pkg.id}>
            {pkg.displayName}
          </span>
          {pkg.description && (
            <span className={styles.vpmCatalogDescription}>{pkg.description}</span>
          )}
        </span>
      </label>
      <span className={styles.fileRowMeta}>
        <span className={styles.vpmCatalogRegistry}>{pkg.registryName}</span>
        <span>{pkg.installed ? pkg.installedVersion : pkg.version}</span>
        {pkg.installed && (
          <span className={`${styles.badge} ${styles.badgeCurrent}`}>
            {t("vpm.catalog.badge_installed")}
          </span>
        )}
        {!pkg.installable && !pkg.installed && (
          <span className={styles.badge} title={pkgReason(pkg, t)}>
            {t("vpm.catalog.badge_prerelease")}
          </span>
        )}
      </span>
    </li>
  );
}
