"use client";

import { useEffect, useState } from "react";
import type { IDockviewPanelHeaderProps } from "dockview-react";
import { PanelIcon, type PanelId } from "./panels";
import styles from "../ui.module.css";

/**
 * タブの中身。
 *
 * dockview標準の `DockviewDefaultTab` は名前しか出せず、中に何かを足す口が無い
 * （実装が `title` を自前で描いていて children を見ない）ので自前で描く。
 * やっていることは「アイコン＋名前＋閉じる」だけ。
 *
 * **名前は中身に合わせて変わる**（ファイルパネルは見ているディレクトリ名）ため、
 * どの種類のパネルかはアイコンで分かるようにしてある。
 */
export function PanelTab(props: IDockviewPanelHeaderProps) {
  const { api, params } = props;
  const type = params?.type as PanelId | undefined;

  // タイトルは `api.setTitle()` で外から変わる。購読していないと古いまま残る
  const [title, setTitle] = useState(api.title);
  useEffect(() => {
    const disposable = api.onDidTitleChange(() => setTitle(api.title));
    return () => disposable.dispose();
  }, [api]);

  return (
    <div
      className={styles.panelTab}
      // 中クリックで閉じる（標準タブが持っていた挙動をそのまま残す）
      onPointerUp={(e) => {
        if (e.button === 1) api.close();
      }}
    >
      {type && <PanelIcon type={type} />}
      <span className={styles.panelTabTitle}>{title}</span>
      <button
        type="button"
        className={styles.panelTabClose}
        aria-label={`${title ?? "パネル"}を閉じる`}
        // pointerdownを止めないと、閉じる前にタブのドラッグが始まる
        onPointerDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.preventDefault();
          api.close();
        }}
      >
        ×
      </button>
    </div>
  );
}
