"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ApiError, fetchEditorWindows, openEditorWindow, setEditorWindowTarget } from "@/lib/api";
import { notifyUnityWindowChanged, onUnityContentChanged } from "@/lib/events";
import { useHierarchyPick } from "../context/HierarchyContext";
import { usePanelHost } from "../context/PanelHostContext";
import { useT } from "../context/LocaleContext";
import { EditorWindowsPanel } from "./EditorWindowsPanel";
import { InspectorHeader, canDrawInspectorHeader, placeholderInspectorDetail } from "./InspectorHeader";
import { ErrorNotice } from "./ErrorNotice";
import { OwnComponentBody } from "./OwnComponentBody";
import { AddComponentBox } from "./InspectorPanel";
import { PopupMenu } from "./PopupMenu";
import type { UnityBand } from "./NativeWindowView";
import { canDrawOwn } from "@/lib/own-components";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Inspector（Unity の本物）。Unity と同じく、Hierarchy で選んだ物を出し続ける。
//
// 中身は Unity の Inspector の窓そのもの（仮の窓）なので、ツールが独自に描く画面
// （「Launch FaceEmo」など）もそのまま押せる。開いている Inspector の窓を使い回し、
// Unity が入れ替わって窓が無くなったら、新しく開き直す。
//
// ★上の部分（有効・名前・タグ・レイヤー・Transform）はどの物でも形が同じなので自前で描き
//   （InspectorHeader）、Unity の描画はそこを切ってコンポーネントだけ出す。
//   コンポーネントはツールごとに組み立て方がばらばらなので Unity の描画に任せる。
//   「Unity の表示のまま」を押すと、上の部分も Unity の描画で出す（自前で描けないものの逃げ道）
// ---------------------------------------------------------------------------

const UNITY_VIEW_KEY = "unibridge.inspector.unityView";

/**
 * 起き直した直後の Unity は、シーンを開き終える前は選んでいる物を見つけられない。
 * この間隔で自分で差し直し、それでも無いときだけエラーを出す（合わせて30秒ほど）
 */
const MISSING_RETRY_MS = [1000, 2000, 4000, 8000, 15000];

function readUnityView(): boolean {
  try {
    return localStorage.getItem(UNITY_VIEW_KEY) === "1";
  } catch {
    return false;
  }
}

export function UnityInspectorPanel() {
  const t = useT();
  const { selectedNode, selectedIds, selectedAssetPath, selectedAssetPaths, selectionKind, inspectorDetail, addComponent, componentBusy, componentError, componentBlockReason, removeComponent } = useHierarchyPick(
    "removeComponent",
    "addComponent",
    "componentBusy",
    "componentError",
    "componentBlockReason",
    "selectedNode",
    "selectedIds",
    "selectedAssetPath",
    "selectedAssetPaths",
    "selectionKind",
    "inspectorDetail",
  );
  /** 上の部分も Unity の描画で出す */
  const [unityView, setUnityView] = useState(readUnityView);
  const toggleUnityView = () => {
    const next = !unityView;
    setUnityView(next);
    try {
      localStorage.setItem(UNITY_VIEW_KEY, next ? "1" : "0");
    } catch {
      // 覚えられなくても切り替えは効く
    }
  };
  // ★Unity と同じく、南京錠を掛けていなければ最後に選んだもの（シーンの物かアセット）に追従する。
  //   掛けていれば、掛けたときに見ていたものを出し続ける
  const [locked, setLocked] = useState(false);
  // 「Add Component」の小窓を、どの物に開いているか
  const [addingTo, setAddingTo] = useState<string | null>(null);
  // コンポーネントの ⋮ のメニュー（押した所に出す）
  const [componentMenu, setComponentMenu] = useState<{ x: number; y: number; index: number; typeId: string } | null>(null);
  const pointerRef = useRef({ x: 0, y: 0 });
  useEffect(() => {
    const remember = (e: MouseEvent) => {
      pointerRef.current = { x: e.clientX, y: e.clientY };
    };
    window.addEventListener("mousedown", remember, true);
    window.addEventListener("contextmenu", remember, true);
    return () => {
      window.removeEventListener("mousedown", remember, true);
      window.removeEventListener("contextmenu", remember, true);
    };
  }, []);
  const panelHost = usePanelHost();
  // 複数選んでいれば、すべて（Unity と同じく、まとめて直す表示になる）
  const manyKey =
    selectionKind === "node" && selectedNode && selectedIds.length > 1 && selectedIds.includes(selectedNode.id)
      ? selectedIds.join(",")
      : "";
  // Project で複数のアセットを選んでいれば、すべて（「|」でつなぐ。パスに「,」が入ることがある）
  const manyAssets =
    selectionKind === "asset" && selectedAssetPath && selectedAssetPaths.length > 1 && selectedAssetPaths.includes(selectedAssetPath)
      ? selectedAssetPaths.join("|")
      : "";
  const following =
    selectionKind === "asset" && selectedAssetPath
      ? { id: "", asset: selectedAssetPath, many: manyAssets }
      : { id: selectedNode?.id ?? "", asset: "", many: manyKey };
  const [shown, setShown] = useState(following);
  if (!locked && (shown.id !== following.id || shown.asset !== following.asset || shown.many !== following.many))
    setShown(following);
  const targetId = shown.id;
  const targetAsset = shown.asset;
  const targetMany = shown.many;
  // 毎回作り直すと、見出しが「別の中身になった」とみなして打ちかけを捨て続ける
  const placeholder = useMemo(
    () => (selectedNode ? placeholderInspectorDetail(selectedNode) : null),
    [selectedNode],
  );
  const [windowId, setWindowId] = useState<number | null>(null);
  /** 窓を開き直した回数（窓が無くなったら増やして開き直す） */
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<unknown>(null);
  /** 同じ窓のまま対象だけ差し直した回数 */
  const [retarget, setRetarget] = useState(0);
  const missingRef = useRef({ key: "", count: 0 });
  const targetKey = `${targetId}\n${targetAsset}\n${targetMany}`;
  const missing = error instanceof ApiError && error.code === "unity.windows.gameobject_not_found";
  /** 差し直しがまだ残っている（この間はエラーでなく読み込み中を出す） */
  const [givenUp, setGivenUp] = useState(false);
  useEffect(() => {
    if (!missing) return;
    const m = missingRef.current;
    if (m.key !== targetKey) missingRef.current = { key: targetKey, count: 0 };
    const delay = MISSING_RETRY_MS[missingRef.current.count];
    const timer = window.setTimeout(
      () => {
        if (delay === undefined) return setGivenUp(true);
        missingRef.current.count += 1;
        setRetarget((n) => n + 1);
      },
      delay ?? 0,
    );
    return () => window.clearTimeout(timer);
    // `error` は差し直しが失敗するたびに別の物になるので、次の回が予約される
  }, [missing, error, targetKey]);

  // Inspector の窓を用意する（あれば使い回す）
  useEffect(() => {
    let alive = true;
    const timer = window.setTimeout(() => {
      // ★やり直すときは前の表示を消して「読み込み中」にする。アップロードが終わったあと、
      //   常駐が起き直すまでの20秒ほど「アップロードの処理をしています」が残っていた
      if (attempt > 0) setError(null);
      void (async () => {
        try {
          const list = await fetchEditorWindows();
          let w = list.items.find((i) => i.type === "UnityEditor.InspectorWindow" && i.capturable);
          if (!w) {
            w = await openEditorWindow({ type: "UnityEditor.InspectorWindow", width: 460, height: 900 });
          }
          if (!alive) return;
          setError(null);
          setWindowId(w.id);
        } catch (e) {
          if (alive) setError(e);
        }
      })();
    }, 0);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [attempt]);

  // ★速く選び替えると、送った順と Unity が受けた順が入れ替わり、前に選んだ物を差したままになりえた。
  //   送るのは1本ずつ。送っている間に選び替えたら、終わってから最後のものだけを送る（2026-11-15）
  const targetQueueRef = useRef<{ running: boolean; next: (() => Promise<void>) | null }>({ running: false, next: null });
  /** Unity の窓に差し終えた対象と、その撮り直しが画面に届いた対象 */
  const appliedKeyRef = useRef("");
  const [shownKey, setShownKey] = useState("");
  // 選んだ物に合わせる（何も選んでいなければ空の Inspector）
  useEffect(() => {
    if (windowId === null) return;
    let alive = true;
    const send = async () => {
      if (!alive) return;
      try {
        await setEditorWindowTarget(
          windowId,
          targetId || undefined,
          targetAsset || undefined,
          targetMany && !targetAsset ? targetMany.split(",") : undefined,
          targetMany && targetAsset ? targetMany.split("|") : undefined,
        );
        if (!alive) return;
        appliedKeyRef.current = `${targetId}\n${targetAsset}\n${targetMany}`;
        // ★前の失敗の表示を消す。Play を抜けた直後は、Hierarchy が新しい id を取り直す前に
        //   Play 中の id で差して「見つかりません」になり、取り直したあと差し直して通っても
        //   エラーが出たままだった
        setError(null);
        setGivenUp(false);
        missingRef.current = { key: "", count: 0 };
        notifyUnityWindowChanged(windowId, { retarget: true });
      } catch (e) {
        if (alive) setError(e);
      }
    };
    const q = targetQueueRef.current;
    q.next = send;
    if (!q.running) {
      q.running = true;
      void (async () => {
        while (q.next) {
          const job = q.next;
          q.next = null;
          await job();
        }
        q.running = false;
      })();
    }
    return () => {
      alive = false;
    };
    // ★attempt も見る: つながらない間に対象を合わせ損ねると、つながり直して窓を取り直しても（id が同じなら）
    //   合わせ直さず、見出しは新しい物・中身は前の物のままだった（2026-11-03、backend を止めて確かめた）
  }, [windowId, targetId, targetAsset, targetMany, attempt, retarget]);

  // ★Play に入る・抜けるときの読み込み直しの最中に窓を取りに行くと、通信が切れて失敗する
  //   （socket hang up）。入りきった・抜けきったときの「中身が変わった」でやり直す
  useEffect(() => {
    if (!error) return;
    return onUnityContentChanged(() => setAttempt((a) => a + 1));
  }, [error]);

  // シーンの中身が変わった（Scene のギズモ・Claude・窓での操作など）ら撮り直す
  useEffect(() => {
    if (windowId === null) return;
    let timer: number | undefined;
    const off = onUnityContentChanged(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => notifyUnityWindowChanged(windowId), 300);
    });
    return () => {
      off();
      window.clearTimeout(timer);
    };
  }, [windowId]);

  if (error && !(missing && !givenUp)) {
    return (
      <div className={styles.dockPanelBody}>
        <ErrorNotice
          error={error}
          onRetry={() => {
            setGivenUp(false);
            missingRef.current = { key: "", count: 0 };
            setAttempt((a) => a + 1);
          }}
        />
      </div>
    );
  }
  if (windowId === null || error) {
    return (
      <div className={styles.dockPanelBody}>
        <p className={`${styles.muted} ${styles.panelPlaceholder}`}>{t("common.loading")}</p>
      </div>
    );
  }
  // 自前の見出しは、Unity の窓と同じ物の取り出しが届いているときだけ（南京錠で別の物を
  // 見ている間・アセット・RectTransform は全部 Unity の描画）
  // ★選び直した直後（中身がまだ届いていない）は、ツリーから作った仮の中身で同じ形に出しておく。
  //   Unity の描画に戻すと、届いたときに見出しが入れ替わって画面がちらついた
  const headerDetail =
    inspectorDetail?.id === targetId ? inspectorDetail : selectedNode?.id === targetId ? placeholder : null;
  // 複数のときは全体を Unity の描画で出す（名前の欄・Transform の値が違うときの「—」まで Unity と同じ）
  const ownHeader =
    !unityView && !targetMany && !targetAsset && !!targetId && !!headerDetail && canDrawInspectorHeader(headerDetail);
  // コンポーネントの中身のうち自前で描けるものは、Unity の描画を待たずに描く（`lib/own-components.ts`）。
  // 見出し（Transform まで）を自前で描いているときだけ（「Unity の表示のまま」なら全部 Unity）
  const ownBodies =
    ownHeader && headerDetail === inspectorDetail && inspectorDetail
      ? {
          count: inspectorDetail.components.length,
          items: inspectorDetail.components.flatMap((c, index) =>
            index > 0 && canDrawOwn(c)
              ? [
                  {
                    index,
                    render: (band: UnityBand) => (
                      <OwnComponentBody detail={inspectorDetail} index={index} component={c} band={band} />
                    ),
                  },
                ]
              : [],
          ),
        }
      : undefined;
  // 何も選んでいなければ Unity の Inspector は空なのが正しい。案内は上に出す（下に出すと空の絵の下に隠れた）
  const nothingSelected = !targetId && !targetAsset;
  // ★Unity の「Add Component」の小窓は写しでは打つそばから絞り込めず、打った文字がどこにも入らなかった。
  //   画面の側の一覧（開くとすぐ打てる）に差し替える。「Unity の表示のまま」と、選択と違う物を見ている間は Unity のまま
  const canAddHere = ownHeader && !!selectedNode && selectedNode.id === targetId;
  const adding = canAddHere && addingTo === targetId;
  return (
    <>
    <EditorWindowsPanel
      key={windowId}
      fixedWindowId={windowId}
      windowActions={false}
      headerExtra={
        <>
          <button
            type="button"
            className={styles.inspectorMinorButton}
            aria-pressed={unityView}
            disabled={nothingSelected}
            title={t("inspector_head.unity_view_hint")}
            onClick={toggleUnityView}
          >
            {t("inspector_head.unity_view")}
          </button>
          <button
            type="button"
            className={styles.inspectorMinorButton}
            disabled={nothingSelected}
            title={t("inspector_head.open_preview_hint")}
            onClick={() => panelHost?.showPanel("unityPreview")}
          >
            {t("inspector_head.open_preview")}
          </button>
          <span className={styles.windowTabLock}>
            <LockButton locked={locked} onToggle={() => setLocked((v) => !v)} />
          </span>
        </>
      }
      interceptPress={(anchor, elements) => {
        if (!canAddHere) return false;
        if (anchor.text === "Add Component") {
          setAddingTo(targetId);
          return true;
        }
        // ★コンポーネントの ⋮・見出しの右クリックは、Unity が OS のメニューを開くので batch では何も出ない。
        //   画面のメニューにする。何番目かは見出しの並び順（Transform が 0）
        if (anchor.style !== "PaneOptions" || !inspectorDetail) return false;
        const titles = elements.filter((e) => e.style === "IN Title").sort((a, b) => a.y - b.y);
        const index = titles.findIndex((e) => Math.abs(e.y + e.h / 2 - (anchor.y + anchor.h / 2)) < 8);
        const component = inspectorDetail.components[index];
        if (!component?.typeId || component.removable === false) return false;
        setComponentMenu({ ...pointerRef.current, index, typeId: component.typeId });
        return true;
      }}
      aboveWindow={
        ownHeader && headerDetail
          ? (unity) => (
              <>
                {componentBusy && <p className={styles.busyNotice}>{t("common.loading")}</p>}
                {componentBlockReason && <p className={styles.inspectorNotice}>{componentBlockReason}</p>}
                {componentError ? <ErrorNotice error={componentError} /> : null}
                <InspectorHeader detail={headerDetail} unity={unity} />
              </>
            )
          : nothingSelected
            ? () => <p className={styles.busyNotice}>{t("inspector.no_selection")}</p>
            : undefined
      }
      // ★Unity が忙しいと差し直しに十数秒かかる。その間は見出しだけ新しい物で、下は前の物のまま押せた
      stale={!nothingSelected && shownKey !== targetKey}
      onRetargeted={() => setShownKey(appliedKeyRef.current)}
      clipHeader={ownHeader}
      idle={nothingSelected}
      ownBodies={ownBodies}
      reopenWhenGone
      blankHint={nothingSelected ? "" : undefined}
      onWindowGone={() => {
        setWindowId(null);
        setAttempt((a) => a + 1);
      }}
    />
    {componentMenu && (
      <PopupMenu
        x={componentMenu.x}
        y={componentMenu.y}
        alignRight
        onClose={() => setComponentMenu(null)}
        items={[
          {
            key: "remove",
            label: t("inspector.remove_component"),
            disabled: componentBusy,
            onSelect: () => void removeComponent(componentMenu.index, componentMenu.typeId),
          },
        ]}
      />
    )}
    {adding &&
      createPortal(
        <div
          className={styles.unityPopupBackdrop}
          onClick={() => setAddingTo(null)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && !e.nativeEvent.isComposing) setAddingTo(null);
            // 裏の Hierarchy などのキー操作に渡さない
            e.stopPropagation();
          }}
        >
          <div className={`${styles.unityPopup} ${styles.addComponentPopup}`} role="dialog" aria-label="Add Component" onClick={(e) => e.stopPropagation()}>
            <div className={styles.unityPopupTitleBar}>
              <span className={styles.unityPopupTitle}>Add Component</span>
              <button type="button" className={styles.inspectorMinorButton} onClick={() => setAddingTo(null)}>
                {t("common.close")}
              </button>
            </div>
            <AddComponentBox
              startOpen
              disabled={componentBusy}
              onAdd={(entry) => {
                setAddingTo(null);
                void addComponent(entry);
              }}
            />
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

/**
 * Unity のパネル右上の南京錠と同じ。掛けると選択に追従しなくなる
 */
export function LockButton({ locked, onToggle }: { locked: boolean; onToggle: () => void }) {
  const t = useT();
  return (
    <button
      type="button"
      className={locked ? styles.lockButtonOn : styles.lockButton}
      aria-pressed={locked}
      title={locked ? t("lock.unlock") : t("lock.lock")}
      onClick={onToggle}
    >
      <svg viewBox="0 0 16 16" aria-hidden>
        {locked ? (
          <path d="M5 7V5a3 3 0 0 1 6 0v2h1v7H4V7h1zm1.5 0h3V5a1.5 1.5 0 0 0-3 0v2z" fill="currentColor" />
        ) : (
          <path d="M11 7H6.5V5a1.5 1.5 0 0 1 3 0h1.5a3 3 0 0 0-6 0v2H4v7h8V7h-1z" fill="currentColor" />
        )}
      </svg>
    </button>
  );
}
