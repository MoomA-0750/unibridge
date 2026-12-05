"use client";

import { useEffect, useRef } from "react";
import {
  currentShortcutScope,
  emitShortcut,
  isTypingTarget,
  matchShortcut,
  onShortcut,
  whereOf,
  type ShortcutId,
} from "@/lib/shortcuts";
import { hotkeyMatches, hotkeyOf, shadowingShortcut } from "@/lib/unity-hotkey";
import { useMenuCatalog } from "../context/MenuCatalogContext";
import { runMenuEntry } from "@/lib/run-menu-entry";
import { submitSceneSaveJob } from "@/lib/api";
import { awaitJobDone } from "@/lib/jobs";
import { toast } from "@/lib/toast";
import { UiError } from "@/lib/i18n";
import { useHierarchyPick } from "../context/HierarchyContext";
import { useAutoPreview } from "../context/AutoPreviewContext";
import { usePanelHost } from "../context/PanelHostContext";
import { useLocale, useT } from "../context/LocaleContext";
import type { PanelId } from "./panels";

// ---------------------------------------------------------------------------
// 編集画面のキーボードショートカット（Unity と同じキー）。キーを判定して、受け手のパネルへ知らせる。
// パネルを切り替える・保存・寄せるはここで行い、GameObject の操作・Play・道具はそれぞれのパネルが受ける
// ---------------------------------------------------------------------------

/** 文字を打っている欄でも効かせるもの（文字の編集に使わないキー） */
const WHILE_TYPING = new Set<ShortcutId>([
  "save-scene",
  "play",
  "pause",
  "step",
  "panel-scene",
  "panel-game",
  "panel-inspector",
  "panel-hierarchy",
  "panel-project",
  "panel-console",
]);

const PANEL_OF: Partial<Record<ShortcutId, PanelId>> = {
  "panel-scene": "preview",
  "panel-game": "game",
  "panel-inspector": "unityInspector",
  "panel-hierarchy": "hierarchy",
  "panel-project": "files",
  "panel-console": "logs",
};

/** パネル → 開くキー（メニューの Window に出す） */
export const PANEL_SHORTCUT: Partial<Record<PanelId, ShortcutId>> = Object.fromEntries(
  Object.entries(PANEL_OF).map(([id, panel]) => [panel, id as ShortcutId]),
);

/** Unity の Undo／Redo を行い、何を戻したかを知らせる（メニューからも使う） */
export async function runUndo(
  l: { t: ReturnType<typeof useT>; undoRedo: (a: "undo" | "redo") => Promise<string | null> },
  action: "undo" | "redo",
) {
  const did = await l.undoRedo(action);
  if (did === null) return;
  if (did) toast(l.t(action === "undo" ? "undo.done" : "undo.redone", { name: did }), "info");
  else toast(l.t(action === "undo" ? "undo.nothing" : "undo.nothing_redo"), "info");
}

export function EditorShortcuts() {
  const { t, tReason } = useLocale();
  const { dumpedScenePath, dumpedPrefabPath, selectedNode, undoRedo } = useHierarchyPick("dumpedScenePath", "dumpedPrefabPath", "selectedNode", "undoRedo");
  const { focusOn } = useAutoPreview();
  const panelHost = usePanelHost();
  const { catalog, runItem } = useMenuCatalog();
  const latest = useRef({ t, tReason, dumpedScenePath, dumpedPrefabPath, selectedNode, focusOn, panelHost, undoRedo, catalog, runItem });
  useEffect(() => {
    latest.current = { t, tReason, dumpedScenePath, dumpedPrefabPath, selectedNode, focusOn, panelHost, undoRedo, catalog, runItem };
  });

  // メニューの「選んだ物に寄せる」（キーの F と同じ）
  useEffect(
    () =>
      onShortcut((id) => {
        if (id !== "frame") return false;
        const l = latest.current;
        if (!l.selectedNode || !l.dumpedScenePath) return false;
        l.focusOn({ id: l.selectedNode.id, name: l.selectedNode.name });
        return true;
      }),
    [],
  );

  useEffect(() => {
    let saving = false;
    const onKeyDown = (e: KeyboardEvent) => {
      // パネル自身が受けたもの（Inspector の保存・Project の Delete など）は触らない
      if (e.defaultPrevented || e.isComposing) return;
      const id = matchShortcut(e);
      if (!id) {
        // ツールのメニュー項目に付いた Unity のホットキー（Unity と同じく、どのパネルを触っていても効く）
        if (e.repeat || isTypingTarget(e.target)) return;
        const l = latest.current;
        const entry = l.catalog?.items.find((it) => {
          const hk = hotkeyOf(it);
          return !!hk && !shadowingShortcut(hk) && hotkeyMatches(hk, e);
        });
        if (!entry) return;
        e.preventDefault();
        if (!entry.enabled) {
          toast(l.t("shortcut.menu_disabled", { name: entry.label }), "info");
          return;
        }
        void runMenuEntry(entry, l.runItem, l.panelHost);
        return;
      }
      if (isTypingTarget(e.target) && !WHILE_TYPING.has(id)) return;
      const where = whereOf(id);
      const scope = currentShortcutScope();
      if (where !== "anywhere" && scope !== "hierarchy" && scope !== "scene") return;
      const l = latest.current;

      const panel = PANEL_OF[id];
      if (panel) {
        e.preventDefault();
        l.panelHost?.showPanel(panel);
        return;
      }
      if (id === "save-scene") {
        e.preventDefault();
        if (saving || !l.dumpedScenePath || l.dumpedPrefabPath) return;
        saving = true;
        const path = l.dumpedScenePath;
        void (async () => {
          try {
            const job = await submitSceneSaveJob(path, l.t("hierarchy.unsaved_scene.job_label", { name: path.split("/").pop() ?? path }));
            await awaitJobDone(job.id, "menus.save_scene_failed");
            toast(l.t("shortcut.saved_scene", { name: path.split("/").pop() ?? path }));
          } catch (err) {
            toast(
              err instanceof UiError ? l.t(err.key, err.params) : l.tReason(err instanceof Error ? err.message : String(err)),
              "error",
            );
          } finally {
            saving = false;
          }
        })();
        return;
      }
      if (id === "undo" || id === "redo") {
        e.preventDefault();
        void runUndo(l, id);
        return;
      }
      if (id === "frame") {
        if (!l.selectedNode || !l.dumpedScenePath) return;
        e.preventDefault();
        l.focusOn({ id: l.selectedNode.id, name: l.selectedNode.name });
        return;
      }
      if (emitShortcut(id)) e.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return null;
}
