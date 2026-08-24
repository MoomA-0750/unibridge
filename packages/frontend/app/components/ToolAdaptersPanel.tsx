"use client";

import { useEffect, useState } from "react";
import type {
  ToolAdapterCatalog,
  ToolAdapterEntry,
  ToolAdapterOutcomeRecord,
  ToolAdapterRunResult,
} from "@unibridge/shared";
import {
  fetchToolAdapterOutcomes,
  fetchToolAdapterRunResult,
  fetchToolAdapters,
  submitToolAdapterRunJob,
} from "@/lib/api";
import { normalizeForSearch, stopEnterPropagation } from "@/lib/inspector";
import { useHierarchy } from "../context/HierarchyContext";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import { UiError } from "@/lib/i18n";
import { awaitJobResult } from "@/lib/jobs";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// レシピのパネル（L4）
//
// レシピは `~/.unibridge/tool-data/adapters/*.json` に**ユーザーが手で置く**
// ファイルで、中身は既存の操作（コンポーネント追加・プロパティ編集・
// メニュー実行）の並びでしかない。unibridge本体にツール固有のコードを
// 足さずに「このツールではこうする」を書けるようにするための口。
//
// ★**このパネルの一番大事な仕事は、読めなかったレシピを出すこと。**
//   レシピを書くのはユーザー本人で、しかも**書いた本人が唯一のデバッガ**。
//   「読めたものだけ並べる」画面にすると、typo 1つで行が消えて、
//   消えたことにすら気づけない。だから4つの状態を全部並べ、
//   それぞれ「どう直せばいいか」が分かる形で理由を出す。
// ---------------------------------------------------------------------------

function outcomeKey(id: string, mode: string): string {
  return `${mode}\t${id}`;
}

/**
 * 実行ボタン。**2段階**（メニュー実行・コンポーネントの取り外しと同じ）。
 *
 * レシピは何ステップも走る。押し間違いを1クリックで通さない。
 */
function RunAdapterButton({ disabled, onRun }: { disabled: boolean; onRun: () => void }) {
  const t = useT();
  const [armed, setArmed] = useState(false);

  return (
    <button
      type="button"
      className={armed ? styles.inspectorMinorButtonArmed : styles.inspectorMinorButton}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        if (armed) {
          setArmed(false);
          onRun();
        } else {
          setArmed(true);
        }
      }}
      onBlur={() => setArmed(false)}
    >
      {armed ? t("adapters.run_confirm") : t("adapters.run")}
    </button>
  );
}

/**
 * 読めなかった理由。**「読めません」で終わらせない。**
 * 直す場所（行・列・フィールドのパス）まで出す
 */
function WhyNotRunnable({ entry }: { entry: ToolAdapterEntry }) {
  const t = useT();

  if (entry.state === "parse-error") {
    return (
      <p className={styles.menuResultBad}>
        {entry.errorLine > 0
          ? t("adapters.why_parse_at", {
              file: entry.file,
              line: entry.errorLine,
              column: entry.errorColumn,
            })
          : t("adapters.why_parse", { file: entry.file, detail: entry.parseMessage })}
      </p>
    );
  }

  if (entry.state === "invalid") {
    // 版が違うときは版だけを言う。**他の文句を並べない**——
    // 別の版のフィールドを今の版の目で読んだ文句が数十行出ても、
    // 本当の理由（版が違う）が埋もれるだけ
    if (entry.foundSchemaVersion > 0) {
      return (
        <p className={styles.menuResultBad}>
          {t("adapters.why_version", { found: entry.foundSchemaVersion })}
        </p>
      );
    }
    return (
      <ul className={styles.menuLogList}>
        {entry.issues.map((issue, i) => (
          <li key={i} className={styles.menuLogRow}>
            <span className={styles.menuLogType}>{issue.path || "—"}</span>
            <span className={styles.menuLogMessage}>{issue.message}</span>
          </li>
        ))}
      </ul>
    );
  }

  if (entry.state === "unresolved") {
    const missing = entry.refs.filter((r) => r.state === "not-found");
    return (
      <>
        {/* ★**「壊れている」ではなく「このプロジェクトには無い」と言う。**
            レシピは他のプロジェクト向けに書かれたものかもしれず、
            消させるような文面にしない */}
        <p className={styles.menuResultBad}>{t("adapters.why_unresolved")}</p>
        <ul className={styles.menuLogList}>
          {missing.map((ref, i) => (
            <li key={i} className={styles.menuLogRow}>
              <span className={styles.menuLogType}>
                {t("adapters.step_n", { n: ref.step + 1 })}
              </span>
              <span className={styles.menuLogMessage}>{ref.id}</span>
            </li>
          ))}
        </ul>
      </>
    );
  }

  return null;
}

/** 走った結果。**どこまで進んだかを必ず出す** */
function RunResultBox({ result }: { result: ToolAdapterRunResult }) {
  const t = useT();
  const failed = result.failedStep >= 0;

  return (
    <div className={styles.menuResult}>
      <p className={failed ? styles.menuResultBad : styles.menuResultOk}>
        {failed
          ? t("adapters.result_partial", {
              done: result.completedSteps,
              total: result.totalSteps,
              step: result.failedStep + 1,
            })
          : t("adapters.result_ok", { total: result.totalSteps })}
      </p>

      {/* ★**巻き戻していないことを言う。** 途中で止まったレシピは、
          途中までが適用されたまま残っている。黙っていると
          「失敗したから何も起きていない」と読まれる */}
      {failed && result.completedSteps > 0 && (
        <p className={styles.menuResultBad}>{t("adapters.result_not_rolled_back")}</p>
      )}

      {failed && (
        <ul className={styles.menuLogList}>
          {result.steps
            .filter((s) => !s.ok)
            .map((s) => (
              <li key={s.index} className={styles.menuLogRow}>
                <span className={styles.menuLogType}>
                  {t("adapters.step_n", { n: s.index + 1 })}
                </span>
                <span className={styles.menuLogMessage}>
                  {s.failureMessage || s.failureCode}
                </span>
              </li>
            ))}
        </ul>
      )}

      {/* 頼んでいないのに一緒に付いたもの（`[RequireComponent]`）。
          **黙って増やさない** */}
      {result.steps.some((s) => s.alsoAdded.length > 0) && (
        <p className={styles.inspectorNotice}>
          {t("adapters.result_also_added", {
            names: result.steps.flatMap((s) => s.alsoAdded).join(", "),
          })}
        </p>
      )}

      {/* ★申告と実測の突き合わせ（D26）。**申告より広く書き換えた** */}
      {result.exceededDeclaration && (
        <p className={styles.menuResultBad}>
          {t("adapters.result_exceeded", { declared: result.declaredWrites })}
        </p>
      )}

      {result.createdAssets.length > 0 && (
        <>
          <p className={styles.inspectorNotice}>
            {t("adapters.result_created_assets", { paths: result.createdAssets.join(", ") })}
          </p>
          {/* 生成物は履歴の対象外。**戻せるふりをしない** */}
          <p className={styles.menuResultFootnote}>{t("adapters.result_assets_not_revertable")}</p>
        </>
      )}

      {result.playModeEntered && (
        <p className={styles.menuResultBad}>{t("adapters.result_play_mode")}</p>
      )}
    </div>
  );
}

export function ToolAdaptersPanel() {
  const t = useT();
  const { selectedNode, dumpedScenePath, assetType, pendingEdits, refresh } = useHierarchy();

  const [catalog, setCatalog] = useState<ToolAdapterCatalog | null>(null);
  const [outcomes, setOutcomes] = useState<Map<string, ToolAdapterOutcomeRecord>>(new Map());
  const [listError, setListError] = useState<unknown>(null);
  const [runError, setRunError] = useState<unknown>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [result, setResult] = useState<ToolAdapterRunResult | null>(null);
  const [filter, setFilter] = useState("");

  const selectedId = selectedNode?.id ?? null;
  const scenePath = assetType === "scene" ? (dumpedScenePath ?? undefined) : undefined;

  const load = async () => {
    setListError(null);
    try {
      setCatalog(await fetchToolAdapters());
    } catch (e) {
      setListError(e);
    }
    try {
      const res = await fetchToolAdapterOutcomes();
      setOutcomes(new Map(res.outcomes.map((o) => [outcomeKey(o.id, o.mode), o])));
    } catch {
      // 記録が無いのは普通のこと
    }
  };

  // **効果の本体から直接setStateしない**（同期的に呼ぶと連鎖描画になる）。
  // 既存のパネルと同じく、非同期の即時関数に包んで1フレーム後ろへ送る
  useEffect(() => {
    void (async () => {
      await load();
    })();
  }, []);

  const run = async (entry: ToolAdapterEntry) => {
    if (running) return;
    if (!selectedId) {
      setRunError(new UiError("adapters.no_target"));
      return;
    }
    // 未保存の編集を黙って捨てない（メニュー実行と同じ理由）
    if (pendingEdits.size > 0) {
      setRunError(new UiError("adapters.blocked_unsaved"));
      return;
    }

    setRunning(entry.id);
    setRunError(null);
    setResult(null);
    // catch側からも見たいのでtryの外に出す（投入前に落ちたらnullのまま）
    let jobId: string | null = null;
    try {
      const job = await submitToolAdapterRunJob(
        entry.id,
        selectedId,
        scenePath,
        `${entry.name} → ${selectedNode?.name ?? ""}`
      );
      jobId = job.id;
      // **やり直しは自動でしない**（べき等ではない）
      const done = await awaitJobResult<ToolAdapterRunResult>(job.id, "adapters.job_failed");
      if (done) setResult(done);
      await refresh();
    } catch (e) {
      setRunError(e);
      // ★失敗しても結果は読む。**どこまで進んだかはジョブの失敗より重要**
      //   （失敗したジョブは結果を返さないので、読めるのはここだけ）
      try {
        const fallback = await fetchToolAdapterRunResult();
        // ★**自分のジョブの結果か確かめてから出す。** 確かめないと、
        //   ワーカーに届く前に落ちた実行で**前回の成功**が今回の結果として出る。
        //   「失敗したのに成功が出る」は、黙って何も出さないより悪い
        if (jobId !== null && fallback.jobId === jobId) setResult(fallback);
      } catch {
        // 結果すら残っていない（Unityに届く前に落ちた）
      }
      await refresh();
    } finally {
      setRunning(null);
      try {
        const res = await fetchToolAdapterOutcomes();
        setOutcomes(new Map(res.outcomes.map((o) => [outcomeKey(o.id, o.mode), o])));
      } catch {
        // 記録が読めなくても実行は終わっている
      }
    }
  };

  const q = normalizeForSearch(filter.trim());
  const all = catalog?.adapters ?? [];
  const filtered = q
    ? all.filter(
        (a) =>
          normalizeForSearch(a.name).includes(q) ||
          normalizeForSearch(a.id).includes(q) ||
          normalizeForSearch(a.description).includes(q)
      )
    : all;

  const broken = all.filter((a) => a.state !== "ok").length;

  return (
    <div className={styles.dockPanelBody}>
      <div className={styles.menuHead}>
        <span className={styles.addComponentGroup}>
          {selectedNode
            ? t("adapters.target", { name: selectedNode.name })
            : t("adapters.target_none")}
        </span>
        <button
          type="button"
          className={styles.inspectorMinorButton}
          disabled={running !== null}
          onClick={() => void load()}
        >
          {t("adapters.reload")}
        </button>
      </div>

      {listError ? <ErrorNotice error={listError} onRetry={() => void load()} /> : null}

      {catalog && all.length === 0 && (
        // **エラーにしない。** レシピが1つも無いのは普通の状態
        <p className={styles.muted}>{t("adapters.empty", { dir: catalog.dir })}</p>
      )}

      {catalog && all.length > 0 && (
        <>
          <input
            type="text"
            data-search
            className={styles.inspectorRefFilter}
            placeholder={t("adapters.filter_placeholder")}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={stopEnterPropagation}
          />

          <div className={styles.menuMeta}>
            <span>{t("adapters.count", { shown: filtered.length, total: all.length })}</span>
            {broken > 0 && <span>{t("adapters.broken_count", { count: broken })}</span>}
            <span>{t("adapters.dir", { dir: catalog.dir })}</span>
          </div>

          <ul className={styles.menuList}>
            {filtered.map((entry) => {
              const outcome = outcomes.get(outcomeKey(entry.id, "gui"))
                ?? outcomes.get(outcomeKey(entry.id, "batch"));
              return (
                <li key={entry.id} className={styles.menuItem}>
                  <div className={styles.menuItemMain}>
                    <span className={styles.menuItemLabel}>
                      {entry.name || entry.id}
                    </span>
                    <span className={styles.addComponentGroup}>
                      {entry.description || entry.file}
                    </span>
                    {entry.state !== "ok" && <WhyNotRunnable entry={entry} />}
                  </div>

                  <div className={styles.menuItemBadges}>
                    {entry.state === "ok" && (
                      <span className={styles.menuBadge}>
                        {t("adapters.steps", { count: entry.steps.length })}
                      </span>
                    )}
                    {/* 申告。**観測ではない**ことが伝わる言葉にする */}
                    {entry.state === "ok" && (
                      <span className={styles.menuBadge}>
                        {t(`adapters.writes_${entry.writes}`)}
                      </span>
                    )}
                    {/* ★カタログを作っていないので確かめていない。
                        **「あります」と言わない** */}
                    {entry.state === "ok" && entry.unverifiedCount > 0 && (
                      <span
                        className={styles.menuBadgeWarn}
                        title={t("adapters.unverified_hint")}
                      >
                        {t("adapters.unverified", { count: entry.unverifiedCount })}
                      </span>
                    )}
                    {outcome?.everExceededDeclaration && (
                      <span className={styles.menuBadgeWarn}>
                        {t("adapters.warn_exceeded")}
                      </span>
                    )}
                    {outcome?.everCreatedAssets && (
                      <span className={styles.menuBadgeWarn}>
                        {t("adapters.warn_creates_assets")}
                      </span>
                    )}
                    {outcome?.everEnteredPlayMode && (
                      <span className={styles.menuBadgeWarn}>
                        {t("adapters.warn_play_mode")}
                      </span>
                    )}

                    {entry.state === "ok" ? (
                      <RunAdapterButton
                        disabled={running !== null || !selectedId}
                        onRun={() => void run(entry)}
                      />
                    ) : (
                      <span className={styles.addComponentGroup}>
                        {t(`adapters.state_${entry.state}`)}
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {running && <p className={styles.addComponentGroup}>{t("adapters.running")}</p>}
      {runError ? <ErrorNotice error={runError} /> : null}
      {result && <RunResultBox result={result} />}
    </div>
  );
}
