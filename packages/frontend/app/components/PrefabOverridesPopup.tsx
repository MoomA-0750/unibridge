"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { GameObjectNode } from "@/lib/types";
import { useHierarchyPick, type RemovedRow } from "../context/HierarchyContext";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Inspector の Prefab の行の「Overrides」から開く小窓（Unity の Overrides の窓と同じ置き場）。
//
// Prefab から消した物（`m_RemovedGameObjects`・`m_RemovedComponents`）は、ツリーにも
// Inspector にも出てこない。戻す入口はここに置く（以前は Hierarchy の下に常設していたが、
// 場所を取るうえ Unity の配置と違った）。値や追加の変更・Apply は Unity の窓に任せ、下の
// ボタンで開く
// ---------------------------------------------------------------------------

function collectIds(node: GameObjectNode, out: Set<string>) {
  out.add(node.id);
  for (const c of node.children) collectIds(c, out);
}

function findNode(nodes: GameObjectNode[], id: string): GameObjectNode | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    const hit = findNode(n.children, id);
    if (hit) return hit;
  }
  return null;
}

/** この GameObject（Prefab のインスタンスのルート）の下で、消してあるもの */
export function useRemovedRowsUnder(id: string): RemovedRow[] {
  const { roots, removedRows } = useHierarchyPick("roots", "removedRows");
  return useMemo(() => {
    const node = roots ? findNode(roots, id) : null;
    if (!node) return [];
    const ids = new Set<string>();
    collectIds(node, ids);
    return removedRows.filter((r) => ids.has(r.entry.instanceId));
  }, [roots, removedRows, id]);
}

export function PrefabOverridesPopup({
  name,
  rows,
  anchor,
  onOpenUnity,
  onClose,
}: {
  name: string;
  rows: RemovedRow[];
  /** 開いたボタンの位置（この下に出す） */
  anchor: DOMRect;
  /** Unity の Overrides の窓を開く（押せないときは undefined） */
  onOpenUnity?: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const { restoreRemoved, restoringAssetId, restoreError, restoreBlockReason, openPrefab } = useHierarchyPick(
    "restoreRemoved",
    "restoringAssetId",
    "restoreError",
    "restoreBlockReason",
    "openPrefab",
  );
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; maxHeight?: number }>({
    left: anchor.left,
    top: anchor.bottom + 4,
  });

  // ボタンを覆わないよう、下に出して入る高さで切る（中は送る）。下が狭すぎるときだけ上に出す。
  // 横は画面からはみ出す分を内側へ寄せる（スマホの幅では右端に寄る）
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const left = Math.max(8, Math.min(anchor.left, window.innerWidth - r.width - 8));
    const below = window.innerHeight - anchor.bottom - 12;
    const above = anchor.top - 12;
    const next =
      below >= 200 || below >= above
        ? { left, top: anchor.bottom + 4, maxHeight: below }
        : { left, top: Math.max(8, anchor.top - 4 - Math.min(el.scrollHeight, above)), maxHeight: above };
    setPos((p) => (p.left === next.left && p.top === next.top && p.maxHeight === next.maxHeight ? p : next));
  }, [anchor, rows.length]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element;
      // 開いたボタンをもう一度押したときは、ボタンの側で閉じる（ここで閉じると開き直る）
      if (ref.current?.contains(target) || target.closest?.("[data-overrides-anchor]")) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    // 開いた押下そのもので閉じないよう、次の押下から見る
    const timer = window.setTimeout(() => document.addEventListener("pointerdown", onDown), 0);
    document.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  // パネルの中（transform のかかった箱）に置くと位置がずれるので、body に出す
  return createPortal(
    <div
      ref={ref}
      className={styles.overridesPopup}
      style={{ left: pos.left, top: pos.top, maxHeight: pos.maxHeight }}
      role="dialog"
      aria-label={t("overrides.title", { name })}
    >
      <p className={styles.overridesTitle}>{t("overrides.title", { name })}</p>
      <p className={styles.overridesHeading}>{t("overrides.removed", { count: rows.length })}</p>
      {rows.length === 0 ? (
        <p className={styles.muted}>{t("overrides.removed_none")}</p>
      ) : (
        <ul className={styles.removedList}>
          {rows.map((row) => (
            <li key={`${row.entry.instanceId} ${row.entry.assetId}`} className={styles.removedItem}>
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
                        path: row.entry.gameObjectPath || t("hierarchy.removed.unknown"),
                      })
                    : t("hierarchy.removed.parent_was", {
                        path: row.entry.parentPath || t("hierarchy.removed.unknown"),
                      })}
                </span>
              </span>
              {row.entry.revertable === false ? (
                // ★入れ子の内側の記録は、外側の Prefab のファイルに書かれている。ここで戻そうとすると
                //   記録は消えずに同じ型のものが足されたので、その Prefab を開いて戻す
                <span className={styles.removedNested}>
                  <span className={styles.removedMeta}>{t("overrides.nested_note")}</span>
                  {row.entry.holderPrefabPath && (
                    <button
                      type="button"
                      className={styles.inspectorMinorButton}
                      title={row.entry.holderPrefabPath}
                      onClick={() => {
                        onClose();
                        void openPrefab(row.entry.holderPrefabPath!);
                      }}
                    >
                      {t("overrides.open_prefab", { name: row.entry.holderPrefabPath.split("/").pop() ?? "" })}
                    </button>
                  )}
                </span>
              ) : (
                <button
                  type="button"
                  className={styles.inspectorMinorButton}
                  onClick={() => void restoreRemoved(row)}
                  disabled={restoringAssetId !== null}
                >
                  {restoringAssetId === row.entry.assetId
                    ? t("hierarchy.removed.restoring")
                    : t("hierarchy.removed.restore")}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {rows.length > 0 && <p className={styles.removedMeta}>{t("overrides.removed_note")}</p>}
      {restoreBlockReason && (
        <p className={styles.inspectorValidationError} role="alert">
          {restoreBlockReason}
        </p>
      )}
      {restoreError ? <ErrorNotice error={restoreError} /> : null}
      <div className={styles.overridesFooter}>
        <button
          type="button"
          className={styles.inspectorMinorButton}
          disabled={!onOpenUnity}
          onClick={() => {
            onClose();
            onOpenUnity?.();
          }}
        >
          {t("overrides.open_unity")}
        </button>
      </div>
    </div>,
    document.body,
  );
}
