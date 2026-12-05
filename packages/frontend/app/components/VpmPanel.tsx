"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchVpmStatus } from "@/lib/api";
import { streamSSE } from "@/lib/sse";
import { findRunningOperation, operationStreamPath } from "@/lib/operations";
import { notifyPackagesChanged, onPackagesChanged, onRegistriesChanged } from "@/lib/events";
import type { VpmPackage, VpmProblem, VpmStatusResponse } from "@/lib/types";
import { ErrorNotice } from "./ErrorNotice";
import { useLocale } from "../context/LocaleContext";
import type { MessageKey } from "@/lib/i18n";
import { PanelActivity } from "./PanelActivity";
import { VpmCatalog } from "./VpmCatalog";
import { VrcgetRequired } from "./VrcgetRequired";
import { usePanelHost } from "../context/PanelHostContext";
import styles from "../ui.module.css";
import { Icon } from "./Icon";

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
function healthLabel(
  health: VpmPackage["health"],
  t: (key: MessageKey) => string,
): string {
  return health === "ok" ? "" : t(`vpm.health.${health}` as MessageKey);
}

export function VpmPanel() {
  const { t, tCode, tReason } = useLocale();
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
    init: { method: "POST" | "DELETE" | "GET"; body?: unknown },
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
            setFailure(result.error ? tReason(result.error) : t("vpm.failed"));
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
    void (async () => {
      // ★ページを更新する前に始めたインストール・削除・更新が走っていれば、その続きを出す
      //   （作業中を忘れてまた押せ、vrc-get が並んで走っていた。backend も同じ種類は1つずつしか受けない）
      const op = await findRunningOperation("vpm");
      if (op) {
        const [verb, ...rest] = op.label.split(" ");
        const kind = verb === "remove" ? "remove" : verb === "install" ? "install" : "update-all";
        // まとめて入れている（"install a, b"）ときは、行を1つに決めない
        const packageId = op.label.includes(",") ? undefined : rest[0] || undefined;
        await runOperation(kind, packageId, operationStreamPath(op.id), { method: "GET" });
        return;
      }
      await updateCache(true);
    })();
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
            ? t("vpm.summary", {
                installed: status.installed,
                updatable: status.updatable,
              }) +
              // 「更新可能◯件」はリポジトリで照合できたものの中での数。
              // 照合できなかった分を書かないと「残りは最新」という嘘になる
              (status.unresolved && status.unresolved.length > 0
                ? t("vpm.summary.unresolved", { count: status.unresolved.length })
                : "") +
              (problems.length > 0
                ? t("vpm.summary.problems", { count: problems.length })
                : "")
            : ""}
        </span>
        <div className={styles.vpmToolbarActions}>
          <button
            type="button"
            className={styles.uploadButton}
            onClick={() => void updateCache()}
            disabled={busy !== null}
          >
            {t("vpm.update_registries")}
          </button>
          <button
            type="button"
            className={styles.uploadButton}
            onClick={() => void updateAll()}
            disabled={busy !== null || !status?.updatable}
          >
            {t("vpm.update_all")}
          </button>
        </div>
      </div>

      {/*
        「入っているもの」と「入れられるもの」は別の話なので、同じ一覧に混ぜない。
        行の意味（版が何を指すか・押せるボタン）が行ごとに変わってしまう
      */}
      {/* ★ログの絞り込みの部品を使っていて、選んでいない側が取り消し線で「押せない」ように見えた */}
      <div className={styles.segTabs} role="tablist">
        {(
          [
            ["installed", "vpm.view.installed"],
            ["catalog", "vpm.view.catalog"],
          ] as const
        ).map(([id, labelKey]) => (
          <button
            key={id}
            type="button"
            role="tab"
            className={view === id ? styles.segTabOn : styles.segTab}
            onClick={() => setView(id)}
            aria-selected={view === id}
          >
            {t(labelKey)}
          </button>
        ))}
      </div>

      {view === "catalog" && (
        <div className={styles.vpmInstallForm}>
          <input className={styles.field}
            type="text"
            placeholder={t("vpm.package_id_placeholder")}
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
            {t("vpm.install")}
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
          {t("vpm.unresolved_hint", { count: unresolvedCount })}
          <button
            type="button"
            className={styles.fileDownloadLink}
            onClick={() => panelHost.addPanel("settings")}
          >
            {t("vpm.open_settings")}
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
            {t("vpm.problems_title", { count: problems.length })}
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
                <div className={styles.vpmProblemMessage}>
                  {(p.code ? tCode(p.code, p.params) : null) ?? p.message}
                </div>
              </li>
            ))}
          </ul>
          {/*
            「インストール」で直ると書かない。manifest上はすでに入っているので
            vrc-getは何もせず終わる（実際に確認済み）。嘘の手順を出さない
          */}
          <p className={styles.vpmProblemHint}>{t("vpm.problems_hint")}</p>
        </div>
      )}

      <PanelActivity
        running={busy !== null}
        runningLabel={
          busy?.kind === "remove"
            ? t("vpm.removing", { id: busy.packageId ?? "" })
            : busy?.kind === "install"
              ? t("vpm.installing", { id: busy.packageId ?? "" })
              : busy?.kind === "refresh"
                ? t("vpm.refreshing")
                : t("activity.running")
        }
        failure={failure}
      />

      {view === "catalog" && <VpmCatalog disabled={busy !== null} />}

      {view === "installed" && !status && !error && (
        <p className={styles.muted}>{t("common.loading")}</p>
      )}

      {view === "installed" && status && status.packages.length === 0 && (
        <p className={styles.muted}>{t("vpm.none_installed")}</p>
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
                  {pkg.updateAvailable && (
                    <>
                      {" "}
                      <Icon name="arrowRight" size={12} /> {pkg.latestVersion}
                    </>
                  )}
                </span>
                {/*
                  バージョンだけ見ると入っているようにしか見えないので、
                  食い違っている行にはその場で印を付ける（詳細はtitleと上の一覧）
                */}
                {pkg.health !== "ok" && (
                  <span
                    className={`${styles.badge} ${styles.badgeBroken}`}
                    title={
                      (pkg.healthCode ? tCode(pkg.healthCode, pkg.healthParams) : null) ??
                      pkg.healthDetail
                    }
                  >
                    {healthLabel(pkg.health, t)}
                  </span>
                )}
                {pkg.updateAvailable && (
                  <span className={`${styles.badge} ${styles.badgeCurrent}`}>
                    {t("vpm.update_available")}
                  </span>
                )}
                {pkg.updateAvailable && (
                  <button
                    type="button"
                    className={styles.fileDownloadLink}
                    onClick={() => void updatePackage(pkg)}
                    disabled={busy !== null}
                  >
                    {t("vpm.update")}
                  </button>
                )}
                <button
                  type="button"
                  className={styles.fileDownloadLink}
                  onClick={() => void removePackage(pkg)}
                  disabled={busy !== null}
                >
                  {t("vpm.remove")}
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
