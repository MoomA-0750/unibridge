"use client";

import { useUnityStatusFeed } from "@/lib/unity-status-feed";
import { latestGate } from "@/lib/latest-gate";
import { isTransientError, onReconnectSignal } from "@/lib/connection";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useLeaveWarning } from "@/lib/use-leave-warning";
import {
  fetchHierarchy,
  fetchInspector,
  fetchPrefabs,
  fetchScenes,
  fetchStructuralEditResult,
  submitAddPrefabJob,
  submitApplyEditJob,
  submitDeleteGameObjectJob,
  submitGameObjectOpJob,
  submitUndoJob,
  type UndoState,
  type GameObjectOpAction,
  type GameObjectOpOptions,
  submitHierarchyDumpJob,
  submitCreateSceneJob,
  submitInspectorDumpJob,
  submitRevertRemovedComponentJob,
  submitRevertRemovedGameObjectJob,
  fetchComponentTypes,
  submitComponentTypesJob,
  submitAddComponentJob,
  submitRemoveComponentJob,
} from "@/lib/api";
import { fetchSceneVisibility, setSceneVisibility } from "@/lib/api";
import { pathTo } from "@/lib/gizmo-math";
import { ASSETS_CHANGED_EVENT } from "@/lib/assets-changed";
import { notifyUnityContentChanged, onUnityContentChanged } from "@/lib/events";
import type {
  GameObjectNode,
  HierarchyResponse,
  ExtraScene,
  InspectorResponse,
  PrefabEntry,
  PropertyEdit,
  RemovedComponentEntry,
  RemovedGameObjectEntry,
  SceneEntry,
  StructuralEditResult,
} from "@/lib/types";
import { ARRAY_DELETE, ARRAY_INSERT } from "@/lib/types";
import type { ComponentTypeCatalog, ComponentTypeEntry } from "@unibridge/shared";
import { editKey, validateEdits } from "@/lib/inspector";
import { useAutoPreview } from "./AutoPreviewContext";
import { useHistory } from "./HistoryContext";
import { useT } from "./LocaleContext";
import { UiError, type MessageKey } from "@/lib/i18n";
import { awaitJobDone, awaitJobResult } from "@/lib/jobs";
import { OWN_COMPONENT_TYPE_IDS } from "@/lib/own-components";

// ---------------------------------------------------------------------------
// Hierarchy と Inspector が共有する状態。
//
// **パネルの中には置けない。** Inspectorを独立したパネルにしたので、
// タブを切り替えるとdockviewがパネルをアンマウントする。状態をパネルに
// 持たせたままだと、**Inspectorのタブから離れた瞬間に未保存の編集が黙って
// 消える**（`UploadContext` を外に出したのと同じ理由）。
//
// 選択中のGameObjectも同じで、これが消えると
// 「ツリーで選んだのにInspectorには何も出ない」ことになる。
//
// ついでに、**タブを行き来してもツリーを取り直さなくなった。**
// 分離する前はパネルのマウントのたびにUnityへダンプを頼んでいた。
// ---------------------------------------------------------------------------

/** idの一致するノードを木から探す。構造変更で追加されたGameObjectを選ぶのに使う */
/**
 * GameObject 自身の型ID（Unity 側 `MakeTypeId(typeof(GameObject))` と同じ形）。
 * 行のチェックは Inspector を開かずに書くので、ダンプから型IDを借りられない。
 * 食い違えば Unity 側が stale_view で断る（黙って別の物には書かない）
 */
const GAMEOBJECT_TYPE_ID = "UnityEngine.GameObject, UnityEngine.CoreModule";

/** 親からの名前の並びで探す（同じ名前が並ぶときは最初のもの） */
function findNodeByNamePath(nodes: GameObjectNode[], names: string[]): GameObjectNode | null {
  let level = nodes;
  let found: GameObjectNode | null = null;
  for (const name of names) {
    found = level.find((n) => n.name === name) ?? null;
    if (!found) return null;
    level = found.children;
  }
  return found;
}

const SELECTED_KEY = "unibridge.hierarchy.selected";
const EXPANDED_KEY = "unibridge.hierarchy.expanded";

function readSessionValue(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSessionValue(key: string, value: string): void {
  try {
    sessionStorage.setItem(key, value);
  } catch {
    // 覚えられなくても、この画面の中では保てる
  }
}

function readExpanded(): Map<string, boolean> {
  try {
    const raw = readSessionValue(EXPANDED_KEY);
    return new Map(raw ? (JSON.parse(raw) as [string, boolean][]) : []);
  } catch {
    return new Map();
  }
}

function findNodeById(nodes: GameObjectNode[], id: string): GameObjectNode | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    const hit = findNodeById(node.children, id);
    if (hit) return hit;
  }
  return null;
}

/**
 * 「Prefabで隠しているもの」の一覧の1行。
 *
 * GameObjectとコンポーネントは**同じ列に並べる**（どちらも「Prefabに実体は残って
 * いるのに、ここでは出さないと指定してあるもの」で、ユーザーから見れば同じ困りごと）。
 * ただし**戻したあとに何が起きるかが違う**ので、行には種別を必ず出す。
 */
export type RemovedRow =
  | { kind: "gameobject"; entry: RemovedGameObjectEntry }
  | { kind: "component"; entry: RemovedComponentEntry };

function useHierarchyState() {
  const t = useT();
  const [assetType, setAssetType] = useState<"scene" | "prefab">("scene");
  const [scenes, setScenes] = useState<SceneEntry[]>([]);
  /**
   * シーンの一覧を一度でも読めたか。**読む前の空配列を「シーンが無い」と言わない**
   * （読み込みが遅いと「このプロジェクトにはシーンがありません」が出ていた。実際は2つある）
   */
  const [scenesLoaded, setScenesLoaded] = useState(false);
  const [selectedScene, setSelectedScene] = useState("");
  const [prefabs, setPrefabs] = useState<PrefabEntry[]>([]);
  const [selectedPrefab, setSelectedPrefab] = useState("");
  const [roots, setRoots] = useState<GameObjectNode[] | null>(null);
  // 実際にダンプされた対象（ドロップダウンの現在値と食い違うことがあるため
  // 別管理にしている。タスク2で発見したバグ: dumpedScenePathを使わず
  // ドロップダウンの値をそのまま使うと、ページ再読み込み直後などに
  // 別シーン/Prefabを対象にしてしまいGameObjectが見つからなくなる）
  const [dumpedScenePath, setDumpedScenePath] = useState<string | null>(null);
  const [dumpedPrefabPath, setDumpedPrefabPath] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [running, setRunning] = useState(false);

  /**
   * ツリーの開閉。**「開いているIDの集合」ではなく「既定からの差分」を持つ。**
   *
   * 既定は深さ2未満だけ開いた状態（ボーン構造まで開くと実用にならない）。
   * 集合で持つと、取り直すたびに種を蒔き直すことになり、**ユーザーが
   * 自分で開いた場所が「更新」を押すたびに閉じる**。差分なら既定の規則を
   * 変えずに上書きだけを覚えられる。
   *
   * ここ（provider）に置いてあるので、タブを切り替えて戻ってきても
   * 開いたところは開いたまま。
   */
  // ★ページを更新しても開いたところを保つ（タブの中だけ。sessionStorage）。以前は更新すると畳まれた
  const [expandedOverrides, setExpandedOverrides] = useState<Map<string, boolean>>(readExpanded);
  useEffect(() => {
    writeSessionValue(EXPANDED_KEY, JSON.stringify([...expandedOverrides].slice(-500)));
  }, [expandedOverrides]);

  const isExpanded = useCallback(
    (id: string, depth: number) => expandedOverrides.get(id) ?? depth < 2,
    [expandedOverrides],
  );

  const setExpanded = useCallback((id: string, next: boolean) => {
    setExpandedOverrides((prev) => new Map(prev).set(id, next));
  }, []);

  const [selectedNode, setSelectedNode] = useState<GameObjectNode | null>(null);
  /**
   * 選んでいる物すべて（Hierarchy の複数選択。並びは選んだ順で、最後が selectedNode）。
   * Hierarchy パネルが持っていて、ここへ写す（Scene の縁取り・まとめて直す Inspector が読む）
   */
  const [selectedIds, setSelectedIdsState] = useState<string[]>([]);
  const setSelectedIds = useCallback((ids: string[]) => {
    setSelectedIdsState((prev) => (prev.length === ids.length && prev.every((x, i) => x === ids[i]) ? prev : ids));
  }, []);
  /**
   * ほかのパネル（Scene の押して選ぶ・囲んで選ぶ）からの「これらを選ぶ」。Hierarchy パネルが
   * 受けて複数選択に写す。seq は同じ物をもう一度頼んだときにも届くように
   */
  const [selectionRequest, setSelectionRequest] = useState<{ ids: string[]; seq: number } | null>(null);
  // Hierarchy の目（Scene で隠す）と、押せなくする印。シーンのファイルではなく Unity が覚える
  const [visibility, setVisibility] = useState<{ hidden: Set<string>; unpickable: Set<string> }>({
    hidden: new Set(),
    unpickable: new Set(),
  });
  const [visibilityError, setVisibilityError] = useState<unknown>(null);
  const refreshVisibility = useCallback(async () => {
    try {
      const v = await fetchSceneVisibility();
      setVisibility({ hidden: new Set(v.hidden), unpickable: new Set(v.unpickable) });
      setVisibilityError(null);
    } catch {
      // 読めなくても木は使える（目は全部開いて見える）
    }
  }, []);
  // ★選んだ物も、ページを更新したら選び直す（以前は選択が消えて Inspector が空になった）
  useEffect(() => {
    if (selectedNode) writeSessionValue(SELECTED_KEY, selectedNode.id);
  }, [selectedNode]);
  /**
   * Project で選んだアセット（プロジェクト相対のパス）。Unity と同じく、選択は「シーンの物」か
   * 「アセット」のどちらか。最後に選んだ方（selectionKind）に Inspector などが追従する。
   * ★Hierarchy の選択は消さない（未保存の編集を抱えていると、消すと編集が黙って消える）
   */
  const [selectedAssetPath, setSelectedAssetPath] = useState<string | null>(null);
  const [selectionKind, setSelectionKind] = useState<"node" | "asset" | null>(null);
  /** Project で2つ以上選んでいるときの、選んでいるアセットすべて（Inspector はまとめて直す表示にする） */
  const [selectedAssetPaths, setSelectedAssetPaths] = useState<string[]>([]);
  const selectAsset = useCallback((path: string | null) => {
    setSelectedAssetPath(path);
    setSelectedAssetPaths([]);
    setSelectionKind(path ? "asset" : null);
  }, []);
  /** Project で複数選んだ（last は最後に押した物。Inspector の見出しになる） */
  const selectAssets = useCallback((paths: string[], last: string) => {
    setSelectedAssetPath(last);
    setSelectedAssetPaths(paths.length > 1 ? paths : []);
    setSelectionKind("asset");
  }, []);
  const [inspectorDetail, setInspectorDetail] = useState<InspectorResponse | null>(null);
  /** 全部の中身を使うパネル（Properties）がいくつ開いているか */
  const fullInspectorUsersRef = useRef(0);
  const [inspectorRunning, setInspectorRunning] = useState(false);
  const [inspectorError, setInspectorError] = useState<unknown>(null);
  const [pendingEdits, setPendingEdits] = useState<Map<string, PropertyEdit>>(new Map());
  // ★未保存の編集があるまま閉じる・更新すると、黙って全部消えていた。ブラウザの「このページを離れますか」を出す
  //   （文面はブラウザが決める。保存はこちらの「保存」で）
  useLeaveWarning(pendingEdits.size > 0);

  // --- コンポーネント（L1） ---
  /** 付けられるコンポーネントの一覧。**一度取れたら使い回す**（作るのにUnityを1往復する） */
  const [componentCatalog, setComponentCatalog] = useState<ComponentTypeCatalog | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<unknown>(null);
  /** 追加・取り外し・配列の増減が走っている間（同時に走らせない） */
  const [componentBusy, setComponentBusy] = useState(false);
  const [componentNotice, setComponentNotice] = useState<string | null>(null);
  const [componentError, setComponentError] = useState<unknown>(null);
  const [componentBlockReason, setComponentBlockReason] = useState<string | null>(null);
  /** 追加直後に開いておくコンポーネントの添字（Unityが実体から取ったもの） */
  const [openComponentIndex, setOpenComponentIndex] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  // 保存前の入力チェックに引っかかった理由。APIエラーとは別物なので
  // ErrorNoticeではなく保存ボタンの近くに出す
  const [validationError, setValidationError] = useState<string | null>(null);

  // 構造的な変更（選択中のGameObjectの配下にPrefabを追加する）
  const [addPrefabPath, setAddPrefabPath] = useState("");
  const [addPrefabFilter, setAddPrefabFilter] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<unknown>(null);
  /**
   * 追加を実行しなかった理由（先に片付けてほしい前提条件）。
   * APIや実行の失敗とは別物なので、ErrorNoticeの「予期しないエラー」には流さない
   */
  const [addBlockReason, setAddBlockReason] = useState<string | null>(null);
  /** 追加の結果。「追加したが選択できなかった」も含めてそのまま出す */
  const [addNotice, setAddNotice] = useState<string | null>(null);

  // 構造的な変更（選択中のGameObjectを削除する）
  /**
   * 削除の確認待ちかどうか。**Undoが無い**（戻す手段はGitパネルだけ）ので、
   * ボタン一発では実行せず、対象名を出したうえでもう一度押させる
   */
  const [deleteConfirming, setDeleteConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<unknown>(null);
  /** 削除を実行しなかった理由（addBlockReasonと同じ扱い。異常ではない） */
  const [deleteBlockReason, setDeleteBlockReason] = useState<string | null>(null);
  /** 削除の結果。**何が起きたのか**（removalKind）まで含めて出す */
  const [deleteNotice, setDeleteNotice] = useState<string | null>(null);
  // 済んだ知らせは少しして消す（残り続けると、別の物を触っていても出たまま）。失敗と断りは残す
  useEffect(() => {
    if (deleteNotice === null) return;
    const timer = setTimeout(() => setDeleteNotice(null), 10_000);
    return () => clearTimeout(timer);
  }, [deleteNotice]);

  // 隠しているもの（Prefabの削除オーバーライド。GameObjectとコンポーネントの両方）の
  // 一覧と、1件だけ戻す操作。**ツリーには出てこないものを扱う**ので、
  // 選択の有無に関係なくツリーの下に常設する
  const [removedGameObjects, setRemovedGameObjects] = useState<RemovedGameObjectEntry[]>([]);
  const [removedComponents, setRemovedComponents] = useState<RemovedComponentEntry[]>([]);
  /** いま戻しているものの assetId（行ごとにボタンの表示を変えるため） */
  const [restoringAssetId, setRestoringAssetId] = useState<string | null>(null);
  const [restoreNotice, setRestoreNotice] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState<unknown>(null);
  /** 戻す操作を実行しなかった理由（addBlockReason / deleteBlockReason と同じ扱い） */
  const [restoreBlockReason, setRestoreBlockReason] = useState<string | null>(null);

  /** 巻き戻したあとの取り直しの状態（成功・失敗とも履歴パネルではなくここに出す） */
  const [revertReloading, setRevertReloading] = useState(false);
  const [revertNotice, setRevertNotice] = useState<string | null>(null);
  const [revertError, setRevertError] = useState<unknown>(null);
  /**
   * すでに取り直した巻き戻しの連番（同じ合図で二度ダンプしない）。
   * 描画には関わらないのでstateではなくrefで持つ
   */
  const handledRevertSeq = useRef(0);

  const { requestRecapture } = useAutoPreview();
  // 書き込む操作のたびに履歴が1件増えるので、履歴パネルに取り直させる。
  // 巻き戻し（履歴パネルから実行される）のあとは、ここでツリーを取り直す
  const { bumpHistory, lastRevert } = useHistory();

  // --- シーンの新規作成 ---------------------------------------------------
  /** 作っている最中か */
  const [sceneCreating, setSceneCreating] = useState(false);
  const [sceneCreateError, setSceneCreateError] = useState<unknown>(null);
  const [sceneCreateNotice, setSceneCreateNotice] = useState<string | null>(null);

  const loadScenes = useCallback(async () => {
    try {
      const res = await fetchScenes();
      setScenes(res.scenes);
      setScenesLoaded(true);
      setSelectedScene((prev) => prev || res.scenes[0]?.assetPath || "");
    } catch (e) {
      setError(e);
    }
  }, []);

  const loadPrefabs = useCallback(async () => {
    try {
      const res = await fetchPrefabs();
      setPrefabs(res.prefabs);
      setSelectedPrefab((prev) => prev || res.prefabs[0]?.assetPath || "");
    } catch (e) {
      setError(e);
    }
  }, []);

  /**
   * ダンプの結果を画面に反映する。
   *
   * **「隠しているものの一覧」もここで必ず一緒に更新する。** ツリーと別々に
   * 更新すると、追加・削除・巻き戻しのあとに一覧だけ古いまま残り、
   * すでに戻したものが並んでいる（＝画面が嘘をつく）ことになる。
   * 一覧はUnityのダンプに相乗りしているので、同じ瞬間の状態が必ず入っている
   */
  /** 重ねて開いているシーン（その物は roots の後ろに並べる。選ぶ・動かすなどはアクティブなシーンと同じに扱う） */
  const [extraScenes, setExtraScenes] = useState<ExtraScene[]>([]);
  const applyHierarchy = useCallback((tree: HierarchyResponse) => {
    const extras = tree.extraScenes ?? [];
    setRoots(extras.length ? [...tree.roots, ...extras.flatMap((x) => x.roots)] : tree.roots);
    setExtraScenes(extras.map((x) => ({ path: x.path, name: x.name, dirty: x.dirty, firstRootId: x.roots[0]?.id ?? "" })));
    setDumpedScenePath(tree.scenePath || null);
    setDumpedPrefabPath(tree.prefabPath || null);
    setRemovedGameObjects(tree.removedGameObjects ?? []);
    setRemovedComponents(tree.removedComponents ?? []);
  }, []);

  /** 取得できたら、そのツリーがどこ由来かを返す（呼び出し側が取得元の変化を見るため） */
  const loadHierarchy = useCallback(async (): Promise<{
    scenePath: string | null;
    prefabPath: string | null;
    tree: HierarchyResponse;
  } | null> => {
    try {
      const res = await fetchHierarchy();
      applyHierarchy(res);
      return { scenePath: res.scenePath || null, prefabPath: res.prefabPath || null, tree: res };
    } catch {
      // まだダンプされていない場合は404。エラー扱いにはしない（初回は当然未生成）
      setRoots(null);
      setRemovedGameObjects([]);
      setRemovedComponents([]);
      return null;
    }
  }, [applyHierarchy]);

  /**
   * 初回だけ取りに行く。**providerはページを開いた時点で立つ**ので、
   * ここで自動的に取ると、Hierarchyパネルを閉じているレイアウトでも
   * 常駐Unityを起こしにいくことになる。取りに行くきっかけは
   * 「ツリーが表示されたこと」のままにしておく（`HierarchyPanel` が呼ぶ）。
   *
   * 2回目以降は何もしない。パネルはタブを切り替えるたびに
   * アンマウントされるので、呼ぶたびに取り直すと**タブを行き来しただけで
   * Unityが何度も走る**（分離する前は実際にそうなっていた）。
   */
  // ★ファイルの取り込み・複製が終わったら、シーンとプレハブの一覧を取り直す
  //   （FileBrowser が知らせる。アバターを取り込んだのに「No prefabs found」のままだった）
  useEffect(() => {
    const onChanged = () => {
      void loadScenes();
      void loadPrefabs();
    };
    window.addEventListener(ASSETS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(ASSETS_CHANGED_EVENT, onChanged);
  }, [loadScenes, loadPrefabs]);

  const loadedRef = useRef(false);
  const ensureLoaded = useCallback(() => {
    if (loadedRef.current) return;
    loadedRef.current = true;
    void loadScenes();
    void loadPrefabs();
    void loadHierarchy();
  }, [loadScenes, loadPrefabs, loadHierarchy]);

  /**
   * 空のシーンを作る。
   *
   * **`-createProject` で作ったプロジェクトにはシーンが1枚も無い**ので、
   * ここが無いとHierarchyもプレビューもアップロードも使えないまま詰む。
   *
   * 作ったら一覧を取り直し、**そのシーンを選んでダンプまでやる**
   * （作っただけで何も表示が変わらないと、成功したのか分からない）。
   */
  const createScene = async (scenePath: string) => {
    if (sceneCreating) return;
    setSceneCreating(true);
    setSceneCreateError(null);
    setSceneCreateNotice(null);
    try {
      const job = await submitCreateSceneJob(scenePath);
      await awaitJobDone(job.id, "hierarchy.scene.create_failed");
      await loadScenes();
      setAssetType("scene");
      setSelectedScene(scenePath);

      const dumpJob = await submitHierarchyDumpJob(scenePath);
      await awaitJobDone(dumpJob.id, "hierarchy.job.hierarchy_dump_failed");
      applyHierarchy(await fetchHierarchy());
      clearSelection();
      setSceneCreateNotice(t("hierarchy.scene.created", { path: scenePath }));
    } catch (e) {
      setSceneCreateError(e);
    } finally {
      setSceneCreating(false);
      // 失敗しても履歴には残る（何も書かれていないことの記録になる）
      bumpHistory();
    }
  };

  /**
   * ツリーを Unity から取り直す。`quiet` なら「取得中」を出さない（書いたあとの読み直しなど、
   * 押した人が待つものではない取り直し。★出すと一覧が一瞬下がり、続けて押すときに邪魔だった）
   */
  const refresh = async (quiet = false, reloadLists = !quiet) => {
    // 取得元が変わったかを見るために、取り直す前の値を控えておく
    const prevScene = dumpedScenePath;
    const prevPrefab = dumpedPrefabPath;
    // シーンとプレハブの一覧も取り直す（開いたときに1回読むだけだと、取り込んだ衣装の
    // プレハブが「見つからない」のままだった）。
    // ★書いたあとの読み直し（quiet）では取り直さない。編集のたびに Assets 全体を2回たどっていた。
    //   ファイルが増えたときは ASSETS_CHANGED_EVENT で取り直す
    if (reloadLists) {
      void loadScenes();
      void loadPrefabs();
    }

    if (!quiet) setRunning(true);
    setError(null);

    try {
      const job =
        assetType === "prefab"
          ? await submitHierarchyDumpJob(undefined, selectedPrefab || undefined)
          : await submitHierarchyDumpJob(selectedScene || undefined);
      // ログ行はbackendが集約バスへ流している（ログパネルで読める）。
      // **ここで購読していなかったのがS5の発端**で、Unityの起動に失敗すると
      // 「詳細は…を参照」とだけ出て抜粋がどこにも出なかった。
      // **待ち方は共通のものに寄せた**（`lib/jobs.ts`）——写しを置いていた頃は、
      // 接続が一瞬切れただけで「失敗」として扱っていた
      await awaitJobDone(job.id, "hierarchy.job.hierarchy_dump_failed");
      const loaded = await loadHierarchy();

      // **取得元が変わったら選択を解除する。**
      // シーンで選んだままPrefabに切り替えると、Inspectorには表示中のツリーに
      // 存在しないGameObjectが残り、その存在しない対象に対して追加・削除の
      // ボタンが出てしまう（識別子の形式が違うので実行すれば必ず失敗する）
      // ★開いた直後（まだ何も出していない）は比べない。取り直しの途中で選んだ物が、
      //   「取得元が変わった」と見なされて外れ、Inspector が出なかった
      if (
        loaded &&
        (prevScene || prevPrefab) &&
        (loaded.scenePath !== prevScene || loaded.prefabPath !== prevPrefab)
      ) {
        clearSelection();
      }
      return loaded?.tree ?? null;
    } catch (e) {
      setError(e);
      return null;
    } finally {
      if (!quiet) setRunning(false);
    }
  };

  /** 選んでいる物を切り替えたら、Unity の Inspector の絵も撮り直させる */
  const selectedIdRef = useRef<string | null>(null);
  useEffect(() => {
    selectedIdRef.current = selectedNode?.id ?? null;
  });
  /** Inspector の問い合わせの番号札。いちばん新しいものだけが中身・実行中・エラーを書き換える */
  const [inspectorGate] = useState(latestGate);
  /** targetIdのInspectorをUnity経由で取得しなおす（選択時・保存後の両方で使う） */
  /** `seq` は呼び出し側が先に取った番号（実行中・エラーを自分の番号で決めたいとき） */
  const runInspectorDump = async (targetId: string, seq = inspectorGate.next()) => {
    // ★全部（785 個のプロパティと候補の一覧）が要るのは Properties パネルを開いているときだけ。
    //   ほかは上の部分だけを取る（衣装のメッシュで 1〜3 秒 → 数十ms。その間 Unity がほかを待たせていた）
    const job = await submitInspectorDumpJob(
      targetId,
      dumpedScenePath ?? undefined,
      dumpedPrefabPath ?? undefined,
      fullInspectorUsersRef.current === 0,
      OWN_COMPONENT_TYPE_IDS,
    );
    await awaitJobDone(job.id, "hierarchy.job.inspector_failed");
    const detail = await fetchInspector();
    // ★A を選んですぐ B を選ぶと、A の返事（backend は「最後にダンプしたもの」を返す）が
    //   B の後に届き、B を選んだまま A の中身を出していた。編集もそのまま B の id に送られた。
    //   今選んでいる物の、いちばん新しい問い合わせの返事だけを使う（2026-11-15）
    if (!inspectorGate.isLatest(seq) || selectedIdRef.current !== targetId || detail.id !== targetId) return;
    setInspectorDetail(detail);
  };

  /**
   * Properties パネルが開いている間、全部の中身を取るようにする（戻り値で解除）。
   * 開いた時点の中身が上の部分だけなら、全部を取り直す
   */
  const registerFullInspector = () => {
    fullInspectorUsersRef.current += 1;
    return () => {
      fullInspectorUsersRef.current -= 1;
    };
  };
  const reloadFullInspector = async () => {
    if (!selectedNode) return;
    setInspectorRunning(true);
    const seq = inspectorGate.next();
    const p = runInspectorDump(selectedNode.id, seq);
    try {
      await p;
    } catch (e) {
      if (inspectorGate.isLatest(seq)) setInspectorError(e);
    } finally {
      if (inspectorGate.isLatest(seq)) setInspectorRunning(false);
    }
  };

  /**
   * ★つながらない間に選んだ物の中身を取り損ねたら、つながり直したとき（backend が応えた・表に戻った）に
   *   自分で取り直す。取り直さないと Inspector の見出しが仮の表示（Tag・Layer が空）のまま残った
   */
  const inspectorRetryAtRef = useRef(0);
  const inspectorTransient = !!inspectorError && isTransientError(inspectorError) && !!selectedNode;
  const retryInspectorAfterReconnect = () => {
    if (!selectedNode || Date.now() - inspectorRetryAtRef.current < 1500) return;
    inspectorRetryAtRef.current = Date.now();
    const id = selectedNode.id;
    setInspectorRunning(true);
    const seq = inspectorGate.next();
    const p = runInspectorDump(id, seq);
    const latest = () => inspectorGate.isLatest(seq);
    p.then(
      () => latest() && setInspectorError(null),
      (e) => latest() && setInspectorError(e),
    ).finally(() => latest() && setInspectorRunning(false));
  };
  useUnityStatusFeed(
    (st) => {
      if (st) retryInspectorAfterReconnect();
    },
    { enabled: inspectorTransient },
  );
  useEffect(() => {
    if (!inspectorTransient) return;
    return onReconnectSignal(retryInspectorAfterReconnect);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inspectorTransient, selectedNode?.id]);

  /**
   * Unity の Undo／Redo（Ctrl+Z／Ctrl+Y・Edit メニュー）。戻したらシーンは保存され（Unity 側）、
   * ここでツリー・Inspector・プレビューを読み直す。戻した操作の名前を返す（無ければ空）
   */
  const undoRedo = async (action: "undo" | "redo"): Promise<string | null> => {
    if (pendingEdits.size > 0) {
      setToggleActiveError(new UiError("hierarchy.unsaved.add", { count: pendingEdits.size }));
      return null;
    }
    setToggleActiveError(null);
    try {
      const job = await submitUndoJob(
        action,
        dumpedPrefabPath ? undefined : (dumpedScenePath ?? undefined),
        t(action === "undo" ? "undo.job_undo" : "undo.job_redo"),
      );
      const res = await awaitJobResult<UndoState>(job.id, "undo.failed");
      if (res?.did) {
        await refreshKeepingSelection(true);
        notifyUnityContentChanged("hierarchy");
        requestRecapture(dumpedScenePath || undefined);
      }
      return res?.did ?? "";
    } catch (e) {
      setToggleActiveError(e);
      return null;
    } finally {
      bumpHistory();
    }
  };
  /** 次に戻す・やり直す操作の名前（Edit メニューに出す） */
  const fetchUndoState = async (): Promise<UndoState | null> => {
    try {
      const job = await submitUndoJob("state", dumpedPrefabPath ? undefined : (dumpedScenePath ?? undefined));
      return await awaitJobResult<UndoState>(job.id, "undo.failed");
    } catch {
      return null;
    }
  };

  /** GameObject の名前を変える（Hierarchy の F2。Inspector の名前の欄と同じ書き方） */
  const renameNode = async (node: GameObjectNode, name: string) => {
    if (!name || name === node.name) return;
    if (pendingEdits.size > 0) {
      setToggleActiveError(new UiError("hierarchy.unsaved.add", { count: pendingEdits.size }));
      return;
    }
    setToggleActiveError(null);
    try {
      const job = await submitApplyEditJob(
        node.id,
        [{ componentIndex: -1, expectedTypeId: GAMEOBJECT_TYPE_ID, path: "m_Name", type: "String", value: name }],
        dumpedScenePath ?? undefined,
        dumpedPrefabPath ?? undefined,
        t("hierarchy.rename.job", { name: node.name }),
      );
      await awaitJobDone(job.id, "hierarchy.job.save_failed");
      await refreshKeepingSelection(true);
      notifyUnityContentChanged("hierarchy");
    } catch (e) {
      setToggleActiveError(e);
    } finally {
      bumpHistory();
    }
  };

  /**
   * Unityの中身がこちらの知らないところで変わった後に、ツリーと**選択中の
   * Inspectorの両方**を取り直す（メニュー実行の後に使う）。
   *
   * ツリーだけ取り直すと、Setup Outfit のように選択中のオブジェクト自体を
   * 書き換えるメニューの後で、Inspectorが実行前の中身を出し続ける
   * （コンポーネントが3つあるのに Transform だけ、と画面が嘘をつく）。
   * 未保存の編集があるときは選び直さない（選び直すと編集が消える）
   */
  const refreshKeepingSelection = async (afterSave = false) => {
    const keepId = selectedNode?.id ?? null;
    // ★Play に入る・抜けると id が変わる（Play 中は複製の id）。id で見つからなければ、
    //   親からの名前の並びで探し直す。それでも無ければ選択を外す（古い id のまま残すと、
    //   Inspector がそれを差して「見つかりません」になり続けた）
    const keepPath = keepId && roots ? pathTo(roots, keepId)?.map((n) => n.name) ?? null : null;
    // 読み直した木をそのまま使う（以前は同じ 1MB 超の木をもう一度取りに行っていた）
    const tree = await refresh(true);
    // 保存した直後は編集を捨て終えているが、このクロージャの pendingEdits は古い
    if (!keepId || (!afterSave && pendingEdits.size > 0) || !tree) return;
    try {
      const sameId = findNodeById(tree.roots, keepId);
      const node = sameId ?? (keepPath ? findNodeByNamePath(tree.roots, keepPath) : null);
      if (sameId) {
        // ★同じ物なら選び直さない。選び直すと Inspector がいったん空になり、Unity の描画に
        //   戻ってから自前の見出しが出直すので、取り直すたびに画面がちらついた。
        //   今の中身を出したまま、届いたら差し替える
        setSelectedNode(sameId);
        if (afterSave) setPendingEdits(new Map());
        await runInspectorDump(sameId.id);
      } else if (node) await selectNode(node);
      else clearSelection();
    } catch {
      // ツリーが読めなければ refresh 側がエラーを出している
    }
  };

  // --- ツリーの行で有効/無効を切り替える ------------------------------------
  /** 書き込み待ちの切り替え（行の id → 押した後の値）。ツリーの表示はこちらを優先する */
  const [activeOverrides, setActiveOverrides] = useState<Map<string, boolean>>(new Map());
  const [toggleActiveError, setToggleActiveError] = useState<unknown>(null);
  /** 書き込みは1件ずつ順に（ジョブは直列なので並べても速くならない）。押すのは待たせない */
  const toggleChainRef = useRef<Promise<void>>(Promise.resolve());
  const togglePendingRef = useRef(0);
  /** 最新の取り直しを呼ぶ（チェーンの中では古いクロージャになるため） */
  const afterToggleRef = useRef<() => Promise<void>>(async () => {});

  /** ツリーに、書き込み待ちの切り替えを重ねた値（行のチェックはこちらを見る） */
  // 描くときに呼ぶので、中身が変わったときだけ作り直す（useHierarchyPick はこれの入れ替わりで描き直す）
  const isActiveShown = useCallback(
    (node: GameObjectNode) => activeOverrides.get(node.id) ?? node.active,
    [activeOverrides],
  );

  /**
   * 行のチェックで GameObject の有効/無効を切り替えて保存する。
   *
   * 改変では元の服を何点も隠す（Plum なら8点）。Unity の Hierarchy と同じく行で1手にする。
   * 書く経路は Inspector と同じ（componentIndex -1 の m_IsActive）。
   * ★押したらその場でチェックを変え、書き込みと読み直しは裏で順に行う。続けて押しても待たせない
   *   （1件ごとに約 0.5 秒待たされ、そのたびに「取得中」で一覧が下がっていた）。
   *   失敗したら Unity から読み直した値に戻る
   * **未保存の編集があれば切り替えない**（取り直しで編集が消える）
   */
  const toggleActive = async (node: GameObjectNode) => {
    if (pendingEdits.size > 0) {
      setToggleActiveError(new UiError("hierarchy.unsaved.add", { count: pendingEdits.size }));
      return;
    }
    const next = !(activeOverrides.get(node.id) ?? node.active);
    setActiveOverrides((prev) => new Map(prev).set(node.id, next));
    setToggleActiveError(null);
    togglePendingRef.current += 1;
    const scenePath = dumpedScenePath ?? undefined;
    const prefabPath = dumpedPrefabPath ?? undefined;
    const label = t(next ? "hierarchy.active.job_on" : "hierarchy.active.job_off", { name: node.name });
    toggleChainRef.current = toggleChainRef.current.then(async () => {
      try {
        const job = await submitApplyEditJob(
          node.id,
          [
            {
              componentIndex: -1,
              expectedTypeId: GAMEOBJECT_TYPE_ID,
              path: "m_IsActive",
              type: "Boolean",
              value: next ? "True" : "False",
            },
          ],
          scenePath,
          prefabPath,
          label,
        );
        await awaitJobDone(job.id, "hierarchy.job.save_failed");
        if (selectedIdRef.current === node.id) notifyUnityContentChanged("hierarchy");
      } catch (e) {
        setToggleActiveError(e);
      } finally {
        bumpHistory();
        togglePendingRef.current -= 1;
        // 続けて押している間は読み直さない（最後の1件のあとにまとめて）
        if (togglePendingRef.current === 0) {
          try {
            await afterToggleRef.current();
          } finally {
            // 読み直した木が正しい値を持っている（失敗したものは元に戻る）
            if (togglePendingRef.current === 0) setActiveOverrides(new Map());
          }
        }
      }
    });
    await toggleChainRef.current;
  };



  /**
   * 複数の GameObject の有効・無効をまとめて揃える。1回の仕事・1回の保存で済ませる
   * （1件ずつ書くと、1件ごとにシーンを保存して約 2 秒ずつかかった）。Prefab モードは 1 件ずつ
   */
  const setActiveMany = async (nodes: GameObjectNode[], value: boolean) => {
    const todo = nodes.filter((n) => (activeOverrides.get(n.id) ?? n.active) !== value);
    if (todo.length === 0) return;
    if (dumpedPrefabPath || todo.length === 1) {
      for (const n of todo) void toggleActive(n);
      return;
    }
    if (pendingEdits.size > 0) {
      setToggleActiveError(new UiError("hierarchy.unsaved.add", { count: pendingEdits.size }));
      return;
    }
    setActiveOverrides((prev) => {
      const m = new Map(prev);
      for (const n of todo) m.set(n.id, value);
      return m;
    });
    setToggleActiveError(null);
    togglePendingRef.current += 1;
    const scenePath = dumpedScenePath ?? undefined;
    const label = t(value ? "hierarchy.active.job_on" : "hierarchy.active.job_off", {
      name: t("select.items", { count: todo.length }),
    });
    toggleChainRef.current = toggleChainRef.current.then(async () => {
      try {
        const job = await submitGameObjectOpJob({
          action: "set-active",
          targetIds: todo.map((n) => n.id),
          active: value,
          scenePath,
          label,
        });
        await awaitJobDone(job.id, "hierarchy.job.save_failed");
        if (selectedIdRef.current && todo.some((n) => n.id === selectedIdRef.current)) notifyUnityContentChanged("hierarchy");
      } catch (e) {
        setToggleActiveError(e);
      } finally {
        bumpHistory();
        togglePendingRef.current -= 1;
        if (togglePendingRef.current === 0) {
          try {
            await afterToggleRef.current();
          } finally {
            if (togglePendingRef.current === 0) setActiveOverrides(new Map());
          }
        }
      }
    });
    await toggleChainRef.current;
  };

  // ---------------------------------------------------------------------
  // コンポーネント（L1）
  //
  // GameObjectの追加・削除と形は同じだが、**対象がツリーではなくInspectorの中**
  // なので、取り直すのはHierarchyではなくInspectorだけでよい。
  // ---------------------------------------------------------------------

  /**
   * 付けられるコンポーネントの一覧を用意する。
   *
   * **開くたびには作り直さない。** 中身が変わるのはプロジェクトに入っている
   * パッケージが変わったときだけなので、一度取れたら使い回す
   * （作るのにUnityを1往復するため）。`force` で作り直せる。
   */
  // 同じ時に2回呼んでも作るのは1回（2つ目が「まだ作られていません」の失敗を出した）
  const catalogBusyRef = useRef(false);
  const ensureComponentCatalog = async (force = false) => {
    if (catalogBusyRef.current) return;
    if (componentCatalog && !force) return;
    catalogBusyRef.current = true;

    setCatalogLoading(true);
    setCatalogError(null);
    try {
      if (!force) {
        try {
          setComponentCatalog(await fetchComponentTypes());
          return;
        } catch {
          // 404（まだ一度も作っていない）。作ってから取り直す
        }
      }
      const job = await submitComponentTypesJob();
      await awaitJobDone(job.id, "hierarchy.job.component_types_failed");
      setComponentCatalog(await fetchComponentTypes());
    } catch (e) {
      setCatalogError(e);
    } finally {
      catalogBusyRef.current = false;
      setCatalogLoading(false);
    }
  };

  /**
   * 選択中のGameObjectにコンポーネントを1つ足す。
   *
   * 足した後は **Inspectorを取り直してから** 追加された添字を開く。
   * 添字はUnityが実体から `Array.IndexOf` で取ったものなので、
   * 末尾とは限らない（`[RequireComponent]` で複数生えることがある）。
   */
  const addComponent = async (entry: ComponentTypeEntry) => {
    if (!selectedNode || componentBusy) return;

    // 未保存の編集を黙って捨てない（追加・削除と同じガード）。
    // 追加後にInspectorを取り直すため、残っている変更は失われる
    if (pendingEdits.size > 0) {
      setComponentNotice(null);
      setComponentError(null);
      setComponentBlockReason(
        t("hierarchy.unsaved.add_component", { count: pendingEdits.size }),
      );
      return;
    }

    setComponentBusy(true);
    setComponentError(null);
    setComponentNotice(null);
    setComponentBlockReason(null);
    try {
      const job = await submitAddComponentJob(
        selectedNode.id,
        entry.id,
        entry.scriptGuid || undefined,
        dumpedScenePath ?? undefined,
        t("hierarchy.component.add_job_label", {
          name: selectedNode.name,
          type: entry.label,
        }),
      );
      await awaitJobDone(job.id, "hierarchy.job.add_component_failed");
      const result = await fetchStructuralEditResult();

      await runInspectorDump(selectedNode.id);
      setOpenComponentIndex(result.newComponentIndex ?? null);

      // 頼んでいないものが一緒に生えたら必ず伝える（[RequireComponent]）
      const also = result.alsoAdded ?? [];
      setComponentNotice(
        also.length > 0
          ? t("hierarchy.component.added_with", {
              type: result.componentLabel ?? entry.label,
              also: also.join(", "),
            })
          : t("hierarchy.component.added", {
              type: result.componentLabel ?? entry.label,
            })
      );

      // Reset()は呼んだが既定値が入らないことがある（拡張側が
      // 「Inspectorから足されたときだけ初期化する」と決めている場合）。
      // **黙って済ませない。** 値が入っていないことに気づけないと、
      // 動かない原因がこのコンポーネントだと分からない
      if (result.resetInvoked === false) {
        setComponentNotice((prev) =>
          `${prev ?? ""} ${t("hierarchy.component.no_reset")}`.trim()
        );
      }

      notifyUnityContentChanged("hierarchy");
      requestRecapture(dumpedScenePath || undefined);
    } catch (e) {
      setComponentError(e);
    } finally {
      setComponentBusy(false);
      bumpHistory();
    }
  };

  /**
   * 取り外しを断られた理由を1行にする。
   *
   * **backendもUnityも日本語を持たない**（コードとパラメータだけ返す）。
   * 訳すのはここ1か所。
   */
  const describeRemovalFailure = (result: StructuralEditResult): string => {
    switch (result.failureCode) {
      case "required_by":
        return t("hierarchy.component.refused_required_by", {
          type: result.componentLabel ?? "",
          by: (result.failureBy ?? []).join(", "),
        });
      case "not-removable":
        return t("hierarchy.component.refused_not_removable", {
          type: result.componentLabel ?? "",
        });
      default:
        return t("hierarchy.component.refused", {
          type: result.componentLabel ?? "",
          detail: result.failureMessage ?? "",
        });
    }
  };

  /**
   * コンポーネントを1つ取り外す。
   *
   * **取り外せるとは限らない。** 依存されている場合Unityが断り、
   * ジョブは成功したまま `ok=false` と理由のコードが返る。
   * 断られたときは**シーンは保存されていない**ので、取り直しも要らない。
   */
  const removeComponent = async (componentIndex: number, expectedTypeId: string) => {
    if (!selectedNode || componentBusy) return;

    if (pendingEdits.size > 0) {
      setComponentNotice(null);
      setComponentError(null);
      setComponentBlockReason(
        t("hierarchy.unsaved.remove_component", { count: pendingEdits.size }),
      );
      return;
    }

    setComponentBusy(true);
    setComponentError(null);
    setComponentNotice(null);
    setComponentBlockReason(null);
    try {
      const job = await submitRemoveComponentJob(
        selectedNode.id,
        componentIndex,
        expectedTypeId,
        dumpedScenePath ?? undefined,
        t("hierarchy.component.remove_job_label", {
          name: selectedNode.name,
          type: expectedTypeId.split(",")[0].split(".").pop() ?? expectedTypeId,
        }),
      );
      await awaitJobDone(job.id, "hierarchy.job.remove_component_failed");
      const result = await fetchStructuralEditResult();

      if (!result.ok) {
        // 断られた。**何も変わっていない**ので取り直さない
        setComponentNotice(describeRemovalFailure(result));
        return;
      }

      setOpenComponentIndex(null);
      await runInspectorDump(selectedNode.id);

      // Prefab由来のものを外しても**アセットからは消えていない**。
      // 「取り外しました」だけで済ませると画面が嘘をつく（GameObject側と同じ）
      setComponentNotice(
        result.removalKind === "removed-override"
          ? t("hierarchy.component.removed_override", {
              type: result.componentLabel ?? "",
              path: result.sourcePrefabPath ?? "",
            })
          : t("hierarchy.component.removed", { type: result.componentLabel ?? "" })
      );

      notifyUnityContentChanged("hierarchy");
      requestRecapture(dumpedScenePath || undefined);
    } catch (e) {
      setComponentError(e);
    } finally {
      setComponentBusy(false);
      bumpHistory();
    }
  };

  /**
   * 配列・リストの要素を1つ増やす／減らす（D15）。
   *
   * **溜めずにその場で保存する。** 要素の増減は後続の添字を全部ずらすので、
   * 他の編集と一緒に溜めると「どの時点の添字なのか」を持ち回ることになる。
   * 1操作1保存にすれば、常に「いま画面に出ている添字」で指せる。
   */
  const applyArrayOp = async (
    componentIndex: number,
    expectedTypeId: string,
    arrayPath: string,
    op: typeof ARRAY_INSERT | typeof ARRAY_DELETE,
    index?: number,
  ) => {
    if (!selectedNode || componentBusy) return;

    if (pendingEdits.size > 0) {
      setComponentNotice(null);
      setComponentError(null);
      setComponentBlockReason(
        t("hierarchy.unsaved.array_op", { count: pendingEdits.size }),
      );
      return;
    }

    setComponentBusy(true);
    setComponentError(null);
    setComponentNotice(null);
    setComponentBlockReason(null);
    try {
      const job = await submitApplyEditJob(
        selectedNode.id,
        [
          {
            componentIndex,
            expectedTypeId,
            path: arrayPath,
            type: op,
            value: index === undefined ? "" : String(index),
          },
        ],
        dumpedScenePath ?? undefined,
        dumpedPrefabPath ?? undefined,
        t("hierarchy.component.array_job_label", {
          name: selectedNode.name,
          path: arrayPath,
        }),
      );
      await awaitJobDone(job.id, "hierarchy.job.save_failed");
      await runInspectorDump(selectedNode.id);
      setComponentNotice(
        op === ARRAY_INSERT
          ? t("hierarchy.component.array_inserted")
          : t("hierarchy.component.array_deleted", { index: index ?? 0 })
      );
      notifyUnityContentChanged("hierarchy");
      requestRecapture(dumpedScenePath || undefined);
    } catch (e) {
      setComponentError(e);
    } finally {
      setComponentBusy(false);
      bumpHistory();
    }
  };

  /**
   * 選択中のGameObjectの配下にPrefabを追加する（構造的な変更）。
   *
   * 値の編集と決定的に違うのは、**追加されたGameObjectは操作前には
   * 指しようがない**こと。idは結果として受け取り、Hierarchyを取り直してから
   * そのidでノードを探して選択する（楽観的更新はしない）。
   */
  /**
   * プレハブを置く。引数を省くと、選択欄のプレハブを選んでいる物の下に置く。
   * メニュー（「＋」・行の右クリック）からは、置く物と置き先を直接渡す
   * （選択欄の state は、呼んだ時点ではまだ変わっていない）
   */
  const addPrefabUnderSelected = async (
    pathOverride?: string,
    parentOverride?: GameObjectNode | null,
  ) => {
    const addPrefabPathNow = pathOverride ?? addPrefabPath;
    const parentNode = parentOverride !== undefined ? parentOverride : selectedNode;
    // **何も選んでいなければ一番上（シーンのルート／Prefabのルート）に置く。**
    // 改変はアバターのPrefabを空のシーンへ置くところから始まるので、
    // 「選んだものの配下」しか無いと最初の1体が置けない
    if (!addPrefabPathNow || adding) return;
    if (!parentNode && !dumpedScenePath && !dumpedPrefabPath) return;

    // 未保存の編集を黙って捨てない。追加すると選択が移りInspectorを取り直すため、
    // ここで残っている変更は失われる
    if (pendingEdits.size > 0) {
      setAddNotice(null);
      setAddError(null);
      setAddBlockReason(
        t("hierarchy.unsaved.add", { count: pendingEdits.size }),
      );
      return;
    }

    setAdding(true);
    setAddError(null);
    setAddNotice(null);
    setAddBlockReason(null);
    try {
      const prefabName = addPrefabPathNow.split("/").pop() ?? addPrefabPathNow;
      const job = await submitAddPrefabJob(
        // "" はルート（シーンでもPrefabでも同じ意味にしてある）
        parentNode?.id ?? "",
        addPrefabPathNow,
        dumpedScenePath ?? undefined,
        dumpedPrefabPath ?? undefined,
        parentNode
          ? t("hierarchy.add.job_label", { parent: parentNode.name, prefab: prefabName })
          : t("hierarchy.add.job_label_root", { prefab: prefabName }),
      );
      await awaitJobDone(job.id, "hierarchy.job.add_prefab_failed");

      const result = await fetchStructuralEditResult();

      // 構造が変わっているので、表示中のツリーは必ず作り直す。
      // **Unityにダンプし直させるところまでやる**（`GET /api/hierarchy` は
      // 最後にダンプされたJSONを読むだけなので、これが無いと追加前のツリーが
      // 返り、追加したGameObjectが「見つからない」ことになる）
      const dumpJob = await submitHierarchyDumpJob(
        dumpedScenePath ?? undefined,
        dumpedPrefabPath ?? undefined,
      );
      await awaitJobDone(dumpJob.id, "hierarchy.job.hierarchy_dump_failed");
      const tree = await fetchHierarchy();
      applyHierarchy(tree);

      const added = findNodeById(tree.roots, result.newId);
      if (added) {
        setAddNotice(t("hierarchy.add.done", { name: result.newName ?? "" }));
        await selectNode(added);
      } else {
        // **別のものを選ばない。** 選択は追加先のまま残し、選べなかったことを出す
        setAddNotice(
          t("hierarchy.add.done_not_found", { name: result.newName ?? "" }),
        );
      }

      // 自動再撮影（保存と同じ扱い）。撮影の失敗は追加の成否と関係ないので待たない
      requestRecapture(tree.scenePath || undefined);
    } catch (e) {
      setAddError(e);
    } finally {
      setAdding(false);
      // 失敗した操作も履歴に残る（何も書かれていないことの記録になる）ので、
      // 成否にかかわらず取り直しの合図を出す
      bumpHistory();
    }
  };

  /**
   * 削除の結果を人間が読める1行にする。
   *
   * **「削除しました」だけでは画面が嘘をつく。** Prefab由来のGameObjectを消しても
   * Prefabアセットからは消えておらず、増えたのは「ここでは出さない」という
   * オーバーライドだけなので、同じPrefabを使う他の場所には影響しない。
   */
  const describeDeletion = (result: StructuralEditResult): string => {
    switch (result.removalKind) {
      case "added-override-removed":
        return t("hierarchy.delete.done_added_override", {
          name: result.deletedName ?? "",
        });
      case "removed-override":
        return t("hierarchy.delete.done_removed_override", {
          name: result.deletedName ?? "",
          path: result.sourcePrefabPath ?? "",
        });
      default:
        return t("hierarchy.delete.done", { name: result.deletedName ?? "" });
    }
  };

  /**
   * 選択中のGameObjectを削除する（構造的な変更）。
   *
   * 追加と対称に見えるが、**Undoが無い**のと、**消した対象は操作後には
   * 指せない**のが違う。削除後は親を選び直す（親は必ず存在する。ルートは
   * Unity側とbackendの入口の両方で断っている）。
   */
  const deleteSelected = async () => {
    if (!selectedNode || deleting) return;

    // 未保存の編集を黙って捨てない（追加と同じガード）。
    // 削除すると選択が親に移りInspectorを取り直すため、残っている変更は失われる
    if (pendingEdits.size > 0) {
      setDeleteNotice(null);
      setDeleteError(null);
      setDeleteConfirming(false);
      setDeleteBlockReason(
        t("hierarchy.unsaved.delete", { count: pendingEdits.size }),
      );
      return;
    }

    setDeleting(true);
    setDeleteConfirming(false);
    setDeleteError(null);
    setDeleteNotice(null);
    setDeleteBlockReason(null);
    try {
      const job = await submitDeleteGameObjectJob(
        selectedNode.id,
        dumpedScenePath ?? undefined,
        dumpedPrefabPath ?? undefined,
        t("hierarchy.delete.job_label", { name: selectedNode.name }),
      );
      await awaitJobDone(job.id, "hierarchy.job.delete_failed");

      const result = await fetchStructuralEditResult();

      // 構造が変わっているので、Unityにダンプし直させてからツリーを作り直す
      // （`GET /api/hierarchy` は最後にダンプされたJSONを読むだけ）
      const dumpJob = await submitHierarchyDumpJob(
        dumpedScenePath ?? undefined,
        dumpedPrefabPath ?? undefined,
      );
      await awaitJobDone(dumpJob.id, "hierarchy.job.hierarchy_dump_failed");
      const tree = await fetchHierarchy();
      applyHierarchy(tree);

      setDeleteNotice(describeDeletion(result));

      if (!result.hadParent) {
        // シーンのルート直下を消した場合。選ぶ先が無いのは**異常ではない**ので、
        // 「見つからなかった」とは書かずに選択なしへ戻す
        clearSelection();
      } else {
        // 消した対象はもう選べないので親へ移る。
        // **見つからなければ別のものを選ばない**（追加のときと同じ方針）
        const parent = findNodeById(tree.roots, result.parentId);
        if (parent) {
          await selectNode(parent);
        } else {
          clearSelection();
          setDeleteNotice(
            t("hierarchy.delete.done_no_parent", {
              message: describeDeletion(result),
            }),
          );
        }
      }

      // 自動再撮影（保存・追加と同じ扱い）。撮影の失敗は削除の成否と関係ないので待たない
      requestRecapture(tree.scenePath || undefined);
    } catch (e) {
      setDeleteError(e);
    } finally {
      setDeleting(false);
      bumpHistory();
    }
  };

  /**
   * GameObject の操作（空の作成・複製・貼り付け・動かす。Unity のショートカット）。
   * 終わったらツリーを読み直し、できた物（複数なら最初の物）を選ぶ。できた物の id を返す（失敗は null）。
   * Prefab モードはまだ（断る）。未保存の編集があればやらない（読み直しで消える）
   */
  const gameObjectOpChainRef = useRef<Promise<unknown>>(Promise.resolve());
  /** ★続けて押したもの（Ctrl+D のあとすぐ Ctrl+Shift+N など）は、前のものが終わってから順に行う（捨てない） */
  const gameObjectOp = (
    action: GameObjectOpAction,
    opts: GameObjectOpOptions,
    label: string,
  ): Promise<string[] | null> => {
    const next = gameObjectOpChainRef.current.then(() => gameObjectOpRef.current(action, opts, label));
    gameObjectOpChainRef.current = next.catch(() => null);
    return next;
  };
  const gameObjectOpNow = async (
    action: GameObjectOpAction,
    opts: GameObjectOpOptions,
    label: string,
  ): Promise<string[] | null> => {
    setAddNotice(null);
    setAddError(null);
    setAddBlockReason(null);
    if (pendingEdits.size > 0) {
      setAddBlockReason(t("hierarchy.unsaved.add", { count: pendingEdits.size }));
      return null;
    }
    if (dumpedPrefabPath) {
      setAddBlockReason(t("hierarchy.gameobject_op.prefab_mode"));
      return null;
    }
    setAdding(true);
    try {
      const job = await submitGameObjectOpJob({ action, ...opts, scenePath: dumpedScenePath ?? undefined, label });
      await awaitJobDone(job.id, "hierarchy.job.gameobject_op_failed");
      const result = await fetchStructuralEditResult();
      const dumpJob = await submitHierarchyDumpJob(dumpedScenePath ?? undefined);
      await awaitJobDone(dumpJob.id, "hierarchy.job.hierarchy_dump_failed");
      const tree = await fetchHierarchy();
      applyHierarchy(tree);
      const ids = result.newIds ?? (result.newId ? [result.newId] : []);
      // できた物が見えるよう、親を開いてから選ぶ
      for (const id of ids) for (const a of (pathTo(tree.roots, id) ?? []).slice(0, -1)) setExpanded(a.id, true);
      const first = ids[0] ? findNodeById(tree.roots, ids[0]) : null;
      if (first) await selectNode(first);
      requestRecapture(tree.scenePath || undefined);
      return ids;
    } catch (e) {
      setAddError(e);
      return null;
    } finally {
      setAdding(false);
      bumpHistory();
    }
  };

  /** 順番が来たときの最新の状態で行う（チェーンの中では古いクロージャになるため） */
  const gameObjectOpRef = useRef(gameObjectOpNow);

  /**
   * 選んでいる複数の GameObject をまとめて消す（Hierarchy で複数選んで Delete）。
   * 親と子を両方選んでいたら親だけ消す（子は一緒に消える）。1件ずつ消して、最後に1回読み直す。
   * 途中で失敗したら、そこで止めて理由を出す（消えた分は読み直したツリーに出る）
   */
  const deleteMany = async (nodes: GameObjectNode[]) => {
    if (deleting || nodes.length === 0) return;
    if (pendingEdits.size > 0) {
      setDeleteNotice(null);
      setDeleteError(null);
      setDeleteBlockReason(t("hierarchy.unsaved.delete", { count: pendingEdits.size }));
      return;
    }
    const ids = new Set(nodes.map((n) => n.id));
    const top = nodes.filter((n) => !(pathTo(roots ?? [], n.id) ?? []).slice(0, -1).some((a) => ids.has(a.id)));
    setDeleting(true);
    setDeleteConfirming(false);
    setDeleteError(null);
    setDeleteNotice(null);
    setDeleteBlockReason(null);
    let done = 0;
    try {
      for (const n of top) {
        const job = await submitDeleteGameObjectJob(
          n.id,
          dumpedScenePath ?? undefined,
          dumpedPrefabPath ?? undefined,
          t("hierarchy.delete.job_label", { name: n.name }),
        );
        await awaitJobDone(job.id, "hierarchy.job.delete_failed");
        done++;
      }
    } catch (e) {
      setDeleteError(e);
    } finally {
      try {
        const dumpJob = await submitHierarchyDumpJob(dumpedScenePath ?? undefined, dumpedPrefabPath ?? undefined);
        await awaitJobDone(dumpJob.id, "hierarchy.job.hierarchy_dump_failed");
        const tree = await fetchHierarchy();
        applyHierarchy(tree);
        requestRecapture(tree.scenePath || undefined);
      } catch (e) {
        setDeleteError(e);
      }
      clearSelection();
      if (done > 0) setDeleteNotice(t("hierarchy.delete.done_many", { count: done }));
      setDeleting(false);
      bumpHistory();
    }
  };

  /**
   * 隠していたもの（GameObject／コンポーネント）を**1件だけ**戻す。
   *
   * 履歴からの巻き戻しと違って、**後の変更を巻き込まない**（あちらはファイル1本の
   * 時間を戻す）。戻せるのはPrefabに実体が残っているものだけで、一覧に出ているのも
   * それだけ。
   *
   * 一覧は前回のダンプの内容なので古いことがある。**Unity側が `assetId` で
   * 現物と突き合わせてから戻す**ので、古い一覧から押しても別のものは復活しない
   * （突き合わせに失敗したらファイルを1バイトも書かずに失敗する）。
   *
   * 戻したあとに選ぶ先は、GameObjectなら**戻ったもの自身**、コンポーネントなら
   * **それが付いたGameObject**（Inspectorに戻ってきたコンポーネントが出る）。
   * どちらも結果の `newId` として返ってくるので、ここでは区別しない。
   */
  const restoreRemoved = async (row: RemovedRow) => {
    if (restoringAssetId) return;

    // 未保存の編集を黙って捨てない（追加・削除と同じガード）。
    // 戻したものを選ぶためにInspectorを取り直すので、残っている変更は失われる
    if (pendingEdits.size > 0) {
      setRestoreNotice(null);
      setRestoreError(null);
      setRestoreBlockReason(
        t("hierarchy.unsaved.restore", { count: pendingEdits.size }),
      );
      return;
    }

    const assetId = row.entry.assetId;
    const isComponent = row.kind === "component";
    /** 戻す先の呼び名（コンポーネントは付いていたGameObject、GameObjectはインスタンス） */
    const restoreTo = isComponent
      ? (row.entry.gameObjectPath.split("/").pop() ?? row.entry.gameObjectPath)
      : row.entry.instanceName;
    const what = isComponent ? row.entry.typeName : row.entry.name;

    setRestoringAssetId(assetId);
    setRestoreNotice(null);
    setRestoreError(null);
    setRestoreBlockReason(null);
    try {
      const submit = isComponent
        ? submitRevertRemovedComponentJob
        : submitRevertRemovedGameObjectJob;
      const job = await submit(
        row.entry.instanceId,
        assetId,
        dumpedScenePath ?? undefined,
        dumpedPrefabPath ?? undefined,
        t("hierarchy.restore.job_label", { what, where: restoreTo }),
      );
      await awaitJobDone(
        job.id,
        isComponent
          ? "hierarchy.job.restore_component_failed"
          : "hierarchy.job.restore_gameobject_failed",
      );

      const result = await fetchStructuralEditResult();

      // 構造が変わっているので、Unityにダンプし直させてからツリーと一覧を作り直す
      // （`GET /api/hierarchy` は最後にダンプされたJSONを読むだけ）
      const dumpJob = await submitHierarchyDumpJob(
        dumpedScenePath ?? undefined,
        dumpedPrefabPath ?? undefined,
      );
      await awaitJobDone(dumpJob.id, "hierarchy.job.hierarchy_dump_failed");
      const tree = await fetchHierarchy();
      applyHierarchy(tree);

      const restored = result.newId ? findNodeById(tree.roots, result.newId) : null;
      const where = isComponent ? (result.restoredOnName || restoreTo) : restoreTo;
      if (restored) {
        setRestoreNotice(
          t("hierarchy.restore.done", {
            name: result.restoredName ?? "",
            where,
          }),
        );
        await selectNode(restored);
      } else {
        // **別のものを選ばない**（追加・削除と同じ方針）。
        // 戻す操作自体は成功しているので、そう読める文言にする
        setRestoreNotice(
          t("hierarchy.restore.done_not_found", {
            name: result.restoredName ?? "",
            where,
          }),
        );
      }

      // 自動再撮影（編集・追加・削除と同じ扱い）。撮影の失敗は戻す操作の成否と関係ない
      requestRecapture(tree.scenePath || undefined);
    } catch (e) {
      setRestoreError(e);
    } finally {
      setRestoringAssetId(null);
      // 失敗した操作も履歴に残る（何も書かれていないことの記録になる）
      bumpHistory();
    }
  };

  const selectNode = async (node: GameObjectNode) => {
    setSelectedNode(node);
    setSelectionKind("node");
    setInspectorDetail(null);
    setInspectorError(null);
    setPendingEdits(new Map());
    setValidationError(null);
    // 別のGameObjectに移ったら削除の確認は取り消す
    // （前の対象で構えた「本当に削除する」が新しい対象に効いてはいけない）
    setDeleteConfirming(false);
    setDeleteBlockReason(null);
    // 前の対象についての通知を新しい対象の話として残さない
    setComponentNotice(null);
    setComponentError(null);
    setComponentBlockReason(null);
    setOpenComponentIndex(null);
    setInspectorRunning(true);
    const seq = inspectorGate.next();
    const p = runInspectorDump(node.id, seq);
    try {
      await p;
    } catch (e) {
      // 前に選んだ物の失敗・終わりで、今の物の表示を変えない
      if (inspectorGate.isLatest(seq)) setInspectorError(e);
    } finally {
      if (inspectorGate.isLatest(seq)) setInspectorRunning(false);
    }
  };

  /**
   * id で選ぶ（Scene で押した物を選ぶとき）。親を開いて行が見えるようにする（Unity と同じ）。
   * ツリーに無ければ（Hierarchy を読んだ後に増えた物）読み直してから探す。見つからなければ false
   */
  const selectNodeById = async (id: string): Promise<boolean> => {
    let tree = roots;
    let path = tree ? pathTo(tree, id) : null;
    if (!path) {
      tree = (await refresh(true))?.roots ?? null;
      path = tree ? pathTo(tree, id) : null;
    }
    if (!path) return false;
    for (const a of path.slice(0, -1)) setExpanded(a.id, true);
    const node = path[path.length - 1];
    if (selectedNode?.id !== node.id || selectionKind !== "node") await selectNode(node);
    return true;
  };

  /**
   * いくつかを選ぶ（Scene で押した・囲んだ物）。replace はそれだけ、add は今の選択に足す、
   * toggle は入っていれば外し無ければ足す（Unity の Shift・Ctrl と同じ）。最後の物を Inspector に出す
   */
  const selectNodesByIds = async (ids: string[], mode: "replace" | "add" | "toggle"): Promise<void> => {
    let tree = roots;
    if (tree && ids.some((id) => !pathTo(tree!, id))) tree = (await refresh(true))?.roots ?? tree;
    const known = tree ? ids.filter((id) => pathTo(tree!, id)) : [];
    const base = selectionKind === "node" ? selectedIds : [];
    let next: string[];
    if (mode === "replace") next = known;
    else if (mode === "add") next = [...base.filter((x) => !known.includes(x)), ...known];
    else {
      next = [...base];
      for (const id of known) next = next.includes(id) ? next.filter((x) => x !== id) : [...next, id];
    }
    for (const id of known) {
      const chain = tree ? pathTo(tree, id) : null;
      for (const a of chain?.slice(0, -1) ?? []) setExpanded(a.id, true);
    }
    setSelectionRequest((r) => ({ ids: next, seq: (r?.seq ?? 0) + 1 }));
    setSelectedIds(next);
    const primaryId = next[next.length - 1];
    const node = primaryId && tree ? pathTo(tree, primaryId)?.slice(-1)[0] : null;
    if (!node) clearSelection();
    else if (selectedNode?.id !== node.id || selectionKind !== "node") await selectNode(node);
  };

  /** 目・押せなくする印を変える。先に画面へ出し、失敗したら読み直して戻す */
  const setVisibilityFor = async (
    nodes: GameObjectNode[],
    what: "hidden" | "picking",
    value: boolean,
    children = true,
  ): Promise<void> => {
    if (nodes.length === 0 || !dumpedScenePath) return;
    const key = what === "hidden" ? "hidden" : "unpickable";
    setVisibility((v) => {
      const set = new Set(v[key]);
      const walk = (n: GameObjectNode) => {
        if (value) set.add(n.id);
        else set.delete(n.id);
        if (children) for (const c of n.children) walk(c);
      };
      for (const n of nodes) walk(n);
      return { ...v, [key]: set };
    });
    setVisibilityError(null);
    try {
      await setSceneVisibility({ ids: nodes.map((n) => n.id), what, value, children });
      if (what === "hidden") requestRecapture(dumpedScenePath || undefined);
    } catch (e) {
      setVisibilityError(e);
    }
    await refreshVisibility();
  };

  // シーンを読み直したら、目・押せなくする印も読み直す（Prefab を開いている間は使わない）
  useEffect(() => {
    if (!dumpedScenePath || !roots) return;
    const timer = window.setTimeout(() => void refreshVisibility(), 0);
    return () => window.clearTimeout(timer);
  }, [dumpedScenePath, roots, refreshVisibility]);

  // ページを更新したあと、ツリーが届いたら前に選んでいた物を選び直す（1回だけ）
  const restoredSelectionRef = useRef(false);
  const selectNodeRef = useRef(selectNode);
  useEffect(() => {
    selectNodeRef.current = selectNode;
  });
  useEffect(() => {
    if (restoredSelectionRef.current || !roots) return;
    restoredSelectionRef.current = true;
    const id = readSessionValue(SELECTED_KEY);
    const node = id ? findNodeById(roots, id) : null;
    if (node && !selectedNode) void selectNodeRef.current(node);
  }, [roots, selectedNode]);

  /**
   * 「未保存の変更があるので実行しなかった」という表示を消す。
   *
   * **保存・破棄で前提条件が解消したら消さないと画面が嘘をつく**
   * （もう変更は残っていないのに「先に保存するか破棄してください」が出たままになる）。
   */
  const clearUnsavedEditBlocks = () => {
    setAddBlockReason(null);
    setDeleteBlockReason(null);
    setRestoreBlockReason(null);
    setComponentBlockReason(null);
  };

  /**
   * 選択を解除する（Inspectorも追加・削除の入り口も消える）。
   *
   * **「選択なし」は正式な状態**。シーンのルート直下を消したときは選ぶ先が無いし、
   * Hierarchyの取得元がシーン⇄Prefabで変わったときは、前の選択はもう
   * 表示中のツリーに存在しない
   */
  /**
   * 「一番上に追加」のために選択を外す。
   *
   * `clearSelection` は未保存の編集を捨てるので、**画面のボタンから直接呼ばせない。**
   * 残っていれば外さずに理由を出す（追加そのものと同じ扱い）
   */
  const deselectForRootAdd = () => {
    if (pendingEdits.size > 0) {
      setAddBlockReason(t("hierarchy.unsaved.add", { count: pendingEdits.size }));
      return;
    }
    clearSelection();
  };

  const clearSelection = () => {
    setSelectedNode(null);
    setSelectionKind((k) => (k === "node" ? null : k));
    setInspectorDetail(null);
    setInspectorError(null);
    setPendingEdits(new Map());
    setValidationError(null);
    setDeleteConfirming(false);
    clearUnsavedEditBlocks();
  };
  // ★開いたら1回だけ、Unity から読み直す。控え（前回読んだ木）はすぐ見せるが、
  //   ほかのタブや Unity の窓で変えたあとだと古い（名前を戻したのに前の名前が出ていた）。
  //   控えが無いときは「Refresh を押して」と出るだけで、新しいプロジェクトでは毎回押させていた。
  //   ツリーが見えているときしか ensureLoaded は呼ばれないので、Hierarchy を閉じている
  //   レイアウトでは Unity を起こさない
  const firstDumpTriedRef = useRef(false);
  // ★Unity が止まっていて前回の木があれば、開いただけでは起こさない（Hierarchy を開くたびに Unity を
  //   起こしていた。2026-11-13）。Unity が起きたら1回読み直す
  const [unityState, setUnityState] = useState<string | null>(null);
  useUnityStatusFeed((st) => setUnityState(st?.state ?? null));
  const deferredUntilRunningRef = useRef(false);
  useEffect(() => {
    if (deferredUntilRunningRef.current && unityState === "running") {
      deferredUntilRunningRef.current = false;
      window.setTimeout(() => void refresh(), 0);
    }
  });
  useEffect(() => {
    if (!loadedRef.current || firstDumpTriedRef.current) return;
    if (running || assetType !== "scene" || !scenesLoaded || !selectedScene) {
      return;
    }
    if (unityState === null) return; // Unity の様子がまだ分からない
    if (unityState !== "running" && roots && roots.length > 0) {
      firstDumpTriedRef.current = true;
      deferredUntilRunningRef.current = true;
      return;
    }
    // 予約は取り消さない（描き直しのたびに取り消すと、二度と読まれないことがある）
    firstDumpTriedRef.current = true;
    // ★一覧は開いたときに読んだばかり（scenesLoaded を待っている）なので取り直さない（開いた直後に2回ずつ取っていた）
    window.setTimeout(() => void refresh(false, false), 0);
  });

  /**
   * シーンを開く（メニューバーの File > Open Scene）。選んで読み直すまでを1回で行う。
   * Hierarchy の選択欄は選ぶだけで、読み直しは Refresh を押していた
   */
  const openScene = async (scenePath: string) => {
    setAssetType("scene");
    setSelectedScene(scenePath);
    setRunning(true);
    setError(null);
    try {
      const job = await submitHierarchyDumpJob(scenePath);
      await awaitJobDone(job.id, "hierarchy.job.hierarchy_dump_failed");
      await loadHierarchy();
      clearSelection();
    } catch (e) {
      setError(e);
    } finally {
      setRunning(false);
    }
  };

  /** プレハブを開いて中身を編集する（Hierarchy の「⋮」> プレハブを開く） */
  const openPrefab = async (prefabPath: string) => {
    setAssetType("prefab");
    setSelectedPrefab(prefabPath);
    setRunning(true);
    setError(null);
    try {
      const job = await submitHierarchyDumpJob(undefined, prefabPath);
      await awaitJobDone(job.id, "hierarchy.job.hierarchy_dump_failed");
      await loadHierarchy();
      clearSelection();
    } catch (e) {
      setError(e);
    } finally {
      setRunning(false);
    }
  };

  // ★Unity の窓を直接操作したら、少し待ってツリーと選択中の Inspector を取り直す
  //   （窓で名前を変えても前の名前のままだった）。続けて押している間は待つ。
  //   まだツリーを出していない・未保存の編集がある間は取り直さない
  const refreshAfterWindowRef = useRef(refreshKeepingSelection);
  useEffect(() => {
    refreshAfterWindowRef.current = refreshKeepingSelection;
  });
  useEffect(() => {
    gameObjectOpRef.current = gameObjectOpNow;
  });
  useEffect(() => {
    afterToggleRef.current = async () => {
      await refreshKeepingSelection(true);
      requestRecapture(dumpedScenePath || undefined);
    };
  });
  const busyForWindowRef = useRef(false);
  useEffect(() => {
    busyForWindowRef.current = running || pendingEdits.size > 0;
  }, [running, pendingEdits]);
  useEffect(() => {
    let timer: number | undefined;
    const off = onUnityContentChanged((source) => {
      // 自分で読み直したあとの合図（Inspector の窓・Scene 向け）。ここでもう一度読み直さない
      if (source === "hierarchy") return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!loadedRef.current || busyForWindowRef.current) return;
        void refreshAfterWindowRef.current();
      }, 2000);
    });
    return () => {
      off();
      window.clearTimeout(timer);
    };
  }, []);



  const handlePropertyChange = (
    componentIndex: number,
    path: string,
    type: string,
    value: string,
  ) => {
    // **添字と一緒に型も控える**（D24）。componentIndex は誰も何もしていなくても
    // ずれるので、添字だけで送るとUnityは範囲内である限り**別のコンポーネントに
    // 黙って書き込んで保存する**。ここで控えた型と食い違えばUnity側が拒否する。
    //
    // 型が取れないのは、backendより古いダンプJSONを読んでいる場合だけ。
    // そのときは空のまま送り、**backendの入口で400になる**
    // （黙って古い危ない挙動に戻すよりよい）
    const expectedTypeId =
      (componentIndex === -1
        ? inspectorDetail?.gameObject?.typeId
        : inspectorDetail?.components[componentIndex]?.typeId) ?? "";

    setPendingEdits((prev) => {
      const next = new Map(prev);
      next.set(editKey(componentIndex, path), {
        componentIndex,
        expectedTypeId,
        path,
        type,
        value,
      });
      return next;
    });
  };

  const saveEdits = async () => {
    if (!selectedNode || pendingEdits.size === 0) return;

    // 数値として読めない値はUnity側で保存ごと中断される。送る前に止めて理由を出す
    const edits = [...pendingEdits.values()];
    const invalid = validateEdits(edits, inspectorDetail, t);
    setValidationError(invalid);
    if (invalid) return;

    setSaving(true);
    setInspectorError(null);
    try {
      const job = await submitApplyEditJob(
        selectedNode.id,
        edits,
        dumpedScenePath ?? undefined,
        dumpedPrefabPath ?? undefined,
        t("hierarchy.save.job_label", {
          name: selectedNode.name,
          count: edits.length,
        }),
      );
      // ★保存は**べき等ではない**（同じ編集を2回書くのは無害だが、
      //   「失敗した」と誤解させると人は押し直す）。待ち方は共通のものに寄せてある
      await awaitJobDone(job.id, "hierarchy.job.save_failed");
      // 保存できたことをUnity側の実際の値で確認する（楽観的更新はしない）
      await runInspectorDump(selectedNode.id);
      setPendingEdits(new Map());
      clearUnsavedEditBlocks();
      // 有効/無効・名前はツリーにも出ているので、ツリーも取り直す
      if (edits.some((e) => e.componentIndex === -1)) {
        await refreshKeepingSelection(true);
      }
      // 自動再撮影。トグルの判定・デバウンス・重複排除はprovider側に任せる。
      // 撮影が失敗しても編集は成功しているので、ここでは待たないしthrowもさせない
      requestRecapture(dumpedScenePath ?? undefined);
    } catch (e) {
      // 失敗時はpendingEditsを保持したまま（入力済みの値を失わせない）。
      // シーン側は保存前にthrowしているため変更前の値のまま保たれている
      setInspectorError(e);
    } finally {
      setSaving(false);
      bumpHistory();
    }
  };

  /**
   * 巻き戻しのあとにHierarchyを取り直す（巻き戻し自体は履歴パネルが実行する）。
   *
   * **巻き戻したのが表示中と別のファイルでも取り直す。** Prefabを戻すと、
   * そのPrefabを使っているシーンのツリーも変わるため。
   * `GET /api/hierarchy` は最後にダンプされたJSONを読むだけなので、
   * **Unityにダンプし直させるところまでやる**（追加・削除と同じ）。
   */
  useEffect(() => {
    if (!lastRevert || lastRevert.seq === handledRevertSeq.current) return;
    // 同じ合図で二度走らせない（React Strict Modeの二重実行も含む）
    handledRevertSeq.current = lastRevert.seq;
    // まだ一度もダンプしていなければ取り直す対象が無い（開いた時に取る）
    if (!dumpedScenePath && !dumpedPrefabPath) return;

    const revertedPath = lastRevert.assetPath;
    void (async () => {
      setRevertReloading(true);
      setRevertError(null);
      setRevertNotice(null);
      try {
        const dumpJob = await submitHierarchyDumpJob(
          dumpedScenePath ?? undefined,
          dumpedPrefabPath ?? undefined,
        );
        await awaitJobDone(dumpJob.id, "hierarchy.job.hierarchy_dump_failed");
        const tree = await fetchHierarchy();
        applyHierarchy(tree);

        // 未保存の変更は巻き戻し前の値に対するもの。黙って残すと
        // 「保存したら古い値が書かれる」ことになるので捨てて、捨てたと言う
        const dropped = pendingEdits.size;
        setPendingEdits(new Map());
        setValidationError(null);
        const droppedNote =
          dropped > 0 ? t("hierarchy.revert.dropped", { count: dropped }) : "";

        const kept = selectedNode ? findNodeById(tree.roots, selectedNode.id) : null;
        if (selectedNode && !kept) {
          // **別のものを勝手に選ばない**（追加・削除と同じ方針）
          clearSelection();
          setRevertNotice(
            t("hierarchy.revert.done_deselected", {
              path: revertedPath.split("/").pop() ?? revertedPath,
              dropped: droppedNote,
            }),
          );
        } else {
          // Animator のコントローラーなど、Hierarchy に出ないファイルを戻しただけなら何も言わない
          if (/\.(unity|prefab)$/.test(revertedPath) || dropped > 0)
            setRevertNotice(
              t("hierarchy.revert.done", {
                path: revertedPath.split("/").pop() ?? revertedPath,
                dropped: droppedNote,
              }),
            );
          // 選択が残っているなら、Inspectorの値も巻き戻し後のもので取り直す
          // （古い値が出たままだと画面が嘘をつく）
          if (kept) {
            try {
              await runInspectorDump(kept.id);
            } catch (e) {
              setInspectorError(e);
            }
          }
        }
      } catch (e) {
        setRevertError(e);
      } finally {
        setRevertReloading(false);
      }
    })();
    // 巻き戻しの合図だけをきっかけにする（他の値は実行時の状態を読むだけ）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastRevert, handledRevertSeq]);

  // GameObjectとコンポーネントを1つの列にまとめる（表示の順はダンプの順のまま）
  const removedRows: RemovedRow[] = [
    ...removedGameObjects.map((entry) => ({ kind: "gameobject" as const, entry })),
    ...removedComponents.map((entry) => ({ kind: "component" as const, entry })),
  ];


  return {
    // ツリーの取得元
    assetType,
    setAssetType,
    scenes,
    selectedScene,
    setSelectedScene,
    prefabs,
    selectedPrefab,
    setSelectedPrefab,
    running,
    error,
    refresh,
    ensureLoaded,
    // シーンの新規作成
    createScene,
    sceneCreating,
    sceneCreateError,
    sceneCreateNotice,
    // ツリーそのもの
    roots,
    scenesLoaded,
    dumpedScenePath,
    dumpedPrefabPath,
    selectedNode,
    selectedAssetPath,
    selectedAssetPaths,
    extraScenes,
    selectionKind,
    selectAsset,
    selectAssets,
    toggleActive,
    setActiveMany,
    isActiveShown,
    toggleActiveError,
    selectNode,
    selectNodeById,
    selectNodesByIds,
    selectedIds,
    setSelectedIds,
    selectionRequest,
    visibility,
    visibilityError,
    setVisibilityFor,
    refreshVisibility,
    clearSelection,
    deselectForRootAdd,
    refreshKeepingSelection,
    openScene,
    openPrefab,
    isExpanded,
    setExpanded,
    // Inspector
    inspectorDetail,
    inspectorRunning,
    inspectorError,
    pendingEdits,
    setPendingEdits,
    handlePropertyChange,
    saveEdits,
    saving,
    validationError,
    setValidationError,
    clearUnsavedEditBlocks,
    // コンポーネント（L1）
    componentCatalog,
    catalogLoading,
    catalogError,
    ensureComponentCatalog,
    addComponent,
    removeComponent,
    applyArrayOp,
    componentBusy,
    componentNotice,
    setComponentNotice,
    componentError,
    componentBlockReason,
    openComponentIndex,
    setOpenComponentIndex,
    // 構造の変更（追加）
    addPrefabPath,
    setAddPrefabPath,
    addPrefabFilter,
    setAddPrefabFilter,
    adding,
    addPrefabUnderSelected,
    addBlockReason,
    addNotice,
    addError,
    // 構造の変更（削除）
    deleteConfirming,
    setDeleteConfirming,
    deleting,
    deleteSelected,
    deleteMany,
    gameObjectOp,
    renameNode,
    registerFullInspector,
    undoRedo,
    fetchUndoState,
    reloadFullInspector,
    deleteBlockReason,
    setDeleteBlockReason,
    deleteNotice,
    setDeleteNotice,
    deleteError,
    setDeleteError,
    // 隠しているものを戻す
    removedRows,
    restoreRemoved,
    restoringAssetId,
    restoreNotice,
    restoreError,
    restoreBlockReason,
    // 巻き戻したあとの取り直し
    revertReloading,
    revertNotice,
    revertError,
  };
}

type HierarchyContextValue = ReturnType<typeof useHierarchyState>;

const HierarchyContext = createContext<HierarchyContextValue | null>(null);

export function useHierarchy(): HierarchyContextValue {
  const ctx = useContext(HierarchyContext);
  if (!ctx) {
    throw new Error("useHierarchy must be used within HierarchyProvider");
  }
  return ctx;
}

/**
 * Provider の外（プロジェクト管理のホーム画面など）でも置かれる部品用。外では null を返す
 */
export function useOptionalHierarchy(): HierarchyContextValue | null {
  return useContext(HierarchyContext);
}

// ---------------------------------------------------------------------------
// 項目ごとに受け取る（useHierarchyPick）
//
// **useHierarchy() は、どれか1つの値が変わるだけで使っている部品を全部描き直す。**
// Inspector に1文字打つたびに編集中の値（pendingEdits）が変わり、Hierarchy の木・Scene・
// Game・メニューバーまで描き直していた。項目を名指しして受け取れば、その項目が変わった
// ときだけ描き直す。関数は毎回作り直されるので、最新を呼ぶ変わらない入れ物にして渡す
// （名前が is で始まる、描くときに値を読む関数だけはそのまま渡す）
// ---------------------------------------------------------------------------

class HierarchyStore {
  current: HierarchyContextValue;
  listeners = new Set<() => void>();
  /** 関数の項目の、変わらない入れ物 */
  stable = new Map<string, (...args: unknown[]) => unknown>();
  constructor(value: HierarchyContextValue) {
    this.current = value;
  }
  /** 新しい値を置き、受け取っている部品に知らせる */
  publish(value: HierarchyContextValue): void {
    this.current = value;
    for (const l of this.listeners) l();
  }
}

const HierarchyStoreContext = createContext<HierarchyStore | null>(null);

/** 名指しした項目だけを受け取る。それ以外の項目が変わっても描き直さない */
export function useHierarchyPick<K extends keyof HierarchyContextValue>(
  ...keys: K[]
): Pick<HierarchyContextValue, K> {
  const store = useContext(HierarchyStoreContext);
  if (!store) throw new Error("useHierarchyPick must be used within HierarchyProvider");
  const cache = useRef<Pick<HierarchyContextValue, K> | null>(null);
  const keyList = keys.join(",");
  const subscribe = useCallback(
    (cb: () => void) => {
      store.listeners.add(cb);
      return () => {
        store.listeners.delete(cb);
      };
    },
    [store],
  );
  const read = () => {
    const prev = cache.current;
    const next = {} as Pick<HierarchyContextValue, K>;
    let same = prev !== null;
    for (const k of keyList.split(",") as K[]) {
      let v = store.current[k];
      // 描くときに呼んで値を読む関数（isExpanded・isActiveShown）は、中身が変わると作り直される
      // ので、そのまま渡して入れ替わりで描き直させる。ほかの関数は押したときに呼ぶだけなので包む
      if (typeof v === "function" && !(k as string).startsWith("is")) {
        let w = store.stable.get(k as string);
        if (!w) {
          w = (...args: unknown[]) => (store.current[k] as (...a: unknown[]) => unknown)(...args);
          store.stable.set(k as string, w);
        }
        v = w as HierarchyContextValue[K];
      }
      next[k] = v;
      if (same && !Object.is(prev![k], v)) same = false;
    }
    if (same) return prev!;
    cache.current = next;
    return next;
  };
  return useSyncExternalStore(subscribe, read, read);
}

export function HierarchyProvider({ children }: { children: React.ReactNode }) {
  const value = useHierarchyState();
  const [store] = useState(() => new HierarchyStore(value));
  // 描き終えてから知らせる（描いている途中にほかの部品の state を変えない）
  useLayoutEffect(() => store.publish(value));
  return (
    <HierarchyStoreContext.Provider value={store}>
      <HierarchyContext.Provider value={value}>{children}</HierarchyContext.Provider>
    </HierarchyStoreContext.Provider>
  );
}
