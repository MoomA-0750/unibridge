"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { MenuItemEntry } from "@unibridge/shared";
import { submitSceneSaveJob } from "@/lib/api";
import { runMenuEntry } from "@/lib/run-menu-entry";
import { useUnityParked } from "@/lib/unity-status-feed";
import { emitShortcut, keysOf, SHORTCUTS, type ShortcutId } from "@/lib/shortcuts";
import { hotkeyOf, shadowingShortcut } from "@/lib/unity-hotkey";
import { ShortcutList } from "./ShortcutList";
import { PANEL_SHORTCUT, runUndo } from "./EditorShortcuts";
import { awaitJobDone } from "@/lib/jobs";
import type { MessageKey } from "@/lib/i18n";
import { useHierarchyPick } from "../context/HierarchyContext";
import { isDevItem, outcomeKey, useMenuCatalog, useWatchMenuCatalog } from "../context/MenuCatalogContext";
import { usePanelHost } from "../context/PanelHostContext";
import { useT } from "../context/LocaleContext";
import { panelTitleKey, type PanelId } from "./panels";
import { ErrorNotice } from "./ErrorNotice";
import { RunResultBox } from "./MenusPanel";
import styles from "../ui.module.css";
import { Icon } from "./Icon";
import { BuildTargetChip } from "./BuildTargetChip";

// ---------------------------------------------------------------------------
// 上部のメニューバー（Unity と同じ File / Edit / Assets / GameObject / Component /
// ツールのメニュー / Window / Help の並び）。
//
// ツールのメニュー（GameObject・Tools・Window などに足されたもの）は、Unity から取った一覧を
// そのまま並べ、押すと Unity で実行する。Unity 本体のメニュー（File・Edit など）は一覧に
// 入らないので、unibridge の同じ役目の操作を置く。
//
// ★タッチだけで使えるようにする。開くのはタップ（マウスなら乗せても開く）、
//   下の階層もタップで開く。狭い画面では下の階層を横に出さず、その場で下に開く。
// ---------------------------------------------------------------------------

type MenuNode = {
  key: string;
  label: string;
  children: MenuNode[];
  /** 押したら Unity で実行するメニュー項目 */
  entry?: MenuItemEntry;
  /** 押したら unibridge の中で行う操作 */
  action?: () => void;
  disabled?: boolean;
  /** 前の項目との間に区切り線を引く */
  separator?: boolean;
  /** 選ばれている印（チェック付きのメニュー） */
  checked?: boolean;
  /** Unity が確かめた結果、今の選択では押せない理由を出すか */
  hint?: string;
  /** 右に出すキー（Unity と同じショートカット） */
  shortcut?: string;
};

/** Unity のメニューバーの並び。ツールが足した最上段の項目は Component と Window の間に入る */
const HEAD = ["File", "Edit", "Assets", "GameObject", "Component"];
const TAIL = ["Window", "Help"];

/** パス（"GameObject/Modular Avatar/Setup Outfit"）から木を組む。priority が10以上離れたら区切る */
function buildTree(items: MenuItemEntry[]): Map<string, MenuNode> {
  const tops = new Map<string, MenuNode>();
  const sorted = [...items].sort(
    (a, b) =>
      Number(isDevItem(a.path)) - Number(isDevItem(b.path)) ||
      (a.priority ?? 1000) - (b.priority ?? 1000) ||
      a.path.localeCompare(b.path),
  );
  const lastPriority = new Map<MenuNode, number>();
  for (const entry of sorted) {
    const parts = entry.path.split("/").filter(Boolean);
    if (parts.length < 2) continue;
    let top = tops.get(parts[0]);
    if (!top) {
      top = { key: parts[0], label: parts[0], children: [] };
      tops.set(parts[0], top);
    }
    let node = top;
    for (let i = 1; i < parts.length; i++) {
      const last = i === parts.length - 1;
      let child = last ? undefined : node.children.find((c) => c.label === parts[i] && !c.entry);
      if (!child) {
        const prev = lastPriority.get(node);
        const pr = entry.priority ?? 1000;
        child = {
          key: `${node.key}/${parts[i]}`,
          label: parts[i],
          children: [],
          separator: prev !== undefined && pr - prev >= 11,
        };
        lastPriority.set(node, pr);
        node.children.push(child);
      }
      if (last) {
        child.entry = entry;
        child.disabled = !entry.enabled;
        child.checked = entry.checkedNow;
        // ツールが付けたホットキー。unibridge の同じキーが先に効くものは出さない（押しても動かない）
        const hk = hotkeyOf(entry);
        if (hk && !shadowingShortcut(hk)) child.shortcut = hk.display;
      }
      node = child;
    }
  }
  return tops;
}

function MenuList({
  nodes,
  onPick,
  narrow,
}: {
  nodes: MenuNode[];
  onPick: (n: MenuNode) => void;
  narrow: boolean;
}) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <ul className={styles.menuBarList} role="menu">
      {nodes.map((n) => {
        const hasChildren = n.children.length > 0;
        return (
          <li
            key={n.key}
            role="none"
            className={n.separator ? styles.menuBarSeparated : undefined}
            onMouseEnter={() => !narrow && hasChildren && setOpen(n.key)}
            onMouseLeave={() => !narrow && hasChildren && setOpen((o) => (o === n.key ? null : o))}
          >
            <button
              type="button"
              role="menuitem"
              className={styles.menuBarItem}
              disabled={!hasChildren && n.disabled}
              aria-haspopup={hasChildren || undefined}
              aria-expanded={hasChildren ? open === n.key : undefined}
              title={n.hint}
              onClick={() => {
                // 横に出すときは、乗せただけで開いている。押して閉じない（開いたまま）
                if (hasChildren) setOpen((o) => (narrow && o === n.key ? null : n.key));
                else onPick(n);
              }}
            >
              <span className={styles.menuBarCheck} aria-hidden>
                {n.checked && <Icon name="check" size={12} />}
              </span>
              <span className={styles.menuBarLabel}>{n.label}</span>
              {n.shortcut && <kbd className={styles.menuBarShortcut}>{n.shortcut}</kbd>}
              {hasChildren && <Icon name={narrow && open === n.key ? "chevronDown" : "chevronRight"} size={12} />}
            </button>
            {hasChildren && open === n.key &&
              (narrow ? (
                <div className={styles.menuBarSubInline}>
                  <MenuList nodes={n.children} onPick={onPick} narrow={narrow} />
                </div>
              ) : (
                <SubMenu>
                  <MenuList nodes={n.children} onPick={onPick} narrow={narrow} />
                </SubMenu>
              ))}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * 横に出す下の階層。**画面の下にはみ出すなら上へずらす。** それでも収まらない（画面より高い）
 * ときだけ、高さを画面に合わせて中をスクロールさせる。
 * ★パネルが増えて Window の下の階層が画面の下で切れ、下の方の項目が押せなかった（2026-11-18）
 */
function SubMenu({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<{ shift: number; maxHeight: number | null }>({ shift: 0, maxHeight: null });
  const shiftRef = useRef(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => {
      const list = el.firstElementChild as HTMLElement | null;
      if (!list) return;
      const room = window.innerHeight - 16;
      const height = list.scrollHeight;
      const top = el.getBoundingClientRect().top - shiftRef.current;
      const tooTall = height > room;
      const shift = tooTall ? 8 - top : Math.min(0, window.innerHeight - 8 - (top + height));
      shiftRef.current = shift;
      setFit((prev) => {
        const next = { shift, maxHeight: tooTall ? room : null };
        return prev.shift === next.shift && prev.maxHeight === next.maxHeight ? prev : next;
      });
    };
    place();
    // ★項目は開いたあとにも増える（Unity から一覧が届く）。開いたときに1回測るだけでは、増えた分が
    //   画面の下で切れた。中身の大きさが変わるたび・画面の大きさが変わるたびに測り直す
    // （高さを抑えてスクロールさせている間は箱の大きさが変わらないので、項目の増減も見る）
    const ro = new ResizeObserver(place);
    const mo = new MutationObserver(place);
    const list = el.firstElementChild;
    if (list) {
      ro.observe(list);
      mo.observe(list, { childList: true });
    }
    window.addEventListener("resize", place);
    return () => {
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener("resize", place);
    };
  }, []);
  return (
    <div
      ref={ref}
      className={`${styles.menuBarSub} ${fit.maxHeight !== null ? styles.menuBarSubScroll : ""}`}
      style={{ transform: fit.shift ? `translateY(${fit.shift}px)` : undefined, ["--menu-max-height" as string]: fit.maxHeight !== null ? `${fit.maxHeight}px` : undefined }}
    >
      {children}
    </div>
  );
}

/**
 * プロジェクト一覧へ戻る。**画面ごと読み直して移る**（`router.push` にしない）。
 * 編集画面は Scene・Game の配信やログなど長くつながったままの通信を何本も持ち、ブラウザが
 * 同じ相手へ同時につなぐ6本の枠を埋めている。画面の中で移ると、一覧の画面を取りに行く通信が
 * 順番待ちのまま返らず、押しても移らなかった（tofu で確かめた）。読み直せば全部閉じる
 */
function leaveToProjects() {
  window.location.href = "/";
}

/** 一覧を開いている印（最上段の項目は一覧の中の1段目になった） */
const ROOT = "__root";

export function MenuBar() {
  const t = useT();
  const panelHost = usePanelHost();
  const { scenes, dumpedScenePath, openScene, createScene, refresh, undoRedo, fetchUndoState } = useHierarchyPick("scenes", "dumpedScenePath", "openScene", "createScene", "refresh", "undoRedo", "fetchUndoState");
  const { catalog, outcomes, runItem, running, runError, result, clearResult, loadCatalog } =
    useMenuCatalog();
  const [openTop, setOpenTop] = useState<string | null>(null);
  // 上限で Unity を閉じている間は、パネルも Unity も無いので「プロジェクト一覧」だけ押せる
  const parked = useUnityParked();
  // 開いている間だけ、選んだ物に合わせて一覧を作り直させる（項目の押せる・押せないが変わる）
  useWatchMenuCatalog(openTop !== null);
  const [showKeys, setShowKeys] = useState(false);
  /** Edit を開いたときに聞いた、次に戻す・やり直す操作の名前（null はまだ聞いていない） */
  const [undoState, setUndoState] = useState<{ undo: string; redo: string } | null>(null);
  useEffect(() => {
    // Edit は一覧の中の1つなので、一覧を開いたときに聞いておく
    if (openTop !== ROOT) return;
    let alive = true;
    void fetchUndoState().then((st) => {
      if (alive) setUndoState(st ? { undo: st.undo, redo: st.redo } : { undo: "", redo: "" });
    });
    return () => {
      alive = false;
    };
    // fetchUndoState は毎回作り直されるので入れない（開いたときに1回だけ聞く）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openTop]);
  /** 2回押しを求めている項目（前回 Play Mode に入ったもの） */
  const [armed, setArmed] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [narrow, setNarrow] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  // 狭い画面では下の階層をその場で下に開く（横に出すと画面の外に出る）
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 700px)");
    const update = () => setNarrow(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  // 外を押す・Esc で閉じる
  useEffect(() => {
    if (!openTop) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpenTop(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenTop(null);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [openTop]);

  const show = (id: PanelId) => panelHost?.showPanel(id);

  const saveScene = async () => {
    if (!dumpedScenePath) return;
    setError(null);
    try {
      const job = await submitSceneSaveJob(dumpedScenePath, t("menubar.save_label"));
      await awaitJobDone(job.id, "menus.save_scene_failed");
      setNotice(t("menus.scene_saved", { path: dumpedScenePath }));
    } catch (e) {
      setError(e);
    }
  };

  const newScene = () => {
    const names = new Set(scenes.map((s) => s.assetPath));
    let n = 1;
    while (names.has(`Assets/Scenes/New Scene ${n}.unity`)) n++;
    void createScene(`Assets/Scenes/New Scene ${n}.unity`);
  };

  const tops = useMemo(() => {
    const fromUnity = buildTree(catalog?.items ?? []);
    const item = (key: string, labelKey: MessageKey, action: () => void, extra?: Partial<MenuNode>): MenuNode => ({
      key,
      label: t(labelKey),
      children: [],
      action,
      ...extra,
    });
    /** ショートカットと同じことをする項目（キーを右に出す） */
    const keyItem = (id: ShortcutId, extra?: Partial<MenuNode>): MenuNode => ({
      key: `shortcut/${id}`,
      label: t(`shortcut.name.${id}` as MessageKey),
      children: [],
      shortcut: SHORTCUTS.find((s) => s.id === id)?.keys,
      action: () => void emitShortcut(id),
      ...extra,
    });

    // Unity 本体のメニューの代わり（unibridge の同じ役目の操作）
    const own: Record<string, MenuNode[]> = {
      File: [
        item("File/New Scene", "menubar.file.new_scene", newScene),
        {
          key: "File/Open Scene",
          label: t("menubar.file.open_scene"),
          children: scenes.map((s) => ({
            key: `File/Open Scene/${s.assetPath}`,
            label: s.assetPath.replace(/^Assets\//, ""),
            children: [],
            checked: s.assetPath === dumpedScenePath,
            action: () => void openScene(s.assetPath),
          })),
        },
        item("File/Save", "menubar.file.save", () => void saveScene(), { disabled: !dumpedScenePath, shortcut: keysOf("save-scene") }),
        item("File/Upload", "menubar.file.upload", () => show("upload"), { separator: true }),
        item("File/Projects", "menubar.file.projects", leaveToProjects, { separator: true }),
      ],
      Edit: [
        {
          key: "Edit/Undo",
          label: undoState?.undo ? t("undo.menu_undo", { name: undoState.undo }) : t("shortcut.name.undo"),
          children: [],
          shortcut: keysOf("undo"),
          disabled: undoState !== null && !undoState.undo,
          action: () => void runUndo({ t, undoRedo }, "undo"),
        },
        {
          key: "Edit/Redo",
          label: undoState?.redo ? t("undo.menu_redo", { name: undoState.redo }) : t("shortcut.name.redo"),
          children: [],
          shortcut: keysOf("redo"),
          disabled: undoState !== null && !undoState.redo,
          action: () => void runUndo({ t, undoRedo }, "redo"),
        },
        item("Edit/UndoHistory", "menubar.edit.undo_history", () => show("history")),
        keyItem("copy", { separator: true }),
        keyItem("cut"),
        keyItem("paste"),
        keyItem("paste-child"),
        keyItem("duplicate", { separator: true }),
        keyItem("rename"),
        keyItem("delete"),
        keyItem("select-all", { separator: true }),
        keyItem("deselect-all"),
        keyItem("select-children"),
        keyItem("invert-selection"),
        keyItem("frame", { separator: true }),
        keyItem("play", { separator: true }),
        keyItem("pause"),
        keyItem("step"),
        // 操作履歴は上の「操作履歴（ファイルごとに巻き戻す）」に移した
        item("Edit/Settings", "menubar.edit.settings", () => show("settings"), { separator: true }),
      ],
      Assets: [
        item("Assets/Import", "menubar.assets.import", () => show("files")),
        item("Assets/Refresh", "menubar.assets.refresh", () => void refresh(), { separator: true }),
      ],
      GameObject: [keyItem("create-empty"), keyItem("create-empty-child"), keyItem("toggle-active", { separator: true })],
      Component: [item("Component/Add", "menubar.component.add", () => show("inspector"))],
      Window: [
        ...((panelHost?.panels ?? []).filter((p) => !p.hidden).map((p) =>
          item(`Window/panel/${p.id}`, panelTitleKey(p.id), () => show(p.id), { shortcut: PANEL_SHORTCUT[p.id] ? keysOf(PANEL_SHORTCUT[p.id]!) : undefined }),
        ) as MenuNode[]),
        item("Window/Menus", "menubar.window.menu_list", () => show("menus"), { separator: true }),
        item("Window/Rebuild", "menubar.window.rebuild", () => void loadCatalog(true)),
      ],
      Help: [item("Help/Shortcuts", "menubar.help.shortcuts", () => setShowKeys(true))],
    };

    const names = [...new Set([...HEAD, ...fromUnity.keys(), ...TAIL])];
    const middle = names.filter((n) => !HEAD.includes(n) && !TAIL.includes(n)).sort((a, b) => a.localeCompare(b));
    return [...HEAD, ...middle, ...TAIL]
      .map((name) => {
        const unity = fromUnity.get(name)?.children ?? [];
        const mine = own[name] ?? [];
        // unibridge の操作を先に、ツールの項目はその後に区切って並べる
        const children =
          mine.length && unity.length ? [...mine, { ...unity[0], separator: true }, ...unity.slice(1)] : [...mine, ...unity];
        return { key: name, label: name, children } as MenuNode;
      })
      .filter((n) => n.children.length > 0);
    // newScene・saveScene は毎回作り直されるが、中身は scenes / dumpedScenePath で決まる
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog, scenes, dumpedScenePath, panelHost?.panels, t, undoState, undoRedo]);

  const pick = (n: MenuNode) => {
    if (n.action) {
      setOpenTop(null);
      n.action();
      return;
    }
    const entry = n.entry;
    if (!entry || !catalog) return;
    // 前回 Play Mode に入った項目だけ、もう1回押させる（Menus パネルと同じ決まり）
    const outcome = outcomes.get(outcomeKey(entry.path, catalog.mode));
    if (outcome?.everEnteredPlayMode && armed !== entry.path) {
      setArmed(entry.path);
      setNotice(t("menubar.confirm_again", { name: entry.label }));
      return;
    }
    setArmed(null);
    setNotice(null);
    setOpenTop(null);
    void runMenuEntry(entry, runItem, panelHost);
  };

  return (
    <div className={styles.menuBar} ref={rootRef}>
      {/* ★メニューは一番上のバーの左端のボタン（ハンバーガー）から、1つの一覧として出す。
          以前はヘッダの下に1行使ってメニューバーを置いていた（本人の依頼で、Play・Pause・Step と
          一緒に一番上のバーへまとめた） */}
      <button
        type="button"
        className={openTop ? styles.menuBarHamburgerOpen : styles.menuBarHamburger}
        aria-haspopup="menu"
        aria-expanded={openTop !== null}
        aria-label={t("menubar.label")}
        title={t("menubar.label")}
        onClick={() => setOpenTop((o) => (o ? null : ROOT))}
      >
        <Icon name="menu" size={16} />
      </button>
      {openTop === ROOT && (
        <MenuDropdown>
          {/* 一番上に「プロジェクト一覧に戻る」（バーに置いていた戻るボタンをここへ移した） */}
          <MenuList
            nodes={[
              { key: "__back", label: t("header.back_to_projects"), children: [], action: leaveToProjects },
              ...tops.map((n, i) => ({ ...(i === 0 ? { ...n, separator: true } : n), ...(parked ? { disabled: true, children: [] } : {}) })),
            ]}
            onPick={pick}
            narrow={narrow}
          />
        </MenuDropdown>
      )}
      {/* 今のビルドの送り先（押すと切り替え） */}
      <BuildTargetChip />
      {running && <span className={styles.menuBarRunning}>{t("menus.running")}</span>}
      {showKeys && <ShortcutList onClose={() => setShowKeys(false)} />}

      {/* 押した結果。メニューの下に出す（閉じられる） */}
      {(result || runError || error || notice) && (openTop === null || notice) && (
        <div className={styles.menuBarResult}>
          {notice && <p className={styles.muted}>{notice}</p>}
          {runError ? <ErrorNotice error={runError} /> : null}
          {error ? <ErrorNotice error={error} /> : null}
          {result && <RunResultBox result={result} />}
          {(result || notice) && (
            <button
              type="button"
              className={styles.fileDownloadLink}
              onClick={() => {
                clearResult();
                setNotice(null);
                setArmed(null);
              }}
            >
              {t("menubar.close_result")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * 最上段の項目の下に出す一覧。**位置はボタンを測って決める。**
 * ★position: fixed のまま位置を与えていなかったので、横に送れるメニューバー（スマホ）では
 *   送る前の位置（画面の外）に出て、Window などの右の方のメニューが何も見えなかった。
 *   画面の右にはみ出すときは左へ寄せる
 */
function MenuDropdown({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const button = el?.parentElement?.querySelector("button");
    if (!el || !button) return;
    const place = () => {
      const r = button.getBoundingClientRect();
      const width = el.offsetWidth;
      const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
      setPos((prev) => (prev && prev.left === left && prev.top === r.bottom ? prev : { left, top: r.bottom }));
    };
    place();
    // ★中で下の階層を開くと幅が広がる。開いたときに1回測るだけだったので、スマホでは広がった分が
    //   画面の右へはみ出した（本人の指摘）。大きさが変わるたび・画面の幅が変わるたびに測り直す
    const ro = new ResizeObserver(place);
    ro.observe(el);
    window.addEventListener("resize", place);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", place);
    };
  }, []);
  return (
    <div
      ref={ref}
      className={styles.menuBarDropdown}
      style={pos ? { left: pos.left, top: pos.top } : { visibility: "hidden", left: 0, top: 0 }}
    >
      {children}
    </div>
  );
}
