"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchVpmStatus } from "@/lib/api";
import { streamSSE } from "@/lib/sse";
import { notifyPackagesChanged, onPackagesChanged, onRegistriesChanged } from "@/lib/events";
import type { VpmPackage, VpmProblem, VpmStatusResponse } from "@/lib/types";
import { ErrorNotice } from "./ErrorNotice";
import { PanelActivity } from "./PanelActivity";
import { VpmCatalog } from "./VpmCatalog";
import { VrcgetRequired } from "./VrcgetRequired";
import { usePanelHost } from "../context/PanelHostContext";
import styles from "../ui.module.css";

type Busy = {
  kind: "install" | "remove" | "update-all" | "refresh";
  packageId?: string;
} | null;

/** 「インストール済み」＝いま入っているもの / 「追加」＝入れられるもの */
type View = "installed" | "catalog";

/**
 * 行に出す短いラベル。
 * **「入っている」としか読めない表示を避ける**のが目的なので、
 * 「壊れています」で済まさず、何が起きているかで書き分ける
 */
const HEALTH_LABEL: Record<VpmPackage["health"], string> = {
  ok: "",
  "folder-missing": "実体が無い",
  "folder-empty": "中身が空",
  "no-package-json": "認識されない",
  "version-mismatch": "バージョン食い違い",
  "no-registry": "更新を確認できない",
};

export function VpmPanel() {
  const [status, setStatus] = useState<VpmStatusResponse | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [newPackageId, setNewPackageId] = useState("");
  /**
   * 直前の操作が失敗した理由。
   * **ログ行はログパネルに寄せたが、失敗したという事実はここに残す。**
   * 押した画面に何も出ないと「押せていない」のか「失敗した」のか分からない
   */
  const [failure, setFailure] = useState<string | null>(null);
  const [view, setView] = useState<View>("installed");

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetchVpmStatus();
      setStatus(res);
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

  // 設定パネルでリポジトリが増減すると、「未照合◯件」はその場で嘘になる
  // （実機: 5つ登録して未照合が0になったのに、7件のままだった）
  useEffect(() => onRegistriesChanged(() => void load()), [load]);

  // 「追加」ビューや他のVPMパネルで入れたものは、こちらの数字にも効く
  useEffect(() => onPackagesChanged(() => void load()), [load]);

  const runOperation = async (
    kind: Exclude<NonNullable<Busy>["kind"], never>,
    packageId: string | undefined,
    path: string,
    init: { method: "POST" | "DELETE"; body?: unknown },
  ) => {
    setBusy({ kind, packageId });
    setFailure(null);
    setError(null);
    try {
      for await (const evt of streamSSE(path, init)) {
        // ログ行はbackendが集約バスへ流している。ここでは受け取るだけで表示しない
        if (evt.event === "done") {
          const result = JSON.parse(evt.data) as { success: boolean; error?: string };
          if (!result.success) {
            setFailure(result.error ?? "処理に失敗しました");
          }
        }
      }
      // **読み直しは知らせに一本化する。** 自分もこれを購読しているので、
      // ここで load() を直に呼ぶと2回読む。同じ合図で「追加」ビューと
      // 他のVPMパネルも直る（片方だけ直るのは何度も踏んでいる）
      notifyPackagesChanged();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  const updateCache = (auto = false) =>
    runOperation(auto ? "refresh" : "update-all", undefined, "/api/vpm/registries/update-cache", {
      method: "POST",
    });

  /**
   * パネルを開いた時に、リポジトリ情報を1回だけ自動更新する。
   *
   * 手動ボタンは残す（元メモ p.35）。実測で `vrc-get update` は約1秒
   * （変わっていないリポジトリはetagで取り直さない）なので、条件は付けていない。
   * 同時に2枚開いた時に `vrc-get update` が二重に走らないよう、
   * backend側で単発化してある。
   */
  const autoRefreshed = useRef(false);
  useEffect(() => {
    // vrc-getが無い時は走らせない（前提が無いだけなのに失敗の記録が残る）
    if (autoRefreshed.current || !status || status.vrcgetMissing) return;
    autoRefreshed.current = true;
    void updateCache(true);
    // updateCacheは毎レンダー作り直されるが、ここはrefで1回に絞っているので
    // 依存に入れない（入れると開くたびではなく描画のたびに走る）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  const updateAll = () =>
    runOperation("update-all", undefined, "/api/vpm/update-all", { method: "POST" });

  const updatePackage = (pkg: VpmPackage) =>
    runOperation("install", pkg.id, "/api/vpm/install", {
      method: "POST",
      body: { packageId: pkg.id, version: pkg.latestVersion },
    });

  const removePackage = (pkg: VpmPackage) =>
    runOperation("remove", pkg.id, `/api/vpm/packages/${encodeURIComponent(pkg.id)}`, {
      method: "DELETE",
    });

  const installNew = () => {
    const id = newPackageId.trim();
    if (!id) return;
    setNewPackageId("");
    void runOperation("install", id, "/api/vpm/install", {
      method: "POST",
      body: { packageId: id },
    });
  };

  const panelHost = usePanelHost();

  // vrc-getが無い時、backendは数字を返さない（「0件」と「分からない」は別物）。
  // ここで操作の並んだ画面を出すと、押せるのに何も起きないボタンが並ぶ。
  // **前提が揃っていないことと、その揃え方だけを出す**
  if (status?.vrcgetMissing) {
    return (
      <div className={styles.fileBrowser}>
        <VrcgetRequired onFound={() => void load()} />
      </div>
    );
  }

  const problems: VpmProblem[] = status?.problems ?? [];
  const unresolvedCount = status?.unresolved?.length ?? 0;

  return (
    <div className={styles.fileBrowser}>
      <div className={styles.fileBrowserToolbar}>
        <span className={styles.muted}>
          {status
            ? `インストール済み ${status.installed} / 更新可能 ${status.updatable}` +
              // 「更新可能◯件」はリポジトリで照合できたものの中での数。
              // 照合できなかった分を書かないと「残りは最新」という嘘になる
              (status.unresolved && status.unresolved.length > 0
                ? ` / 未照合 ${status.unresolved.length}`
                : "") +
              (problems.length > 0 ? ` / 問題 ${problems.length}` : "")
            : ""}
        </span>
        <div className={styles.vpmToolbarActions}>
          <button
            type="button"
            className={styles.uploadButton}
            onClick={() => void updateCache()}
            disabled={busy !== null}
          >
            レジストリ更新
          </button>
          <button
            type="button"
            className={styles.uploadButton}
            onClick={() => void updateAll()}
            disabled={busy !== null || !status?.updatable}
          >
            すべて更新
          </button>
        </div>
      </div>

      {/*
        「入っているもの」と「入れられるもの」は別の話なので、同じ一覧に混ぜない。
        行の意味（版が何を指すか・押せるボタン）が行ごとに変わってしまう
      */}
      <div className={styles.logFilters}>
        {(
          [
            ["installed", "インストール済み"],
            ["catalog", "追加"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={`${styles.logFilterChip} ${view === id ? "" : styles.logFilterChipOff}`}
            onClick={() => setView(id)}
            aria-pressed={view === id}
          >
            {label}
          </button>
        ))}
      </div>

      {view === "catalog" && (
        <div className={styles.vpmInstallForm}>
          <input
            type="text"
            placeholder="パッケージID (例: com.vrchat.avatars)"
            value={newPackageId}
            onChange={(e) => setNewPackageId(e.target.value)}
            disabled={busy !== null}
          />
          <button
            type="button"
            className={styles.uploadButton}
            onClick={installNew}
            disabled={busy !== null || !newPackageId.trim()}
          >
            インストール
          </button>
        </div>
      )}

      {error ? <ErrorNotice error={error} onRetry={() => void load()} /> : null}

      {/*
        「更新を確認できない」は、直し方が**この画面の外**にある唯一の問題。
        リポジトリを登録すれば解消するのに、そこへの行き方がどこにも無かった
      */}
      {view === "installed" && unresolvedCount > 0 && panelHost?.ready && (
        <p className={styles.vpmProblemHint}>
          {unresolvedCount}件のパッケージが、配布元のリポジトリが登録されていないため
          最新版と比べられません。
          <button
            type="button"
            className={styles.fileDownloadLink}
            onClick={() => panelHost.addPanel("settings")}
          >
            設定でリポジトリを追加
          </button>
        </p>
      )}

      {/*
        一覧の行だけでは気づけないので、リストの上に出す。
        「入っているのに使えていない」ことがあるのを、ここで初めて知れるようにする
      */}
      {view === "installed" && problems.length > 0 && (
        <div className={styles.vpmProblems}>
          <span className={styles.vpmProblemsTitle}>
            パッケージに問題が{problems.length}件あります
          </span>
          <ul className={styles.vpmProblemList}>
            {/*
              1つのパッケージが複数の問題を持つことがある（例: 中身が空で、かつ
              どのリポジトリにも無い）。どちらも別々に本当のことなので両方出す。
              **keyはIDだけでは重複する**（実機で `io.github.azukimochi.bone-renamer`
              が2件並んでReactが警告した）
            */}
            {problems.map((p) => (
              <li key={`${p.id}:${p.health}`}>
                <div className={styles.vpmProblemId}>{p.id}</div>
                <div className={styles.vpmProblemMessage}>{p.message}</div>
              </li>
            ))}
          </ul>
          {/*
            「インストール」で直ると書かない。manifest上はすでに入っているので
            vrc-getは何もせず終わる（実際に確認済み）。嘘の手順を出さない
          */}
          <p className={styles.vpmProblemHint}>
            manifest上は入っていることになっているため、「インストール」を押しても直りません。
            一度「削除」してから入れ直してください（そのパッケージを配布しているレジストリが
            登録されている必要があります）。
          </p>
        </div>
      )}

      <PanelActivity
        running={busy !== null}
        runningLabel={
          busy?.kind === "remove"
            ? `${busy.packageId} を削除しています…`
            : busy?.kind === "install"
              ? `${busy.packageId} を反映しています…`
              : busy?.kind === "refresh"
                ? "リポジトリ情報を更新しています…"
                : "実行中…"
        }
        failure={failure}
      />

      {view === "catalog" && <VpmCatalog disabled={busy !== null} />}

      {view === "installed" && !status && !error && (
        <p className={styles.muted}>読み込み中…</p>
      )}

      {view === "installed" && status && status.packages.length === 0 && (
        <p className={styles.muted}>インストール済みのパッケージがありません。</p>
      )}

      {view === "installed" && status && status.packages.length > 0 && (
        <ul className={styles.fileList}>
          {status.packages.map((pkg) => (
            <li key={pkg.id} className={styles.fileRow}>
              <span className={styles.fileRowButton} title={pkg.id}>
                {pkg.displayName}
              </span>
              <span className={styles.fileRowMeta}>
                <span>
                  {pkg.installedVersion}
                  {pkg.updateAvailable && ` → ${pkg.latestVersion}`}
                </span>
                {/*
                  バージョンだけ見ると入っているようにしか見えないので、
                  食い違っている行にはその場で印を付ける（詳細はtitleと上の一覧）
                */}
                {pkg.health !== "ok" && (
                  <span
                    className={`${styles.badge} ${styles.badgeBroken}`}
                    title={pkg.healthDetail}
                  >
                    {HEALTH_LABEL[pkg.health]}
                  </span>
                )}
                {pkg.updateAvailable && (
                  <span className={`${styles.badge} ${styles.badgeCurrent}`}>
                    更新可能
                  </span>
                )}
                {pkg.updateAvailable && (
                  <button
                    type="button"
                    className={styles.fileDownloadLink}
                    onClick={() => void updatePackage(pkg)}
                    disabled={busy !== null}
                  >
                    更新
                  </button>
                )}
                <button
                  type="button"
                  className={styles.fileDownloadLink}
                  onClick={() => void removePackage(pkg)}
                  disabled={busy !== null}
                >
                  削除
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
