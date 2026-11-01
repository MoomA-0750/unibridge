"use client";

import { useEffect, useRef, useState } from "react";
import { usePanelHost } from "../context/PanelHostContext";
import { PanelIcon, panelTitleKey } from "./panels";
import { useT } from "../context/LocaleContext";
import styles from "../ui.module.css";
import { Icon } from "./Icon";

/**
 * ヘッダの「パネル」メニュー。
 *
 * **タブを閉じたパネルを出し直す唯一の導線**（以前はリロードするしかなかった）。
 * 同じ種類を何枚でも出せるので、押すたびに1枚増える。
 */
export function PanelMenu() {
  const host = usePanelHost();
  const t = useT();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  // 外側を触ったら閉じる。Escでも閉じる
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (!host) return null;

  return (
    <div className={styles.panelMenu} ref={rootRef}>
      <button
        type="button"
        className={styles.panelMenuButton}
        onClick={() => setOpen((v) => !v)}
        disabled={!host.ready}
        aria-expanded={open}
        aria-haspopup="menu"
      >
        {t("panel_menu.button")} <Icon name="chevronDown" size={12} className={styles.panelMenuCaret} />
      </button>

      {open && (
        <div className={styles.panelMenuList} role="menu">
          {host.panels.filter((p) => !p.hidden).map((p) => (
            <button
              key={p.id}
              type="button"
              className={styles.panelMenuItem}
              role="menuitem"
              onClick={() => {
                host.addPanel(p.id);
                setOpen(false);
              }}
            >
              <PanelIcon type={p.id} />
              {t(panelTitleKey(p.id))}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
