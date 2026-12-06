"use client";

import { useState } from "react";
import styles from "../ui.module.css";
import { useHierarchyPick } from "../context/HierarchyContext";
import { useT } from "../context/LocaleContext";
import { PopupMenu } from "./PopupMenu";

/** 上のバーのプロジェクト名。2 段にして、名前の下に今開いているシーンを出す（押すとシーンを切り替える） */
export function ProjectTitle({ name }: { name: string }) {
  const t = useT();
  const { scenes, dumpedScenePath, dumpedPrefabPath, openScene, running } = useHierarchyPick(
    "scenes",
    "dumpedScenePath",
    "dumpedPrefabPath",
    "openScene",
    "running",
  );
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const label = (p: string) => p.replace(/^Assets\//, "").replace(/\.unity$/, "");
  const current = dumpedScenePath ? label(dumpedScenePath).split("/").pop()! : null;

  return (
    <span className={styles.headerTitle}>
      <strong className={styles.headerTitleName}>{name}</strong>
      {current && !dumpedPrefabPath && (
        <button
          type="button"
          className={styles.headerTitleScene}
          title={dumpedScenePath ?? undefined}
          disabled={running || scenes.length < 2}
          aria-label={t("header.switch_scene", { name: current })}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setMenu({ x: r.left, y: r.bottom + 2 });
          }}
        >
          {current}
        </button>
      )}
      {menu && (
        <PopupMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={scenes.map((sc) => ({
            key: sc.assetPath,
            label: label(sc.assetPath),
            checked: sc.assetPath === dumpedScenePath,
            onSelect: () => void openScene(sc.assetPath),
          }))}
        />
      )}
    </span>
  );
}
