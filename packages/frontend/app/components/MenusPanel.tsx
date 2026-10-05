"use client";

import { useEffect, useRef, useState } from "react";
import type {
  MenuItemCatalog,
  MenuItemEntry,
  MenuOutcomeRecord,
  MenuRunResult,
  SceneRootRef,
} from "@unibridge/shared";
import type { GameObjectNode } from "@/lib/types";
import {
  fetchMenuItems,
  fetchMenuOutcomes,
  fetchMenuRunResult,
  submitMenuItemsJob,
  submitMenuRunJob,
  submitSceneSaveJob,
  fetchUnityStatus,
} from "@/lib/api";
import { normalizeForSearch, stopEnterPropagation } from "@/lib/inspector";
import { useAutoPreview } from "../context/AutoPreviewContext";
import { useHierarchy } from "../context/HierarchyContext";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import { UiError } from "@/lib/i18n";
import { awaitJobDone } from "@/lib/jobs";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// メニュー項目のパネル（L2）
//
// **コンポーネントの一覧（Add Component）と決定的に違うのは、
// 一覧の中身が「今なにを選んでいるか」に依存すること。**
// 検証関数は `Selection` を読むので、選択が変われば押せる項目が変わる
// （実測: 選択なし89件 → アバター選択103件）。だから一覧には
// 「どれを選んだ状態で作ったか」が入っていて、今の選択とずれていたら
// その旨を出す。黙って古い判定を見せると「押せるはずなのに何も起きない」になる。
//
// もう1つ、**押せることと安全であることは別**。Unityは検証関数が無い項目を
// 常に有効として扱うだけで、何も確かめていない。しかも大文字小文字違いで
// 検証が孤立している項目が実在する。`hasValidate` が false の項目は
// 「検証されていない」と明示して区別する。
// ---------------------------------------------------------------------------

/** 一覧を作った時の選択と、今の選択が食い違っているか */
/** 開発者向けの項目か（パスのどこかに Debug / Test などが入っている） */
function isDevItem(path: string): boolean {
  return path.split("/").some((seg) => /^(debug|test|tests|develop|development|dev)\b/i.test(seg.trim()));
}

function isTargetStale(catalog: MenuItemCatalog, currentId: string | null): boolean {
  return (catalog.targetId || "") !== (currentId ?? "");
}

function outcomeKey(path: string, mode: string): string {
  return `${mode}\t${path}`;
}

/**
 * 実行ボタン。**2段階**（コンポーネントの取り外しと同じ）。
 *
 * メニュー項目は何をするか分からない——ファイルを作るもの、Play Modeに入るもの、
 * トグルなど、押した結果が戻せないものが混ざっている。1クリックで走らせない。
 */
function RunMenuButton({
  disabled,
  confirm,
  onRun,
}: {
  disabled: boolean;
  /**
   * 押す前に確かめるか。**前回 Play Mode に入った項目だけ**にする。
   * 以前は全部の項目で2回押させていた（検証関数を持たない項目が8割近くあり、
   * Setup Outfit のような普段使いの項目でも「本当に実行」を挟んでいた）
   */
  confirm: boolean;
  onRun: () => void;
}) {
  const t = useT();
  const [armed, setArmed] = useState(false);

  return (
    <button
      type="button"
      className={armed ? styles.inspectorMinorButtonArmed : styles.inspectorMinorButton}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        if (armed || !confirm) {
          setArmed(false);
          onRun();
        } else {
          setArmed(true);
        }
      }}
      onBlur={() => setArmed(false)}
    >
      {armed ? t("menus.run_confirm") : t("menus.run")}
    </button>
  );
}

/** 1件分のログ。スタックトレースは畳んでおく（8件並ぶと本文が読めない） */
function RunLogRow({ type, message, stackTrace }: MenuRunResult["errors"][number]) {
  const t = useT();
  const [open, setOpen] = useState(false);

  return (
    <li className={styles.menuLogRow}>
      <span className={styles.menuLogType}>{type}</span>
      <span className={styles.menuLogMessage}>{message}</span>
      {stackTrace ? (
        <>
          <button
            type="button"
            className={styles.inspectorMinorButton}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? t("menus.hide_stack") : t("menus.show_stack")}
          </button>
          {open && <pre className={styles.menuStack}>{stackTrace}</pre>}
        </>
      ) : null}
    </li>
  );
}

/**
 * 「これを見る」。増えたオブジェクトにプレビューを寄せる。
 *
 * **メニュー項目のことは何も知らない。** 渡っているのは名前と
 * `GlobalObjectId` だけで、寄せる仕組み自体（{@link useAutoPreview.focusOn}）も
 * 特定のツールに紐づいていない。
 */
function findNode(nodes: GameObjectNode[], id: string): GameObjectNode | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    const hit = findNode(n.children, id);
    if (hit) return hit;
  }
  return null;
}

function FocusButton({ target }: { target: SceneRootRef }) {
  const t = useT();
  const { focusOn, focusing, focusResult } = useAutoPreview();
  const { roots, selectNode } = useHierarchy();

  // idが空＝Unityが引ける形のidを作れなかった。押しても寄れないので出さない
  if (!target.id) {
    return <span className={styles.addComponentGroup}>{t("menus.focus_no_id")}</span>;
  }

  // **自分に対する結果だけ見る。** 別の行を押した結果をここに出すと嘘になる
  const mine = focusResult && focusResult.target.id === target.id ? focusResult : null;
  // 描かれる物が無い（空の入れ物）のは失敗ではない。選べていれば十分なので言わない
  const state = mine?.result?.state;
  const failed =
    mine && state !== "ok" && state !== "no-renderers" ? (state ?? "unresolved") : null;

  return (
    <>
      <button
        type="button"
        className={styles.inspectorMinorButton}
        disabled={focusing}
        onClick={() => {
          // ★まず Hierarchy で選ぶ（Inspector に出る）。以前はプレビューの向きを変えるだけで、
          //   足された物を木の中から探させていた
          const node = roots ? findNode(roots, target.id) : null;
          if (node) void selectNode(node);
          focusOn({ id: target.id, name: target.name });
        }}
      >
        {focusing ? t("menus.focusing") : t("menus.focus")}
      </button>
      {failed && (
        <span className={styles.menuResultBad}>
          {t(`menus.focus_failed.${failed}` as const)}
        </span>
      )}
    </>
  );
}

/**
 * メニューの結果をシーンに保存するボタン。
 *
 * ★**Unityは保存しない**（F3）。結果は常駐のメモリにしか無く、
 *   別のシーンを開く・常駐が無操作で終わる、のどちらでも**黙って消える**。
 *   Setup Outfit のように既存のオブジェクトを書き換えるだけのメニューでは
 *   ルートに何も増えないので、以前は「保存していない」とすら出ていなかった。
 *   **勝手には保存しない**（bakeの生成物まで焼き付く。F21-7）ので、押して残す
 */
function SaveSceneButton({ result }: { result: MenuRunResult }) {
  const t = useT();
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState<unknown>(null);

  // ★**ほかの所で保存されても気づく。** Hierarchy の未保存表示や、ほかの編集の保存でも
  //   シーンは保存される。ここだけを見ていると、保存済みなのに「まだ保存していません」と
  //   言い続ける（実際になった）。常駐の未保存シーンにこのシーンが無ければ保存済み
  //   ただし**実行時に未保存の印が立っていた結果だけ**。bake のように印が立たない
  //   変更（F3）では、印が無いことは保存済みの証拠にならない
  useEffect(() => {
    if (state !== "idle" || !result.sceneDirty) return;
    const sceneName = result.scenePath.split("/").pop()?.replace(/\.unity$/, "") ?? "";
    let alive = true;
    const check = async () => {
      try {
        const st = await fetchUnityStatus();
        if (!alive || st.state !== "running") return;
        const names = (st.dirtyScenes ?? "").split(",").map((n) => n.trim());
        if (!names.includes(sceneName)) setState("saved");
      } catch {
        // 見に行けなかっただけ
      }
    };
    const timer = window.setInterval(() => void check(), 5000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [state, result.scenePath, result.sceneDirty]);

  const save = async () => {
    setState("saving");
    setError(null);
    try {
      const job = await submitSceneSaveJob(
        result.scenePath,
        t("menus.save_scene_label", { menu: result.menuPath.split("/").pop() ?? result.menuPath }),
      );
      await awaitJobDone(job.id, "menus.save_scene_failed");
      setState("saved");
    } catch (e) {
      setError(e);
      setState("idle");
    }
  };

  if (state === "saved") {
    return (
      <p className={styles.inspectorNotice}>
        {t("menus.scene_saved", { path: result.scenePath })}
      </p>
    );
  }
  return (
    <>
      <p className={styles.menuResultFootnote}>{t("menus.result_unsaved_dirty")}</p>
      <div>
        <button
          type="button"
          className={styles.uploadButton}
          disabled={state === "saving"}
          onClick={() => void save()}
        >
          {state === "saving" ? t("menus.saving_scene") : t("menus.save_scene")}
        </button>
      </div>
      {error ? <ErrorNotice error={error} /> : null}
    </>
  );
}

/** 失敗した実行の後には出さない（何が書かれたか分からないものを焼き付けない） */
function canSave(result: MenuRunResult): boolean {
  return (
    !!result.scenePath &&
    !result.failureCode &&
    (result.sceneDirty || result.addedSceneRoots.length > 0)
  );
}

function RunResultBox({ result }: { result: MenuRunResult }) {
  const t = useT();

  return (
    <div className={styles.menuResult}>
      <div className={styles.menuResultHead}>
        <strong>{result.menuPath}</strong>
        <span className={styles.addComponentGroup}>
          {t("menus.result_elapsed", { ms: result.elapsedMs })}
        </span>
      </div>

      {result.failureCode ? (
        <p className={styles.menuResultBad}>
          {t(`menus.fail.${result.failureCode}` as const)}
          {result.failureMessage ? ` — ${result.failureMessage}` : ""}
        </p>
      ) : (
        <p className={styles.inspectorNotice}>{t("menus.result_ran")}</p>
      )}

      {/* **戻り値だけを見せない。** Unityの true は「メニューを叩けた」しか
          意味しないので、エラーが出ていればそちらを先に出す */}
      {result.hadErrors && (
        <p className={styles.menuResultBad}>
          {t("menus.result_errors", { count: result.errors.length })}
          {result.returnValue && !result.failureCode
            ? ` — ${t("menus.result_return_value_note")}`
            : ""}
        </p>
      )}

      {result.playModeEntered && (
        <p className={styles.menuResultBad}>{t("menus.result_play_mode")}</p>
      )}

      {result.addedSceneRoots.length > 0 && (
        <>
          <p className={styles.inspectorNotice}>
            {t("menus.result_added_roots", {
              names: result.addedSceneRoots.map((r) => r.name).join(", "),
            })}
          </p>
          {/* 増えたものは1行ずつ出す。**まとめて1つのボタンにはしない**——
              どれを見に行くのかが決まらない */}
          <ul className={styles.menuLogList}>
            {result.addedSceneRoots.map((r) => (
              <li key={r.id || r.name} className={styles.menuFocusRow}>
                <span className={styles.menuLogMessage}>{r.name}</span>
                <FocusButton target={r} />
              </li>
            ))}
          </ul>
          {/* Unity側は保存しない。**これを言わないと消えたときに事故に見える**。
              保存ボタンを出すときは、そちらが同じことを言う（2つ並べると、
              保存した後も「保存していません」が残って矛盾する。実際になった）。
              `addComponentGroup` は短いラベル用で `white-space: nowrap` が効いており、
              文章を入れるとパネルが横スクロールして末尾が読めなくなる（実際になった） */}
          {!canSave(result) && (
            <p className={styles.menuResultFootnote}>{t("menus.result_not_saved")}</p>
          )}
        </>
      )}

      {canSave(result) && (
        <SaveSceneButton key={result.jobId || result.menuPath} result={result} />
      )}

      {result.createdAssets.length > 0 && (
        <p className={styles.inspectorNotice}>
          {t("menus.result_created_assets", { paths: result.createdAssets.join(", ") })}
        </p>
      )}
      {result.deletedAssets.length > 0 && (
        <p className={styles.inspectorNotice}>
          {t("menus.result_deleted_assets", { paths: result.deletedAssets.join(", ") })}
        </p>
      )}
      {/* ★**切り詰めたことを隠さない**（F48）。bakeは数百件作ることがあるので
          200件で切っているが、黙って切ると「これで全部」に見える */}
      {(result.createdAssetsTotal > result.createdAssets.length ||
        result.deletedAssetsTotal > result.deletedAssets.length) && (
        <p className={styles.menuResultFootnote}>
          {t("menus.result_truncated", {
            shown: result.createdAssets.length + result.deletedAssets.length,
            total: result.createdAssetsTotal + result.deletedAssetsTotal,
          })}
        </p>
      )}

      {/* ★**`Assets` の外**（F48）。申告の判定には入れていないが、黙っていると
          `git status` を見るまで誰も気づかない（F44-5で実際にそうなった） */}
      {result.createdOutside.length + result.deletedOutside.length > 0 && (
        <>
          <p className={styles.menuResultBad}>
            {t("menus.result_outside", {
              paths: [...result.createdOutside, ...result.deletedOutside].join(", "),
            })}
          </p>
          <p className={styles.menuResultFootnote}>{t("menus.result_outside_note")}</p>
        </>
      )}

      {result.errors.length > 0 && (
        <ul className={styles.menuLogList}>
          {result.errors.map((e, i) => (
            <RunLogRow key={i} {...e} />
          ))}
        </ul>
      )}
    </div>
  );
}

export function MenusPanel() {
  const t = useT();
  const { selectedNode, dumpedScenePath, assetType, pendingEdits, refreshKeepingSelection } =
    useHierarchy();

  const [catalog, setCatalog] = useState<MenuItemCatalog | null>(null);
  const [outcomes, setOutcomes] = useState<Map<string, MenuOutcomeRecord>>(new Map());
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState<unknown>(null);
  const [runError, setRunError] = useState<unknown>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [result, setResult] = useState<MenuRunResult | null>(null);
  const [filter, setFilter] = useState("");

  const selectedId = selectedNode?.id ?? null;
  const scenePath = assetType === "scene" ? (dumpedScenePath ?? undefined) : undefined;

  // 蓄積した振る舞いの記録は最初に1度だけ読む（押す前の警告に使う）
  useEffect(() => {
    void (async () => {
      try {
        const res = await fetchMenuOutcomes();
        setOutcomes(new Map(res.outcomes.map((o) => [outcomeKey(o.path, o.mode), o])));
      } catch {
        // 記録が無いのは普通のこと。警告が出ないだけで一覧は使える
      }
    })();
  }, []);

  const loadCatalog = async (rebuild: boolean) => {
    if (loading) return;
    setLoading(true);
    setListError(null);
    try {
      if (!rebuild) {
        try {
          setCatalog(await fetchMenuItems());
          return;
        } catch {
          // 404（まだ一度も作っていない）。作ってから取り直す
        }
      }
      const job = await submitMenuItemsJob(selectedId ?? undefined, scenePath);
      await awaitJobDone(job.id, "menus.items_job_failed");
      setCatalog(await fetchMenuItems());
    } catch (e) {
      setListError(e);
    } finally {
      setLoading(false);
    }
  };

  const runItem = async (entry: MenuItemEntry) => {
    if (running) return;

    // 未保存の編集を黙って捨てない。メニューはシーンを作り替えることがある
    if (pendingEdits.size > 0) {
      setRunError(new UiError("menus.blocked_unsaved"));
      return;
    }

    setRunning(entry.path);
    setRunError(null);
    setResult(null);
    try {
      const job = await submitMenuRunJob(
        entry.path,
        entry.method,
        selectedId ?? undefined,
        scenePath
      );
      await awaitJobDone(job.id, "menus.job_failed");
      const runResult = await fetchMenuRunResult();
      // ★**自分のジョブの結果か確かめてから出す**（F44-2b）。
      //   結果ファイルは1本しか無く、消しているのはワーカーの中だけなので、
      //   ワーカーに届かなかった実行の後には前回のものが残っている。
      //   いまの経路（ジョブの完了を待ってから読む）では起きないが、
      //   **失敗時にも読むようにした瞬間に黙って壊れる**ので、ここで止める
      if (runResult.jobId !== job.id) {
        setRunError(new UiError("menus.result_not_mine"));
        return;
      }
      setResult(runResult);

      // 記録を取り直す（次に押す時の警告に効く）
      try {
        const res = await fetchMenuOutcomes();
        setOutcomes(new Map(res.outcomes.map((o) => [outcomeKey(o.path, o.mode), o])));
      } catch {
        // 記録が読めなくても実行は終わっている
      }

      // シーンが変わったなら、ツリーと選択中のInspectorを取り直さないと見えない。
      // ルートが増減しなくても、選択中のオブジェクトだけが書き換わることがある
      // （Setup Outfit。これを見ていなかったので、実行後も前の中身を出していた）。
      // **保存されていないので、取り直しは今のUnityの中身を読むだけ**
      if (
        runResult.sceneDirty ||
        runResult.addedSceneRoots.length > 0 ||
        runResult.removedSceneRoots.length > 0
      ) {
        await refreshKeepingSelection();
      }
    } catch (e) {
      setRunError(e);
    } finally {
      setRunning(null);
    }
  };

  // ★開いたら一覧を出す（「Build the list」を押させていた）。作ってあれば読むだけ、
  //   無ければ作る。選んだ物が変わったら、少し待って作り直す（以前は赤い枠で作り直しを求めた）。
  //   パネルはタブを切り替えると外れるので、ここに来るのは見えているときだけ
  const loadCatalogRef = useRef(loadCatalog);
  useEffect(() => {
    loadCatalogRef.current = loadCatalog;
  });
  useEffect(() => {
    const timer = window.setTimeout(() => void loadCatalogRef.current(false), 0);
    return () => window.clearTimeout(timer);
  }, []);
  const staleNow = catalog ? isTargetStale(catalog, selectedId) : false;
  useEffect(() => {
    if (!staleNow || running !== null) return;
    const timer = window.setTimeout(() => void loadCatalogRef.current(true), 800);
    return () => window.clearTimeout(timer);
  }, [staleNow, selectedId, running]);

  const q = normalizeForSearch(filter.trim());
  // デバッグ・テスト用の項目は後ろへ（先頭に並んでいて、普段使う項目が埋もれていた）
  const all = [...(catalog?.items ?? [])].sort(
    (a, b) => Number(isDevItem(a.path)) - Number(isDevItem(b.path)),
  );
  const filtered = q
    ? all.filter(
        (e) =>
          normalizeForSearch(e.path).includes(q) ||
          normalizeForSearch(e.assembly).includes(q)
      )
    : all;

  const stale = catalog ? isTargetStale(catalog, selectedId) : false;
  // 一覧を作った時のモードと、今これから実行するモードが違う（7.5）。
  // **`enabled` も `checkedNow` も別のモードで測った値**になっている
  const modeStale =
    catalog?.currentMode !== undefined && catalog.currentMode !== catalog.mode;

  // ---------------------------------------------------------------------
  // ★**記録はモードごとに別（`menus/outcomes.ts`）。**
  //
  // 設計としては正しい（同じ項目でもモードで起きることが違うので、
  // 混ぜたら記録の意味が無くなる）。ただし副作用として、
  // **モードを切り替えた瞬間に警告バッジが全部消える**。
  // 「Play Modeに入る」「アセットを作る」の印が消えるので、
  // 画面は前より安全そうに見える——実際には**より危ない**のに。
  //
  // 行ごとに「未記録」を出すと100件全部に付いて読めなくなるので、
  // 上に1行だけ、他のモードの記録が在ることを添える
  // ---------------------------------------------------------------------
  const thisModeRecords = catalog
    ? [...outcomes.values()].filter((o) => o.mode === catalog.mode).length
    : 0;
  const otherModeRecords = catalog
    ? [...outcomes.values()].filter((o) => o.mode !== catalog.mode).length
    : 0;
  const noRecordsHere = catalog !== null && thisModeRecords === 0 && otherModeRecords > 0;

  return (
    <div className={styles.dockPanelBody}>
      <div className={styles.menuHead}>
        <span className={styles.addComponentGroup}>
          {selectedNode
            ? t("menus.target", { name: selectedNode.name })
            : t("menus.target_none")}
        </span>
        <button
          type="button"
          className={styles.inspectorMinorButton}
          disabled={loading || running !== null}
          onClick={() => void loadCatalog(true)}
        >
          {catalog ? t("menus.rebuild") : t("menus.build")}
        </button>
      </div>

      {loading && <p className={styles.addComponentGroup}>{t("menus.building")}</p>}
      {listError ? (
        <ErrorNotice error={listError} onRetry={() => void loadCatalog(true)} />
      ) : null}

      {!catalog && !loading && !listError && (
        <p className={styles.muted}>{t("menus.empty")}</p>
      )}

      {catalog && (
        <>
          {/* **一覧を作った時の選択と今の選択がずれていたら必ず言う。**
              ずれたまま押すと、押せると出ている項目が実際には拒否される */}
          {/* ずれたら自動で作り直す（下の effect）。作り直すまでの間だけ、そう言う */}
          {stale && (
            <p className={styles.addComponentGroup}>
              {selectedNode
                ? t("menus.updating_for", { name: selectedNode.name })
                : t("menus.building")}
            </p>
          )}

          {/* **モードが変わると同じ項目でも起きることが変わる。**
              batchでは黙って否定側に倒れるダイアログが、GUIでは本当に人を待つ */}
          {noRecordsHere && (
            <p className={styles.inspectorNotice}>
              {t("menus.no_records_in_mode", {
                mode: catalog.mode,
                other: otherModeRecords,
              })}
            </p>
          )}

          {modeStale && (
            <p className={styles.menuResultBad}>
              {t("menus.mode_stale", {
                listed: catalog.mode,
                current: catalog.currentMode ?? "",
              })}
            </p>
          )}

          <input
            type="text"
            data-search
            className={styles.inspectorRefFilter}
            placeholder={t("menus.filter_placeholder")}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={stopEnterPropagation}
          />

          {/* **必ず1つの器に入れて折り返させる。**
              素の span を並べると、隣り合った数字どうしが繋がって
              「2 / 10577 of them have…」のような読めない1行になる（実測で踏んだ） */}
          <div className={styles.menuMeta}>
            <span>{t("menus.count", { shown: filtered.length, total: all.length })}</span>
            {/* 検証関数の有無・落とした件数は出さない（作業する人には意味の無い裏の事情）。
                落とした件数はログパネルで追える */}
            {!catalog.checkedStateReliable && <span>{t("menus.checked_unreliable")}</span>}
          </div>

          {filtered.length === 0 ? (
            <p className={styles.muted}>{t("menus.no_match")}</p>
          ) : (
            <ul className={styles.menuList}>
              {filtered.map((entry) => {
                const outcome = outcomes.get(outcomeKey(entry.path, catalog.mode));
                return (
                  <li key={entry.path} className={styles.menuItem}>
                    <div className={styles.menuItemMain}>
                      <span className={styles.menuItemLabel}>{entry.label}</span>
                      <span className={styles.addComponentGroup}>{entry.group}</span>
                    </div>

                    <div className={styles.menuItemBadges}>
                      {entry.checkedNow && catalog.checkedStateReliable && (
                        <span className={styles.menuBadge}>{t("menus.checked")}</span>
                      )}
                      {outcome?.everEnteredPlayMode && (
                        <span className={styles.menuBadgeWarn}>
                          {t("menus.warn_play_mode")}
                        </span>
                      )}
                      {outcome?.everCreatedAssets && (
                        <span className={styles.menuBadgeWarn}>
                          {t("menus.warn_creates_assets")}
                        </span>
                      )}
                      {outcome?.everAddedSceneRoots && (
                        <span className={styles.menuBadgeWarn}>
                          {t("menus.warn_adds_roots")}
                        </span>
                      )}

                      {entry.enabled ? (
                        <RunMenuButton
                          disabled={running !== null}
                          confirm={outcome?.everEnteredPlayMode === true}
                          onRun={() => void runItem(entry)}
                        />
                      ) : (
                        <span className={styles.addComponentGroup}>
                          {t("menus.disabled")}
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}

      {running && <p className={styles.addComponentGroup}>{t("menus.running")}</p>}
      {runError ? <ErrorNotice error={runError} /> : null}
      {result && <RunResultBox result={result} />}
    </div>
  );
}
