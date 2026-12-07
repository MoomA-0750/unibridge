"use client";

import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ExtraScene, GameObjectNode } from "@/lib/types";
import { stopEnterPropagation } from "@/lib/inspector";
import { useSearchShortcut } from "./useSearchShortcut";
import { useHierarchyPick } from "../context/HierarchyContext";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import { PanelActivity } from "./PanelActivity";
import { PopupMenu, useContextMenuTrigger, type PopupItem } from "./PopupMenu";
import { useMenuCatalog, useWatchMenuCatalog } from "../context/MenuCatalogContext";
import { usePanelHost } from "../context/PanelHostContext";
import { runMenuEntry } from "@/lib/run-menu-entry";
import { additiveSceneOp, submitSceneSaveJob } from "@/lib/api";
import { useUnityStatusFeed } from "@/lib/unity-status-feed";

import { awaitJobDone } from "@/lib/jobs";
import { useReferenceTools } from "./ReferenceTools";
import { notifyUnityContentChanged } from "@/lib/events";
import styles from "../ui.module.css";
import { Icon, type IconName } from "./Icon";
import { MODEL_ASSET, MODEL_ASSET_ACCEPT, startAssetDrag, useAssetDropTarget, type AssetDropZone, type DraggedAsset } from "@/lib/asset-drag";
import { onUnityPing } from "@/lib/events";
import { modsOf, useMultiSelect, useTwoFingerSelect, type ClickMods } from "@/lib/multi-select";
import { emitShortcut, keysOf, onShortcut, type ShortcutId } from "@/lib/shortcuts";
import { toast } from "@/lib/toast";
import { SelectionBar } from "./SelectionBar";
import { pathTo } from "@/lib/gizmo-math";


/**
 * 表示中のシーンに**未保存の変更がある**か（Unity と同じく、シーン名の行に「*」を付ける）。
 * ツールの窓で押した結果（FaceEmo の Apply など）にも保存の口が要る。
 * **勝手には保存しない**（bakeの生成物まで焼き付く。F21-7）。保存はシーンの行の「⋮」から
 */
function useUnsavedScene(scenePath: string | null) {
  const t = useT();
  const [dirty, setDirty] = useState(false);
  const [inModal, setInModal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const sceneName = scenePath?.split("/").pop()?.replace(/\.unity$/, "") ?? "";

  useUnityStatusFeed((st) => {
    // 見に行けなかっただけなら表示は前のまま
    if (!st) return;
    const names = (st.dirtyScenes ?? "").split(",").map((n) => n.trim());
    setDirty(names.includes(sceneName));
    setInModal(st.inModal === true);
  }, { enabled: !!sceneName });

  const save = async () => {
    if (!scenePath) return;
    setSaving(true);
    setError(null);
    try {
      const job = await submitSceneSaveJob(scenePath, t("hierarchy.unsaved_scene.job_label", { name: sceneName }));
      await awaitJobDone(job.id, "menus.save_scene_failed");
      setDirty(false);
    } catch (e) {
      setError(e);
    } finally {
      setSaving(false);
    }
  };

  return { sceneName, dirty, inModal, saving, error, save };
}

// ---------------------------------------------------------------------------
// ツリーと、選択中のGameObjectに対する**構造の**変更（追加・削除）。
//
// 値の編集は `InspectorPanel` に分けた。**構造の変更はこちらに残してある**
// （Q34）。本家Unityと同じ分担で、「どこに追加されるのか」は
// 追加先を選んだツリーの近くに出ていないと分からない。
//
// 状態はすべて `HierarchyContext`。ここには描き方しか無い。
// ---------------------------------------------------------------------------

/** 表示されている1行 */
type FlatRow = {
  node: GameObjectNode;
  depth: number;
  /** ←で戻る先。ルート直下は null */
  parentId: string | null;
};

/**
 * 開いているところだけを平らに並べる。
 *
 * **入れ子の `<ul>` をやめて1枚のリストにした。** ↑↓で動くには
 * 「次に見えている行」が分かる必要があり、木のままだと押すたびに辿り直すことになる。
 * 見た目は変わらない（字下げは元から `depth * 16` のinline styleで、
 * 入れ子の `<ul>` は箇条書きの点を消していただけ）。
 */
function flattenVisible(
  nodes: GameObjectNode[],
  isExpanded: (id: string, depth: number) => boolean,
  depth = 0,
  parentId: string | null = null,
  out: FlatRow[] = [],
): FlatRow[] {
  for (const node of nodes) {
    out.push({ node, depth, parentId });
    if (node.children.length > 0 && isExpanded(node.id, depth)) {
      flattenVisible(node.children, isExpanded, depth + 1, node.id, out);
    }
  }
  return out;
}

/** 重ねて開いたシーンの見出し（Unity の Hierarchy と同じく、シーンごとに区切る）。⋮ でアクティブにする・閉じる */
function ExtraSceneHeader({ scene, onOp }: { scene: ExtraScene; onOp: (op: "close" | "activate", path: string) => void }) {
  const t = useT();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  return (
    <li className={styles.hierarchySceneRow} title={scene.path} style={{ listStyle: "none" }}>
      <span className={styles.hierarchySceneName}>
        {scene.name}
        {scene.dirty ? "*" : ""}
      </span>
      <button
        type="button"
        className={styles.hierarchySceneMenu}
        aria-label={t("hierarchy.menu.scene")}
        onClick={(e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          setMenu({ x: r.left, y: r.bottom + 2 });
        }}
      >
        <Icon name="more" />
      </button>
      {menu && (
        <PopupMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { key: "activate", label: t("hierarchy.menu.set_active_scene"), onSelect: () => onOp("activate", scene.path) },
            { key: "close", label: t("hierarchy.menu.close_scene"), onSelect: () => onOp("close", scene.path) },
          ]}
        />
      )}
    </li>
  );
}

/** Hierarchy に落とせるもの（Prefab と、Prefab として置けるモデル） */

function findNode(nodes: GameObjectNode[], id: string): GameObjectNode | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    const hit = findNode(n.children, id);
    if (hit) return hit;
  }
  return null;
}

/** 選んだアバターで FaceEmo を開く（`unity-editor/UnibridgeFaceEmoLaunch.cs`） */
const FACEEMO_LAUNCH_MENU = "Tools/Unibridge/Launch FaceEmo for Selected Avatar";
const FACEEMO_WINDOW_TYPE = "Suzuryg.FaceEmo.AppMain.MainWindow";

/** 行の左のアイコン（持っているコンポーネントで決める。Unity の Hierarchy と同じく種類が分かる） */
function hierarchyKindIcon(components: string[]): IconName {
  const has = (re: RegExp) => components.some((c) => re.test(c));
  if (has(/(^|\.)VRCAvatarDescriptor$/)) return "person";
  if (has(/(^|\.)Camera$/)) return "camera";
  if (has(/(^|\.)Light$/)) return "light";
  if (has(/(^|\.)(Skinned)?MeshRenderer$/)) return "objectMesh";
  return "objectEmpty";
}

/**
 * 木の1行。**memo で包み、渡す関数は変わらないものにする**（選び直し・入力のたびに、
 * 骨まで含めて数百行を全部描き直していた）
 */
const TreeRow = memo(function TreeRow({
  row,
  selected,
  expanded,
  tabbable,
  onSelect,
  onToggle,
  onFocus,
  onToggleActive,
  active,
  onMenu,
  renaming,
  onRename,
  onDragStart,
  hidden,
  unpickable,
  onVisibility,
  onLaunchFaceEmo,
}: {
  /** アバターの根の行に出す FaceEmo の起動ボタン（FaceEmo が入っていなければ undefined） */
  onLaunchFaceEmo?: (node: GameObjectNode) => void;
  /** Scene で隠している（Hierarchy の目）。null は印を出さない（Prefab を開いている間） */
  hidden: boolean | null;
  /** Scene で押せない */
  unpickable: boolean | null;
  /** 目・押す印を押した。alt は子を巻き込まない（Unity の Alt+クリックと同じ） */
  onVisibility: (node: GameObjectNode, what: "hidden" | "picking", alt: boolean) => void;
  /** 行をつかんだ（運び始めるかは動かしてから決まる。Unity と同じく親の付け替え・並べ替え） */
  onDragStart: (e: React.PointerEvent, node: GameObjectNode) => void;
  /** 名前を変えている（F2・空の作成のあと） */
  renaming: boolean;
  /** 名前を決めた（null はやめた） */
  onRename: (node: GameObjectNode, name: string | null) => void;
  /** 右クリック・長押しでメニューを出す（Unity と同じく、その行を選んでから） */
  onMenu: (node: GameObjectNode, x: number, y: number) => void;
  row: FlatRow;
  selected: boolean;
  expanded: boolean;
  /** キーボードでツリーに入ってきた時に降りる行かどうか（roving tabindex） */
  tabbable: boolean;
  onSelect: (node: GameObjectNode, mods: ClickMods) => void;
  onToggle: (id: string, next: boolean) => void;
  onFocus: (id: string) => void;
  /** 有効/無効の切り替え。Prefabモードでもシーンでも同じ */
  onToggleActive: (node: GameObjectNode) => void;
  /** 有効か（書き込み待ちの切り替えを含む） */
  active: boolean;
}) {
  const t = useT();
  const { node, depth } = row;
  const hasChildren = node.children.length > 0;
  const trigger = useContextMenuTrigger((x, y) => onMenu(node, x, y));
  // ★選ばれたら見える所まで送る（ほかのパネルから選んだとき、木の下の方で見えなかった）
  const rowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!selected) return;
    rowRef.current?.scrollIntoView({ block: "nearest" });
    // 深い階層は行が横にはみ出すので、名前の所まで横にも送る
    rowRef.current?.querySelector("[data-node-id]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selected]);

  return (
    <li>
      <div
        ref={rowRef}
        className={`${styles.hierarchyRow} ${selected ? styles.hierarchyRowSelected : ""}`}
        // ★深い階層でも名前が読める幅を残し、足りなければ木を横に送れるようにする（字下げだけで幅を使い切り、名前が消えた）
        style={{ minWidth: `calc(var(--hierarchy-indent, 16px) * ${depth} + 10rem)` }}
        // Project からアセットを落とすと、この行の子として置く。ほかの行を落とすと、
        // 真ん中なら子へ、上・下の端ならこの行の前・後ろへ動かす（Unity と同じ）
        data-asset-drop=""
        data-asset-accept={MODEL_ASSET_ACCEPT}
        data-asset-from="asset,gameobject"
        data-asset-zones="gameobject"
        data-drop-node-id={node.id}
        onContextMenu={trigger.onContextMenu}
        onPointerDown={trigger.onPointerDown}
        onPointerMove={trigger.onPointerMove}
        onPointerUp={trigger.onPointerUp}
        onPointerCancel={trigger.onPointerCancel}
      >
        {/* Unity と同じく、行の左端に目（Scene で隠す）と押す印（Scene で押せなくする）。
            ふだんは薄く、変えている物だけ濃く出す */}
        {hidden !== null && (
          <span className={styles.hierarchyVisCol}>
            <button
              type="button"
              tabIndex={-1}
              className={hidden ? styles.hierarchyVisOn : styles.hierarchyVis}
              aria-pressed={hidden}
              aria-label={t(hidden ? "hierarchy.vis.show" : "hierarchy.vis.hide")}
              title={t(hidden ? "hierarchy.vis.show" : "hierarchy.vis.hide")}
              data-vis="hidden"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onVisibility(node, "hidden", e.altKey);
              }}
            >
              <Icon name={hidden ? "eyeOff" : "eye"} size={14} />
            </button>
            <button
              type="button"
              tabIndex={-1}
              className={unpickable ? styles.hierarchyVisOn : styles.hierarchyVis}
              aria-pressed={!!unpickable}
              aria-label={t(unpickable ? "hierarchy.vis.pick_on" : "hierarchy.vis.pick_off")}
              title={t(unpickable ? "hierarchy.vis.pick_on" : "hierarchy.vis.pick_off")}
              data-vis="picking"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onVisibility(node, "picking", e.altKey);
              }}
            >
              <Icon name={unpickable ? "pointerOff" : "pointer"} size={14} />
            </button>
          </span>
        )}
        <span style={{ width: `calc(var(--hierarchy-indent, 16px) * ${depth})`, flex: "none" }} aria-hidden />
        {hasChildren ? (
          <button
            type="button"
            className={styles.hierarchyToggle}
            // Tabで開閉ボタンには止まらない（開閉は←→でやる）。
            // 止めると1つのGameObjectにつき2回Tabを押すことになる
            tabIndex={-1}
            onClick={() => onToggle(node.id, !expanded)}
          >
            <Icon name={expanded ? "chevronDown" : "chevronRight"} size={12} />
          </button>
        ) : (
          <span className={styles.hierarchyToggle} />
        )}
        {/* Unity の Hierarchy と同じ、行での有効/無効（元の服を隠すのが1手になる） */}
        <input
          type="checkbox"
          className={styles.hierarchyActiveCheck}
          checked={active}
          tabIndex={-1}
          aria-label={node.name}
          onChange={() => onToggleActive(node)}
        />
        {/* 名前だけでなく行の右端まで押せるようにする（スマホで名前の短い
            GameObjectが極端に選びにくかった）。コンポーネント数もボタンの中に
            入れて、行の中に押せない場所を残さない */}
        <button
          type="button"
          data-node-id={node.id}
          tabIndex={tabbable ? 0 : -1}
          className={active ? styles.hierarchyName : styles.hierarchyNameInactive}
          title={node.components.join(", ")}
          onPointerDown={(e) => {
            if (!renaming) onDragStart(e, node);
          }}
          onClick={(e) => {
            // 長押しでメニューを開いたあと、指を離したときの押下は選択として数えない
            if (trigger.consumedLongPress()) return;
            onSelect(node, modsOf(e));
          }}
          onFocus={() => onFocus(node.id)}
        >
          <Icon name={hierarchyKindIcon(node.components)} size={14} className={styles.hierarchyKindIcon} />
          {renaming ? (
            <HierarchyRenameInput name={node.name} onDone={(name) => onRename(node, name)} />
          ) : (
            <span className={styles.hierarchyNameText}>{node.name}</span>
          )}
        </button>
        {/* Unity の Hierarchy では FaceEmo が、アバターの行の右端に起動ボタンを描く。ここでも同じ所に出す */}
        {onLaunchFaceEmo && node.components.some((c) => /(^|\.)VRCAvatarDescriptor$/.test(c)) && (
          <button
            type="button"
            className={styles.hierarchyRowAction}
            tabIndex={-1}
            title={t("hierarchy.launch_faceemo")}
            aria-label={t("hierarchy.launch_faceemo")}
            onClick={() => onLaunchFaceEmo(node)}
          >
            <Icon name="smile" size={14} />
          </button>
        )}
      </div>
    </li>
  );
});

/** 行の名前の欄（Enter・欄の外で決める、Esc でやめる。Unity と同じ） */
function HierarchyRenameInput({ name, onDone }: { name: string; onDone: (name: string | null) => void }) {
  const done = useRef(false);
  const finish = (v: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(v);
  };
  return (
    <input
      className={`${styles.field} ${styles.fileRenameInput}`}
      defaultValue={name}
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter" && !e.nativeEvent.isComposing) finish(e.currentTarget.value.trim());
        else if (e.key === "Escape") finish(null);
      }}
      onBlur={(e) => finish(e.currentTarget.value.trim())}
    />
  );
}

/** 行から呼ぶ操作（行に渡す関数は変わらないものにし、中身だけを最新にする） */
type RowActions = {
  select: (n: GameObjectNode, mods: ClickMods) => void;
  menu: (n: GameObjectNode, x: number, y: number) => void;
  drag: (e: React.PointerEvent, n: GameObjectNode) => void;
  move: (ids: string[], target: GameObjectNode | null, zone: AssetDropZone) => void;
};

/** GameObject のコピー・切り取り（パネルをまたいで残る） */
let goClipboard: { op: "copy" | "cut"; ids: string[] } | null = null;
function setGoClipboard(v: typeof goClipboard) {
  goClipboard = v;
}

/** 閉じているところも含めて全部を平らに並べる（検索用） */
function flattenAll(nodes: GameObjectNode[], depth = 0, parentId: string | null = null): FlatRow[] {
  const out: FlatRow[] = [];
  for (const node of nodes) {
    out.push({ node, depth, parentId });
    out.push(...flattenAll(node.children, depth + 1, node.id));
  }
  return out;
}

function findInTree(nodes: GameObjectNode[], id: string): GameObjectNode | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    const hit = findInTree(n.children, id);
    if (hit) return hit;
  }
  return null;
}

/**
 * プレハブをフォルダごとにまとめる（選択肢の見出しにする）。
 * 名前だけだと、アバター本体（Plum）と衣装の色違い（Plum_Purple…）が区別しにくかった
 */
function groupByFolder<T extends { assetPath: string }>(items: T[]): [string, T[]][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const folder = item.assetPath.replace(/^Assets\//, "").replace(/\/[^/]*$/, "");
    const list = groups.get(folder) ?? [];
    list.push(item);
    groups.set(folder, list);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
}

export function HierarchyPanel() {
  const t = useT();
  const {  
    scenes,
    selectedScene, 
    prefabs,  
    running,
    error,
    refresh,
    ensureLoaded,
    createScene,
    sceneCreating,
    sceneCreateError,
    sceneCreateNotice,
    roots,
    scenesLoaded,
    dumpedScenePath,
    dumpedPrefabPath,
    selectedNode,
    toggleActive,
    setActiveMany,
    isActiveShown,
    toggleActiveError,
    selectNode, 
    isExpanded,
    setExpanded,    
    adding,
    addPrefabUnderSelected,
    addBlockReason,
    addNotice,
    addError,  
    deleting,
    deleteSelected,
    deleteMany,
    gameObjectOp,
    renameNode,
    deselectForRootAdd,
    deleteBlockReason,
    deleteNotice,
    setDeleteNotice,
    deleteError,
    setDeleteError,
    setDeleteBlockReason,
    restoreNotice,
    restoreError,
    revertReloading,
    revertNotice,
    revertError,
    openScene,
    openPrefab,
    selectionRequest,
    setSelectedIds,
    visibility,
    visibilityError,
    setVisibilityFor,
    selectNodesByIds,
    extraScenes,
  } = useHierarchyPick("selectNodesByIds", "extraScenes", "scenes", "selectedScene", "prefabs", "running", "error", "refresh", "ensureLoaded", "createScene", "sceneCreating", "sceneCreateError", "sceneCreateNotice", "roots", "scenesLoaded", "dumpedScenePath", "dumpedPrefabPath", "selectedNode", "toggleActive", "setActiveMany", "isActiveShown", "toggleActiveError", "selectNode", "isExpanded", "setExpanded", "adding", "addPrefabUnderSelected", "addBlockReason", "addNotice", "addError", "deleting", "deleteSelected", "deleteMany", "gameObjectOp", "renameNode", "deselectForRootAdd", "deleteBlockReason", "deleteNotice", "setDeleteNotice", "deleteError", "setDeleteError", "setDeleteBlockReason", "restoreNotice", "restoreError", "revertReloading", "revertNotice", "revertError", "openScene", "openPrefab", "selectionRequest", "setSelectedIds", "visibility", "visibilityError", "setVisibilityFor");
  // 参照をたどる（シーンで参照を探す・依存しているもの）
  const refs = useReferenceTools((ids) => void selectNodesByIds(ids, "replace"));
  // 重ねて開いたシーンの開け閉め（終わったら Hierarchy を読み直す）
  const [sceneOpError, setSceneOpError] = useState<unknown>(null);
  const sceneOp = async (op: "add" | "close" | "activate", path: string) => {
    setSceneOpError(null);
    try {
      await additiveSceneOp(op, path, dumpedScenePath ?? undefined);
      await refresh(true);
      notifyUnityContentChanged();
    } catch (e) {
      setSceneOpError(e);
    }
  };
  const { catalog, runItem } = useMenuCatalog();
  const panelHost = usePanelHost();
  const unsaved = useUnsavedScene(dumpedScenePath);

  /** 名前で絞り込む（Unity の Hierarchy の検索欄） */
  const [query, setQuery] = useState("");
  /** 出しているメニュー（「＋」・シーンの「⋮」・行の右クリック/長押し） */
  const [popup, setPopup] = useState<
    { kind: "plus" | "scene" | "row"; x: number; y: number; nodeId?: string } | null
  >(null);
  useWatchMenuCatalog(popup !== null);
  /** 削除の確認を求めている（メニューの中で「本当に消す」をもう一度押す） */
  const [deleteArmed, setDeleteArmed] = useState(false);

  // 取りに行くのは**ツリーが表示された時**。providerはページを開いた時点で
  // 立つので、そちらで取ると閉じているレイアウトでも常駐Unityを起こす。
  // 2回目以降は `ensureLoaded` 側が何もしない
  useEffect(() => {
    ensureLoaded();
  }, [ensureLoaded]);

  const rootRef = useRef<HTMLDivElement>(null);
  useSearchShortcut(rootRef);
  const noScenes = scenesLoaded && scenes.length === 0;

  // ---------------------------------------------------------------------
  // キーボードでのツリー操作（p.11）
  //
  // Enter/Spaceは書いていない。行そのものが `<button>` なので、
  // ブラウザが最初からその2つでクリックを起こしてくれる。
  // ---------------------------------------------------------------------

  const treeRef = useRef<HTMLUListElement>(null);
  /** いま矢印キーの起点になっている行。**選択とは別物**（見て回るだけでは選ばない） */
  const [focusedId, setFocusedId] = useState<string | null>(null);

  const flat = useMemo(
    () => flattenVisible(roots ?? [], isExpanded),
    [roots, isExpanded],
  );

  // ★検索を消すと一覧が先頭に戻り、検索で選んだ物が画面の外になった。その行まで開いて見える所へ送る
  const hadQueryRef = useRef(false);
  const selectedRef = useRef(selectedNode?.id);
  useEffect(() => {
    selectedRef.current = selectedNode?.id;
  }, [selectedNode?.id]);
  useEffect(() => {
    const had = hadQueryRef.current;
    hadQueryRef.current = query !== "";
    const id = selectedRef.current;
    if (!had || query !== "" || !id) return;
    for (const n of pathTo(rootsRef.current ?? [], id)?.slice(0, -1) ?? []) setExpanded(n.id, true);
    const frame = requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        Array.from(treeRef.current?.querySelectorAll<HTMLElement>("[data-node-id]") ?? [])
          .find((e) => e.dataset.nodeId === id)
          ?.scrollIntoView({ block: "center" });
      }),
    );
    return () => cancelAnimationFrame(frame);
  }, [query, setExpanded]);

  // ★Unity と同じく、Inspector で物を入れる欄の真ん中を押したら、その物の行まで開いて一瞬光らせる（選びはしない）
  const [pingedId, setPingedId] = useState<{ id: string; seq: number } | null>(null);
  const rootsRef = useRef(roots);
  useEffect(() => {
    rootsRef.current = roots;
  }, [roots]);
  useEffect(() => {
    let seq = 0;
    return onUnityPing((ping) => {
      if (!ping.sceneId) return;
      const chain = pathTo(rootsRef.current ?? [], ping.sceneId);
      if (!chain) return;
      for (const n of chain.slice(0, -1)) setExpanded(n.id, true);
      setPingedId({ id: ping.sceneId, seq: ++seq });
    });
  }, [setExpanded]);
  useEffect(() => {
    if (!pingedId || !flat.some((r) => r.node.id === pingedId.id)) return;
    const row = Array.from(treeRef.current?.querySelectorAll<HTMLElement>("[data-drop-node-id]") ?? []).find(
      (e) => e.dataset.dropNodeId === pingedId.id,
    );
    if (!row) return;
    row.scrollIntoView({ block: "nearest" });
    row.removeAttribute("data-pinged");
    void row.offsetWidth;
    row.setAttribute("data-pinged", "");
    const timer = window.setTimeout(() => row.removeAttribute("data-pinged"), 1600);
    setPingedId(null);
    return () => window.clearTimeout(timer);
  }, [pingedId, flat]);

  /** キーボードで入ってきた時に降りる行。まだどこにも居なければ先頭 */
  const tabbableId = focusedId ?? flat[0]?.node.id ?? null;

  const focusNode = useCallback((id: string | undefined) => {
    if (!id) return;
    setFocusedId(id);
    // 見えている行のDOMは既にあるので、その場で移せる。
    // idにCSSセレクタで扱えない文字が入りうるので `querySelector` では引かない
    const el = Array.from(
      treeRef.current?.querySelectorAll<HTMLElement>("[data-node-id]") ?? [],
    ).find((e) => e.dataset.nodeId === id);
    el?.focus();
  }, []);

  const onTreeKeyDown = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
      e.preventDefault();
      ms.selectAll();
      return;
    }
    // メニューを開いている間の Esc はメニューを閉じるだけ
    if (e.key === "Escape" && !popup && (ms.selected.length > 1 || ms.picking)) {
      e.preventDefault();
      ms.clear();
      return;
    }
    if (
      e.key !== "ArrowDown" &&
      e.key !== "ArrowUp" &&
      e.key !== "ArrowRight" &&
      e.key !== "ArrowLeft"
    ) {
      return;
    }
    const index = flat.findIndex((r) => r.node.id === tabbableId);
    if (index < 0) return;
    // ここまで来たらツリーの操作。ページのスクロールは起こさない
    e.preventDefault();

    const row = flat[index];
    const hasChildren = row.node.children.length > 0;
    const open = isExpanded(row.node.id, row.depth);

    // Unity と同じく、焦点と一緒に選択も移る（焦点の枠だけが動き、Delete は元の物に効いていた）。
    // Shift を押していれば範囲を広げる
    const go = (next: FlatRow | undefined) => {
      if (!next) return;
      focusNode(next.node.id);
      rowActions.current.select(next.node, { shift: e.shiftKey });
    };

    if (e.key === "ArrowDown") {
      go(flat[index + 1]);
    } else if (e.key === "ArrowUp") {
      go(flat[index - 1]);
    } else if (e.key === "ArrowRight") {
      // 閉じているなら開く。開いているなら最初の子へ（＝次の行）
      if (hasChildren && !open) setExpanded(row.node.id, true);
      else if (hasChildren) go(flat[index + 1]);
    } else {
      // 開いているなら閉じる。閉じている（子が無い）なら親へ戻る
      if (hasChildren && open) setExpanded(row.node.id, false);
      else if (row.parentId) go(flat.find((r) => r.node.id === row.parentId));
    }
  };

  // ---- メニューの中身 -------------------------------------------------------

  /** プレハブの一覧（フォルダごと）。選ぶと parent の下に置く（null はいちばん上） */
  const prefabItems = (parent: GameObjectNode | null, keyBase: string): PopupItem[] =>
    groupByFolder(prefabs).map(([folder, items]) => ({
      key: `${keyBase}/${folder}`,
      label: folder,
      children: items.map((p) => ({
        key: `${keyBase}/${p.assetPath}`,
        label: p.name,
        onSelect: () => void addPrefabUnderSelected(p.assetPath, parent),
      })),
    }));

  /** 空の GameObject を parentId の下に作り（""はいちばん上）、そのまま名前の欄にする */
  const createEmpty = (parentId: string) =>
    void gameObjectOp("create-empty", { parentId }, t("hierarchy.gameobject_op.create_empty")).then((ids) => {
      if (ids?.[0]) setRenamingId(ids[0]);
    });

  /** Unity の GameObject メニュー（ツールが足した作成の項目）をそのまま並べる */
  const createItems = (): PopupItem[] => {
    const root: PopupItem[] = [];
    for (const e of catalog?.items ?? []) {
      if (!e.path.startsWith("GameObject/")) continue;
      const parts = e.path.split("/").slice(1);
      let level = root;
      parts.forEach((part, i) => {
        const key = `create/${parts.slice(0, i + 1).join("/")}`;
        let node = level.find((n) => n.key === key);
        if (!node) {
          node = { key, label: part, children: i < parts.length - 1 ? [] : undefined };
          if (i === parts.length - 1) {
            node.disabled = !e.enabled;
            node.onSelect = () => void runItem(e);
          }
          level.push(node);
        }
        level = node.children ?? [];
      });
    }
    return root;
  };

  const popupNode = popup?.nodeId ? findInTree(roots ?? [], popup.nodeId) : null;

  const popupItems = (): PopupItem[] => {
    if (!popup) return [];
    if (popup.kind === "plus") {
      return [
        // Unity の組み込みの項目はメニューの一覧に出てこないので、ここで足す
        { key: "plus/empty", label: "Create Empty", shortcut: keysOf("create-empty"), onSelect: () => createEmpty("") },
        {
          key: "plus/prefab",
          label: selectedNode
            ? t("hierarchy.menu.place_prefab_under", { name: selectedNode.name })
            : t("hierarchy.menu.place_prefab"),
          children: prefabItems(selectedNode, "plus"),
          disabled: prefabs.length === 0,
        },
        ...createItems().map((it, i) => (i === 0 ? { ...it, separator: true } : it)),
      ];
    }
    if (popup.kind === "scene") {
      return [
        {
          key: "scene/save",
          label: t("hierarchy.menu.save_scene"),
          shortcut: keysOf("save-scene"),
          disabled: !dumpedScenePath || unsaved.saving || unsaved.inModal,
          onSelect: () => void unsaved.save(),
        },
        {
          key: "scene/open",
          label: t("menubar.file.open_scene"),
          children: scenes.map((sc) => ({
            key: `scene/open/${sc.assetPath}`,
            label: sc.assetPath.replace(/^Assets\//, ""),
            checked: sc.assetPath === dumpedScenePath,
            onSelect: () => void openScene(sc.assetPath),
          })),
        },
        {
          // シーンを重ねて開く（Unity の Open Scene Additive）。開いているものには印
          key: "scene/additive",
          label: t("hierarchy.menu.open_additive"),
          disabled: !dumpedScenePath,
          children: scenes
            .filter((sc) => sc.assetPath !== dumpedScenePath)
            .map((sc) => ({
              key: `scene/additive/${sc.assetPath}`,
              label: sc.assetPath.replace(/^Assets\//, ""),
              checked: extraScenes.some((x) => x.path === sc.assetPath),
              onSelect: () => void sceneOp("add", sc.assetPath),
            })),
        },
        {
          key: "scene/new",
          label: t("menubar.file.new_scene"),
          onSelect: () => {
            const names = new Set(scenes.map((sc) => sc.assetPath));
            let n = 1;
            while (names.has(`Assets/Scenes/New Scene ${n}.unity`)) n++;
            void createScene(`Assets/Scenes/New Scene ${n}.unity`);
          },
        },
        {
          key: "scene/prefab",
          label: t("hierarchy.menu.open_prefab"),
          separator: true,
          disabled: prefabs.length === 0,
          children: groupByFolder(prefabs).map(([folder, items]) => ({
            key: `scene/prefab/${folder}`,
            label: folder,
            children: items.map((p) => ({
              key: `scene/prefab/${p.assetPath}`,
              label: p.name,
              checked: p.assetPath === dumpedPrefabPath,
              onSelect: () => void openPrefab(p.assetPath),
            })),
          })),
        },
        ...(dumpedPrefabPath && selectedScene
          ? [
              {
                key: "scene/back",
                label: t("hierarchy.menu.back_to_scene"),
                onSelect: () => void openScene(selectedScene),
              },
            ]
          : []),
        {
          key: "scene/refresh",
          label: t("hierarchy.refresh"),
          separator: true,
          disabled: running,
          onSelect: () => void refresh(),
        },
      ];
    }
    // 行の右クリック / 長押し
    const node = popupNode;
    if (!node) return [];
    const targets = targetsOf(node);
    const many = targets.length > 1;
    return [
      // Unity の右クリックと同じく、押した物の子に作る
      { key: "row/empty", label: "Create Empty", shortcut: keysOf("create-empty-child"), onSelect: () => createEmpty(node.id) },
      ...(!ms.picking
        ? [{ key: "row/select", label: t("select.start"), onSelect: () => { ms.click(node.id, { ctrl: !ms.has(node.id) }); ms.setPicking(true); } }]
        : []),
      {
        key: "row/prefab",
        label: t("hierarchy.menu.place_prefab_here"),
        children: prefabItems(node, "row"),
        disabled: prefabs.length === 0 || adding,
      },
      {
        // Unity の Hierarchy の右クリック → Prefab と同じ。つながりを外す・Prefab にする
        key: "row/prefabOps",
        label: t("hierarchy.menu.prefab"),
        disabled: !!dumpedPrefabPath,
        children: (
          [
            ["unpack", "unpack", "hierarchy.menu.unpack"],
            ["unpack-completely", "unpack_completely", "hierarchy.menu.unpack_completely"],
            ["make-prefab", "make_prefab", "hierarchy.menu.make_prefab"],
            ["make-variant", "make_variant", "hierarchy.menu.make_variant"],
          ] as const
        ).map(([action, key, label]) => ({
          key: `row/prefabOps/${action}`,
          label: t(label),
          onSelect: () =>
            void gameObjectOp(action, { targetIds: targets.map((x) => x.id) }, labelFor(key, targets)),
        })),
      },
      // 目・押す印（指の端末では行の列を常には出さないので、ここからも変えられるようにする）
      ...(dumpedScenePath
        ? [
            {
              key: "row/hide",
              label: visibility.hidden.has(node.id) ? t("hierarchy.menu.show_in_scene") : t("hierarchy.menu.hide_in_scene"),
              separator: true,
              onSelect: () => void setVisibilityFor(targets, "hidden", !visibility.hidden.has(node.id)),
            },
            {
              key: "row/pick",
              label: visibility.unpickable.has(node.id) ? t("hierarchy.menu.enable_picking") : t("hierarchy.menu.disable_picking"),
              onSelect: () => void setVisibilityFor(targets, "picking", !visibility.unpickable.has(node.id)),
            },
          ]
        : []),
      // Unity の Hierarchy の右クリックと同じ編集（選んでいる物が対象。キーと同じ動き）
      ...(["cut", "copy", "paste", "paste-child", "rename", "duplicate"] as const).map((id, i) => ({
        key: `row/${id}`,
        label: t(`shortcut.name.${id}`),
        shortcut: keysOf(id),
        separator: i === 0 || id === "rename",
        disabled: !many && selectedNode?.id !== node.id,
        onSelect: () => void emitShortcut(id),
      })),
      {
        key: "row/active",
        label: isActiveShown(node) ? t("hierarchy.menu.deactivate") : t("hierarchy.menu.activate"),
        shortcut: keysOf("toggle-active"),
        onSelect: () => (many ? setActiveAll(targets, !isActiveShown(node)) : void toggleActive(node)),
      },
      ...(!many && dumpedScenePath
        ? [
            {
              key: "row/refs",
              label: t("refs.find"),
              separator: true,
              onSelect: () => void refs.findReferences({ targetId: node.id }, node.name),
            },
            {
              key: "row/deps",
              label: t("refs.deps"),
              onSelect: () => void refs.showDependencies({ targetId: node.id }, node.name),
            },
          ]
        : []),
      {
        key: "row/properties",
        label: t("hierarchy.menu.properties"),
        onSelect: () => panelHost?.showPanel("inspector"),
      },
      {
        key: "row/delete",
        label: deleteArmed
          ? t("hierarchy.delete.confirm_button")
          : t("hierarchy.menu.delete"),
        shortcut: keysOf("delete"),
        separator: true,
        disabled: deleting || (!many && selectedNode?.id !== node.id),
        keepOpen: !deleteArmed,
        onSelect: () => {
          if (!deleteArmed) {
            setDeleteNotice(null);
            setDeleteError(null);
            setDeleteBlockReason(null);
            setDeleteArmed(true);
            return;
          }
          setDeleteArmed(false);
          if (many) {
            ms.clear();
            void deleteMany(targets);
          } else void deleteSelected();
        },
      },
    ];
  };

  const openPopup = (kind: "plus" | "scene", e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setDeleteArmed(false);
    setPopup({ kind, x: r.left, y: r.bottom + 2 });
  };

  const q = query.trim().toLowerCase();
  // Unity の Hierarchy の検索と同じく「t:型」で、その型のコンポーネントを持つ物に絞る（名前の語と組み合わせられる）
  const searched = useMemo(() => {
    if (!q) return null;
    const words = q.split(/\s+/).filter(Boolean);
    const types = words.filter((w) => w.startsWith("t:") && w.length > 2).map((w) => w.slice(2));
    const names = words.filter((w) => !(w.startsWith("t:") && w.length > 2));
    return flattenAll(roots ?? [])
      .filter((r) => {
        const name = r.node.name.toLowerCase();
        if (!names.every((w) => name.includes(w))) return false;
        return types.every((ty) => r.node.components.some((c) => c.toLowerCase() === ty || c.toLowerCase().endsWith("." + ty)));
      })
      .map((r) => ({ ...r, depth: 0 }));
  }, [roots, q]);
  const shown = searched ?? flat;
  // ★複数選べる（Shift・Ctrl・スマホは2本指でなぞる）。Inspector は最後に押した物を出す
  const ms = useMultiSelect(shown.map((r) => r.node.id));
  // ほかのパネル（Scene の押して選ぶ・囲んで選ぶ）から「これらを選ぶ」が来たら、そのとおりに選ぶ
  const [appliedRequest, setAppliedRequest] = useState(0);
  const requestedIds = selectionRequest && selectionRequest.seq !== appliedRequest ? selectionRequest.ids : null;
  if (selectionRequest && requestedIds) {
    setAppliedRequest(selectionRequest.seq);
    ms.setMany(requestedIds);
  }
  // ほかのパネルから1つ選ばれた（Inspector の欄から指し示すなど）ら、その物だけを選んだことにする
  const [syncedId, setSyncedId] = useState<string | null>(null);
  if ((selectedNode?.id ?? null) !== syncedId) {
    setSyncedId(selectedNode?.id ?? null);
    const inRequest = !!selectedNode && !!selectionRequest?.ids.includes(selectedNode.id);
    if (selectedNode && !ms.has(selectedNode.id) && !inRequest) ms.only(selectedNode.id);
    if (!selectedNode && ms.selected.length <= 1 && !ms.picking && !requestedIds) ms.only(null);
  }
  // 選んでいる物すべてを文脈へ写す（Scene の縁取り・まとめて直す Inspector が読む）
  useEffect(() => {
    setSelectedIds(ms.selected);
  }, [ms.selected, setSelectedIds]);
  const twoFingerRef = useTwoFingerSelect("data-drop-node-id", ms.range);
  // 行に渡す関数は変わらないものにする（TreeRow の memo を効かせる）。中身は最新の値で動く
  // 中身は下（使う関数がそろってから）で毎回差し替える
  const rowActions = useRef<RowActions>({ select: () => {}, menu: () => {}, drag: () => {}, move: () => {} });
  /** FaceEmo が入っているか（選んだアバターで開くメニュー項目が一覧にある）。入っていれば、アバターの行に起動ボタンを出す */
  const faceEmoEntry = catalog?.items.find((it) => it.path === FACEEMO_LAUNCH_MENU);
  const onLaunchFaceEmo = useCallback(
    (n: GameObjectNode) => {
      if (!faceEmoEntry) return;
      void runMenuEntry(faceEmoEntry, () => runItem(faceEmoEntry, n.id, { quietIfClean: true }), panelHost, (type) => type === FACEEMO_WINDOW_TYPE);
    },
    [faceEmoEntry, runItem, panelHost],
  );
  /** 行のチェック。選んでいる複数の物の 1 つなら、Unity と同じくまとめて切り替える（押した物の逆の値に揃える） */
  const toggleRowActions = useRef<(n: GameObjectNode) => void>(() => {});
  const onRowToggleActive = useCallback((n: GameObjectNode) => toggleRowActions.current(n), []);
  /** 目・押す印を押した。選んでいる物の上ならまとめて（Unity と同じ）。Alt は子を巻き込まない */
  const visActions = useRef<(n: GameObjectNode, what: "hidden" | "picking", alt: boolean) => void>(() => {});
  const onRowVisibility = useCallback(
    (n: GameObjectNode, what: "hidden" | "picking", alt: boolean) => visActions.current(n, what, alt),
    [],
  );
  const nodeOf = (id: string) => findInTree(roots ?? [], id);
  /** 右クリック・長押しした物が選択に入っていればまとめて、でなければその物だけ */
  const targetsOf = (n: GameObjectNode): GameObjectNode[] =>
    ms.has(n.id) && ms.selected.length > 1
      ? ms.selected.map(nodeOf).filter((x): x is GameObjectNode => x !== null)
      : [n];
  useEffect(() => {
    toggleRowActions.current = (n) => {
      const list = targetsOf(n);
      if (list.length > 1) void setActiveMany(list, !isActiveShown(n));
      else void toggleActive(n);
    };
  });
  /** まとめて有効・無効にする（Unity と同じく、押した物の逆の値に揃える） */
  const setActiveAll = (list: GameObjectNode[], value: boolean) => {
    void setActiveMany(list.filter((n) => isActiveShown(n) !== value), value);
  };

  // --- キーボードショートカット（Unity と同じ。EditorShortcuts が知らせてくる） ---------------
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const onRowRename = useCallback(
    (n: GameObjectNode, name: string | null) => {
      setRenamingId(null);
      if (name) void renameNode(n, name);
    },
    [renameNode],
  );
  const [confirmDelete, setConfirmDelete] = useState<GameObjectNode[] | null>(null);
  /** 今の対象（選んでいる物。複数選んでいればすべて） */
  const currentTargets = (): GameObjectNode[] => {
    if (!selectedNode) return [];
    return ms.has(selectedNode.id) ? targetsOf(selectedNode) : [selectedNode];
  };
  const parentIdOf = (id: string) => {
    const chain = pathTo(roots ?? [], id);
    return chain && chain.length > 1 ? chain[chain.length - 2].id : "";
  };
  const labelFor = (
    key: "duplicate" | "paste" | "move" | "unpack" | "unpack_completely" | "make_prefab" | "make_variant",
    list: { name: string }[],
  ) =>
    list.length === 1
      ? t(`hierarchy.gameobject_op.${key}`, { name: list[0].name })
      : t(`hierarchy.gameobject_op.${key}`, { name: t("hierarchy.gameobject_op.many", { count: list.length }) });
  const pasteInto = (parentId: string, under: boolean) => {
    const clip = goClipboard;
    if (!clip) return;
    const nodes = clip.ids.map(nodeOf).filter((x): x is GameObjectNode => x !== null);
    if (nodes.length === 0) return;
    if (clip.op === "cut") {
      void gameObjectOp("move", { targetIds: clip.ids, parentId }, labelFor("move", nodes));
      setGoClipboard(null);
    } else {
      void gameObjectOp(
        "paste",
        { targetIds: clip.ids, parentId, parentMode: under || parentId ? "under" : "root" },
        labelFor("paste", nodes),
      );
    }
  };
  const makeRowActions = (): RowActions => ({
    select: (n: GameObjectNode, mods: ClickMods) => {
      const was = ms.has(n.id);
      if (!ms.click(n.id, mods) || mods.shift || !was) void selectNode(n);
    },
    menu: (n: GameObjectNode, x: number, y: number) => {
      // Unity と同じく、右クリックした行を選んでからメニューを出す（選んでいる物の上ならそのまま）
      if (!ms.has(n.id)) void selectNode(n);
      setDeleteArmed(false);
      setPopup({ kind: "row", x, y, nodeId: n.id });
    },
    /** 行をつかんだ。選んでいる物の上ならまとめて運ぶ（Unity と同じ） */
    drag: (e: React.PointerEvent, n: GameObjectNode) => {
      const list = targetsOf(n);
      const [first, ...rest] = list.map((x): DraggedAsset => ({ path: x.id, name: x.name, from: "gameobject" }));
      startAssetDrag(e, first ? { ...first, more: rest } : null);
    },
    /**
     * 運んできた行を動かす。target が null なら（空いた所）シーンのいちばん上へ。
     * zone が in なら target の子へ、before・after なら target の前・後ろへ
     */
    move: (ids: string[], target: GameObjectNode | null, zone: AssetDropZone) => {
      const nodes = ids.map(nodeOf).filter((x): x is GameObjectNode => x !== null);
      if (nodes.length === 0) return;
      if (target) {
        // 自分自身の上・自分の子の中へは動かせない（Unity も断る）。何もしない
        const chain = pathTo(roots ?? [], target.id) ?? [];
        if (chain.some((a) => ids.includes(a.id))) return;
      }
      const label = labelFor("move", nodes);
      if (!target) void gameObjectOp("move", { targetIds: ids, parentId: "" }, label);
      else if (zone === "in") void gameObjectOp("move", { targetIds: ids, parentId: target.id }, label);
      else void gameObjectOp("move", { targetIds: ids, siblingOf: target.id, place: zone }, label);
    },
  });
  useEffect(() => {
    rowActions.current = makeRowActions();
    visActions.current = (n, what, alt) => {
      const list = targetsOf(n);
      const set = what === "hidden" ? visibility.hidden : visibility.unpickable;
      // 押した物の逆に揃える（有効・無効と同じ）
      void setVisibilityFor(list, what, !set.has(n.id), !alt);
    };
  });
  const onRowSelect = useCallback((n: GameObjectNode, mods: ClickMods) => rowActions.current.select(n, mods), []);
  const onRowMenu = useCallback((n: GameObjectNode, x: number, y: number) => rowActions.current.menu(n, x, y), []);
  const onRowDragStart = useCallback((e: React.PointerEvent, n: GameObjectNode) => rowActions.current.drag(e, n), []);
  // Project からアセットを落とす: 行なら子として、空いた所ならいちばん上に置く（Unity と同じ）
  const dropRef = useAssetDropTarget<HTMLDivElement>((d, target) => {
    const id = target.closest("[data-drop-node-id]")?.getAttribute("data-drop-node-id");
    const parent = id ? findNode(roots ?? [], id) : null;
    // 行を運んできた: 親の付け替え・並べ替え（空いた所ならいちばん上へ）
    if (d.asset.from === "gameobject") {
      rowActions.current.move(
        [d.asset, ...(d.asset.more ?? [])].map((a) => a.path),
        parent,
        d.zone,
      );
      return;
    }
    void (async () => {
      for (const a of [d.asset, ...(d.asset.more ?? [])]) {
        if (MODEL_ASSET.test(a.name)) await addPrefabUnderSelected(a.path, parent);
      }
    })();
  });

  const handleShortcut = (id: ShortcutId): boolean => {
    const targets = currentTargets();
    const sel = selectedNode;
    switch (id) {
      case "create-empty":
      case "create-empty-child": {
        const parentId = id === "create-empty-child" ? (sel?.id ?? "") : sel ? parentIdOf(sel.id) : "";
        createEmpty(parentId);
        return true;
      }
      case "toggle-active":
        if (!sel) return false;
        setActiveAll(targets, !isActiveShown(sel));
        return true;
      case "duplicate":
        if (targets.length === 0) return false;
        void gameObjectOp("duplicate", { targetIds: targets.map((n) => n.id) }, labelFor("duplicate", targets));
        return true;
      case "delete":
        if (targets.length === 0) return false;
        setConfirmDelete(targets);
        return true;
      case "rename":
        if (!sel || targets.length !== 1) return false;
        setRenamingId(sel.id);
        return true;
      case "copy":
      case "cut":
        if (targets.length === 0) return false;
        setGoClipboard({ op: id, ids: targets.map((n) => n.id) });
        toast(t(id === "copy" ? "hierarchy.clip.copied" : "hierarchy.clip.cut", { count: targets.length }), "info");
        return true;
      case "paste":
        if (!goClipboard) return false;
        pasteInto(sel ? parentIdOf(sel.id) : "", false);
        return true;
      case "paste-child":
        if (!goClipboard || !sel) return false;
        pasteInto(sel.id, true);
        return true;
      case "select-all":
        ms.selectAll();
        return true;
      case "deselect-all":
        ms.clear();
        deselectForRootAdd();
        return true;
      case "select-children": {
        // Unity と同じ: 選んでいる物とその下をすべて選ぶ（閉じていれば開く）
        const all: GameObjectNode[] = [];
        const walk = (n: GameObjectNode) => {
          all.push(n);
          if (n.children.length) setExpanded(n.id, true);
          n.children.forEach(walk);
        };
        targets.forEach(walk);
        if (all.length === 0) return false;
        ms.setMany(all.map((n) => n.id));
        return true;
      }
      case "invert-selection": {
        const visible = shown.map((r) => r.node.id);
        ms.setMany(visible.filter((id) => !ms.has(id)));
        return true;
      }
      default:
        return false;
    }
  };
  const shortcutRef = useRef(handleShortcut);
  useEffect(() => {
    shortcutRef.current = handleShortcut;
  });
  useEffect(() => onShortcut((id) => shortcutRef.current(id)), []);

  const headerName = dumpedPrefabPath
    ? (dumpedPrefabPath.split("/").pop() ?? dumpedPrefabPath)
    : unsaved.sceneName || (dumpedScenePath ?? "");

  return (
    <div
      className={styles.hierarchyPanel}
      data-shortcut-scope="hierarchy"
      ref={(el) => {
        rootRef.current = el;
        dropRef(el);
      }}
      data-asset-drop=""
      data-asset-accept={MODEL_ASSET_ACCEPT}
      data-asset-from="asset,gameobject"
    >
      {refs.dialog}
      {/* Unity の Hierarchy と同じ: 「＋」と検索欄だけ */}
      <div className={styles.hierarchyToolbar}>
        <button
          type="button"
          className={styles.hierarchyPlus}
          aria-label={t("hierarchy.menu.create")}
          onClick={(e) => openPopup("plus", e)}
          disabled={roots === null || adding}
        >
          <Icon name="plus" />
          <Icon name="chevronDown" size={10} />
        </button>
        <input
          type="search"
          spellCheck={false}
          data-search
          className={styles.hierarchySearch}
          placeholder={t("hierarchy.search")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={stopEnterPropagation}
        />
      </div>

      {/* シーンが1枚も無い（新しく作ったプロジェクト）。ここ以外に進みようがない */}
      {noScenes && !running && (
        <p className={styles.muted}>
          {t("hierarchy.scene.none_hint")}{" "}
          <button
            type="button"
            className={styles.inspectorMinorButton}
            disabled={sceneCreating}
            onClick={() => void createScene("Assets/Scenes/Main.unity")}
          >
            {sceneCreating ? t("hierarchy.scene.creating") : t("hierarchy.scene.new")}
          </button>
        </p>
      )}
      {sceneCreateNotice && <p className={styles.structuralAddNotice}>{sceneCreateNotice}</p>}
      {sceneCreateError ? <ErrorNotice error={sceneCreateError} /> : null}
      {error ? <ErrorNotice error={error} onRetry={() => void refresh()} /> : null}
      <PanelActivity overlay running={running || adding || deleting} runningLabel={t("hierarchy.fetching")} />
      {deleteNotice && <p className={styles.structuralAddNotice}>{deleteNotice}</p>}
      {deleteError ? <ErrorNotice error={deleteError} /> : null}
      {deleteBlockReason && (
        <p className={styles.inspectorValidationError} role="alert">
          {deleteBlockReason}
        </p>
      )}
      {addNotice && <p className={styles.structuralAddNotice}>{addNotice}</p>}
      {addError ? <ErrorNotice error={addError} /> : null}
      {addBlockReason && (
        <p className={styles.inspectorValidationError} role="alert">
          {addBlockReason}
        </p>
      )}
      {restoreNotice && <p className={styles.structuralAddNotice}>{restoreNotice}</p>}
      {restoreError ? <ErrorNotice error={restoreError} /> : null}
      {revertReloading && <p className={styles.muted}>{t("hierarchy.revert_reloading")}</p>}
      {revertNotice && <p className={styles.structuralAddNotice}>{revertNotice}</p>}
      {revertError ? <ErrorNotice error={revertError} /> : null}
      {unsaved.error ? <ErrorNotice error={unsaved.error} /> : null}
      {toggleActiveError ? <ErrorNotice error={toggleActiveError} /> : null}
      {visibilityError ? <ErrorNotice error={visibilityError} /> : null}

      {/* シーン名の行（Unity と同じく、未保存なら「*」）。「⋮」で保存・シーンやプレハブを開く */}
      {(dumpedScenePath || dumpedPrefabPath) && (
        <div className={styles.hierarchySceneRow} title={dumpedPrefabPath ?? dumpedScenePath ?? ""}>
          <span className={styles.hierarchySceneName}>
            {dumpedPrefabPath ? `${t("hierarchy.prefab_prefix")} ` : ""}
            {headerName}
            {!dumpedPrefabPath && unsaved.dirty ? "*" : ""}
          </span>
          <button
            type="button"
            className={styles.hierarchySceneMenu}
            aria-label={t("hierarchy.menu.scene")}
            onClick={(e) => openPopup("scene", e)}
          >
            <Icon name="more" />
          </button>
        </div>
      )}

      {roots === null && !running && !error && (
        <p className={styles.muted}>
          {t("hierarchy.not_dumped")}{" "}
          <button type="button" className={styles.button} onClick={() => void refresh()}>
            {t("hierarchy.load")}
          </button>
        </p>
      )}

      {roots !== null && roots.length > 0 && (
        <ul
          className={styles.hierarchyRoot}
          ref={(el) => {
            treeRef.current = el;
            twoFingerRef(el);
          }}
          onKeyDown={onTreeKeyDown}
        >
          {shown.map((row) => (
            <Fragment key={row.node.id}>
            {!searched && row.depth === 0 && extraScenes.some((x) => x.firstRootId === row.node.id) && (
              <ExtraSceneHeader scene={extraScenes.find((x) => x.firstRootId === row.node.id)!} onOp={(op, p) => void sceneOp(op, p)} />
            )}
            <TreeRow
              key={row.node.id}
              row={row}
              selected={ms.has(row.node.id)}
              expanded={isExpanded(row.node.id, row.depth)}
              tabbable={row.node.id === tabbableId}
              onSelect={onRowSelect}
              onToggle={setExpanded}
              onFocus={setFocusedId}
              onToggleActive={onRowToggleActive}
              active={isActiveShown(row.node)}
              renaming={renamingId === row.node.id}
              onRename={onRowRename}
              onMenu={onRowMenu}
              onDragStart={onRowDragStart}
              hidden={dumpedScenePath ? visibility.hidden.has(row.node.id) : null}
              unpickable={dumpedScenePath ? visibility.unpickable.has(row.node.id) : null}
              onVisibility={onRowVisibility}
              onLaunchFaceEmo={faceEmoEntry ? onLaunchFaceEmo : undefined}
            />
            </Fragment>
          ))}
        </ul>
      )}
      {/* 中身の無い、重ねて開いたシーン（先頭の物が無いので行の前に見出しを出せない） */}
      {!q &&
        extraScenes
          .filter((x) => !x.firstRootId)
          .map((x) => <ExtraSceneHeader key={x.path} scene={x} onOp={(op, p) => void sceneOp(op, p)} />)}
      {sceneOpError ? <ErrorNotice error={sceneOpError} /> : null}
      <SelectionBar ms={ms} total={shown.length} />
      {roots !== null && roots.length > 0 && q && shown.length === 0 && (
        <p className={styles.muted}>{t("hierarchy.search_none")}</p>
      )}

      {confirmDelete && (
        <div className={styles.modalOverlay} onClick={() => setConfirmDelete(null)}>
          <div className={styles.modal} role="alertdialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <h2 className={styles.modalTitle}>
              {confirmDelete.length === 1
                ? t("hierarchy.delete.confirm_one", { name: confirmDelete[0].name })
                : t("hierarchy.delete.confirm_many", { count: confirmDelete.length })}
            </h2>
            <p>{t("hierarchy.delete.confirm_note")}</p>
            <div className={styles.modalActions}>
              <button type="button" className={styles.button} autoFocus onClick={() => setConfirmDelete(null)}>
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className={`${styles.button} ${styles.buttonDanger}`}
                onClick={() => {
                  const list = confirmDelete;
                  setConfirmDelete(null);
                  // 消した物を選んだまま残さない（件数の帯が残っていた）
                  if (list.length > 1) ms.clear();
                  if (list.length > 1) void deleteMany(list);
                  else if (list[0]?.id === selectedNode?.id) void deleteSelected();
                  else void deleteMany(list);
                }}
              >
                {t("hierarchy.menu.delete")}
              </button>
            </div>
          </div>
        </div>
      )}

      {popup && (
        <PopupMenu
          items={popupItems()}
          x={popup.x}
          y={popup.y}
          onClose={() => {
            setPopup(null);
            setDeleteArmed(false);
          }}
        />
      )}
    </div>
  );
}
