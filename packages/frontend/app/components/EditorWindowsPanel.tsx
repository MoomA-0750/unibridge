"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type {
  EditorWindowCaptureMeta,
  EditorWindowCatalog,
  EditorWindowElement,
  EditorWindowEntry,
  EditorWindowInputAnchor,
  EditorWindowInputEvent,
  EditorWindowInputResult,
  EditorWindowShot,
  EditorWindowTargetResult,
  EditorWindowTypeCatalog,
  EditorWindowTypeEntry,
} from "@unibridge/shared";
import type { GuiWriteReport } from "@/lib/types";
import {
  captureEditorWindow,
  closeEditorWindow,
  fetchEditorWindows,
  fetchEditorWindowTypes,
  fetchGuiWrites,
  openEditorWindow,
  setEditorWindowTarget,
  submitEditorWindowInputJob,
  submitEditorWindowModalInput,
  submitEditorWindowLiveInput,
  escapeUnityModal,
  ApiError,
} from "@/lib/api";
import { NativeWindowView, UNITY_ZOOM, anchorOf, click, takeLastPressedColor } from "./NativeWindowView";
import { ColorPickerForm, splitHdr } from "./ColorPickerForm";
import { awaitJobResult } from "@/lib/jobs";
import { switchUnityModeSaving } from "@/lib/unity-mode";
import { resizeEditorWindow } from "@/lib/api";
import { refreshUnityStatus, useUnityStatusFeed } from "@/lib/unity-status-feed";
import {
  notifyUnityContentChanged,
  notifyUnityPing,
  notifyUnityWindowChanged,
  onUnityWindowChanged,
  onUnityInspectorRequested,
  takeUnityInspectorRequest,
  type UnityInspectorRequest,
} from "@/lib/events";
import { normalizeForSearch, stopEnterPropagation } from "@/lib/inspector";
import { useHierarchyPick } from "../context/HierarchyContext";
import { usePanelHost } from "../context/PanelHostContext";
import { unityWindowTitle } from "@/lib/unity-windows";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";
import { Icon, type IconName } from "./Icon";
import { PopupMenu } from "./PopupMenu";

// ---------------------------------------------------------------------------
// Unityの窓をブラウザに出すパネル（L3-b）
//
// L1/L2のパネルと決定的に違うのは、**中身の意味をこちらが一切知らないこと**。
// Hierarchyは木、Inspectorはプロパティの表として読めるが、ここに出るのは
// ツールが自分で描いた絵で、こちらから見ればただのピクセルでしかない。
// だから画面の作りも「一覧から選んで開く／撮る／閉じる」だけに絞ってある。
//
// **押せる**（L3-c）。絵をクリックするとその場所へ `MouseDown`/`MouseUp` が飛ぶ。
// 押すのは書き込む操作なのでキューを通り履歴に載る（撮る方はキュー外）。
//
// ★**「効かなかった」を失敗として出さない**（F26-2）。`SendEvent` の false は
//   「経路が違う」ではなく**「そこに押せるものが無い」**でもある。
//   実際 `EditorGUILayout.Foldout` は既定でラベルを押しても反応せず、矢印しか効かない。
//   受け取られた件数を事実として出すだけにして、赤いエラーにはしない。
//
// ★**インスペクタを出すには対象を差す**（L3-a2 / F29）。`Selection` はリクエストを
//   跨がない（D22）ので、差してそのままだと次に撮った時には空になっている。
//   「差す」は施錠まで含めた1操作にしてある。
//
// ★ここが守っていること（どれも実測で踏んだもの。findings F29-6）:
//   - `position` を持ち回らない。**毎回のキャプチャが返す値だけを見る**
//   - タイトルを同一性の判定に使わない（窓が自分で書き換える）。指すのは常に `id`
//   - `capturable` が false の窓には撮影ボタンを出さない
//     （ドックに載った窓を撮るとエディタごとSIGSEGVで落ちる）
//   - 撮った直後の1枚が真っ白なことがある。`blank` が立っていたらその旨を出す
// ---------------------------------------------------------------------------

/** 窓を1枚指す。**型名ではなくid**（同じ型が何枚も開きうる） */
type Selected = { id: number; generation: string } | null;

/**
 * 絵の上の位置を**窓ローカルの点**に直す。
 *
 * 2段階の換算が要る。**どちらも定数にしない**:
 *   1. 画面上の大きさ → 画像のピクセル（`max-width` で縮んでいることがある）
 *   2. 画像のピクセル → 点（`pixelsPerPoint`。Retinaなら2、外部モニタでは1）
 */
function pointFromClick(
  e: React.MouseEvent<HTMLImageElement>,
  meta: EditorWindowCaptureMeta,
): { x: number; y: number } {
  const rect = e.currentTarget.getBoundingClientRect();
  const toImagePx = rect.width > 0 ? meta.widthPx / rect.width : 1;
  return {
    x: ((e.clientX - rect.left) * toImagePx) / meta.pixelsPerPoint,
    y: ((e.clientY - rect.top) * toImagePx) / meta.pixelsPerPoint,
  };
}

/**
 * 転がす量を**窓の高さから決める**。
 *
 * `ScrollWheel` の `deltaY` は「行数」ではなく独自の単位で、実測では
 * **1 あたり約18点**動いた（460x400の窓で `deltaY:3` → 54点、Unity 2022.3.22f1）。
 * 400点の窓で1回54点は窓の1/8ほどしかなく、長いインスペクタを下まで見るのに
 * 10回近く押すことになる。**一度に見えている高さの8割**動かす。
 *
 * ★大きすぎても安全なことは実測済み（`deltaY:30` は下端で止まり、
 *   行き過ぎて余白が出ることは無かった）。だから端数は切り上げでよい。
 */
function scrollBy(meta: EditorWindowCaptureMeta, dir: 1 | -1) {
  const POINTS_PER_UNIT = 18;
  const step = Math.max(1, Math.round((meta.height * 0.8) / POINTS_PER_UNIT));
  return {
    type: "ScrollWheel" as const,
    x: meta.width / 2,
    y: meta.height / 2,
    deltaY: step * dir,
  };
}

/**
 * 常駐のモードの切り替え口。
 *
 * 普段は batch のまま窓を扱える（仮の窓）。扱えない窓に当たったときは自動で GUI へ切り替える
 * （下の `run`）。ここは手で切り替える口と、今どちらかの常設の表示。
 * 切り替えは一時的で保存しない。**未保存のシーンは先に保存する**（lib/unity-mode.ts）
 */
function DaemonModeBar({
  mode,
  switching,
  onSwitch,
}: {
  mode: "batch" | "gui" | null;
  switching: boolean;
  onSwitch: (next: "batch" | "gui") => void;
}) {
  const t = useT();
  if (mode === null) return null;
  return (
    <p className={mode === "gui" ? styles.inspectorNoticeWarn : styles.inspectorNotice}>
      {switching
        ? t("editor_windows.mode_switching_saving")
        : mode === "gui"
          ? t("editor_windows.mode_gui")
          : t("editor_windows.mode_batch")}{" "}
      {!switching && (
        <button
          type="button"
          className={styles.inspectorMinorButton}
          onClick={() => onSwitch(mode === "gui" ? "batch" : "gui")}
        >
          {mode === "gui" ? t("editor_windows.mode_to_batch") : t("editor_windows.mode_to_gui")}
        </button>
      )}
    </p>
  );
}

/**
 * 送れるキー。**`UnityEngine.KeyCode` の名前**でUnityへ渡す。
 * 選択窓（`ObjectSelector`）の確定は Enter でしかできない（F32-3）
 */
const KEYS: { key: string; label: string; icon?: IconName }[] = [
  { key: "Return", label: "Enter" },
  { key: "Escape", label: "Esc" },
  { key: "Tab", label: "Tab" },
  { key: "Backspace", label: "Backspace", icon: "backspace" },
  { key: "Delete", label: "Del" },
  { key: "LeftArrow", label: "Left arrow", icon: "arrowLeft" },
  { key: "RightArrow", label: "Right arrow", icon: "arrowRight" },
  { key: "UpArrow", label: "Up arrow", icon: "arrowUp" },
  { key: "DownArrow", label: "Down arrow", icon: "arrowDown" },
];

/** これより動いたらクリックではなくドラッグとして送る（CSSピクセル） */
const DRAG_THRESHOLD_PX = 4;

/** 1ジョブで送れるイベントの上限（Unity側 `MaxInputEvents` と揃える） */
const MAX_EVENTS_PER_JOB = 64;

/**
 * 撮る。開いた直後の窓は、ツールが中身を次の描き直しで組むことがあり、1回目は空に見える。
 * 描かれた部品がほとんど無ければ、少し待って撮り直す（2回まで）
 */
async function captureSettled(id: number): Promise<EditorWindowShot> {
  let shot = await captureEditorWindow(id);
  for (let i = 0; i < 2 && (shot.elements?.length ?? 0) < 4; i++) {
    await new Promise((r) => setTimeout(r, 600));
    const next = await captureEditorWindow(id);
    URL.revokeObjectURL(shot.url);
    shot = next;
  }
  return shot;
}

/** 窓が無くなったことを、描いたあとに開き直す側へ渡す（描いている最中には呼ばない） */
function GoneReopen({ onGone }: { onGone?: () => void }) {
  useEffect(() => {
    onGone?.();
  }, [onGone]);
  return null;
}

/**
 * 押した結果ほかの窓が開いたとき、同じタブの中に出す（閉じたら元の窓に戻る）型。
 * 選択式の欄のメニューと ◉ の選択窓。それ以外の窓は、窓の名前のタブで開く
 */
const INLINE_WINDOW_TYPES = new Set(["UnibridgeMenuWindow", "UnityEditor.ObjectSelector", "UnityEditor.ColorPicker"]);

/** 切って出さなかった部分の Unity の部品と、それを押す手段 */
export type ClippedUnityParts = {
  elements: EditorWindowElement[];
  /** 押す。`title` は、押した結果に小窓が開いたときの題（文字の無いボタン用） */
  press: (e: EditorWindowElement, title?: string) => void;
  canPress: boolean;
};

export function EditorWindowsPanel({
  fixedWindowId,
  onWindowGone,
  onTitle,
  windowActions = true,
  headerExtra,
  dialogOnly,
  stale,
  onRetargeted,
  interceptPress,
  reopenWhenGone = false,
  blankHint,
  aboveWindow,
  clipHeader = false,
  ownBodies,
  idle = false,
}: {
  /** 映す物が無い（Inspector で何も選んでいない）。撮り直すボタンを押せなくする */
  idle?: boolean;
  /**
   * 1つの窓のタブで、窓の絵の上に置くもの（Inspector の自前の見出しと Transform）。
   * 関数なら、切った部分の部品と、それを押す手段を受け取る（自前に無いものは Unity の部品を押す）
   */
  aboveWindow?: React.ReactNode | ((unity: ClippedUnityParts) => React.ReactNode);
  /**
   * Inspector の見出しと Transform（Unity が返す componentsTop より上）を出さない。
   * aboveWindow で同じものを自前で描くときに使う
   */
  clipHeader?: boolean;
  /** コンポーネントの中身を自前の描画に差し替える（`NativeWindowView` の同名の値。1つの窓のタブだけ） */
  ownBodies?: React.ComponentProps<typeof NativeWindowView>["ownBodies"];
  /** 窓が無くなったら、知らせを出さずにすぐ onWindowGone を呼ぶ（開き直す側に任せる） */
  reopenWhenGone?: boolean;
  /** 1つの窓のタブで「対象を合わせる」「閉じる」を出すか（Inspector は選んだ物に自動で合わせるので出さない） */
  windowActions?: boolean;
  /** 1つの窓のタブの上の行に足すもの（Inspector の南京錠など）。右端に置く */
  headerExtra?: React.ReactNode;
  /** Unity の部品を押す前に呼ぶ。true なら Unity へ送らない（画面の側の小窓に差し替える） */
  interceptPress?: (anchor: EditorWindowInputAnchor, elements: EditorWindowElement[]) => boolean;
  /** ダイアログの小窓。その窓が閉じたら、続けて開いた窓は追わず `onWindowGone` に任せる */
  dialogOnly?: boolean;
  /** 写しがまだ前の対象のまま。薄くして、押せなくする（押すと前の物を直してしまう） */
  stale?: boolean;
  /** 対象を差し替えたあとの撮り直しが届いた */
  onRetargeted?: () => void;
  /** 1つの窓だけを出す（窓の名前のタブ）。省くと窓の一覧と型の一覧も出す */
  fixedWindowId?: number;
  /** その窓が無くなった（閉じた・Unity が入れ替わった） */
  onWindowGone?: () => void;
  /** 窓の名前が分かった（タブの題にする） */
  onTitle?: (title: string) => void;
  /**
   * 窓が何も描いていないときの案内を差し替える（"" で出さない）。Inspector は何も選んでいなければ空なのが
   * 正しく、「まだ何も描かれていない」と出すと壊れているように読めた
   */
  blankHint?: string;
} = {}) {
  const t = useT();
  const fixed = fixedWindowId !== undefined;
  const panelHostForTabs = usePanelHost();
  /** 1つの窓のタブで、その窓がもう無い */
  const [gone, setGone] = useState(false);
  /** 次に開く小窓の題（自前の見出しから、文字の無いボタンを押したとき） */
  const popupTitleRef = useRef<string | null>(null);
  /** 押した回数（押したあと少し遅れて撮り直すとき、その間に次を押したかを見る） */
  const pressSeqRef = useRef(0);

  const [types, setTypes] = useState<EditorWindowTypeCatalog | null>(null);
  const [windows, setWindows] = useState<EditorWindowCatalog | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<Selected>(null);
  const [shot, setShot] = useState<EditorWindowShot | null>(null);
  /** 直近に押した結果。**赤いエラーにはしない**（効かなかったのは失敗ではない） */
  const [input, setInput] = useState<EditorWindowInputResult | null>(null);
  /** 直近に差した対象。窓が実際に何を見ているかまで出す */
  const [target, setTarget] = useState<EditorWindowTargetResult | null>(null);
  /**
   * GUIにしてからプロジェクトに増えた差分（F28-8）。
   * **自動では取りに行かない**（`git status` を毎回回すため）
   */
  const [writes, setWrites] = useState<GuiWriteReport | null>(null);
  /**
   * キーと文字を送る先の点。**最後にクリックした所**（テキスト欄をクリックしてから打つ）。
   * まだどこも押していなければ窓の真ん中
   */
  const [lastPoint, setLastPoint] = useState<{ id: number; x: number; y: number } | null>(
    null,
  );
  const [typing, setTyping] = useState("");
  /** プレビューの帯の見出しのメニュー（Inspector の窓の id と、出す位置） */
  const [previewMenu, setPreviewMenu] = useState<{ id: number; x: number; y: number } | null>(null);
  /** この1つの窓のタブの窓の種類（プレビューの窓なら、Inspector が変わったら撮り直す） */
  const fixedTypeRef = useRef("");
  useEffect(() => {
    fixedTypeRef.current = windows?.items.find((i) => i.id === fixedWindowId)?.type ?? "";
  }, [windows, fixedWindowId]);
  // ★Inspector から出したプレビューの窓は Unity に残るが、タブはページを読み直すと無くなる。そのままだと
  //   Inspector はプレビューを描かず、どこにも出なくなった。Inspector のタブが窓を見つけたら、タブを開き直す
  //   （前に出さない。本家も切り離したプレビューを覚えている）
  const reopenedPreviews = useRef(new Set<number>());
  useEffect(() => {
    if (!fixed || !windows || !panelHostForTabs) return;
    if (windows.items.find((i) => i.id === fixedWindowId)?.type !== "UnityEditor.InspectorWindow") return;
    for (const w of windows.items) {
      if (w.type !== "UnityEditor.PreviewWindow" || reopenedPreviews.current.has(w.id)) continue;
      reopenedPreviews.current.add(w.id);
      // 切り離したプレビューは Preview のタブで出す（PreviewTabPanel が今ある窓を使う）
      panelHostForTabs.showPanel("unityPreview");
    }
  }, [fixed, windows, fixedWindowId, panelHostForTabs, t]);
  /** 窓を本物の部品で描き直して出すか、撮った絵で出すか（部品が取れたときだけ選べる） */
  const [view, setView] = useState<"native" | "image">("native");
  /** 絵の上で押し下げた位置（ドラッグかクリックかは離した時に決める） */
  const dragStartRef = useRef<{
    at: { x: number; y: number };
    clientX: number;
    clientY: number;
  } | null>(null);
  /** GUIでないので一覧を取れなかった（「読み込み中」と言い続けない） */
  const [notGui, setNotGui] = useState(false);
  const [windowsVersion, setWindowsVersion] = useState(0);
  /**
   * ツールの確認ダイアログが開いていて、押した入力がその中で止まっている。
   * この間だけ、表示中の窓（＝ダイアログ）への入力はキューを通さずに送る
   */
  const [modal, setModal] = useState(false);
  /**
   * ダイアログは出たが**撮れない**（ドックに載った）。その型を覚えておき、
   * 閉じたあと「先に浮かせておく」を出す（F23-3。ツールは既存の窓を拾う）
   */
  const [stuckDialogType, setStuckDialogType] = useState<string | null>(null);
  /** 閉じたあと、次のために浮かせておく型 */
  const [prefloatType, setPrefloatType] = useState<string | null>(null);
  const modalRef = useRef(false);
  /** 押す前に開いていた窓（id → 題名）と、押した窓。ダイアログを見分ける材料 */
  const modalBeforeRef = useRef<{ origin: number; titles: Map<number, string> } | null>(null);
  /**
   * 押した結果開いた窓（選択式の欄のメニュー・◉ の選択窓など）を出している間、閉じたら
   * 戻る先の窓
   */
  const returnToRef = useRef<number | null>(null);

  /**
   * どれがダイアログか。**押した窓以外で、押す前に無かった窓か、題名が変わった窓**。
   *
   * 前面（focused）では決めない——Xvfb の下ではフォーカスが動かず、
   * ダイアログが出ても前面は押した窓のままだった（実測）。
   * 先に浮かせておいた窓をツールが使うと、題名が型名からツールの名前に変わる
   */
  const pickDialog = (list: EditorWindowCatalog) => {
    const before = modalBeforeRef.current;
    const changed = list.items.filter(
      (w) =>
        w.id !== before?.origin &&
        (!before?.titles.has(w.id) || before.titles.get(w.id) !== w.title),
    );
    return {
      dialog: changed.find((w) => w.capturable) ?? null,
      stuck: changed.find((w) => !w.capturable) ?? null,
    };
  };
  const windowsRef = useRef<EditorWindowCatalog | null>(null);
  useEffect(() => {
    windowsRef.current = windows;
  }, [windows]);
  /** 別の窓で押した位置は使わない */
  const keyPoint = (meta: { id: number; width: number; height: number }) =>
    lastPoint && lastPoint.id === meta.id
      ? { x: lastPoint.x, y: lastPoint.y }
      : { x: meta.width / 2, y: meta.height / 2 };

  // 差す対象はHierarchyで選んでいるもの。**このパネルは対象を自分で持たない**
  const { selectedNode } = useHierarchyPick("selectedNode");

  // objectURLは明示的に捨てないと、撮るたびにBlobが溜まる
  const shotRef = useRef<EditorWindowShot | null>(null);
  useEffect(() => {
    shotRef.current = shot;
  }, [shot]);
  useEffect(() => {
    return () => {
      if (shotRef.current) URL.revokeObjectURL(shotRef.current.url);
    };
  }, []);

  /**
   * 選択窓などを上に浮かせている間、下に残す元の窓の絵。元の窓に戻ったら（撮り直した絵に替わるので）捨てる
   */
  const [baseShot, setBaseShot] = useState<EditorWindowShot | null>(null);
  const baseShotRef = useRef<EditorWindowShot | null>(null);
  const keepBase = useCallback((next: EditorWindowShot | null) => {
    const prevBase = baseShotRef.current;
    if (prevBase === next) return;
    if (prevBase) URL.revokeObjectURL(prevBase.url);
    baseShotRef.current = next;
    setBaseShot(next);
  }, []);
  const replaceShot = useCallback((next: EditorWindowShot | null) => {
    const prev = shotRef.current;
    // ★元の窓 → 元の窓から開いた窓（選択窓・色の窓・メニュー）に替わるときは、元の窓の絵を捨てずに
    //   下に残す（上に浮かせて出すため）。元の窓に戻ったら残した絵は要らない
    if (fixedWindowId !== undefined && next?.meta && next.meta.id !== fixedWindowId) {
      if (prev?.meta?.id === fixedWindowId) {
        keepBase(prev);
        setShot(next);
        return;
      }
    } else if (baseShotRef.current) {
      keepBase(null);
    }
    setShot((prev) => {
      // ★同じ窓の撮り直しが重なったとき、先に頼んで遅れて届いた方では上書きしない。
      //   縮めた直後に古い幅の絵が後から届き、そのまま残っていた
      if (
        next && prev && next.meta && prev.meta && next.meta.id === prev.meta.id &&
        (next.requestedAt ?? 0) < (prev.requestedAt ?? 0)
      ) {
        URL.revokeObjectURL(next.url);
        return prev;
      }
      if (prev) URL.revokeObjectURL(prev.url);
      return next;
    });
  }, [fixedWindowId, keepBase]);
  useEffect(() => () => {
    if (baseShotRef.current) URL.revokeObjectURL(baseShotRef.current.url);
  }, []);

  /** 次に起動するときのモード。窓の一覧を取り直すたびに取り直す（backend が起動し直すと戻る） */
  const [mode, setMode] = useState<"batch" | "gui" | null>(null);
  const [switching, setSwitching] = useState(false);
  /** 自動で GUI へ切り替えるのは1回だけ（切り替えても扱えなければ、そのまま失敗を出す） */
  const autoSwitchedRef = useRef(false);

  useEffect(() => {
    let alive = true;
    refreshUnityStatus()
      .then((s) => {
        if (alive) setMode(s.wantedMode ?? s.mode ?? null);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [windowsVersion]);

  /**
   * モードを切り替えて、窓の一覧を取り直す。切り替えると常駐が起動し直し、開いていた窓は
   * 消えるので、撮っていた絵も捨てる
   */
  const switchMode = useCallback(
    async (next: "batch" | "gui") => {
      setSwitching(true);
      setError(null);
      try {
        const res = await switchUnityModeSaving(next, (scenePath) =>
          t("editor_windows.mode_save_label", {
            name: scenePath.replace(/^.*\//, "").replace(/\.unity$/, ""),
          }),
        );
        setMode(res.wantedMode);
        // 常駐が入れ替わるので、前の窓はもう無い。取り直せるまで一覧を空にする
        setSelected(null);
        replaceShot(null);
        setWindows(null);
        setWindows(await fetchEditorWindows());
        setWindowsVersion((v) => v + 1);
      } catch (e) {
        setError(e);
      } finally {
        setSwitching(false);
      }
    },
    [t, replaceShot],
  );

  /**
   * ★窓は常駐の中にしか無い。常駐が止まった・入れ替わったら（モードの切り替え・スクリプトの
   *   入れ替え・アップロード前の確認など）、前の窓の一覧と絵は**もう無いもの**になる。残すと
   *   無い窓を見せることになる（実際に残っていた）。数秒ごとに常駐を見て、変わったら捨てる
   */
  // ★Play に入る・抜けるときの読み込み直しでも窓は作り直される（同じ常駐のまま、前の窓は撮れなくなる）。
  //   常駐の pid に Play の状態を足して見る。切り替わりの途中（entering / exiting / unknown）は見送る
  const daemonKeyRef = useRef<string | null | undefined>(undefined);
  useUnityStatusFeed((st) => {
    // 見に行けなかっただけ。次の回にまた見る
    if (!st) return;
    const play = st.playState ?? "edit";
    if (st.state === "running" && play !== "edit" && play !== "playing") return;
    const key = st.state === "running" ? `${st.daemonPid ?? ""}:${play}` : null;
    const prev = daemonKeyRef.current;
    daemonKeyRef.current = key;
    if (prev === undefined || prev === key) return;
    if (prev !== null) {
      // 1つの窓のタブは、窓ごと無くなった（id は入れ替わった Unity では別物）
      setGone(true);
      setSelected(null);
      replaceShot(null);
      // 空にする（null だと「読み込み中」のまま止まって見える）。開き直したら Reload で取り直す
      setWindows((w) => (w ? { ...w, items: [] } : w));
    }
  });

  /** どの操作もUnityを起こすので、走っている間は他を押させない */
  const run = useCallback(
    async (what: string, fn: () => Promise<void>) => {
      setBusy(what);
      setError(null);
      try {
        await fn();
      } catch (e) {
        // ★batch の常駐が「この窓は扱えない」と断ったら、GUI へ切り替える（未保存のシーンは
        //   保存してから）。Unity は何もする前に断るので、切り替えてもう一度やっても二重にならない。
        //   切り替えたあとは窓の一覧からやり直してもらう（窓の id は変わる）
        if (
          e instanceof ApiError &&
          e.code === "editor_window_not_gui" &&
          !autoSwitchedRef.current
        ) {
          autoSwitchedRef.current = true;
          await switchMode("gui");
          return;
        }
        setError(e);
      } finally {
        setBusy(null);
      }
    },
    [switchMode],
  );

  const loadWindows = useCallback(
    () =>
      run("windows", async () => {
        setWindowsVersion((v) => v + 1);
        try {
          setNotGui(false);
          setWindows(await fetchEditorWindows());
        } catch (e) {
          // 自動の切り替えをもう使ったあとなら、GUIでないことは上のモードの欄が言っている。
          // **同じことを赤い事故として重ねて出さない**（開いた瞬間に「API error 400」が出ていた）
          if (
            e instanceof ApiError &&
            e.code === "editor_window_not_gui" &&
            autoSwitchedRef.current
          ) {
            setWindows(null);
            setNotGui(true);
            return;
          }
          throw e;
        }
      }),
    [run],
  );

  const loadTypes = useCallback(
    () =>
      run("types", async () => {
        setTypes(await fetchEditorWindowTypes());
      }),
    [run],
  );

  const open = useCallback(
    (type: EditorWindowTypeEntry) =>
      run("open", async () => {
        const entry = await openEditorWindow({ type: type.type, width: 460, height: 780 });
        setWindows(await fetchEditorWindows());
        // 開いた窓は、窓の名前のタブで出す（Unity と同じく別の窓として並ぶ）
        panelHostForTabs?.openUnityWindow(entry.id, unityWindowTitle(entry));
      }),
    [run, panelHostForTabs],
  );

  const capture = useCallback(
    (w: EditorWindowEntry) => {
      // ダイアログ待ちの間は元の入力ジョブが走っている。`run` を使うと
      // 終わった時点で「処理中」を解いてしまうので、ここでは使わない
      if (modalRef.current) {
        void (async () => {
          try {
            const next = await captureEditorWindow(w.id);
            setSelected({ id: w.id, generation: next.meta?.generation ?? w.generation });
            replaceShot(next);
          } catch (e) {
            setError(e);
          }
        })();
        return;
      }
      void run("capture", async () => {
        const next = await captureEditorWindow(w.id);
        setSelected({ id: w.id, generation: next.meta?.generation ?? w.generation });
        replaceShot(next);
      });
    },
    [run, replaceShot],
  );

  /** ダイアログを閉じる（＝キャンセル）。撮れないダイアログに当たったときの出口 */
  const escapeDialog = useCallback(async () => {
    const type = stuckDialogType;
    try {
      await escapeUnityModal();
      if (type) setPrefloatType(type);
    } catch (e) {
      setError(e);
    }
  }, [stuckDialogType]);

  /**
   * ダイアログの型を**先に浮かせて**何枚か用意しておく（F23-3）。
   * ツールはダイアログのたびに既存の窓を拾うので、出る枚数だけ要る
   */
  const prefloat = useCallback(
    (type: string) =>
      run("open", async () => {
        for (let i = 0; i < 3; i++) {
          await openEditorWindow({ type, width: 560, height: 260 });
        }
        setPrefloatType(null);
        setWindows(await fetchEditorWindows());
      }),
    [run],
  );

  /**
   * 窓に対象を差して固定する（L3-a2）。
   * 差した直後に撮り直すのは、**差せたかどうかは絵を見ないと分からない**ため
   */
  const pin = useCallback(
    (w: EditorWindowEntry, targetId?: string) =>
      run("target", async () => {
        const result = await setEditorWindowTarget(w.id, targetId);
        setTarget(result);
        const next = await captureEditorWindow(w.id);
        setSelected({ id: w.id, generation: next.meta?.generation ?? w.generation });
        replaceShot(next);
      }),
    [run, replaceShot],
  );

  /**
   * Inspector パネルから頼まれた物を、Unity の Inspector で開いて見せる。
   * 開いている Inspector があれば使い回す（頼まれるたびに窓を増やさない）
   */
  const openInspectorFor = useCallback(
    (req: UnityInspectorRequest) =>
      run("target", async () => {
        const list = await fetchEditorWindows();
        let w = list.items.find(
          (i) => i.type === "UnityEditor.InspectorWindow" && i.capturable,
        );
        if (!w) {
          w = await openEditorWindow({
            type: "UnityEditor.InspectorWindow",
            width: 460,
            height: 780,
          });
        }
        const result = await setEditorWindowTarget(w.id, req.targetId);
        setTarget(result);
        setWindows(await fetchEditorWindows());
        const next = await captureSettled(w.id);
        setSelected({ id: w.id, generation: next.meta?.generation ?? w.generation });
        replaceShot(next);
      }),
    [run, replaceShot],
  );

  useEffect(() => {
    // 1つの窓のタブは頼みを受け取らない（受け取るのは窓の一覧のパネルだけ）
    if (fixed) return;
    const take = () => {
      const req = takeUnityInspectorRequest();
      if (req) void openInspectorFor(req);
    };
    take();
    return onUnityInspectorRequested(take);
  }, [openInspectorFor, fixed]);

  // ★1つの窓のタブ: 窓の幅をタブの幅に合わせる（Unity の窓を広げ縮めしたときと同じく、
  //   中身が幅に合わせて組み直される）。広い窓を縮めて見せると右が切れ、文字も小さくなった
  const rootRef = useRef<HTMLDivElement>(null);
  /** 窓の絵を入れる箱。上の操作欄の高さを測るのに使う */
  const shotBoxRef = useRef<HTMLDivElement>(null);
  const fitTimerRef = useRef<number | undefined>(undefined);
  /** 大きさを合わせている最中か。最中に幅が変わったら、終わってすぐもう一度合わせる */
  const fitBusyRef = useRef(false);
  const fitAgainRef = useRef(false);
  /**
   * 最後に頼んだ大きさと、Unity が実際にした大きさ。窓の最小（Inspector は 275 点）より細く頼むと
   * その大きさで止まるので、同じ頼みを繰り返さない
   */
  const askedRef = useRef<{ want: number; got: number; wantH: number; gotH: number } | null>(null);
  /** Unity が窓をこれより細くしなかった幅（点）。手元で並べ直すときもこれより細くしない */
  const minWidthRef = useRef(0);
  /**
   * 手元で並べ直す幅（点）。★タブの幅が変わった瞬間に変える。Unity の組み直しが届くまで
   * （0.1〜0.4 秒）古い幅のまま出ていて、広げた側は空白、縮めた側は右が切れていた
   */
  const [layoutWidth, setLayoutWidth] = useState<number | null>(null);
  const fitRef = useRef<() => void>(() => {});
  const fitWidth = useCallback(() => fitRef.current(), []);
  useEffect(() => {
    const doFit = async () => {
      const el = rootRef.current;
      const meta = shotRef.current?.meta;
      if (fixedWindowId === undefined || !el || !meta || meta.id !== fixedWindowId || modalRef.current) return;
      // 窓はタブの幅いっぱい（余白も枠も付けない。Unity の窓と同じ）
      // ★窓は UNITY_ZOOM 倍で出すので、Unity の窓の大きさ（点）はタブの幅をその倍率で割ったもの
      const want = Math.floor(el.clientWidth / UNITY_ZOOM);
      // 高さもタブに合わせる（上の操作欄の分を引く）。
      // ★batch の仮の窓にはホイールが届かず中で送れないので、中身の高さまで伸ばしてブラウザで送る
      //   （スマホの一本指のスクロールもそのまま効く）
      const box = shotBoxRef.current;
      const above = box ? box.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop : 40;
      const wantH = Math.max(
        Math.floor((el.clientHeight - above) / UNITY_ZOOM),
        Math.ceil(meta.isVirtual ? (meta.contentHeight ?? 0) : 0),
      );
      const asked = askedRef.current;
      // ★撮るたびに確かめる。窓は開いているタブ・端末の間で1枚を使い回すので、ほかが変えた幅の
      //   絵が届くことがあり、別の物を選び直すまで直らなかった
      const widthOff =
        want >= 200 && Math.abs(want - meta.width) >= 2 && !(asked?.want === want && asked.got === meta.width);
      const heightOff =
        wantH >= 120 && Math.abs(wantH - meta.height) >= 8 && !(asked?.wantH === wantH && asked.gotH === meta.height);
      if (!widthOff && !heightOff) return;
      fitBusyRef.current = true;
      try {
        try {
          await resizeEditorWindow(fixedWindowId, {
            width: widthOff ? want : undefined,
            height: heightOff ? wantH : undefined,
          });
        } catch (e) {
          // Unity がダイアログの中に居る間は大きさを変えられない（すぐ断られる）。今の大きさのまま撮る
          if (!(e instanceof ApiError && e.status === 409)) throw e;
        }
        const next = await captureEditorWindow(fixedWindowId);
        const got = next.meta?.width ?? want;
        askedRef.current = { want, got, wantH, gotH: next.meta?.height ?? wantH };
        if (widthOff && got > want + 1) {
          minWidthRef.current = got;
          setLayoutWidth((w) => (w === null ? w : Math.max(w, got)));
        }
        setSelected({ id: fixedWindowId, generation: next.meta?.generation ?? "" });
        replaceShot(next);
      } catch (e) {
        setError(e);
      } finally {
        fitBusyRef.current = false;
        if (fitAgainRef.current) {
          fitAgainRef.current = false;
          fitRef.current();
        }
      }
    };
    fitRef.current = () => {
      if (fixedWindowId === undefined) return;
      const el = rootRef.current;
      if (el) setLayoutWidth(Math.max(Math.floor(el.clientWidth / UNITY_ZOOM), minWidthRef.current));
      // ★待ってからまとめて頼むのをやめた（手を離して 250ms 待ってから頼んでいた）。引いている間も、
      //   前の頼み（1往復 0.1 秒ほど）が終わりしだい次を頼む
      if (fitBusyRef.current) {
        fitAgainRef.current = true;
        return;
      }
      window.clearTimeout(fitTimerRef.current);
      fitTimerRef.current = window.setTimeout(() => void doFit(), 30);
    };
  }, [fixedWindowId, replaceShot]);
  useEffect(() => {
    const el = rootRef.current;
    if (fixedWindowId === undefined || !el) return;
    const ro = new ResizeObserver(() => fitWidth());
    ro.observe(el);
    return () => {
      ro.disconnect();
      window.clearTimeout(fitTimerRef.current);
    };
  }, [fixedWindowId, fitWidth]);
  // 撮れるたびに大きさを確かめる（初めて撮れたとき・仮の窓の中身の高さが変わったとき・
  // ほかのタブや端末が窓の幅を変えたあと）
  useEffect(() => {
    if (shot?.meta && shot.meta.id === fixedWindowId) fitWidth();
  }, [shot, fixedWindowId, fitWidth]);

  // ★浮かせた小窓（選択窓など）は、画面に収まる大きさに Unity 側で縮める（Unity で窓を縮めたときと同じく
  //   中身が並び直る）。スマホでは選択窓（525 点）が画面より広く、右が切れていた。開くたびに1回だけ
  const fittedPopupRef = useRef<number | null>(null);
  useEffect(() => {
    const meta = shot?.meta;
    if (fixedWindowId === undefined || !meta || meta.id === fixedWindowId) {
      fittedPopupRef.current = null;
      return;
    }
    if (fittedPopupRef.current === meta.id) return;
    fittedPopupRef.current = meta.id;
    // 浮かせた窓の枠（左右の余白 16px・枠線）と題の帯の分を引く
    const maxW = Math.floor((window.innerWidth - 34) / UNITY_ZOOM);
    const maxH = Math.floor((window.innerHeight * 0.86 - 40) / UNITY_ZOOM);
    const width = meta.width > maxW + 1 ? maxW : undefined;
    const height = meta.height > maxH + 1 ? maxH : undefined;
    if (width === undefined && height === undefined) return;
    const id = meta.id;
    void (async () => {
      try {
        await resizeEditorWindow(id, { width, height });
        const next = await captureEditorWindow(id);
        if (shotRef.current?.meta?.id === id) replaceShot(next);
        else URL.revokeObjectURL(next.url);
      } catch {
        // 縮められなくても、そのままの大きさで出す（浮かせた窓の中で送れる）
      }
    })();
  }, [shot, fixedWindowId, replaceShot]);

  // 毎回作り直される関数なので、合図の受け手を付け直さないように控える
  const onRetargetedRef = useRef(onRetargeted);
  useEffect(() => {
    onRetargetedRef.current = onRetargeted;
  });
  // 1つの窓のタブ: 外から中身が変わった（Inspector の対象を合わせ直した等）ら撮り直す
  useEffect(() => {
    if (fixedWindowId === undefined) return;
    return onUnityWindowChanged((id, { retarget }) => {
      // ★プレビューの窓は親の Inspector の対象を映すので、Inspector の中身が変わったら撮り直す
      const followsInspector = fixedTypeRef.current === "UnityEditor.PreviewWindow";
      if (id !== fixedWindowId && !followsInspector) return;
      id = fixedWindowId;
      // ★選択窓・メニューをこのタブの中に出している間は撮り直さない。押した直後の「中身が変わった」で
      //   元の窓の絵に戻り、◉ を押しても選択窓が一瞬で消えていた
      //   （開いた窓を撮り終える前に合図が来ることがあるので、戻り先が控えてあるかでも見る）
      const inline = () => returnToRef.current === id || (!!shotRef.current?.meta && shotRef.current.meta.id !== id);
      if (inline()) {
        // ★ただし別の物を選んだ（対象を差し替えた）ら、選ぶ窓は閉じて戻る。前の物の欄を選ぶ窓が
        //   出たままになり、ページを読み直すまで何をしても消えなかった
        if (retarget) closeInlineRef.current();
        if (retarget) onRetargetedRef.current?.();
        return;
      }
      void run("capture", async () => {
        if (inline()) return;
        const next = await captureSettled(id);
        setSelected({ id, generation: next.meta?.generation ?? "" });
        replaceShot(next);
        if (retarget) onRetargetedRef.current?.();
      });
    });
  }, [fixedWindowId, run, replaceShot]);

  // 1つの窓のタブ: 開いたらその窓を撮る。もう無ければ、そう言う
  useEffect(() => {
    if (fixedWindowId === undefined) return;
    const timer = window.setTimeout(() => void run("capture", async () => {
      const list = await fetchEditorWindows();
      setWindows(list);
      const w = list.items.find((i) => i.id === fixedWindowId && i.capturable);
      if (!w) {
        setGone(true);
        return;
      }
      // 小窓（PopupWindow）の名前は型の名前しか無い。開いたときに付けた題（押したボタンの文字）を残す
      if (w.type !== "UnityEditor.PopupWindow") onTitle?.(w.title || w.type.split(".").pop() || w.type);
      const next = await captureSettled(w.id);
      setSelected({ id: w.id, generation: next.meta?.generation ?? w.generation });
      replaceShot(next);
      // ★差し直しの失敗の表示から戻ると、このパネルは付け直しになり、差した合図を取りこぼす。
      //   撮り終えたら知らせる（Inspector が薄いまま押せなくなった）
      onRetargetedRef.current?.();
    }), 0);
    return () => window.clearTimeout(timer);
    // 開いたときに1回だけ
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fixedWindowId]);

  /**
   * 押す。**押したら撮り直す**（押した結果を見るまでが1操作）。
   *
   * ★`generation` は「今撮れている絵」のものを使う。常駐が入れ替わっていれば
   * Unityが拒否するので、**古い座標のまま押すことにはならない**
   */
  /**
   * ダイアログが開いている間の押し方。**キューを通さない**（ダイアログを開いた
   * ジョブがキューの先頭で止まっているので、積むと順番が来ない）。
   * 押した結果ダイアログが閉じれば、止まっていた元のジョブが続きから終わる
   */
  const pressModal = useCallback(
    async (events: EditorWindowInputEvent[], anchor?: EditorWindowInputAnchor) => {
      const meta = shotRef.current?.meta;
      if (!meta) return;
      setError(null);
      try {
        const { result } = await submitEditorWindowModalInput(meta.id, meta.generation, events, anchor);
        setInput(result);
        if (result?.windowClosed) {
          replaceShot(null);
          // ★ダイアログは続けて出ることがある（確認 → 完了のお知らせ、など）。
          //   まだ止まっていれば、次に前面に来た窓を撮って出す
          await new Promise((r) => setTimeout(r, 800));
          const st = await refreshUnityStatus();
          // 閉じた窓を一覧に残さない（止まっていなくても取り直す）
          const list = await fetchEditorWindows();
          setWindows(list);
          if (!st.inModal) {
            // ダイアログが全部閉じた。1つの窓のタブなら、元の窓を撮り直す
            const own = fixed ? list.items.find((w) => w.id === fixedWindowId && w.capturable) : undefined;
            // ★ダイアログそのもののタブ（帯の「ダイアログを出す」で開いたもの）は、閉じたらタブも閉じる。
            //   残すと空の枠だけが残った
            if (fixed && !own) {
              onWindowGone?.();
              return;
            }
            if (own) {
              setSelected({ id: own.id, generation: own.generation });
              replaceShot(await captureEditorWindow(own.id));
            }
            return;
          }
          // ★次のダイアログをここで選ぶと、同時に開いた本体の窓を取り違えて上に重ねた（FaceEmo の取り込み）
          if (dialogOnly) {
            onWindowGone?.();
            return;
          }
          // 閉じた窓は候補から外す（題名の控えも消す）
          modalBeforeRef.current?.titles.delete(meta.id);
          const { dialog, stuck } = pickDialog(list);
          if (dialog) {
            // 次に同じ窓が使われたら題名が変わらないので、今の題名を控え直す
            modalBeforeRef.current?.titles.set(dialog.id, "");
            setSelected({ id: dialog.id, generation: dialog.generation });
            replaceShot(await captureEditorWindow(dialog.id));
          } else {
            setStuckDialogType(stuck ? stuck.type : "");
          }
          return;
        }
        replaceShot(await captureEditorWindow(meta.id));
      } catch (e) {
        setError(e);
      }
    },
    [replaceShot, fixed, fixedWindowId, onWindowGone, dialogOnly],
  );

  /**
   * 入力ジョブを待っている間、Unityがダイアログの中で止まっていないかを見る。
   * 止まっていたら、**押す前には無かった浮いた窓**（＝ダイアログ）を撮って出す
   */
  const watchForModal = useCallback(
    () => {
      let stopped = false;
      void (async () => {
        while (!stopped) {
          await new Promise((r) => setTimeout(r, 1000));
          if (stopped || modalRef.current) continue;
          try {
            const st = await refreshUnityStatus();
            if (stopped || !st.inModal) continue;
            modalRef.current = true;
            setModal(true);
            const list = await fetchEditorWindows();
            setWindows(list);
            // ★どれがダイアログかは型名で決めない（`pickDialog`）
            const { dialog, stuck } = pickDialog(list);
            if (dialog) {
              modalBeforeRef.current?.titles.set(dialog.id, "");
              setSelected({ id: dialog.id, generation: dialog.generation });
              replaceShot(await captureEditorWindow(dialog.id));
            } else {
              setStuckDialogType(stuck ? stuck.type : "");
            }
          } catch {
            // 見に行けなかっただけ。ジョブの決着は待っている側でつく
          }
        }
      })();
      return () => {
        stopped = true;
        modalRef.current = false;
        setModal(false);
        setStuckDialogType(null);
      };
    },
    [replaceShot],
  );

  /** 押せるか。ダイアログ待ちの間は、元の入力ジョブが走っていても押せる */
  const canPress = busy === null || modal;

  /** スライダーを引いている間の送り。撮り直しもほかのパネルへの知らせもしない（離したときの press がする） */
  const liveDrag = useCallback(async (events: EditorWindowInputEvent[], undoMergeKey: string) => {
    const meta = shotRef.current?.meta;
    if (!meta || modalRef.current) return false;
    try {
      await submitEditorWindowLiveInput(meta.id, meta.generation, events, undoMergeKey);
      return true;
    } catch {
      return false;
    }
  }, []);

  const press = useCallback(
    async (events: EditorWindowInputEvent[], anchor?: EditorWindowInputAnchor, opts?: { undoMergeKey?: string }) => {
      if (modalRef.current) return pressModal(events, anchor);
      if (anchor && interceptPress?.(anchor, shot?.elements ?? [])) return;
      // ★このパネル以外（メニューなど）から開いたダイアログもある。Unity がダイアログの中に居るなら
      //   キューを通さずに押す。積むと前のジョブの後ろで順番が来ず、「OK」が届かなかった（Setup Outfit）
      const st = await refreshUnityStatus().catch(() => null);
      if (st?.inModal) return pressModal(events, anchor);
      return run("input", async () => {
        const meta = shotRef.current?.meta;
        if (!meta) return;
        modalBeforeRef.current = {
          origin: meta.id,
          titles: new Map((windowsRef.current?.items ?? []).map((w) => [w.id, w.title])),
        };
        const job = await submitEditorWindowInputJob(meta.id, meta.generation, events, anchor, undefined, opts?.undoMergeKey);
        const stopWatching = watchForModal();
        let result: EditorWindowInputResult | null;
        try {
          result = await awaitJobResult<EditorWindowInputResult>(
            job.id,
            "editor_windows.input_failed",
          );
        } finally {
          stopWatching();
        }
        setInput(result);
        // 欄の真ん中を押した: Unity と同じく、Project（アセット）か Hierarchy（シーンの物）で光らせる
        // ★欄を外した（押してから Delete）ときは、押した拍子の指し示しを出さない（外した物の場所へ
        //   Hierarchy が開いてしまった）
        const cleared = events.some((ev) => ev.type === "KeyDown" && ev.key === "Delete");
        if (!cleared && (result?.pingedAsset || result?.pingedSceneId)) {
          notifyUnityPing({ assetPath: result.pingedAsset || undefined, sceneId: result.pingedSceneId || undefined });
        }
        // 窓が受け取った入力があれば、シーンが変わったかもしれない（Hierarchy などが取り直す）。
        // ★UI Toolkit の部品（Gesture Manager の円形メニューなど）が受け取った入力は used に
        //   数えられない（IMGUI の SendEvent の戻りしか見ていない）ので、送れたら知らせる
        if (result && (result.used > 0 || result.sent > 0)) notifyUnityContentChanged();
        // ダイアログを撮っていたなら、押した窓に戻す
        setSelected({ id: meta.id, generation: meta.generation });

        // 押した結果その窓が閉じることがある。閉じた窓を撮りにいかない。
        // メニューや選択窓のように、別の窓から開いたものなら、開いた元の窓に戻る
        if (result?.windowClosed) {
          const back = returnToRef.current;
          returnToRef.current = null;
          const list = await fetchEditorWindows();
          setWindows(list);
          const backEntry = list.items.find((w) => w.id === back && w.capturable);
          if (backEntry) {
            setSelected({ id: backEntry.id, generation: backEntry.generation });
            replaceShot(await captureEditorWindow(backEntry.id));
            return;
          }
          setSelected(null);
          replaceShot(null);
          // 1つの窓のタブで、その窓自身が閉じた（ツールの「閉じる」ボタンなど）。タブも閉じる
          if (fixed && meta.id === fixedWindowId) {
            setGone(true);
            onWindowGone?.();
          }
          return;
        }

        // ★押した結果**1つだけ窓が開いた**ら（選択式の欄のメニュー・◉ の選択窓）、そのまま
        //   撮って出す。一覧から探して撮り直さないと、何が起きたのか分からなかった
        const opened = (result?.opened ?? []).filter((w) => w.capturable);
        // ★1つの窓のタブでは、メニューや選択窓でない窓は、その窓の名前のタブで開く
        //   （Unity と同じく、別の窓として並ぶ）
        const asTabs = fixed ? opened.filter((w) => !INLINE_WINDOW_TYPES.has(w.type)) : [];
        if (asTabs.length > 0) {
          for (const w of asTabs) {
            // ★ボタンから下に開く小窓（Prefab の Overrides など。Unity の PopupWindow）は、Unity と同じく
            //   浮いた窓で出す。題は型の名前（UnityEditor.PopupWindow）しか無いので、押したボタンの文字にする
            if (w.type === "UnityEditor.PopupWindow") {
              panelHostForTabs?.openUnityWindow(w.id, popupTitleRef.current || anchor?.text || t("editor_windows.popup"), {
                floating: { width: w.width, height: w.height },
              });
              continue;
            }
            panelHostForTabs?.openUnityWindow(w.id, w.title || w.type.split(".").pop() || w.type);
          }
          setWindows(await fetchEditorWindows());
          replaceShot(await captureEditorWindow(meta.id));
          return;
        }
        if (opened.length === 1) {
          returnToRef.current = meta.id;
          setWindows(await fetchEditorWindows());
          setSelected({ id: opened[0].id, generation: opened[0].generation });
          replaceShot(await captureSettled(opened[0].id));
          return;
        }

        replaceShot(await captureEditorWindow(meta.id));

        // ★押した結果が少し遅れて描かれる部品がある（Gesture Manager の円形メニューは切り替わりを
        //   アニメーションする）。押した直後の絵は切り替わる前で、Reload するまで変わらなかった。
        //   少し待ってもう一度撮り、変わっていれば差し替える（待つ間も押せる。その間に押したら見送る）
        const seq = ++pressSeqRef.current;
        window.setTimeout(() => {
          void (async () => {
            if (pressSeqRef.current !== seq || shotRef.current?.meta?.id !== meta.id) return;
            try {
              const later = await captureEditorWindow(meta.id);
              if (pressSeqRef.current === seq && later.meta?.hash !== shotRef.current?.meta?.hash) replaceShot(later);
              else URL.revokeObjectURL(later.url);
            } catch {
              // 撮れなかっただけ。いまの絵のまま
            }
          })();
        }, 700);

        // 押した結果**別の窓が開く**ことがある（◉ → 選択窓）。
        // 一覧を取り直さないと、その窓を撮ることも閉じることもできない
        if (result && (result.opened.length > 0 || result.closedIds.length > 0)) {
          setWindows(await fetchEditorWindows());
        }
      });
    },
    [run, replaceShot, pressModal, watchForModal, fixed, fixedWindowId, onWindowGone, panelHostForTabs, interceptPress, shot],
  );

  /** タブの中に出している選択窓・色の窓を閉じて、元の窓に戻る */
  const closeInline = (before?: (inlineId: number, generation: string) => Promise<void>) =>
    void run("close", async () => {
      const meta = shotRef.current?.meta;
      if (!meta || fixedWindowId === undefined || meta.id === fixedWindowId) return;
      returnToRef.current = null;
      try {
        await before?.(meta.id, meta.generation);
      } finally {
        // ★先の処理（色を入れる）が失敗しても、選ぶ窓は閉じて戻る。戻れないと出たままになる
        await closeEditorWindow(meta.id).catch(() => {});
      }
      setWindows(await fetchEditorWindows());
      const back = await captureEditorWindow(fixedWindowId);
      setSelected({ id: fixedWindowId, generation: back.meta?.generation ?? "" });
      replaceShot(back);
    });

  const closeInlineRef = useRef<() => void>(() => {});
  useEffect(() => {
    // 上の「窓が変わった」の受け手から呼ぶので、そこより後で差し替える（受け手は呼ぶときに読むだけ）
    // eslint-disable-next-line react-hooks/immutability
    closeInlineRef.current = closeInline;
  });

  /** 色を選ぶ窓に、画面で選んだ色を入れて閉じる（Unity が元の色の欄へ届ける） */
  const applyPickerColor = (rgba: string, intensity: number) =>
    closeInline(async (id, generation) => {
      const job = await submitEditorWindowInputJob(id, generation, [
        { type: "SetColor", x: 0, y: 0, color: rgba, ...(intensity ? { intensity } : {}) },
      ]);
      await awaitJobResult<EditorWindowInputResult>(job.id, "editor_windows.input_failed");
      notifyUnityContentChanged();
    });

  /**
   * ★**GUIは「ツールが勝手に動く環境」**（F28-8）。
   *
   * batchでは、Unityはこちらが頼んだことしかしない。GUIにすると、入っている
   * エディタ拡張が自分で立ち上がって動く。実測では、unibridgeが1バイトも
   * 書いていないのに `ProjectSettings.asset` が書き換わっていた。
   * 人のアバターのリポジトリでは**身に覚えのない差分**になる。
   *
   * ここに出るのは「GUIで起こす直前の `git status` との差」でしかない。
   * **ユーザー自身がunibridgeから行った編集も混ざる**ので、
   * 「ツールが書いた」とは言わず「増えた」としか言わない
   */
  const checkWrites = useCallback(
    () =>
      run("writes", async () => {
        setWrites(await fetchGuiWrites());
      }),
    [run],
  );

  const close = useCallback(
    (w: EditorWindowEntry) =>
      run("close", async () => {
        await closeEditorWindow(w.id);
        if (selected?.id === w.id) {
          setSelected(null);
          replaceShot(null);
          setInput(null);
          setTarget(null);
        }
        setWindows(await fetchEditorWindows());
      }),
    [run, replaceShot, selected],
  );

  // 最初の1回だけ「今開いている窓」を見に行く。
  // **型の一覧は自動で取りに行かない**（何百件もあり、Unityを起こす）
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadWindows();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const needle = normalizeForSearch(filter);
  const shownTypes = (types?.items ?? []).filter((item) => {
    if (!needle) return !item.builtin;
    return (
      normalizeForSearch(item.type).includes(needle) ||
      normalizeForSearch(item.assembly).includes(needle)
    );
  });

  /**
   * ★選択窓・色の窓・選択式の欄のメニュー（元の窓から開いた窓）は、Unity と同じく**元の窓の上に浮かせて**出す。
   *   元の窓の中身を差し替えて出していたときは、Inspector の幅に収まらずはみ出し、閉じるも窓の外の
   *   上の帯にあって分かりにくかった。元の窓は下に残したまま（押せない）にする
   */
  const popupOpen = !!(fixed && shot?.meta && shot.meta.id !== fixedWindowId);
  // ★小窓（選ぶ窓・メニュー・色）は Esc で閉じる。選ぶ窓は開いたらすぐ検索欄に打てる（Unity と同じ）
  const popupRef = useRef<HTMLDivElement>(null);
  const popupId = popupOpen ? shot!.meta!.id : null;
  const focusedPopupRef = useRef<number | null>(null);
  useEffect(() => {
    if (popupId === null) return;
    // 撮り直しで欄が作り直されると焦点が外れるので、画面全体で受ける（変換中の Esc は変換の取り消し）
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      closeInlineRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [popupId]);
  useEffect(() => {
    if (popupId === null) {
      focusedPopupRef.current = null;
      return;
    }
    if (focusedPopupRef.current !== popupId) {
      const field = popupRef.current?.querySelector<HTMLInputElement>("input[type=text]");
      (field ?? popupRef.current)?.focus();
      // 前の検索語が残っていても、打てば置き換わる
      field?.select();
      if (popupRef.current?.contains(document.activeElement)) focusedPopupRef.current = popupId;
    }
  });
  const mainShot = popupOpen ? baseShot : shot;
  const popupEntry = popupOpen ? windows?.items.find((i) => i.id === shot!.meta!.id) : undefined;

  const onNativePress = (...args: Parameters<typeof press>) => press(...args);
  // 絵の欄の中で ref を読むのは押した・引いたときの手当て（イベント）だけ。描画中には読まない。
  // 同じ絵の欄を、元の窓（下）と浮かせた窓（上）の2か所で出すので関数にしてある
  /* eslint-disable react-hooks/refs */
  const renderShot = (s: EditorWindowShot, popup: boolean) => (
        <div
          ref={popup ? undefined : shotBoxRef}
          inert={stale && !popup}
          className={`${popup ? styles.unityPopupShot : fixed ? styles.editorWindowShotFixed : styles.editorWindowShot}${stale && !popup ? ` ${styles.windowStale}` : ""}`}
          // 何も選んでいない Inspector では Unity の空の窓（灰色の地だけ）を隠す。上の白い案内との境が切れて見えた。
          // 幅は撮る大きさに使うので、消さずに高さだけ畳む
          style={idle && !popup ? { visibility: "hidden", height: 0, overflow: "hidden" } : undefined}
        >
          {/* 押した・落とした結果を Unity が返すまで。長びくと灰色のボタンしか手がかりが無く、
              その間に落とした物が黙って捨てられたように見えた */}
          <div className={styles.windowWorking}>
            {busy === "input" && !modal && <span role="progressbar" aria-label={t("editor_windows.applying")} />}
          </div>
          {s.elements && s.meta && !s.meta.isVirtual && (
            <div className={styles.menuItemBadges}>
              <button
                type="button"
                className={styles.inspectorMinorButton}
                aria-pressed={view === "native"}
                onClick={() => setView("native")}
              >
                {t("editor_windows.view_native")}
              </button>
              <button
                type="button"
                className={styles.inspectorMinorButton}
                aria-pressed={view === "image"}
                onClick={() => setView("image")}
              >
                {t("editor_windows.view_image")}
              </button>
            </div>
          )}
          {s.elements && s.meta && (view === "native" || s.meta.isVirtual) ? (
            <NativeWindowView
              shot={s}
              elements={s.elements}
              canPress={canPress}
              onPress={onNativePress}
              onLiveDrag={liveDrag}
              clipTop={clipHeader && s.meta.isVirtual ? (s.meta.componentsTop ?? 0) : 0}
              layoutWidth={fixed && s.meta.id === fixedWindowId ? (layoutWidth ?? undefined) : undefined}
              ownBodies={fixed && s.meta.id === fixedWindowId ? ownBodies : undefined}
              onPreviewMenu={
                windows?.items.find((i) => i.id === s.meta?.id)?.type === "UnityEditor.InspectorWindow" && panelHostForTabs
                  ? (x, y) => setPreviewMenu({ id: s.meta!.id, x, y })
                  : undefined
              }
            />
          ) : (
          <>
          {/* backendが返すPNGをそのまま出すだけなのでnext/imageの最適化は不要 */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            className={styles.previewImage}
            src={s.url}
            alt={t("editor_windows.shot_alt")}
            // 1点を UNITY_ZOOM px で出す。`pixelsPerPoint` は毎回返ってくるので焼き込まない
            style={{
              width: s.meta ? `${(s.meta.widthPx / s.meta.pixelsPerPoint) * UNITY_ZOOM}px` : undefined,
              maxWidth: "100%",
              // メタが無い＝世代も縮尺も分からない。**押させない**
              cursor: s.meta && canPress ? "crosshair" : "default",
              // スマホでなぞった時にページのスクロールに取られると、ドラッグが届かない。
              // 絵の上だけ一本指のスクロールを止める（拡大縮小は残す）
              touchAction: "pinch-zoom",
            }}
            // ブラウザ自身の画像ドラッグ（ゴースト画像）を止める。止めないと
            // pointerup が来ず、ドラッグとして送れない
            draggable={false}
            onDragStart={(e) => e.preventDefault()}
            onPointerDown={(e) => {
              const meta = s.meta;
              if (!meta || !canPress) return;
              try {
                // 絵の外で離しても pointerup をここで受ける
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {
                // 取れなくても、絵の上で離せば同じに動く
              }
              dragStartRef.current = {
                at: pointFromClick(e, meta),
                clientX: e.clientX,
                clientY: e.clientY,
              };
            }}
            onPointerUp={(e) => {
              const meta = s.meta;
              const start = dragStartRef.current;
              dragStartRef.current = null;
              if (!meta || !canPress || !start) return;
              const end = pointFromClick(e, meta);
              setLastPoint({ id: meta.id, ...end });
              const moved = Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY);
              // 押し下げと離しは**同じジョブに**（間に他のジョブが挟まると
              // 押しっぱなしになる）
              if (moved <= DRAG_THRESHOLD_PX) {
                void press([
                  { type: "MouseDown", ...start.at, clickCount: 1 },
                  { type: "MouseUp", ...start.at, clickCount: 1 },
                ]);
                return;
              }
              // ★ドラッグ。スライダーを動かすのに要る（FaceEmo の表情エディタの
              //   数値欄は文字を受け付けず、つまみを引けば値が入った。F34-3 と同じ）。
              //   途中の点をいくつか挟む（1回で飛ばすと、つまみを掴み損ねる作りがある）
              const steps = [0.33, 0.66, 1].map((r) => ({
                type: "MouseDrag" as const,
                x: start.at.x + (end.x - start.at.x) * r,
                y: start.at.y + (end.y - start.at.y) * r,
              }));
              void press([
                { type: "MouseDown", ...start.at, clickCount: 1 },
                ...steps,
                { type: "MouseUp", ...end, clickCount: 1 },
              ]);
            }}
            onPointerCancel={() => {
              dragStartRef.current = null;
            }}
          />
          </>
          )}
          {/* ★1つの窓のタブで部品として描けている間は、送り・キー・文字の欄を出さない（Unity の窓には
              無い。文字は部品の欄に直接打てる）。絵でしか出せない窓のときだけ出す */}
          {!(fixed && s.elements && s.meta && (view === "native" || s.meta.isVirtual)) && (
          <>
          {s.meta && (
            <div className={styles.menuItemBadges}>
              {/* 縦に長いインスペクタは、**転がさないと下半分に触れない** */}
              <button
                type="button"
                className={styles.inspectorMinorButton}
                disabled={!canPress}
                onClick={() => void press([scrollBy(s.meta!, -1)])}
              >
                {t("editor_windows.scroll_up")}
              </button>
              <button
                type="button"
                className={styles.inspectorMinorButton}
                disabled={!canPress}
                onClick={() => void press([scrollBy(s.meta!, 1)])}
              >
                {t("editor_windows.scroll_down")}
              </button>
            </div>
          )}
          {s.meta && (
            <div className={styles.menuItemBadges}>
              {KEYS.map(({ key, label, icon }) => (
                <button
                  key={key}
                  type="button"
                  className={styles.inspectorMinorButton}
                  disabled={!canPress}
                  onClick={() => {
                    const at = keyPoint(s.meta!);
                    void press([
                      { type: "KeyDown", ...at, key },
                      // 本物の Enter と同じく文字の '\n' も送る（NativeWindowView の typeInto と同じ理由）
                      ...(key === "Return" ? [{ type: "KeyDown" as const, ...at, character: "\n" }] : []),
                      { type: "KeyUp", ...at, key },
                    ]);
                  }}
                >
                  {icon ? <Icon name={icon} label={label} /> : label}
                </button>
              ))}
            </div>
          )}
          {s.meta && (
            <div className={styles.structuralAddRow}>
              {/* IMGUIのテキスト欄が見るのは `character`（F34-4）。
                  **クリックすると中身が全選択される**ので、打つと置き換わる */}
              <input
                type="text"
                className={styles.inspectorEditInput}
                placeholder={t("editor_windows.type_placeholder")}
                value={typing}
                disabled={!canPress}
                onChange={(e) => setTyping(e.target.value)}
                onKeyDown={stopEnterPropagation}
              />
              <button
                type="button"
                className={styles.inspectorMinorButton}
                disabled={!canPress || typing === ""}
                onClick={() => {
                  const at = keyPoint(s.meta!);
                  const chars = [...typing].slice(0, MAX_EVENTS_PER_JOB);
                  void press(chars.map((c) => ({ type: "KeyDown" as const, ...at, character: c })));
                  setTyping("");
                }}
              >
                {t("editor_windows.type_send")}
              </button>
            </div>
          )}
          {s.meta && <p className={styles.previewHint}>{t("editor_windows.press_hint")}</p>}
          </>
          )}
          {/* 窓は在るが中身が描かれていない。黙って真っ白を見せない */}
          {s.meta?.blank && blankHint !== "" && (
            <p className={styles.previewHint}>{blankHint ?? t("editor_windows.blank")}</p>
          )}
          {/* ヘッダを読めなかった＝世代も座標も分からない。押せない */}
          {!s.meta && <p className={styles.previewHint}>{t("editor_windows.no_meta")}</p>}

          {/* ---------------------------------------------------------------
              差した結果。**頼んだものではなく窓が実際に見ているもの**を出す
          ---------------------------------------------------------------- */}
          {!fixed && target && (
            <p className={styles.previewHint}>
              {target.inspectedName
                ? t("editor_windows.target_result", {
                    name: target.inspectedName,
                    locked: String(target.locked),
                  })
                : t("editor_windows.target_empty")}
            </p>
          )}

          {/* ---------------------------------------------------------------
              押した結果。**0件でも失敗ではない**（F26-2）ので普通の文字で出す
          ---------------------------------------------------------------- */}
          {/* 1つの窓のタブ（Inspector など）では出さない（裏の動きを語らない。結果は窓の絵で分かる） */}
          {!fixed && input && (
            <>
              <p className={styles.previewHint}>
                {t("editor_windows.input_result", {
                  sent: input.sent,
                  used: input.used,
                  ms: input.elapsedMs,
                })}
              </p>
              {input.used === 0 && (
                <p className={styles.previewHint}>{t("editor_windows.input_none")}</p>
              )}
              {input.opened.length > 0 && (
                <p className={styles.previewHint}>
                  {t("editor_windows.input_opened", { count: input.opened.length })}
                </p>
              )}
            </>
          )}
        </div>
  );
  /* eslint-enable react-hooks/refs */

  // 1つの窓のタブで、その窓がもう無い（閉じた・Unity が入れ替わった）
  if (fixed && gone && reopenWhenGone) {
    return <GoneReopen onGone={onWindowGone} />;
  }
  if (fixed && gone) {
    return (
      <div className={styles.dockPanelBody}>
        <p className={styles.muted}>{t("editor_windows.window_gone")}</p>
        <button type="button" className={styles.inspectorMinorButton} onClick={() => onWindowGone?.()}>
          {t("editor_windows.close_tab")}
        </button>
      </div>
    );
  }

  return (
    <div
      className={fixed ? styles.dockPanelBodyFlush : styles.dockPanelBodyPadded}
      ref={rootRef}
      // 1つの窓のタブは中身の高さまで伸ばした窓をパネルごと送る。スクロールバーが出た・消えたで
      // 幅が変わると、窓の右端が切れた（幅は伸ばす前に測っている）。場所を最初から取っておく
      style={fixed ? { scrollbarGutter: "stable" } : undefined}
    >
      {fixed ? (
        // 1つの窓のタブ: 撮り直す・（Inspector なら）選んでいる物に合わせる・窓を閉じる
        <div className={styles.windowTabHead}>
          {error !== null && <ErrorNotice error={error} />}
          {(() => {
            const w = windows?.items.find((i) => i.id === fixedWindowId);
            if (!w) return null;
            return (
              <span className={styles.menuItemBadges}>
                <button type="button" className={styles.inspectorMinorButton} onClick={() => capture(w)} disabled={idle || (busy !== null && !modal)}>
                  {t("editor_windows.refresh")}
                </button>
                {headerExtra}
                {windowActions && w.type === "UnityEditor.InspectorWindow" && (
                  <button
                    type="button"
                    className={styles.inspectorMinorButton}
                    onClick={() => pin(w, selectedNode?.id)}
                    disabled={busy !== null || !selectedNode}
                    title={selectedNode ? undefined : t("editor_windows.target_none")}
                  >
                    {t("editor_windows.target")}
                  </button>
                )}
                {windowActions && (
                <button
                  type="button"
                  className={styles.inspectorMinorButton}
                  onClick={() =>
                    void run("close", async () => {
                      await closeEditorWindow(w.id);
                      // プレビューの窓を閉じたら、Inspector がプレビューを描くようになる。撮り直させる
                      if (w.type === "UnityEditor.PreviewWindow") {
                        for (const i of windows?.items ?? []) if (i.type === "UnityEditor.InspectorWindow") notifyUnityWindowChanged(i.id);
                      }
                      setGone(true);
                      onWindowGone?.();
                    })
                  }
                  disabled={busy !== null}
                >
                  {t("common.close")}
                </button>
                )}
              </span>
            );
          })()}
        </div>
      ) : (
        <>
      <div className={styles.menuHead}>
        <span className={styles.muted}>
          {windows
            ? t("editor_windows.count", { count: windows.items.length })
            : notGui
              ? ""
              : t("common.loading")}
        </span>
        <button
          type="button"
          className={styles.inspectorMinorButton}
          onClick={loadWindows}
          disabled={busy !== null}
        >
          {t("editor_windows.refresh")}
        </button>
      </div>

      <DaemonModeBar
        mode={mode}
        switching={switching}
        onSwitch={(next) => void run("mode", () => switchMode(next))}
      />

      {error !== null && <ErrorNotice error={error} onRetry={loadWindows} />}

      {/* ------------------------------------------------------------------
          ★GUIにしているあいだ、プロジェクトは**こちらの操作と無関係に**
          書き換わりうる（F28-8）。文章だけでは弱いので、
          「GUIで起こす直前のgit statusとの差」を出せるようにしてある
      ------------------------------------------------------------------- */}
      {mode === "gui" && (
      <p className={styles.inspectorNotice}>
        {t("editor_windows.gui_writes_intro")}{" "}
        <button
          type="button"
          className={styles.inspectorMinorButton}
          onClick={checkWrites}
          disabled={busy !== null}
        >
          {t("editor_windows.gui_writes_check")}
        </button>
      </p>
      )}

      {writes !== null && (
        <p
          className={
            writes.state === "watching" && writes.added.length > 0
              ? styles.inspectorNoticeWarn
              : styles.inspectorNotice
          }
        >
          {writes.state === "watching" &&
            (writes.added.length === 0
              ? t("editor_windows.gui_writes_none", {
                  since: new Date(writes.since ?? "").toLocaleString(),
                  preexisting: writes.preexisting,
                })
              : t("editor_windows.gui_writes_found", {
                  count: writes.added.length,
                  since: new Date(writes.since ?? "").toLocaleString(),
                }))}
          {writes.state === "not_git" && t("editor_windows.gui_writes_not_git")}
          {writes.state === "other_project" &&
            t("editor_windows.gui_writes_other_project")}
          {writes.state === "not_gui" && t("editor_windows.gui_writes_not_gui")}
          {writes.state === "error" && t("editor_windows.gui_writes_error")}
        </p>
      )}

      {/* 何が増えたのかを**名指しで**出す。件数だけでは確認のしようがない */}
      {writes?.state === "watching" && writes.added.length > 0 && (
        <ul className={styles.menuLogList}>
          {writes.added.map((f) => (
            <li key={f.path}>
              {f.status} {f.path}
            </li>
          ))}
        </ul>
      )}

      {/* ------------------------------------------------------------------
          開いている窓
      ------------------------------------------------------------------- */}
      <ul className={styles.menuList}>
        {(windows?.items ?? []).map((w) => (
          <li key={w.id} className={styles.menuItem}>
            <div className={styles.menuItemMain}>
              <span className={styles.menuItemLabel}>{w.title || w.type}</span>
              <span className={styles.menuMeta}>
                {w.type} / {w.assembly}
              </span>
              <span className={styles.menuItemBadges}>
                {/* **撮れるかどうかは親で決まる。** 出さないと理由が分からない */}
                {/* 撮れない窓だけ。撮れる窓の親の種類（仮の窓など）は裏の事情なので出さない */}
                {!w.capturable && (
                  <span className={styles.menuBadgeWarn}>{w.parentKind}</span>
                )}
                <span className={styles.menuBadge}>id {w.id}</span>
              </span>
            </div>
            <div className={styles.menuItemBadges}>
              <button
                type="button"
                className={styles.inspectorMinorButton}
                onClick={() => capture(w)}
                // ドックに載った窓は撮らせない（撮るとエディタごと落ちる）。
                // ダイアログ待ちの間は撮れる（窓を見るための要求は通る）
                disabled={(busy !== null && !modal) || !w.capturable}
                title={w.capturable ? undefined : t("editor_windows.not_capturable")}
              >
                {t("editor_windows.capture")}
              </button>
              {/* **対象を差さないとインスペクタは空のまま撮れる**（D22 / F29）。
                  差す先はHierarchyで選んでいるもの */}
              <button
                type="button"
                className={styles.inspectorMinorButton}
                onClick={() => pin(w, selectedNode?.id)}
                disabled={busy !== null || !w.capturable || !selectedNode}
                title={selectedNode ? undefined : t("editor_windows.target_none")}
              >
                {t("editor_windows.target")}
              </button>
              <button
                type="button"
                className={styles.inspectorMinorButton}
                onClick={() => close(w)}
                disabled={busy !== null}
              >
                {t("common.close")}
              </button>
            </div>
          </li>
        ))}
      </ul>

        </>
      )}

      {/* ------------------------------------------------------------------
          撮れた絵
      ------------------------------------------------------------------- */}
      {modal && (
        <p className={styles.inspectorNoticeWarn}>
          {stuckDialogType !== null
            ? t("editor_windows.modal_stuck")
            : t("editor_windows.modal_open")}{" "}
          <button
            type="button"
            className={styles.inspectorMinorButton}
            onClick={() => void escapeDialog()}
          >
            {t("editor_windows.modal_escape")}
          </button>
        </p>
      )}
      {!modal && prefloatType && (
        <p className={styles.inspectorNotice}>
          {t("editor_windows.prefloat_hint", { type: prefloatType.split(".").pop() ?? prefloatType })}{" "}
          <button
            type="button"
            className={styles.inspectorMinorButton}
            disabled={busy !== null}
            onClick={() => void prefloat(prefloatType)}
          >
            {t("editor_windows.prefloat")}
          </button>
        </p>
      )}
      {fixed &&
        (typeof aboveWindow === "function"
          ? // 渡す press は押したときにだけ ref を触る（描く間には読まない）。React Compiler の判定が呼び出しの中まで見られず誤って止める
            // eslint-disable-next-line react-hooks/refs
            aboveWindow({
              elements:
                clipHeader && shot?.meta?.isVirtual && shot.elements
                  ? shot.elements.filter((e) => e.y + e.h <= (shot.meta?.componentsTop ?? 0))
                  : [],
              press: (e, title) => {
                popupTitleRef.current = title ?? null;
                void press(click(e), anchorOf(e)).finally(() => {
                  popupTitleRef.current = null;
                });
              },
              canPress,
            })
          : aboveWindow)}
      {mainShot && renderShot(mainShot, false)}
      {popupOpen && shot && typeof document !== "undefined" &&
        createPortal(
          <div
            className={styles.unityPopupBackdrop}
            // 窓の外を押したら閉じる（Unity のメニューと同じ。選択窓・色の窓も、選ばずに閉じる）
            onPointerDown={(e) => {
              if (e.target === e.currentTarget && busy !== "close") closeInline();
            }}
          >
            <div
              ref={popupRef}
              tabIndex={-1}
              onKeyDown={(e) => e.stopPropagation()}
              className={styles.unityPopup}
              role="dialog"
              aria-label={popupEntry?.title ?? ""}
              style={{
                width: shot.meta && popupEntry?.type !== "UnityEditor.ColorPicker"
                  ? `${(shot.meta.widthPx / shot.meta.pixelsPerPoint) * UNITY_ZOOM}px`
                  : undefined,
              }}
            >
              <div className={styles.unityPopupTitleBar}>
                <span className={styles.unityPopupTitle}>{popupEntry?.title ?? ""}</span>
                <button
                  type="button"
                  className={styles.unityPopupClose}
                  aria-label={t("common.close")}
                  title={t("common.close")}
                  // ★押した結果を撮っている途中でも閉じられる（待たせると、閉じられないように見えた）
                  disabled={busy === "close"}
                  onClick={() => closeInline()}
                >
                  <Icon name="close" size={14} />
                </button>
              </div>
              <div className={styles.unityPopupBody}>
                {popupEntry?.type === "UnityEditor.ColorPicker" ? (
                  // Unity の色の窓は部品として拾えないので、画面の色選びを出す
                  <ColorPickerForm
                    key={shot.meta!.id}
                    hdr={!!popupEntry?.colorHdr}
                    initial={(popupEntry?.colorHdr && splitHdr(popupEntry.colorValue)?.hex) || takeLastPressedColor()}
                    initialIntensity={popupEntry?.colorHdr ? (splitHdr(popupEntry.colorValue)?.intensity ?? 0) : 0}
                    disabled={busy !== null}
                    onApply={applyPickerColor}
                    onCancel={() => closeInline()}
                  />
                ) : (
                  renderShot(shot, true)
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}

      {!fixed && (
        <>
      {/* ------------------------------------------------------------------
          開ける型
          **一覧は自動では取りに行かない**（Unityを起こすうえ、何百件もある）
      ------------------------------------------------------------------- */}
      <div className={styles.menuHead}>
        <span className={styles.muted}>
          {types
            ? t("editor_windows.type_count", {
                shown: shownTypes.length,
                total: types.items.length,
              })
            : t("editor_windows.types_not_listed")}
        </span>
        <button
          type="button"
          className={styles.inspectorMinorButton}
          onClick={loadTypes}
          disabled={busy !== null}
        >
          {types ? t("editor_windows.refresh") : t("editor_windows.list_types")}
        </button>
      </div>

      {types && (
        <>
          <input
            className={styles.logSearch}
            value={filter}
            placeholder={t("editor_windows.filter_placeholder")}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={stopEnterPropagation}
          />
          <ul className={styles.menuList}>
            {shownTypes.slice(0, 200).map((item) => (
              <li key={item.type} className={styles.menuItem}>
                <div className={styles.menuItemMain}>
                  <span className={styles.menuItemLabel}>{item.label}</span>
                  <span className={styles.menuMeta}>{item.assembly}</span>
                </div>
                <button
                  type="button"
                  className={styles.inspectorMinorButton}
                  onClick={() => open(item)}
                  disabled={busy !== null}
                >
                  {t("editor_windows.open")}
                </button>
              </li>
            ))}
          </ul>
          {/* **同じ型を2回開けば窓が2枚できる**（重複排除が無い）ことを言っておく */}
          <p className={styles.previewHint}>{t("editor_windows.open_note")}</p>
        </>
      )}
        </>
      )}
      {previewMenu && (
        <PopupMenu
          x={previewMenu.x}
          y={previewMenu.y}
          onClose={() => setPreviewMenu(null)}
          items={[
            {
              key: "detach",
              label: t("editor_windows.preview_detach"),
              // ★本家の窓のタブと「プレビュー」のタブが別にあった。どちらも Preview のタブにする
              //   （タブが Inspector から切り離す。PreviewTabPanel.tsx）
              onSelect: () => panelHostForTabs?.showPanel("unityPreview"),
            },
          ]}
        />
      )}
    </div>
  );
}
