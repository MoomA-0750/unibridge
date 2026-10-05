"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GameObjectNode } from "@/lib/types";
import { stopEnterPropagation } from "@/lib/inspector";
import { useSearchShortcut } from "./useSearchShortcut";
import { useHierarchy } from "../context/HierarchyContext";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import { PanelActivity } from "./PanelActivity";
import { fetchUnityStatus, submitSceneSaveJob } from "@/lib/api";
import { awaitJobDone } from "@/lib/jobs";
import styles from "../ui.module.css";

/** 未保存の変更を見に行く間隔。`/status` はメインスレッドを通らないので軽い */
const DIRTY_POLL_MS = 5000;

/**
 * 表示中のシーンに**未保存の変更がある**ことを常設で出し、保存できるようにする。
 *
 * メニュー実行の結果には保存ボタンを付けたが、ツールの窓で押した結果
 * （FaceEmo の Apply でアバターに足されたもの等）にはどこにも保存の口が無かった。
 * 常駐は無操作で終わり、そのとき未保存の変更は捨てられる。
 * **勝手には保存しない**（bakeの生成物まで焼き付く。F21-7）
 */
function UnsavedSceneBar({ scenePath }: { scenePath: string }) {
  const t = useT();
  const [dirty, setDirty] = useState(false);
  const [inModal, setInModal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const sceneName = scenePath.split("/").pop()?.replace(/\.unity$/, "") ?? "";

  useEffect(() => {
    let alive = true;
    const check = async () => {
      try {
        const st = await fetchUnityStatus();
        if (!alive) return;
        const names = (st.dirtyScenes ?? "").split(",").map((n) => n.trim());
        setDirty(names.includes(sceneName));
        setInModal(st.inModal === true);
      } catch {
        // 見に行けなかっただけ。表示は前のまま
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), DIRTY_POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [sceneName]);

  if (!dirty) return null;

  const save = async () => {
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

  return (
    <>
      <p className={styles.inspectorNoticeWarn}>
        {t("hierarchy.unsaved_scene", { name: sceneName })}{" "}
        <button
          type="button"
          className={styles.inspectorMinorButton}
          // ダイアログ待ちの間に積むと、答えるまで待たされるだけなので押させない
          disabled={saving || inModal}
          onClick={() => void save()}
        >
          {saving ? t("menus.saving_scene") : t("menus.save_scene")}
        </button>
      </p>
      {error ? <ErrorNotice error={error} /> : null}
    </>
  );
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

function TreeRow({
  row,
  selected,
  expanded,
  tabbable,
  onSelect,
  onToggle,
  onFocus,
  onToggleActive,
  togglingActive,
}: {
  row: FlatRow;
  selected: boolean;
  expanded: boolean;
  /** キーボードでツリーに入ってきた時に降りる行かどうか（roving tabindex） */
  tabbable: boolean;
  onSelect: (node: GameObjectNode) => void;
  onToggle: (id: string, next: boolean) => void;
  onFocus: (id: string) => void;
  /** 有効/無効の切り替え。Prefabモードでもシーンでも同じ */
  onToggleActive: (node: GameObjectNode) => void;
  /** 何かの行を切り替え中（その間は全部の行で押せない） */
  togglingActive: boolean;
}) {
  const { node, depth } = row;
  const hasChildren = node.children.length > 0;
  // ★選ばれたら見える所まで送る（ほかのパネルから選んだとき、木の下の方で見えなかった）
  const rowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected) rowRef.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  return (
    <li>
      <div
        ref={rowRef}
        className={`${styles.hierarchyRow} ${selected ? styles.hierarchyRowSelected : ""}`}
        style={{ paddingLeft: depth * 16 }}
      >
        {hasChildren ? (
          <button
            type="button"
            className={styles.hierarchyToggle}
            // Tabで開閉ボタンには止まらない（開閉は←→でやる）。
            // 止めると1つのGameObjectにつき2回Tabを押すことになる
            tabIndex={-1}
            onClick={() => onToggle(node.id, !expanded)}
          >
            {expanded ? "▾" : "▸"}
          </button>
        ) : (
          <span className={styles.hierarchyToggle} />
        )}
        {/* Unity の Hierarchy と同じ、行での有効/無効（元の服を隠すのが1手になる） */}
        <input
          type="checkbox"
          className={styles.hierarchyActiveCheck}
          checked={node.active}
          disabled={togglingActive}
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
          className={
            node.active ? styles.hierarchyName : styles.hierarchyNameInactive
          }
          title={node.components.join(", ")}
          onClick={() => onSelect(node)}
          onFocus={() => onFocus(node.id)}
        >
          <span className={styles.hierarchyNameText}>{node.name}</span>
          <span className={styles.hierarchyComponentCount}>
            {node.components.length}
          </span>
        </button>
      </div>
    </li>
  );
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
    togglingActiveId,
    toggleActiveError,
    selectNode,
    deselectForRootAdd,
    isExpanded,
    setExpanded,
    addPrefabPath,
    setAddPrefabPath,
    addPrefabFilter,
    setAddPrefabFilter,
    adding,
    addPrefabUnderSelected,
    addBlockReason,
    addNotice,
    addError,
    deleteConfirming,
    setDeleteConfirming,
    deleting,
    deleteSelected,
    deleteBlockReason,
    deleteNotice,
    setDeleteNotice,
    deleteError,
    setDeleteError,
    setDeleteBlockReason,
    removedRows,
    restoreRemoved,
    restoringAssetId,
    restoreNotice,
    restoreError,
    restoreBlockReason,
    revertReloading,
    revertNotice,
    revertError,
  } = useHierarchy();

  // 取りに行くのは**ツリーが表示された時**。providerはページを開いた時点で
  // 立つので、そちらで取ると閉じているレイアウトでも常駐Unityを起こす。
  // 2回目以降は `ensureLoaded` 側が何もしない
  useEffect(() => {
    ensureLoaded();
  }, [ensureLoaded]);

  const rootRef = useRef<HTMLDivElement>(null);
  useSearchShortcut(rootRef);

  /**
   * 「シーンを作る」を開いているか。
   * **シーンが1枚も無いときは最初から開いておく**（そこ以外に進みようがない）
   */
  const [newSceneOpen, setNewSceneOpen] = useState(false);
  const [newScenePath, setNewScenePath] = useState("Assets/Scenes/Main.unity");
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

    if (e.key === "ArrowDown") {
      focusNode(flat[index + 1]?.node.id);
    } else if (e.key === "ArrowUp") {
      focusNode(flat[index - 1]?.node.id);
    } else if (e.key === "ArrowRight") {
      // 閉じているなら開く。開いているなら最初の子へ（＝次の行）
      if (hasChildren && !open) setExpanded(row.node.id, true);
      else if (hasChildren) focusNode(flat[index + 1]?.node.id);
    } else {
      // 開いているなら閉じる。閉じている（子が無い）なら親へ戻る
      if (hasChildren && open) setExpanded(row.node.id, false);
      else if (row.parentId) focusNode(row.parentId);
    }
  };

  return (
    <div className={styles.fileBrowser} ref={rootRef}>
      <div className={styles.fileBrowserToolbar}>
        <select
          value={assetType}
          onChange={(e) => setAssetType(e.target.value as "scene" | "prefab")}
          disabled={running}
        >
          <option value="scene">{t("hierarchy.type.scene")}</option>
          <option value="prefab">Prefab</option>
        </select>
        {assetType === "scene" ? (
          <select
            value={selectedScene}
            onChange={(e) => setSelectedScene(e.target.value)}
            disabled={running || scenes.length === 0}
          >
            {scenes.length === 0 && (
              <option value="">{t("hierarchy.no_scenes")}</option>
            )}
            {scenes.map((s) => (
              <option key={s.assetPath} value={s.assetPath}>
                {s.name}
              </option>
            ))}
          </select>
        ) : (
          <select
            value={selectedPrefab}
            onChange={(e) => setSelectedPrefab(e.target.value)}
            disabled={running || prefabs.length === 0}
          >
            {prefabs.length === 0 && (
              <option value="">{t("hierarchy.no_prefabs")}</option>
            )}
            {groupByFolder(prefabs).map(([folder, items]) => (
              <optgroup key={folder} label={folder}>
                {items.map((p) => (
                  <option key={p.assetPath} value={p.assetPath}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        )}
        <button
          type="button"
          className={styles.uploadButton}
          onClick={() => void refresh()}
          disabled={running}
        >
          {running ? t("hierarchy.loading") : t("hierarchy.refresh")}
        </button>
        <button
          type="button"
          className={styles.uploadButton}
          onClick={() => setNewSceneOpen((v) => !v)}
          disabled={sceneCreating}
        >
          {t("hierarchy.scene.new")}
        </button>
      </div>

      {/* ------------------------------------------------------------------
          シーンの新規作成。

          **シーンが0枚のときは「無い」で終わらせない。** `-createProject` で
          作ったプロジェクトはこの状態で始まり、シーンが無いと
          Hierarchyもプレビューもアップロードも使えない
      ------------------------------------------------------------------ */}
      {noScenes && !running && (
        <p className={styles.muted}>{t("hierarchy.scene.none_hint")}</p>
      )}

      {(newSceneOpen || (noScenes && !running)) && (
        <div className={styles.structuralAddRow}>
          <input
            type="text"
            className={styles.inspectorEditInput}
            placeholder={t("hierarchy.scene.placeholder")}
            value={newScenePath}
            disabled={sceneCreating}
            onChange={(e) => setNewScenePath(e.target.value)}
            // ここでのEnterは「作る」。押した先で20秒待つ操作なので、
            // 外側（Inspectorの保存）に漏らさない
            onKeyDown={(e) => {
              if (e.key !== "Enter") {
                stopEnterPropagation(e);
                return;
              }
              e.preventDefault();
              e.stopPropagation();
              if (!sceneCreating && newScenePath.trim()) {
                void createScene(newScenePath.trim());
              }
            }}
          />
          <button
            type="button"
            className={styles.uploadButton}
            onClick={() => void createScene(newScenePath.trim())}
            disabled={sceneCreating || newScenePath.trim() === ""}
          >
            {sceneCreating
              ? t("hierarchy.scene.creating")
              : t("hierarchy.scene.new")}
          </button>
        </div>
      )}

      {sceneCreateNotice && (
        <p className={styles.structuralAddNotice}>{sceneCreateNotice}</p>
      )}
      {sceneCreateError ? <ErrorNotice error={sceneCreateError} /> : null}

      {error ? <ErrorNotice error={error} onRetry={() => void refresh()} /> : null}

      <PanelActivity
        running={running}
        runningLabel={t("hierarchy.fetching")}
      />

      {/*
        削除の結果は**選択の外に出す**。ルート直下を消すと選択が無くなるので、
        選択中のブロックの中に置くと「消えたことを伝える文言ごと消える」
        （操作は成功しているのに画面が何も言わない状態になる）
      */}
      {deleteNotice && <p className={styles.structuralAddNotice}>{deleteNotice}</p>}
      {deleteError ? <ErrorNotice error={deleteError} /> : null}

      {/*
        戻した結果も**一覧の外**に出す。最後の1件を戻すとセクションごと消えるので、
        中に置くと「戻したという文言ごと消える」（削除の通知で踏んだのと同じ形）
      */}
      {restoreNotice && <p className={styles.structuralAddNotice}>{restoreNotice}</p>}
      {restoreError ? <ErrorNotice error={restoreError} /> : null}

      {/* 巻き戻しは履歴パネルから実行されるが、**ツリーを取り直したのはこちら**なので
          結果もここに出す（選択が解除されることがあるので選択の外に置く） */}
      {revertReloading && (
        <p className={styles.muted}>{t("hierarchy.revert_reloading")}</p>
      )}
      {revertNotice && <p className={styles.structuralAddNotice}>{revertNotice}</p>}
      {revertError ? <ErrorNotice error={revertError} /> : null}

      {dumpedScenePath && <UnsavedSceneBar scenePath={dumpedScenePath} />}
      {dumpedScenePath && (
        <p className={styles.muted}>
          {t("hierarchy.scene_label", { path: dumpedScenePath })}
        </p>
      )}
      {dumpedPrefabPath && (
        <p className={styles.muted}>
          {t("hierarchy.prefab_label", { path: dumpedPrefabPath })}
        </p>
      )}

      {roots === null && !running && !error && (
        <p className={styles.muted}>{t("hierarchy.not_dumped")}</p>
      )}

      {toggleActiveError ? <ErrorNotice error={toggleActiveError} /> : null}
      {roots !== null && roots.length > 0 && (
        <ul
          className={styles.hierarchyRoot}
          ref={treeRef}
          onKeyDown={onTreeKeyDown}
        >
          {flat.map((row) => (
            <TreeRow
              key={row.node.id}
              row={row}
              selected={row.node.id === selectedNode?.id}
              expanded={isExpanded(row.node.id, row.depth)}
              tabbable={row.node.id === tabbableId}
              onSelect={(n) => void selectNode(n)}
              onToggle={setExpanded}
              onFocus={setFocusedId}
              onToggleActive={(n) => void toggleActive(n)}
              togglingActive={togglingActiveId !== null}
            />
          ))}
        </ul>
      )}

      {/*
        隠しているもの（Prefabの削除オーバーライド）の一覧。GameObjectとコンポーネントを
        同じ列に並べ、行に種別を出す。

        **ツリーには原理的に出てこないものを扱う**ので、選択に関係なくここに常設する。
        出るのは「Prefabに実体が残っていて、ここでは出さないと指定してあるもの」だけ。
        実体ごと消したもの・追加を取り消したものは出ない（履歴からの巻き戻しの領分）
        ——**「消したものは何でもここから戻せる」と読めてはいけない**ので、
        対象の範囲と、履歴との違い（後の変更を巻き込むかどうか）を説明文に書いている
      */}
      {removedRows.length > 0 && (
        <div className={styles.removedSection}>
          <p className={styles.removedTitle}>
            {t("hierarchy.removed.title", { count: removedRows.length })}
          </p>
          <p className={styles.removedNote}>
            {t("hierarchy.removed.note_before")}
            <br />
            {t("hierarchy.removed.note_after_before")}
            <strong>{t("hierarchy.removed.note_strong")}</strong>
            {t("hierarchy.removed.note_after")}
          </p>
          <ul className={styles.removedList}>
            {removedRows.map((row) => (
              <li
                key={`${row.entry.instanceId} ${row.entry.assetId}`}
                className={styles.removedItem}
              >
                <span className={styles.removedItemBody}>
                  <span className={styles.removedName}>
                    <span className={styles.removedKind}>
                      {row.kind === "component"
                        ? t("hierarchy.removed.kind_component")
                        : t("hierarchy.removed.kind_gameobject")}
                    </span>
                    {row.kind === "component" ? row.entry.typeName : row.entry.name}
                  </span>
                  <span className={styles.removedMeta}>
                    {row.kind === "component"
                      ? t("hierarchy.removed.attached_to", {
                          path:
                            row.entry.gameObjectPath ||
                            t("hierarchy.removed.unknown"),
                        })
                      : t("hierarchy.removed.parent_was", {
                          path:
                            row.entry.parentPath || t("hierarchy.removed.unknown"),
                        })}
                  </span>
                  <span className={styles.removedMeta}>
                    {t("hierarchy.removed.source", {
                      path:
                        row.entry.sourcePrefabPath ||
                        t("hierarchy.removed.unknown"),
                    })}
                  </span>
                </span>
                <button
                  type="button"
                  className={styles.uploadButton}
                  onClick={() => void restoreRemoved(row)}
                  disabled={restoringAssetId !== null}
                >
                  {restoringAssetId === row.entry.assetId
                    ? t("hierarchy.removed.restoring")
                    : t("hierarchy.removed.restore")}
                </button>
              </li>
            ))}
          </ul>
          {restoreBlockReason && (
            <p className={styles.inspectorValidationError} role="alert">
              {restoreBlockReason}
            </p>
          )}
        </div>
      )}

      {roots !== null && (
        <div className={styles.selectionSection}>
          {/*
            構造的な変更の入り口。**右クリックメニューにしていない**のは、
            主要な利用端末がスマホ・タブレットで右クリックが無いため。
            選択中のGameObjectの直下に置いて、どこに追加されるのかを明示する。
            **何も選んでいなければ一番上に置く**（空のシーンへアバターを置く最初の1手）
          */}
          <div className={styles.structuralAddBar}>
            <div className={styles.structuralAddRow}>
              <label className={styles.structuralAddLabel}>
                {selectedNode
                  ? t("hierarchy.add.label", { name: selectedNode.name })
                  : t("hierarchy.add.label_root")}
              </label>
              {selectedNode && (
                <button
                  type="button"
                  className={`${styles.fileDownloadLink} ${styles.structuralAddLabelLink}`}
                  onClick={deselectForRootAdd}
                  disabled={adding}
                >
                  {t("hierarchy.add.deselect")}
                </button>
              )}
            </div>
            <div className={styles.structuralAddRow}>
              <input
                type="text"
                data-search
                className={styles.inspectorRefFilter}
                placeholder={t("inspector.filter")}
                value={addPrefabFilter}
                disabled={adding}
                onChange={(e) => setAddPrefabFilter(e.target.value)}
                onKeyDown={stopEnterPropagation}
              />
              <select
                className={styles.inspectorEditInput}
                value={addPrefabPath}
                disabled={adding || prefabs.length === 0}
                onChange={(e) => setAddPrefabPath(e.target.value)}
                onKeyDown={stopEnterPropagation}
              >
                <option value="" disabled>
                  {prefabs.length === 0
                    ? t("hierarchy.no_prefabs")
                    : t("hierarchy.add.select_prefab")}
                </option>
                {groupByFolder(
                  prefabs.filter((p) => {
                    const q = addPrefabFilter.trim().toLowerCase();
                    return (
                      !q ||
                      p.name.toLowerCase().includes(q) ||
                      p.assetPath.toLowerCase().includes(q)
                    );
                  }),
                ).map(([folder, items]) => (
                  <optgroup key={folder} label={folder}>
                    {items.map((p) => (
                      <option key={p.assetPath} value={p.assetPath} title={p.assetPath}>
                        {p.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <button
                type="button"
                className={styles.uploadButton}
                onClick={() => void addPrefabUnderSelected()}
                disabled={adding || !addPrefabPath}
              >
                {adding ? t("hierarchy.add.adding") : t("hierarchy.add.add")}
              </button>
            </div>
            {addBlockReason && (
              <p className={styles.inspectorValidationError} role="alert">
                {addBlockReason}
              </p>
            )}
            {addNotice && <p className={styles.structuralAddNotice}>{addNotice}</p>}
            {addError ? <ErrorNotice error={addError} /> : null}
          </div>

        </div>
      )}

      {selectedNode && (
        <div className={styles.selectionSection}>
          {/*
            削除。Undoは無い（戻すのは履歴パネルの巻き戻し＝ファイル単位）ので2段階にしてある。
            以前は「取り消せません（Gitで戻す）」と出していたが、操作履歴ができてからは嘘だった
            構えた状態で対象名と「子ごと消える」ことを出してから実行する
          */}
          <div className={styles.structuralAddBar}>
            <label className={styles.structuralAddLabel}>
              {t("hierarchy.delete.label", { name: selectedNode.name })}
            </label>
            {deleteConfirming ? (
              <>
                <p className={styles.inspectorValidationError} role="alert">
                  {t("hierarchy.delete.confirm", { name: selectedNode.name })}
                </p>
                <div className={styles.structuralAddRow}>
                  <button
                    type="button"
                    className={styles.uploadButton}
                    onClick={() => void deleteSelected()}
                    disabled={deleting}
                  >
                    {deleting
                      ? t("hierarchy.delete.deleting")
                      : t("hierarchy.delete.confirm_button")}
                  </button>
                  <button
                    type="button"
                    className={styles.uploadButton}
                    onClick={() => setDeleteConfirming(false)}
                    disabled={deleting}
                  >
                    {t("common.cancel")}
                  </button>
                </div>
              </>
            ) : (
              <div className={styles.structuralAddRow}>
                <button
                  type="button"
                  className={styles.uploadButton}
                  onClick={() => {
                    setDeleteNotice(null);
                    setDeleteError(null);
                    setDeleteBlockReason(null);
                    setDeleteConfirming(true);
                  }}
                  disabled={deleting}
                >
                  {t("hierarchy.delete.button")}
                </button>
              </div>
            )}
            {deleteBlockReason && (
              <p className={styles.inspectorValidationError} role="alert">
                {deleteBlockReason}
              </p>
            )}
            {/* 削除の結果（deleteNotice / deleteError）はツリーの上に出している */}
          </div>

        </div>
      )}
    </div>
  );
}
