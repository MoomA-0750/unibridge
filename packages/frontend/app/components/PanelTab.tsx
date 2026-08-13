"use client";

import { useEffect, useState } from "react";
import type { IDockviewPanelHeaderProps } from "dockview-react";
import { PanelIcon, panelTitleKey, type PanelId } from "./panels";
import { useT } from "../context/LocaleContext";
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

  const t = useT();

  // タイトルは `api.setTitle()` で外から変わる。購読していないと古いまま残る
  const [title, setTitle] = useState(api.title);
  useEffect(() => {
    const disposable = api.onDidTitleChange(() => setTitle(api.title));
    return () => disposable.dispose();
  }, [api]);

  /**
   * 名前は**種類から引く**。`api.title` を見るのはファイルパネルだけ。
   *
   * dockviewの `title` は保存したレイアウト（`layouts.json`）にそのまま入るので、
   * ここで文字列を持つと**保存した時の言語が焼き付く**。種類から引けば、
   * 昔保存したレイアウトを呼び出しても今の言語で出る。
   *
   * **`title` が空かどうかで判定してはいけない。** `addPanel` に `title` を
   * 渡さないと、dockviewは**パネルのIDを既定のタイトルにする**（実機で
   * タブが `project` `vpm` `git` と生のIDで並んだ）。空にはならないので、
   * **IDと同じなら「名前は付いていない」**と読む。
   */
  const custom = title && title !== api.id ? title : null;
  const label =
    custom ?? (type ? t(panelTitleKey(type)) : t("panel_tab.fallback"));

  return (
    <div
      className={styles.panelTab}
      // 中クリックで閉じる（標準タブが持っていた挙動をそのまま残す）
      onPointerUp={(e) => {
        if (e.button === 1) api.close();
      }}
    >
      {type && <PanelIcon type={type} />}
      <span className={styles.panelTabTitle}>{label}</span>
      <button
        type="button"
        className={styles.panelTabClose}
        aria-label={t("panel_tab.close", { name: label })}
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
