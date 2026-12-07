"use client";

import { useEffect, useRef, useState } from "react";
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
  findRunningJob,
} from "@/lib/api";
import { normalizeForSearch, stopEnterPropagation } from "@/lib/inspector";
import { useHierarchyPick } from "../context/HierarchyContext";
import { useLocale, useT } from "../context/LocaleContext";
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
  const { tCode } = useLocale();

  if (entry.state === "parse-error") {
    // ★**「読めなかった」と「JSONが壊れている」を分ける**（レビュー指摘4）。
    //   権限が無い・ディレクトリだった場合、JSONは1文字も読んでいない。
    //   「壊れています」と出すと、ユーザーはエディタで赤線を探し続ける
    if (entry.readError) {
      return (
        <p className={styles.menuResultBad}>
          {t("adapters.why_unreadable", { file: entry.file, detail: entry.parseMessage })}
        </p>
      );
    }
    // ★**分かっている粒度で言う**（F38-8）。V8は位置を言わないことがあり、
    //   そのときbackendは抜粋を探して**行だけ**突き止めている。
    //   列まで分かったふりをせず、「あたり」と言って原文も添える
    const why =
      entry.errorLine > 0 && !entry.errorApproximate
        ? t("adapters.why_parse_at", {
            file: entry.file,
            line: entry.errorLine,
            column: entry.errorColumn,
          })
        : entry.errorLine > 0
          ? // 範囲で分かっているなら範囲で言う（1行に潰すとどちらかが嘘になる）
            entry.errorLineEnd > entry.errorLine
            ? t("adapters.why_parse_between", {
                file: entry.file,
                line: entry.errorLine,
                lineEnd: entry.errorLineEnd,
                detail: entry.parseMessage,
              })
            : t("adapters.why_parse_near", {
                file: entry.file,
                line: entry.errorLine,
                detail: entry.parseMessage,
              })
          : t("adapters.why_parse", { file: entry.file, detail: entry.parseMessage });
    return <p className={styles.menuResultBad}>{why}</p>;
  }

  if (entry.state === "invalid") {
    // 版が違うときは版だけを言う。**他の文句を並べない**——
    // 別の版のフィールドを今の版の目で読んだ文句が数十行出ても、
    // 本当の理由（版が違う）が埋もれるだけ
    // ★**値ではなく旗で見る。** `"schemaVersion": 0` は版違いなのに値が0なので、
    //   値で判定すると理由が1つも出ない行になる（backendも旗を立てている）
    if (entry.versionMismatch) {
      return (
        <p className={styles.menuResultBad}>
          {/* **書いてあったものをそのまま見せる。** `"2"` のように数値でない
              ことがあり、数値の欄だけで出すと「版は 0」という嘘になる */}
          {t("adapters.why_version", {
            found: entry.foundSchemaVersionText || entry.foundSchemaVersion,
          })}
        </p>
      );
    }
    return (
      <ul className={styles.menuLogList}>
        {entry.issues.map((issue, i) => (
          <li key={i} className={styles.menuLogRow}>
            <span className={styles.menuLogType}>{issue.path || "—"}</span>
            {/* ★**コードを訳してから出す**（F38-5）。ここが `issue.message` を
                そのまま出していたので、日本語の画面に `steps / Required` や
                `declared "scene" but the steps need at least "assets"` と
                英語で出ていた。訳が無いコードのときだけ英文に落とす */}
            <span className={styles.menuLogMessage}>
              {(issue.code ? tCode(issue.code, { ...issue.params }) : null) || issue.message}
            </span>
          </li>
        ))}
      </ul>
    );
  }

  if (entry.state === "unresolved") {
    const missing = entry.refs.filter((r) => r.state === "not-found");
    // ★**「無い」と「確かめていない」を同じ行の中でも混ぜない。**
    //   無いものが1つでもあると `unresolved` になるが、同じレシピの中に
    //   **まだ確かめていない**参照が残っていることがある。ここで落とすと、
    //   `unverified` を別の状態として持たせた意味が無くなる
    const unchecked = entry.refs.filter((r) => r.state === "unverified");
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
        {unchecked.length > 0 && (
          <p className={styles.menuResultFootnote}>
            {t("adapters.why_unresolved_also_unverified", { count: unchecked.length })}
          </p>
        )}
      </>
    );
  }

  return null;
}

/** 走った結果。**どこまで進んだかを必ず出す** */
function RunResultBox({ result }: { result: ToolAdapterRunResult }) {
  const t = useT();
  const { tCode } = useLocale();
  const failed = result.failedStep >= 0;

  // ★**「巻き戻していない」を出す条件は `completedSteps` だけではない。**
  //   メニュー実行のステップは、実行して生成物を数えた**後**に失敗を投げる。
  //   `completedSteps` は増えないまま `Assets` が増えていることがあり、
  //   件数だけで隠すと「何も適用していません」と「Assetsに増えました」が
  //   同じ枠の中に並ぶ
  //   ★**消した方も「残っている」に数える**（F48）。消えたファイルは
  //   巻き戻していない変更そのもので、しかも履歴では戻せない
  const leftBehind =
    result.completedSteps > 0 ||
    result.createdAssets.length > 0 ||
    result.deletedAssets.length > 0 ||
    result.addedSceneRoots.length > 0 ||
    result.removedSceneRoots.length > 0;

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
      {failed && leftBehind && (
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
                {/* ★**コードを訳してから出す。** `failureMessage` はbackendが
                    組み立てた英文が必ず入っているので、そのまま出すと
                    日本語の画面に英語の一行だけが混じる。訳が無いコード
                    （frontendだけ古い等）のときだけ英文に落とす */}
                <span className={styles.menuLogMessage}>
                  {(s.failureCode ? tCode(s.failureCode, { ...s.failureParams }) : null) ||
                    s.failureMessage ||
                    s.failureCode}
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
          {t("adapters.result_exceeded", {
            declared: t(`adapters.writes_word_${result.declaredWrites}`),
          })}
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

      {/* ★**消えたものも言う。** 以前は増えた方だけを拾っていて、
          メニューがAssetsから消したファイルはどこにも出なかった。
          消えたアセットは履歴では戻せないので、ここで言わないと痕跡が残らない */}
      {result.deletedAssets.length > 0 && (
        <>
          <p className={styles.menuResultBad}>
            {t("adapters.result_deleted_assets", { paths: result.deletedAssets.join(", ") })}
          </p>
          <p className={styles.menuResultFootnote}>{t("adapters.result_assets_not_revertable")}</p>
        </>
      )}

      {/* ★**`Assets` の外**（F48）。`exceededDeclaration` の判定には入れていない
          （`writes` の語彙に `assets` より上が無いため）が、起きたことは隠さない。
          L4の実測の後に `ProjectSettings/` に差分が残っていたのに、
          unibridgeは何も言っていなかった（F44-5） */}
      {result.createdOutside.length + result.deletedOutside.length > 0 && (
        <>
          <p className={styles.menuResultBad}>
            {t("adapters.result_outside", {
              paths: [...result.createdOutside, ...result.deletedOutside].join(", "),
            })}
          </p>
          <p className={styles.menuResultFootnote}>{t("adapters.result_outside_note")}</p>
        </>
      )}

      {result.removedSceneRoots.length > 0 && (
        <p className={styles.menuResultBad}>
          {t("adapters.result_removed_roots", {
            names: result.removedSceneRoots.map((r) => r.name).join(", "),
          })}
        </p>
      )}

      {/* ★測って持っているのに出していなかった。増えたルートは
          Hierarchyに現れるが、**このレシピが増やした**ことは他から分からない */}
      {result.addedSceneRoots.length > 0 && (
        <p className={styles.inspectorNotice}>
          {t("adapters.result_added_roots", {
            names: result.addedSceneRoots.map((r) => r.name).join(", "),
          })}
        </p>
      )}

      {result.playModeEntered && (
        <p className={styles.menuResultBad}>{t("adapters.result_play_mode")}</p>
      )}
    </div>
  );
}

export function ToolAdaptersPanel() {
  const t = useT();
  const { selectedNode, dumpedScenePath, assetType, pendingEdits, refresh } = useHierarchyPick(
    "selectedNode",
    "dumpedScenePath",
    "assetType",
    "pendingEdits",
    "refresh",
  );

  const [catalog, setCatalog] = useState<ToolAdapterCatalog | null>(null);
  const [outcomes, setOutcomes] = useState<Map<string, ToolAdapterOutcomeRecord>>(new Map());
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<unknown>(null);
  const [runError, setRunError] = useState<unknown>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [result, setResult] = useState<ToolAdapterRunResult | null>(null);
  const [filter, setFilter] = useState("");
  /** 読み込み中かどうかを**同期的に**見るため（setStateは次の描画まで反映されない） */
  const loadingRef = useRef(false);
  /** 結果の枠。出たときにそこまでスクロールする */
  const resultRef = useRef<HTMLDivElement>(null);

  const selectedId = selectedNode?.id ?? null;
  const scenePath = assetType === "scene" ? (dumpedScenePath ?? undefined) : undefined;

  const load = async () => {
    // **重ねて走らせない。** 連打すると複数のfetchが飛び、
    // 最後に返ってきたものが勝つ（古い応答が新しい応答を上書きしうる）
    if (loadingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    setListError(null);
    // ★**読み直したら前回の実行の跡は消す**（F38-6）。一覧を読み直すのは
    //   「レシピを直したのでもう一度見たい」時で、その画面に前回の失敗の枠が
    //   残っていると、**直した後にもう一度走らせた結果に見える**。
    //   （初回のマウント時は両方nullなので何も起きない）
    setRunError(null);
    setResult(null);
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
    setLoading(false);
    loadingRef.current = false;
  };

  // **効果の本体から直接setStateしない**（同期的に呼ぶと連鎖描画になる）。
  // 既存のパネルと同じく、非同期の即時関数に包んで1フレーム後ろへ送る
  useEffect(() => {
    void (async () => {
      await load();
    })();
  }, []);

  useEffect(() => {
    if (!result) return;
    resultRef.current?.scrollIntoView({ block: "nearest" });
  }, [result]);

  const run = async (entry: ToolAdapterEntry) => {
    if (running) return;
    // ★**断るときも前回の結果を消す**（F38-6）。以前はこの2つの早期returnが
    //   `setResult(null)` の**手前**にあったので、「保存していない編集が
    //   あります」の真下に前回の「2件まで適用し、ステップ3で止まりました」が
    //   並び、**今押したぶんが部分適用されたように読めた**。
    //   F35-10（逃げ道が前回の結果を出しうる）と同じ穴が別の入口に空いていた
    setRunError(null);
    setResult(null);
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
    let jobId: string;
    try {
      const job = await submitToolAdapterRunJob(
        entry.id,
        selectedId,
        scenePath,
        `${entry.name} → ${selectedNode?.name ?? ""}`
      );
      jobId = job.id;
    } catch (e) {
      setRunError(e);
      setRunning(null);
      return;
    }
    await followRun(jobId, entry.id);
  };

  /** レシピの実行のジョブを最後まで追って結果を出す（ページを更新したあとの追い直しにも使う） */
  const followRun = async (jobId: string, adapterId: string) => {
    setRunning(adapterId);
    try {
      // **やり直しは自動でしない**（べき等ではない）
      const done = await awaitJobResult<ToolAdapterRunResult>(jobId, "adapters.job_failed");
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
        if (fallback.jobId === jobId) {
          setResult(fallback);
          // ★**同じ失敗を2回出さない**（F38-3）。この結果の枠は
          //   「どこまで進んだか」「巻き戻していないこと」「止まった理由」を
          //   画面の言語で並べる。その上に `ErrorNotice` を重ねると、
          //   **先に読まれるのは生のスタックトレースの方**になり、
          //   しかも見出しが「予期しないエラー」になる（予期している失敗なのに）。
          //   Unityの生出力はログのパネルに流れているので、消えるわけではない
          setRunError(null);
        }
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

  // ★開いたとき、ページを更新する前に始めたレシピが走っていれば、その続きを出す
  //   （「実行中」を忘れてまた押せ、同じレシピが二重に走っていた。backend も同じものは積まない）
  const followRunRef = useRef(followRun);
  useEffect(() => {
    followRunRef.current = followRun;
  });
  useEffect(() => {
    let alive = true;
    void findRunningJob("tool-adapter-run").then((job) => {
      if (!alive || !job) return;
      void followRunRef.current(job.id, String(job.data.adapterId ?? ""));
    });
    return () => {
      alive = false;
    };
  }, []);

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

  // ★**出ているものから数える**（F38-7）。`all` から数えると、
  //   絞り込んで1件だけ出している時にも「うち実行できないもの 5 件」と出て、
  //   「うち」が指すものが画面と食い違う
  const broken = filtered.filter((a) => a.state !== "ok").length;

  return (
    <div className={styles.dockPanelBodyPadded}>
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

      {/* **読み込み中を黙って空白にしない。** 出るまでの間、
          「1件も無い」のか「まだ読んでいる」のかが見分けられなくなる */}
      {loading && !catalog && <p className={styles.muted}>{t("adapters.loading")}</p>}

      {/* ★**「まだ無い」と「読めない」を区別して出す。**
          読めていないのに「まだありません」と言うと、レシピが入っている人が
          置き場所を疑い始める */}
      {catalog && !catalog.ok && (
        <p className={styles.menuResultBad}>
          {t("adapters.dir_unreadable", { dir: catalog.dir, detail: catalog.error })}
        </p>
      )}

      {catalog && catalog.ok && all.length === 0 && (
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
            <span>{t("adapters.mode", { mode: catalog.mode })}</span>
          </div>

          {filtered.length === 0 && (
            <p className={styles.muted}>{t("adapters.no_match")}</p>
          )}

          <ul className={styles.menuList}>
            {filtered.map((entry) => {
              // ★**今のモードの記録だけで引く。** 別のモードの記録で代用すると、
              //   batchで「Assetsを作った」が立った後にguiで1回きれいに走っただけで
              //   guiの記録が生まれ、`??` が落ちなくなって**警告が消える**。
              //   証拠が増えるほど画面が静かになるのは逆
              const outcome = outcomes.get(outcomeKey(entry.id, catalog.mode));
              return (
                // ★**行は縦に積む**（F38-1 / F38-2）。L2のメニュー項目と同じ
                //   1行の形（`.menuItem` の横並び）に入れると、長い説明が
                //   `nowrap` のまま横に伸びて**パネルごと横スクロールし、
                //   「実行」が画面の外に出る**。読めなかった理由の側は
                //   残り幅に潰されて1文字ずつ縦に折れていた
                <li key={entry.id} className={styles.adapterItem}>
                  <div className={styles.adapterItemHead}>
                    {/* 名前を優先して残す。省略するなら説明の側 */}
                    <span className={styles.adapterItemName}>
                      {entry.name || entry.id}
                    </span>

                  <div className={styles.adapterBadges}>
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
                  </div>

                  {/* 説明。**折り返す**（`.addComponentGroup` は短いラベル用で
                      `white-space: nowrap`。ここに使うと行が横に伸びる） */}
                  <p className={styles.adapterDescription}>
                    {entry.description || entry.file}
                  </p>

                  {/* 読めなかった理由は**全幅**で出す。このパネルで一番大事な仕事 */}
                  {entry.state !== "ok" && (
                    <div className={styles.adapterWhy}>
                      <WhyNotRunnable entry={entry} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}

      {running && <p className={styles.addComponentGroup}>{t("adapters.running")}</p>}
      {runError ? <ErrorNotice error={runError} /> : null}
      {/* ★結果は**一覧の下**に出る。レシピが数本あるだけで画面の外へ落ちるので、
          出たら見える位置まで送る（`nearest` なのでパネルの外は動かさない）。
          押した直後に何も変わらないように見えるのを避ける */}
      <div ref={resultRef}>{result && <RunResultBox result={result} />}</div>
    </div>
  );
}
