"use client";

import { useEffect, useState } from "react";
import type { GameObjectNode } from "@/lib/types";
import { stopEnterPropagation } from "@/lib/inspector";
import { useHierarchy } from "../context/HierarchyContext";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import { PanelActivity } from "./PanelActivity";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// ツリーと、選択中のGameObjectに対する**構造の**変更（追加・削除）。
//
// 値の編集は `InspectorPanel` に分けた。**構造の変更はこちらに残してある**
// （Q34）。本家Unityと同じ分担で、「どこに追加されるのか」は
// 追加先を選んだツリーの近くに出ていないと分からない。
//
// 状態はすべて `HierarchyContext`。ここには描き方しか無い。
// ---------------------------------------------------------------------------

function TreeNode({
  node,
  depth,
  selectedId,
  onSelect,
}: {
  node: GameObjectNode;
  depth: number;
  selectedId: string | null;
  onSelect: (node: GameObjectNode) => void;
}) {
  // 深い階層（ボーン構造等）はデフォルトで畳んでおく。上位2階層だけ開いておけば
  // アバターのルートや主要なGameObjectはひと目で見える
  const [expanded, setExpanded] = useState(depth < 2);
  const hasChildren = node.children.length > 0;

  return (
    <li>
      <div
        className={`${styles.hierarchyRow} ${node.id === selectedId ? styles.hierarchyRowSelected : ""}`}
        style={{ paddingLeft: depth * 16 }}
      >
        {hasChildren ? (
          <button
            type="button"
            className={styles.hierarchyToggle}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? "▾" : "▸"}
          </button>
        ) : (
          <span className={styles.hierarchyToggle} />
        )}
        {/* 名前だけでなく行の右端まで押せるようにする（スマホで名前の短い
            GameObjectが極端に選びにくかった）。コンポーネント数もボタンの中に
            入れて、行の中に押せない場所を残さない */}
        <button
          type="button"
          className={
            node.active ? styles.hierarchyName : styles.hierarchyNameInactive
          }
          title={node.components.join(", ")}
          onClick={() => onSelect(node)}
        >
          <span className={styles.hierarchyNameText}>{node.name}</span>
          <span className={styles.hierarchyComponentCount}>
            {node.components.length}
          </span>
        </button>
      </div>
      {hasChildren && expanded && (
        <ul className={styles.hierarchyChildren}>
          {node.children.map((child) => (
            <TreeNode
              key={child.id}
              node={child}
              depth={depth + 1}
              selectedId={selectedId}
              onSelect={onSelect}
            />
          ))}
        </ul>
      )}
    </li>
  );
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
    roots,
    dumpedScenePath,
    dumpedPrefabPath,
    selectedNode,
    selectNode,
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

  return (
    <div className={styles.fileBrowser}>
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
            {prefabs.map((p) => (
              <option key={p.assetPath} value={p.assetPath}>
                {p.name}
              </option>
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
      </div>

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

      {roots !== null && roots.length > 0 && (
        <ul className={styles.hierarchyRoot}>
          {roots.map((node) => (
            <TreeNode
              key={node.id}
              node={node}
              depth={0}
              selectedId={selectedNode?.id ?? null}
              onSelect={(n) => void selectNode(n)}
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

      {selectedNode && (
        <div className={styles.selectionSection}>
          {/*
            構造的な変更の入り口。**右クリックメニューにしていない**のは、
            主要な利用端末がスマホ・タブレットで右クリックが無いため。
            選択中のGameObjectの直下に置いて、どこに追加されるのかを明示する
          */}
          <div className={styles.structuralAddBar}>
            <label className={styles.structuralAddLabel}>
              {t("hierarchy.add.label", { name: selectedNode.name })}
            </label>
            <div className={styles.structuralAddRow}>
              <input
                type="text"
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
                {prefabs
                  .filter((p) => {
                    const q = addPrefabFilter.trim().toLowerCase();
                    return (
                      !q ||
                      p.name.toLowerCase().includes(q) ||
                      p.assetPath.toLowerCase().includes(q)
                    );
                  })
                  .map((p) => (
                    <option key={p.assetPath} value={p.assetPath} title={p.assetPath}>
                      {p.name}
                    </option>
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

          {/*
            削除。**Undoが無い**（戻す手段はGitパネルだけ）ので2段階にしてある。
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
