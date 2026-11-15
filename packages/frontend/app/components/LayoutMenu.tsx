"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePanelHost } from "../context/PanelHostContext";
import {
  createLayout,
  deleteLayout as deleteLayoutApi,
  fetchLayouts,
  updateLayout,
} from "@/lib/api";
import {
  LayoutApplyError,
  readAppliedLayoutId,
  writeAppliedLayoutId,
} from "@/lib/layouts";
import { useT } from "../context/LocaleContext";
import type { SavedLayout } from "@/lib/types";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";
import { Icon } from "./Icon";

/**
 * ヘッダの「レイアウト」メニュー。
 *
 * **勝手に上書きしない**（元メモp.18）。呼び出したレイアウトをその後いじっても、
 * 保存されているものは「上書き保存」を押すまで変わらない。
 * 押した時だけ書き換わることが分かるように、使用中の名前を常に出す。
 */
export function LayoutMenu() {
  const t = useT();
  const host = usePanelHost();
  const scope = host?.scope;

  const [open, setOpen] = useState(false);
  const [layouts, setLayouts] = useState<SavedLayout[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [message, setMessage] = useState<string | null>(null);
  /** 呼び出しを断った理由（通信の失敗ではないので、エラー表示とは分ける） */
  const [refusal, setRefusal] = useState<string | null>(null);
  const [appliedId, setAppliedId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    if (!scope) return;
    setError(null);
    try {
      const res = await fetchLayouts(scope);
      setLayouts(res.layouts);
      // 当てたレイアウトが別のタブや別の端末から消されていることがある。
      // 一覧を取り直したこの瞬間が、それに気づける唯一の場所
      const remembered = readAppliedLayoutId(scope);
      const stillThere = res.layouts.some((l) => l.id === remembered);
      if (remembered && !stillThere) writeAppliedLayoutId(scope, null);
      setAppliedId(stillThere ? remembered : null);
    } catch (e) {
      setError(e);
    }
  }, [scope]);

  // 開いた時に読み直す（別の画面・別の端末で増減していることがある）
  useEffect(() => {
    if (!open) return;
    // eslint-config-nextの`set-state-in-effect`は、標準的な「開いた時に取りに行く」
    // パターンも一律で検知するため無効化する（他のパネルと同じ扱い）
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [open, load]);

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

  if (!host || !scope) return null;

  /** 開け閉め。**開く時に前回の結果表示を消す**（前の操作の文面を残さない） */
  const toggle = () => {
    if (!open) {
      setMessage(null);
      setRefusal(null);
      setConfirmDeleteId(null);
    }
    setOpen(!open);
  };

  const applied = layouts?.find((l) => l.id === appliedId) ?? null;

  /** 今の並びを取り出す。取れないまま保存させない */
  const currentGrid = (): unknown => {
    const grid = host.getLayout();
    if (grid === null) throw new LayoutApplyError("layout.grid_unreadable");
    return grid;
  };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    setRefusal(null);
    try {
      await fn();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const saveNew = () =>
    run(async () => {
      const grid = currentGrid();
      const res = await createLayout({
        name,
        scope,
        savedWidth: window.innerWidth,
        grid,
      });
      // 保存したものを、そのまま使用中にする（呼び出し直す必要がない）
      writeAppliedLayoutId(scope, res.layout.id);
      setAppliedId(res.layout.id);
      setName("");
      await load();
      setMessage(t("layout.saved", { name: res.layout.name }));
    });

  const overwrite = (layout: SavedLayout) =>
    run(async () => {
      const grid = currentGrid();
      const res = await updateLayout(layout.id, {
        savedWidth: window.innerWidth,
        grid,
      });
      writeAppliedLayoutId(scope, res.layout.id);
      setAppliedId(res.layout.id);
      await load();
      setMessage(t("layout.overwritten", { name: res.layout.name }));
    });

  /**
   * 呼び出す。
   *
   * 当てられない時（この画面に無いパネルが入っている等）は**断った理由**を出す。
   * 通信の失敗と同じ「エラー」として出すと、直せるものかどうかが読めない。
   * 断った時は使用中の記録も残さない（次のリロードで同じ失敗を繰り返さない）。
   */
  const apply = (layout: SavedLayout) => {
    setError(null);
    setMessage(null);
    setRefusal(null);
    try {
      host.applyLayout(layout.grid);
    } catch (e) {
      setRefusal(
        e instanceof LayoutApplyError
          ? t(e.key, e.params)
          : e instanceof Error
            ? e.message
            : String(e),
      );
      return;
    }
    writeAppliedLayoutId(scope, layout.id);
    setAppliedId(layout.id);
    setOpen(false);
  };

  const remove = (layout: SavedLayout) =>
    run(async () => {
      await deleteLayoutApi(layout.id);
      if (appliedId === layout.id) {
        // 並びはそのまま。**消えたのは保存してあった方**なので、そう言う
        writeAppliedLayoutId(scope, null);
        setAppliedId(null);
      }
      setConfirmDeleteId(null);
      await load();
      setMessage(t("layout.deleted", { name: layout.name }));
    });

  const reset = () => {
    setRefusal(null);
    host.resetLayout();
    writeAppliedLayoutId(scope, null);
    setAppliedId(null);
    setOpen(false);
  };

  return (
    <div className={styles.panelMenu} ref={rootRef}>
      <button
        type="button"
        className={styles.panelMenuButton}
        onClick={toggle}
        disabled={!host.ready}
        aria-expanded={open}
        aria-haspopup="menu"
        // 使用中の名前はボタン自身には出さない（幅が名前で伸び縮みするため）。
        // 開けば先頭に出る
        title={
          applied
            ? t("layout.menu.title_applied", { name: applied.name })
            : t("layout.menu.title")
        }
      >
        {t("layout.menu.button")} <Icon name="chevronDown" size={12} className={styles.panelMenuCaret} />
      </button>

      {open && (
        <div className={`${styles.panelMenuList} ${styles.layoutMenuList}`} role="menu">
          <p className={styles.layoutMenuNote}>
            {applied ? (
              <>
                {t("layout.applied_prefix")} <strong>{applied.name}</strong>
                <br />
                {t("layout.applied_note")}
              </>
            ) : (
              t("layout.none_applied")
            )}
          </p>

          {layouts === null && !error ? (
            <p className={styles.layoutMenuNote}>{t("common.loading")}</p>
          ) : layouts && layouts.length === 0 ? (
            <p className={styles.layoutMenuNote}>{t("layout.empty")}</p>
          ) : (
            <ul className={styles.layoutMenuItems}>
              {layouts?.map((l) => (
                <li key={l.id} className={styles.layoutMenuRow}>
                  {confirmDeleteId === l.id ? (
                    <>
                      <span className={styles.layoutMenuName}>
                        {t("layout.confirm_delete", { name: l.name })}
                      </span>
                      <button
                        type="button"
                        className={styles.layoutMenuSmallButton}
                        onClick={() => void remove(l)}
                        disabled={busy}
                      >
                        {t("layout.delete")}
                      </button>
                      <button
                        type="button"
                        className={styles.layoutMenuSmallButton}
                        onClick={() => setConfirmDeleteId(null)}
                        disabled={busy}
                      >
                        {t("layout.delete_cancel")}
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className={styles.layoutMenuApply}
                        role="menuitem"
                        onClick={() => void apply(l)}
                        disabled={busy}
                      >
                        <span className={styles.layoutMenuName}>{l.name}</span>
                        <span className={styles.layoutMenuMeta}>
                          {l.id === appliedId ? t("layout.in_use") : ""}
                          {l.savedWidth === null
                            ? t("layout.width_unknown")
                            : t("layout.width", { width: l.savedWidth })}
                        </span>
                      </button>
                      {l.id === appliedId && (
                        <button
                          type="button"
                          className={styles.layoutMenuSmallButton}
                          onClick={() => void overwrite(l)}
                          disabled={busy}
                          title={t("layout.overwrite_title")}
                        >
                          {t("layout.overwrite")}
                        </button>
                      )}
                      <button
                        type="button"
                        className={styles.layoutMenuSmallButton}
                        onClick={() => setConfirmDeleteId(l.id)}
                        disabled={busy}
                        aria-label={t("layout.delete_aria", { name: l.name })}
                        title={t("layout.delete_title")}
                      >
                        <Icon name="close" size={12} />
                      </button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}

          <div className={styles.layoutMenuForm}>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("layout.name_placeholder")}
              maxLength={60}
              className={styles.layoutMenuInput}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing && name.trim() !== "" && !busy) void saveNew();
              }}
            />
            <button
              type="button"
              className={styles.layoutMenuSmallButton}
              onClick={() => void saveNew()}
              disabled={busy || name.trim() === ""}
            >
              {t("layout.save")}
            </button>
          </div>

          <button
            type="button"
            className={styles.panelMenuItem}
            role="menuitem"
            onClick={reset}
            disabled={busy}
          >
            {t("layout.reset")}
          </button>

          {message && <p className={styles.layoutMenuMessage}>{message}</p>}
          {refusal && (
            <p className={styles.layoutMenuRefusal} role="alert">
              {refusal}
            </p>
          )}
          {error != null && (
            <div className={styles.layoutMenuError}>
              <ErrorNotice error={error} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
