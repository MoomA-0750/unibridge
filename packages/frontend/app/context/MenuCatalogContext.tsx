"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type {
  MenuItemCatalog,
  MenuItemEntry,
  MenuOutcomeRecord,
  MenuRunResult,
} from "@unibridge/shared";
import {
  fetchMenuItems,
  fetchMenuOutcomes,
  fetchMenuRunResult,
  submitMenuItemsJob,
  submitMenuRunJob,
  findRunningJob,
} from "@/lib/api";
import { UiError } from "@/lib/i18n";
import { awaitJobDone } from "@/lib/jobs";
import { useHierarchy } from "./HierarchyContext";

// ---------------------------------------------------------------------------
// メニュー項目の一覧と実行。上部のメニューバーと Menus パネルで共有する。
//
// 一覧の中身は「今なにを選んでいるか」で変わる（検証関数が Selection を読む）。
// 選んだ物が変わったら、少し待って作り直す。2か所で別々に持つと、同じ作り直しが
// 2回走るので、ここに1つだけ置く。
// ---------------------------------------------------------------------------

/** 開発者向けの項目か（パスのどこかに Debug / Test などが入っている） */
export function isDevItem(path: string): boolean {
  return path.split("/").some((seg) => /^(debug|test|tests|develop|development|dev)\b/i.test(seg.trim()));
}

export function isTargetStale(catalog: MenuItemCatalog, currentId: string | null): boolean {
  return (catalog.targetId || "") !== (currentId ?? "");
}

export function outcomeKey(path: string, mode: string): string {
  return `${mode}\t${path}`;
}

type MenuCatalogValue = {
  catalog: MenuItemCatalog | null;
  outcomes: Map<string, MenuOutcomeRecord>;
  loading: boolean;
  listError: unknown;
  runError: unknown;
  /** 実行中の項目のパス */
  running: string | null;
  /** 直近の実行結果（メニューバーから走らせたものも、パネルから走らせたものも） */
  result: MenuRunResult | null;
  clearResult: () => void;
  loadCatalog: (rebuild: boolean) => Promise<void>;
  /** `targetId` を渡すと、その GameObject を選んだものとして実行する（行のボタンから） */
  /** `quietIfClean`: 何も問題が無く、シーンの物も増減しなければ結果を出さない（行のボタンから呼ぶもの） */
  runItem: (entry: MenuItemEntry, targetId?: string, opts?: { quietIfClean?: boolean }) => Promise<void>;
  selectedId: string | null;
  /** 一覧を見ている（Menus パネル・開いているメニュー）。見ている数を数え、戻す関数を返す */
  watch: () => () => void;
};

const MenuCatalogContext = createContext<MenuCatalogValue | null>(null);

export function useMenuCatalog(): MenuCatalogValue {
  const v = useContext(MenuCatalogContext);
  if (!v) throw new Error("useMenuCatalog must be used inside MenuCatalogProvider");
  return v;
}

export function MenuCatalogProvider({ children }: { children: React.ReactNode }) {
  const { selectedNode, dumpedScenePath, assetType, pendingEdits, refreshKeepingSelection } =
    useHierarchy();

  const [catalog, setCatalog] = useState<MenuItemCatalog | null>(null);
  const [outcomes, setOutcomes] = useState<Map<string, MenuOutcomeRecord>>(new Map());
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState<unknown>(null);
  const [runError, setRunError] = useState<unknown>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [result, setResult] = useState<MenuRunResult | null>(null);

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

  /** メニューの実行のジョブを最後まで追って、結果を出す（ページを更新したあとの追い直しにも使う） */
  const followRun = async (jobId: string, path: string, quietIfClean = false) => {
    setRunning(path);
    try {
      await awaitJobDone(jobId, "menus.job_failed");
      const runResult = await fetchMenuRunResult();
      // ★**自分のジョブの結果か確かめてから出す**（F44-2b）。
      //   結果ファイルは1本しか無く、消しているのはワーカーの中だけなので、
      //   ワーカーに届かなかった実行の後には前回のものが残っている。
      //   いまの経路（ジョブの完了を待ってから読む）では起きないが、
      //   **失敗時にも読むようにした瞬間に黙って壊れる**ので、ここで止める
      if (runResult.jobId !== jobId) {
        setRunError(new UiError("menus.result_not_mine"));
        return;
      }
      const clean =
        !runResult.failureCode &&
        !runResult.hadErrors &&
        !runResult.playModeEntered &&
        runResult.addedSceneRoots.length === 0 &&
        runResult.removedSceneRoots.length === 0;
      if (!(quietIfClean && clean)) setResult(runResult);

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

  const runItem = async (entry: MenuItemEntry, targetId?: string, opts?: { quietIfClean?: boolean }) => {
    if (running) return;

    // 未保存の編集を黙って捨てない。メニューはシーンを作り替えることがある
    if (pendingEdits.size > 0) {
      setRunError(new UiError("menus.blocked_unsaved"));
      return;
    }

    setRunning(entry.path);
    setRunError(null);
    setResult(null);
    let jobId: string;
    try {
      const job = await submitMenuRunJob(
        entry.path,
        entry.method,
        targetId ?? selectedId ?? undefined,
        scenePath
      );
      jobId = job.id;
    } catch (e) {
      setRunError(e);
      setRunning(null);
      return;
    }
    await followRun(jobId, entry.path, opts?.quietIfClean);
  };

  // ★開いたとき、ページを更新する前に始めたメニューの実行が走っていれば、その続きを出す
  //   （「実行中」を忘れてまた押せ、同じメニューが二重に走っていた。backend も同じものは積まない）
  const followRunRef = useRef(followRun);
  useEffect(() => {
    followRunRef.current = followRun;
  });
  useEffect(() => {
    let alive = true;
    void findRunningJob("menu-run").then((job) => {
      if (!alive || !job) return;
      void followRunRef.current(job.id, String(job.data.menuPath ?? job.runKey));
    });
    return () => {
      alive = false;
    };
  }, []);

  // ★開いたら一覧を出す（「Build the list」を押させていた）。作ってあれば読むだけ、
  //   無ければ作る。選んだ物が変わったら、見ている間だけ少し待って作り直す（以前は赤い枠で
  //   作り直しを求めた）
  const loadCatalogRef = useRef(loadCatalog);
  useEffect(() => {
    loadCatalogRef.current = loadCatalog;
  });
  useEffect(() => {
    const timer = window.setTimeout(() => void loadCatalogRef.current(false), 0);
    return () => window.clearTimeout(timer);
  }, []);
  // ★選んだ物が変わったときの作り直しは、**一覧を見ている間だけ**（Menus パネル・開いている
  //   メニュー）。以前は Hierarchy で選ぶたびに裏で作り直しを Unity の仕事の列に積み、
  //   選んだ物の Inspector の読み込みを待たせていた
  const [watchers, setWatchers] = useState(0);
  const watch = useCallback(() => {
    setWatchers((n) => n + 1);
    return () => setWatchers((n) => n - 1);
  }, []);
  const staleNow = catalog ? isTargetStale(catalog, selectedId) : false;
  useEffect(() => {
    if (!staleNow || running !== null || watchers === 0) return;
    const timer = window.setTimeout(() => void loadCatalogRef.current(true), 800);
    return () => window.clearTimeout(timer);
  }, [staleNow, selectedId, running, watchers]);


  const clearResult = useCallback(() => setResult(null), []);

  return (
    <MenuCatalogContext.Provider
      value={{
        catalog,
        outcomes,
        loading,
        listError,
        runError,
        running,
        result,
        clearResult,
        loadCatalog,
        runItem,
        selectedId,
        watch,
      }}
    >
      {children}
    </MenuCatalogContext.Provider>
  );
}

/** `active` の間、メニューの一覧を見ている（選んだ物が変わったら作り直させる） */
export function useWatchMenuCatalog(active: boolean): void {
  const { watch } = useMenuCatalog();
  useEffect(() => (active ? watch() : undefined), [active, watch]);
}
