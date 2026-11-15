"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { PopupMenu, useContextMenuTrigger, type PopupItem } from "./PopupMenu";
import type { IDockviewPanelHeaderProps } from "dockview-react";
import { PanelIcon, panelTitleKey, type PanelId } from "./panels";
import { useT } from "../context/LocaleContext";
import styles from "../ui.module.css";
import { Icon } from "./Icon";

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
  const { api, params, containerApi } = props;
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const trigger = useContextMenuTrigger((x, y) => setMenu({ x, y }));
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

  // 右クリック（タッチでは長押し）のメニュー。浮かせる・元の並びに戻す・閉じる
  const floating = api.group?.api.location.type === "floating";
  const menuItems: PopupItem[] = [
    floating
      ? {
          key: "dock",
          label: t("panel_tab.dock"),
          onSelect: () => {
            // 並びの中で今選ばれている所（無ければ最初の所）へ戻す
            const target =
              containerApi.groups.find((g) => g.api.location.type === "grid" && g.api.isActive) ??
              containerApi.groups.find((g) => g.api.location.type === "grid");
            if (target) api.moveTo({ group: target, position: "center" });
          },
        }
      : {
          key: "float",
          label: t("panel_tab.float"),
          onSelect: () => {
            const width = Math.min(520, containerApi.width - 16);
            const height = Math.min(420, containerApi.height - 16);
            const panel = containerApi.getPanel(api.id);
            if (!panel) return;
            containerApi.addFloatingGroup(panel, {
              width,
              height,
              x: Math.max(8, (containerApi.width - width) / 2),
              y: Math.max(8, (containerApi.height - height) / 3),
            });
          },
        },
    { key: "close", label: t("common.close"), separator: true, onSelect: () => api.close() },
  ];

  return (
    <div
      className={styles.panelTab}
      // 狭い帯では選んでいないタブがアイコンだけになるので、指を置くと名前が出るようにする
      title={label}
      // 中クリックで閉じる（標準タブが持っていた挙動をそのまま残す）
      onPointerUp={(e) => {
        trigger.onPointerUp();
        if (e.button === 1) api.close();
      }}
      // ダブルクリック（タッチではダブルタップ）で、このパネルを大きくする・戻す（Unity のタブと同じ。
      // Shift+Space と同じ動き）。閉じるボタンの上と、浮かせた窓のタブでは何もしない
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest("button")) return;
        if (floating) return;
        e.preventDefault();
        if (containerApi.hasMaximizedGroup()) containerApi.exitMaximizedGroup();
        else {
          const panel = containerApi.getPanel(api.id);
          if (!panel) return;
          panel.api.setActive();
          containerApi.maximizeGroup(panel);
        }
      }}
      onContextMenu={trigger.onContextMenu}
      onPointerDown={trigger.onPointerDown}
      onPointerMove={trigger.onPointerMove}
      onPointerCancel={trigger.onPointerCancel}
    >
      {menu &&
        // タブの中に描くと、タブの枠で切れたり、押した操作がタブのドラッグに取られたりする
        createPortal(
          <PopupMenu items={menuItems} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />,
          document.body,
        )}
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
        <Icon name="close" size={10} />
      </button>
    </div>
  );
}
