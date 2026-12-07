"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCrowdedTabStrips } from "@/lib/crowded-tabs";
import {
  type IDockviewHeaderActionsProps,
  DockviewReact,
  type DockviewApi,
  type DockviewTheme,
  type DockviewReadyEvent,
  type SerializedDockview,
} from "dockview-react";
import "dockview-react/dist/styles/dockview.css";
import { PanelIcon, panelComponents, panelTitleKey, type PanelId, type PanelSpec } from "./panels";
import { PopupMenu } from "./PopupMenu";
import { Icon } from "./Icon";
import { useT } from "../context/LocaleContext";
import { PanelTab } from "./PanelTab";
import { useRegisterPanelHost, type UnityWindowOpenOptions } from "../context/PanelHostContext";
import { closeEditorWindow, fetchEditorWindows, fetchLayouts } from "@/lib/api";
import { notifyUnityWindowChanged } from "@/lib/events";
import { toast } from "@/lib/toast";
import {
  LayoutApplyError,
  layoutRejectReason,
  readAppliedLayoutId,
  readAutoLayout,
  writeAppliedLayoutId,
  writeAutoLayout,
} from "@/lib/layouts";
import { onShortcut, panelIndexFromKey } from "@/lib/shortcuts";
import type { LayoutScope } from "@/lib/types";
import "@/lib/dock-sizing";
import styles from "../ui.module.css";

// 初期レイアウトの定義は panels.tsx 側。ここは器の話だけを持つ
export { MANAGE_PANELS, EDITOR_PANELS } from "./panels";
export type { PanelId, PanelSpec } from "./panels";

/**
 * この幅を境に「タブ切替のみ（ドラッグ不要）」⇔「複数グループの自由配置」を切り替える。
 * dockviewは公式にtouch/mobile対応を謳うが、パネルのドラッグ並べ替えは
 * 実機検証時点でもGitHub issue #696 / #930 が未解決（リサイズのみ対応）。
 * そのためスマホ幅では最初から1グループにまとめ、ドラッグ操作自体を発生させない設計にしている。
 */
const MOBILE_BREAKPOINT = 800;

const tabComponents = { panelTab: PanelTab };

/**
 * タブの帯の右端の「＋」。押すとこの画面で出せるパネルの一覧を出し、選んだものを
 * **その帯（グループ）に**1枚足す（ヘッダの「パネル」・Window メニューからは、今見ている帯に入る）
 */
function makeAddTabButton(panels: PanelSpec[]) {
  return function AddTabButton({ containerApi, group }: IDockviewHeaderActionsProps) {
    const t = useT();
    const [at, setAt] = useState<{ x: number; y: number } | null>(null);
    return (
      <>
        <button
          type="button"
          className={styles.dockAddTab}
          aria-label={t("dock.add_tab")}
          title={t("dock.add_tab")}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setAt((v) => (v ? null : { x: r.left, y: r.bottom + 2 }));
          }}
        >
          <Icon name="plus" size={14} />
        </button>
        {at && (
          <PopupMenu
            x={at.x}
            y={at.y}
            onClose={() => setAt(null)}
            // 名前の順（言語に合わせて）。種類が分かるよう、タブと同じ絵を添える
            items={panels
              .filter((p) => !p.hidden)
              .map((p) => ({ p, label: t(panelTitleKey(p.id)) }))
              .sort((a, b) => a.label.localeCompare(b.label))
              .map(({ p, label }) => ({
              key: p.id,
              label,
              icon: <PanelIcon type={p.id} />,
              onSelect: () => {
                if (browserPanelsFull(containerApi, p.id)) {
                  toast(t("browser.too_many_panels", { n: BROWSER_PANEL_MAX }), "info");
                  return;
                }
                const panel = addPanelOfType(containerApi, p.id, { referenceGroup: group });
                panel.api.setActive();
              },
            }))}
          />
        )}
      </>
    );
  };
}

/** 浮いた窓の、中身の上に付く分（タブの帯と、窓のタブの操作欄） */
const FLOATING_CHROME_PX = 66;

/**
 * 左列に積んだ2枚目以降のパネルの高さ（列全体に対する割合）。
 *
 * dockviewの既定は**半分ずつ**で、それだとHierarchyのツリーが
 * 8行ほどで切れた（1000px弱の高さのウィンドウで実測）。
 * ツリーはいちばんスクロールする場所なので、上を広く取る。
 * 呼び出した人が動かせるし、その状態はレイアウトとして保存できる。
 */
const STACKED_PANEL_RATIO = 0.4;

/**
 * パネル1枚のIDを採番する。
 *
 * **種類とパネル1枚は別物。** 1枚目は種類名そのまま（`files`）、2枚目からは
 * `files-2` のように増やす。1枚目を種類名にしておくと、初期レイアウトの
 * IDが今までと変わらない（`primaryId` の指定もそのまま効く）。
 */
function nextPanelId(api: DockviewApi, type: PanelId): string {
  if (!api.getPanel(type)) return type;
  for (let n = 2; ; n++) {
    const id = `${type}-${n}`;
    if (!api.getPanel(id)) return id;
  }
}

/**
 * **名前（`title`）を渡さない。**
 *
 * dockviewの `title` は `toJSON()` に入る＝保存したレイアウトに焼き付くので、
 * ここで言語ごとの文字列を入れると、日本語で保存したレイアウトを英語で
 * 呼び出した時に名前だけ日本語で残る。名前はタブ（`PanelTab`）が
 * 種類から引く（`panelTitleKey`）。
 */
/**
 * ブラウザのパネルは 1 つの画面で BROWSER_PANEL_MAX 枚まで。サーバーのタブの上限（backend の MAX_TABS）と同じで、
 * 超えると古いタブが閉じられ、閉じられたパネルが開き直して別のパネルのタブを閉じる…が続くため
 */
const BROWSER_PANEL_MAX = 6;
function browserPanelsFull(api: DockviewApi, type: PanelId): boolean {
  if (type !== "browser") return false;
  const n = api.panels.filter((p) => (p.params as { type?: string } | undefined)?.type === "browser").length;
  return n >= BROWSER_PANEL_MAX;
}

function addPanelOfType(
  api: DockviewApi,
  type: PanelId,
  position?: Parameters<DockviewApi["addPanel"]>[0]["position"],
  initialHeight?: number,
  initialWidth?: number,
  extraParams?: Record<string, unknown>,
) {
  return api.addPanel({
    id: nextPanelId(api, type),
    component: type,
    tabComponent: "panelTab",
    // タブがアイコンを出すために種類を持たせる（IDから引くとインスタンスの採番と混ざる）
    params: { ...extraParams, type },
    position,
    initialHeight,
    initialWidth,
  });
}

/**
 * 前の並びに残っている「ファイル」パネル（種類 `downloads`）を閉じる。
 *
 * ★Project パネルと「ファイル」パネルは、1つの「ファイル」パネル（種類 `files`）にまとめた。
 *   前の並びを当てると両方が出て、同じものが2枚並んでいた（本人の指摘）。まとめた方が並びに
 *   あれば古い方は閉じる。古い方しか無い並びでは、それがまとめたパネルとして働くので残す
 */
function closeLegacyDownloads(api: DockviewApi) {
  const typeOf = (p: { params?: unknown }) => (p.params as { type?: string } | undefined)?.type;
  if (!api.panels.some((p) => typeOf(p) === "files")) return;
  for (const p of api.panels.filter((x) => typeOf(x) === "downloads")) p.api.close();
}

function buildLayout(
  api: DockviewApi,
  isMobile: boolean,
  panels: PanelSpec[],
  primaryIds: PanelId[] | undefined,
) {
  api.clear();

  // **メニューに並ぶ種類と、最初から開く種類は別。**
  // 設定のように「必要な時に開くもの」を初期レイアウトに混ぜると、
  // 常時タブを1枚占領するうえに初期表示のタブまで変わる
  const opened = panels.filter((p) => p.initial !== false);

  // Unity と同じ並び（場所の印が付いているとき）
  if (opened.some((p) => p.area)) {
    buildAreaLayout(api, isMobile, opened);
    return;
  }

  // スマホ幅、または左に固定するパネルの指定が無いときは
  // 全パネルを1グループのタブにまとめる（並べ替えドラッグ不要）。
  // **初期レイアウトに出さないパネルは固定の対象にもしない**
  const primaries = isMobile
    ? []
    : (primaryIds ?? []).filter((id) => opened.some((p) => p.id === id));
  const primary = primaries[0];

  if (!primary) {
    let previousId: string | null = null;
    for (const p of opened) {
      const panel = addPanelOfType(
        api,
        p.id,
        previousId ? { referencePanel: previousId, direction: "within" } : undefined
      );
      previousId = panel.id;
    }
    activateFirst(api, opened[0]?.id);
    return;
  }

  // タブレット/PC幅: 指定されたパネルを左に**縦に積んで**固定し、
  // 残りは右側で1グループのタブにする。
  //
  // 積めるようにしたのはInspectorのため（Q32）。ツリーとプロパティは
  // 同時に見えている必要があるので、**片方をタブの裏に隠さない**
  addPanelOfType(api, primary);
  // 高さが取れない場面（測る前）では既定の半分ずつに任せる
  const stackedHeight =
    api.height > 0 ? Math.round(api.height * STACKED_PANEL_RATIO) : undefined;
  for (let i = 1; i < primaries.length; i++) {
    addPanelOfType(
      api,
      primaries[i],
      { referencePanel: primaries[i - 1], direction: "below" },
      stackedHeight
    );
  }

  const rest = opened.filter((p) => !primaries.includes(p.id));
  let previousId: string | null = null;
  for (const p of rest) {
    const panel = addPanelOfType(
      api,
      p.id,
      previousId
        ? { referencePanel: previousId, direction: "within" }
        : { referencePanel: primary, direction: "right" }
    );
    previousId = panel.id;
  }
  activateFirst(api, rest[0]?.id);
}

/**
 * Unity と同じ初期配置で組む。
 *
 * PC 幅: 左 Hierarchy、中央 Scene、下に Project・Console（左と中央の下に渡る）、
 * 右に縦長の Inspector（Unity の既定の Default レイアウトと同じ形）。
 * スマホ幅: 中央を上に、残り（左・右・下）を下のタブにまとめる。名前と中身は同じ
 */
/** 左（Hierarchy）の最初の幅。小さい窓でも名前が読める 220px を保つ（画面の3割まで） */
function leftWidth(W: number): number {
  return Math.round(Math.min(Math.max(W * 0.15, 220), W * 0.3));
}

function buildAreaLayout(api: DockviewApi, isMobile: boolean, opened: PanelSpec[]) {
  const by = (area: PanelSpec["area"]) => opened.filter((p) => p.area === area).map((p) => p.id);
  const center = [...by("center"), ...opened.filter((p) => !p.area).map((p) => p.id)];
  const left = by("left");
  const right = by("right");
  const bottom = by("bottom");
  const W = api.width > 0 ? api.width : 1200;
  const H = api.height > 0 ? api.height : 800;

  /** 1グループ分を足す（先頭を指定の場所に、残りは同じグループのタブに） */
  const addGroup = (
    ids: PanelId[],
    position?: Parameters<DockviewApi["addPanel"]>[0]["position"],
    size?: { width?: number; height?: number },
  ): string | null => {
    let first: string | null = null;
    for (const id of ids) {
      const panel = addPanelOfType(
        api,
        id,
        first ? { referencePanel: first, direction: "within" } : position,
        first ? undefined : size?.height,
        first ? undefined : size?.width,
      );
      first ??= panel.id;
    }
    return first;
  };

  const firsts: (string | null)[] = [];
  if (isMobile) {
    firsts.push(addGroup(center));
    firsts.push(addGroup([...left, ...right, ...bottom], { direction: "below" }, { height: Math.round(H * 0.5) }));
  } else {
    const c = addGroup(center);
    firsts.push(c);
    if (c) firsts.push(addGroup(left, { referencePanel: c, direction: "left" }, { width: Math.round(W * 0.2) }));
    // 下は左と中央の下に渡す（全体の下に置いてから、右を全体の右に足す）
    firsts.push(addGroup(bottom, { direction: "below" }, { height: Math.round(H * 0.3) }));
    firsts.push(addGroup(right, { direction: "right" }, { width: Math.round(W * 0.26) }));
    // 右を足すと左も一緒に縮むので、左の幅は最後に決める
    if (firsts[1]) api.getPanel(firsts[1])?.api.setSize({ width: leftWidth(W) });
  }
  // 各グループは先頭のタブを見せる。最後に中央（Scene）を選んでおく
  for (const id of firsts) if (id) api.getPanel(id)?.api.setActive();
  if (firsts[0]) api.getPanel(firsts[0])?.api.setActive();
}

/**
 * 最初のパネルをアクティブにする。
 *
 * dockviewは**最後に追加したパネル**をアクティブにするため、これを呼ばないと
 * 「パネルを1枚足したら初期表示のタブが変わる」ことになる（履歴パネルを
 * 足したときに実際にそうなった）。並びの先頭を初期表示にすると決めておけば、
 * 今後パネルが増えても初期表示は変わらない。
 */
function activateFirst(api: DockviewApi, id: PanelId | undefined) {
  if (!id) return;
  api.getPanel(id)?.api.setActive();
}

/**
 * タイリングレイアウトの器。管理画面とUnity画面で同じものを使い回す。
 *
 * @param panels このシェルに並べるパネル
 * @param scope 保存したレイアウトの単位（管理画面 / Unity画面。Q6）
 * @param primaryIds タブレット/PC幅で左に固定するパネル。
 *   複数渡すと**上から順に縦に積む**（省略時は全部タブにまとめる）
 */
const dockTheme: DockviewTheme = {
  name: "dark",
  className: "dockview-theme-dark",
  colorScheme: "dark",
  tabAnimation: "smooth",
};

export function DockviewShell({
  panels,
  scope,
  primaryIds,
}: {
  panels: PanelSpec[];
  scope: LayoutScope;
  primaryIds?: PanelId[];
}) {
  const apiRef = useRef<DockviewApi | null>(null);
  const t = useT();
  const tRef = useRef(t);
  tRef.current = t;
  // 帯の「＋」は、この画面で出せるパネルを知っている必要がある（作り直すと帯ごと描き直される）
  const addTabButton = useMemo(() => makeAddTabButton(panels), [panels]);
  // ★画面を離れるとき、dockview はパネルを1枚ずつ片付ける。その途中の「パネルの無い並び」を
  //   覚えてしまい、一覧の画面に戻ると枠だけの真っ白な画面になっていた。離れたら覚えるのをやめる
  const leftRef = useRef(false);
  useEffect(() => {
    leftRef.current = false;
    return () => {
      leftRef.current = true;
    };
  }, []);
  const isMobileRef = useRef<boolean | null>(null);
  /**
   * 保存したレイアウトを当てている最中か。
   *
   * **当てている間は画面幅で組み直さない。** 組み直すと、ユーザーが自分で
   * 呼び出したものを画面が勝手に捨てることになる（「初期レイアウトに戻す」で
   * 抜けると、そこからはまた幅に追従する）。
   */
  const usingSavedRef = useRef(false);
  const registerPanelHost = useRegisterPanelHost();

  // 幅の区分が変わった時だけ再構築する（リサイズのたびにパネルを壊さないため）。
  // 現在のapiインスタンスに対して未構築かどうかで判定する必要がある — 単に
  // 「その幅は構築済みか」で判定すると、React Strict Modeの開発時二重実行で
  // onReadyが2回呼ばれた際、1回目（すぐ破棄される旧インスタンス）で構築済みと
  // 記録されてしまい、2回目（実際に使われるインスタンス）への構築がスキップされてしまう
  /** 自動で覚えた並びを当てる。当てられなければ（壊れている・知らないパネル）捨てて false */
  const tryAutoLayout = useCallback(
    (api: DockviewApi, narrow: boolean): boolean => {
      const grid = readAutoLayout(scope, narrow);
      if (!grid) return false;
      if (
        layoutRejectReason(
          grid,
          panels.map((p) => p.id),
        )
      ) {
        writeAutoLayout(scope, narrow, null);
        return false;
      }
      try {
        api.fromJSON(grid as SerializedDockview);
        closeLegacyDownloads(api);
        return true;
      } catch {
        writeAutoLayout(scope, narrow, null);
        return false;
      }
    },
    [panels, scope],
  );

  const applyLayoutForWidth = useCallback(
    (force = false) => {
      const api = apiRef.current;
      if (!api) return;
      const isMobile = window.innerWidth <= MOBILE_BREAKPOINT;
      if (!force && isMobileRef.current === isMobile) return;
      isMobileRef.current = isMobile;
      usingSavedRef.current = false;
      // その幅で前に使っていた並びがあれば、それに戻す（「初期レイアウトに戻す」では使わない）
      if (!force && tryAutoLayout(api, isMobile)) return;
      buildLayout(api, isMobile, panels, primaryIds);
    },
    [panels, primaryIds, tryAutoLayout],
  );

  /** 保存したレイアウトを当てる。**当てられないものは理由を投げる** */
  const applySavedLayout = useCallback(
    (api: DockviewApi, grid: unknown) => {
      const reason = layoutRejectReason(
        grid,
        panels.map((p) => p.id),
      );
      if (reason) throw new LayoutApplyError(reason.key, reason.params);

      try {
        api.fromJSON(grid as SerializedDockview);
        closeLegacyDownloads(api);
      } catch (e) {
        // 途中まで当たった半端な状態で放置しない。既定に戻してから理由を渡す
        applyLayoutForWidth(true);
        throw new LayoutApplyError("layout.apply_failed", {
          detail: e instanceof Error ? e.message : String(e),
        });
      }
      isMobileRef.current = window.innerWidth <= MOBILE_BREAKPOINT;
      usingSavedRef.current = true;
    },
    [applyLayoutForWidth, panels],
  );

  /**
   * リロードした時に、最後に当てたレイアウトを当て直す（Q16）。
   *
   * **既定を組んでから差し替えると、別の並びが一瞬見えてから入れ替わる。**
   * 覚えているIDがある時だけ、取得できるまで組むのを待つ。
   */
  const restoreSavedLayout = useCallback(
    async (api: DockviewApi, id: string) => {
      try {
        const res = await fetchLayouts(scope);
        // 待っている間にアンマウント（またはStrict Modeの二重実行で作り直し）された
        if (apiRef.current !== api) return;
        const saved = res.layouts.find((l) => l.id === id);
        if (!saved) {
          // 消されたレイアウトを指したまま毎回探しに行かない
          writeAppliedLayoutId(scope, null);
          applyLayoutForWidth(true);
          return;
        }
        applySavedLayout(api, saved.grid);
      } catch {
        // 取れなかった／当てられなかった時は既定で始める。
        // **IDは消さない**（通信の失敗と「消された」を混ぜない）。
        // 理由はヘッダの「レイアウト」メニューを開いた時に出る
        if (apiRef.current === api) applyLayoutForWidth(true);
      }
    },
    [applyLayoutForWidth, applySavedLayout, scope],
  );

  const onReady = useCallback(
    (event: DockviewReadyEvent) => {
      const api = event.api;
      apiRef.current = api;

      // ★読み直したら、最後の並び（浮かせた窓も含む）に戻す。無ければ、最後に当てた保存済みの
      //   レイアウト、それも無ければ既定
      const narrow = window.innerWidth <= MOBILE_BREAKPOINT;
      if (tryAutoLayout(api, narrow)) isMobileRef.current = narrow;
      else {
        const remembered = readAppliedLayoutId(scope);
        if (remembered) void restoreSavedLayout(api, remembered);
        else applyLayoutForWidth(true);
      }

      // 並びが変わるたびに覚える（動かしている間は書かず、止まってから）
      let saveTimer: number | undefined;
      api.onDidLayoutChange(() => {
        window.clearTimeout(saveTimer);
        saveTimer = window.setTimeout(() => {
          if (leftRef.current || apiRef.current !== api || isMobileRef.current === null) return;
          writeAutoLayout(scope, isMobileRef.current, api.toJSON());
        }, 500);
      });

      // ★Inspector から出したプレビューの窓（Unity の PreviewWindow）のタブを閉じたら、Unity の窓も閉じる。
      //   閉じないと、Inspector はプレビューを自分では描かないまま、どこにもプレビューが出なくなった。
      //   閉じると Inspector が描くようになるので、撮り直させる（Unity と同じく Inspector の下に戻る）
      api.onDidRemovePanel((panel) => {
        const p = panel.params as { type?: string; windowId?: number } | undefined;
        // Preview のタブ（本家のプレビューの窓を出す）を閉じたら、切り離したプレビューの窓を全部閉じる
        if (p?.type === "unityPreview" && !leftRef.current) {
          void (async () => {
            const list = await fetchEditorWindows();
            for (const w of list.items) if (w.type === "UnityEditor.PreviewWindow") await closeEditorWindow(w.id);
            for (const w of list.items) if (w.type === "UnityEditor.InspectorWindow") notifyUnityWindowChanged(w.id);
          })().catch(() => {});
          return;
        }
        if (p?.type !== "unityWindow" || typeof p.windowId !== "number" || leftRef.current) return;
        const windowId = p.windowId;
        void (async () => {
          const list = await fetchEditorWindows();
          if (list.items.find((w) => w.id === windowId)?.type !== "UnityEditor.PreviewWindow") return;
          await closeEditorWindow(windowId);
          for (const w of list.items) if (w.type === "UnityEditor.InspectorWindow") notifyUnityWindowChanged(w.id);
        })().catch(() => {
          // 閉じられなくても、次に Unity が入れ替わったときに消える
        });
      });

      // ヘッダのメニューから触れるようにする。
      // パネルの追加先は「今見ているグループ」（位置を指定しなければそこに入る）
      registerPanelHost?.({
        addPanel: (type: PanelId) => {
          if (apiRef.current !== api) return;
          if (browserPanelsFull(api, type)) {
            toast(tRef.current("browser.too_many_panels", { n: BROWSER_PANEL_MAX }), "info");
            return;
          }
          const panel = addPanelOfType(api, type);
          panel.api.setActive();
        },
        openBrowser: (url: string) => {
          if (apiRef.current !== api) return;
          if (browserPanelsFull(api, "browser")) {
            toast(tRef.current("browser.too_many_panels", { n: BROWSER_PANEL_MAX }), "info");
            return;
          }
          // 開く URL はパラメータで渡す（パネルが起きたら開いて消す。保存したレイアウトには残らない）
          const panel = addPanelOfType(api, "browser", undefined, undefined, undefined, { openUrl: url });
          panel.api.setActive();
        },
        showPanel: (type: PanelId) => {
          if (apiRef.current !== api) return;
          const open = api.panels.find((p) => (p.params as { type?: string } | undefined)?.type === type);
          (open ?? addPanelOfType(api, type)).api.setActive();
        },
        openUnityWindow: (windowId: number, title: string, opts?: UnityWindowOpenOptions) => {
          if (apiRef.current !== api) return;
          const open = api.panels.find(
            (p) => (p.params as { windowId?: number } | undefined)?.windowId === windowId,
          );
          if (open) {
            if (!opts?.background) open.api.setActive();
            return;
          }
          // ★Unity の窓は中央（Scene と同じ並び）に開く。指定しないと今選ばれている並び（左の狭い
          //   Hierarchy など）に足され、ダイアログの文面が細い列に詰め込まれた
          const center = api.panels.find((p) => (p.params as { type?: string } | undefined)?.type === "preview");
          const base = {
            id: nextPanelId(api, "unityWindow"),
            component: "unityWindow",
            tabComponent: "panelTab",
            title,
            params: { type: "unityWindow", windowId },
          };
          // ダイアログは浮いた窓で出す（Unity と同じ）。タブの帯と上の操作欄の分だけ高くする
          const f = opts?.floating;
          if (f) {
            const box = { width: api.width, height: api.height };
            // ★Unity の仮の窓は既定で大きい（Setup Outfit のエラーで 983x693）。ダイアログらしい大きさに収める。
            //   中身が収まらなければ、窓の中で送れる
            const width = Math.min(Math.max(f.width, 320), 560, box.width - 16);
            const height = Math.min(Math.max(f.height, 160), 360) + FLOATING_CHROME_PX;
            api
              .addPanel({
                ...base,
                floating: {
                  width,
                  height,
                  x: Math.max(8, (box.width - width) / 2),
                  y: Math.max(8, (box.height - height) / 3),
                },
              })
              .api.setActive();
            return;
          }
          const added = api.addPanel({
            ...base,
            ...(center ? { position: { referencePanel: center.id, direction: "within" as const } } : {}),
            ...(opts?.background ? { inactive: true } : {}),
          });
          if (!opts?.background) added.api.setActive();
        },
        getLayout: () => (apiRef.current === api ? api.toJSON() : null),
        applyLayout: (grid: unknown) => applySavedLayout(api, grid),
        resetLayout: () => applyLayoutForWidth(true),
      });
    },
    [applyLayoutForWidth, applySavedLayout, registerPanelHost, restoreSavedLayout, scope, tryAutoLayout],
  );

  // ---------------------------------------------------------------------------
  // スマホでタブの帯を指でなぞる
  //
  // ★dockview はタブに触れて 8px 動いたらドラッグを始め、帯のスクロールも止めている
  //   （touch-action: none）。帯をなぞるとすぐタブのドラッグになり、隠れたタブへ行けなかった。
  //   dockview より先（window の capture）で指の動きを見て、
  //   - 横に動いたら帯を送る（dockview には動きを渡さないのでドラッグにならない）。
  //     タブの長押しメニューは取り消す（★送っている間にメニューが必ず出ていた。動きを
  //     dockview に渡さないので、タブの側からは「動かずに押し続けている」ように見えていた）
  //   - 縦に動いたら、すぐ dockview に任せる（パネルの移動）
  //   - 動かさずに押し続けたら長押し（タブのメニューが出る）。そのあと動かしたら、
  //     メニューを閉じて dockview に任せる（長押しからのドラッグ）
  //   - 動かさずに離したらそのタブに切り替える（触れた瞬間には切り替えない。なぞるだけで
  //     切り替わらないように）
  // 帯の送りは dockview の独自スクロールバーが持つ量で決まるので、ホイールとして渡す
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const HOLD_MS = 500;
    type Track = {
      id: number;
      x: number;
      lastX: number;
      y: number;
      at: number;
      mode: "?" | "scroll" | "held" | "pass";
      tab: Element | null;
      /** 触れた要素（タブの中身。React の長押しはここで見ている） */
      target: Element;
      strip: Element;
    };
    let track: Track | null = null;
    /** 送り終えた直後に来る、端末の長押しメニュー（contextmenu）を捨てる */
    let scrolledAt = -Infinity;
    const onDown = (e: PointerEvent) => {
      if (e.pointerType !== "touch" || !e.isTrusted) return;
      const target = e.target as Element | null;
      if (!target) return;
      const strip = target?.closest(".dv-tabs-and-actions-container")?.querySelector(".dv-scrollable");
      if (!strip || !target.closest(".dv-tabs-and-actions-container")) return;
      const tab = target.closest(".dv-tab");
      track = { id: e.pointerId, x: e.clientX, lastX: e.clientX, y: e.clientY, at: e.timeStamp, mode: "?", tab, target, strip };
      // 触れた瞬間の切り替えを止める（dockview は defaultPrevented を見て何もしない）
      if (tab) e.preventDefault();
    };
    const onMove = (e: PointerEvent) => {
      const t = track;
      if (!t || e.pointerId !== t.id || t.mode === "pass" || !e.isTrusted) return;
      const dx = e.clientX - t.x;
      const dy = e.clientY - t.y;
      const moved = Math.hypot(dx, dy);
      if (t.mode === "?") {
        if (e.timeStamp - t.at >= HOLD_MS) t.mode = "held";
        else if (Math.abs(dx) > 6 && Math.abs(dx) >= Math.abs(dy)) {
          t.mode = "scroll";
          // タブの長押しを取り消す（触れた要素から出すと React の onPointerCancel に届く。
          // dockview の長押しと、待っているドラッグも window で受けて取り消す）
          t.target.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId: t.id, pointerType: "touch" }));
        } else if (Math.abs(dy) > 10) t.mode = "pass";
      }
      if (t.mode === "held" && moved > 10) {
        // 長押しのあとに動かした: 出ているメニューを閉じて、パネルの移動に任せる。
        // ★dockview は 500ms の長押しで待っているドラッグを捨てるので、今の位置で押し直したことにする
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        t.mode = "pass";
        t.target.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            cancelable: true,
            pointerId: t.id,
            pointerType: "touch",
            isPrimary: true,
            button: 0,
            buttons: 1,
            clientX: e.clientX,
            clientY: e.clientY,
          }),
        );
        return;
      }
      if (t.mode === "pass") return;
      // 迷っている間・送っている間は dockview に動きを渡さない
      e.stopPropagation();
      if (t.mode === "scroll") {
        e.preventDefault();
        scrolledAt = e.timeStamp;
        const step = t.lastX - e.clientX;
        t.lastX = e.clientX;
        t.strip.dispatchEvent(new WheelEvent("wheel", { deltaY: step, bubbles: true }));
      }
    };
    const onUp = (e: PointerEvent) => {
      const t = track;
      if (!t || e.pointerId !== t.id || !e.isTrusted) return;
      track = null;
      // 動かさずに離した: そのタブに切り替える
      if (t.mode === "?" && t.tab && e.type === "pointerup") {
        const api = apiRef.current;
        const panel = api?.panels.find((p) => {
          const el = (p.view as { tab?: { element?: Element } }).tab?.element;
          return !!el && t.tab!.contains(el);
        });
        panel?.api.setActive();
      }
    };
    const onContextMenu = (e: MouseEvent) => {
      if (track?.mode === "scroll" || e.timeStamp - scrolledAt < 600) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onUp, true);
    window.addEventListener("contextmenu", onContextMenu, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onUp, true);
      window.removeEventListener("contextmenu", onContextMenu, true);
    };
  }, []);

  useEffect(() => {
    const onResize = () => {
      // 呼び出したレイアウトを使っている間は、幅をまたいでも組み直さない
      if (usingSavedRef.current) return;
      applyLayoutForWidth(false);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [applyLayoutForWidth]);

  /**
   * Ctrl+1〜9 でパネルを切り替える（p.11）。
   *
   * 並びは**dockviewが持っているパネルの順**（＝置いた順）で、
   * 呼び出したレイアウトを使っている時はその並び。番号を画面に出していないので
   * 数え間違えはするが、押しても壊れるものが無いので出していない
   * （出すとタブの文字がその分狭くなる）。
   *
   * 文字を打っている最中でも効かせる。Ctrl+数字を打ちたい入力欄が無いため。
   */
  useEffect(() => {
    // 編集画面は Unity と同じ割り当て（Ctrl+1 Scene・2 Game・3 Inspector・4 Hierarchy・5 Project）。EditorShortcuts が受ける
    if (scope === "editor") return;
    const onKeyDown = (e: KeyboardEvent) => {
      const index = panelIndexFromKey(e);
      if (index === null) return;
      const panel = apiRef.current?.panels[index];
      if (!panel) return;
      e.preventDefault();
      panel.api.setActive();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [scope]);

  // Shift+Space: 今のパネルを大きくする・戻す（Unity と同じ）
  useEffect(
    () =>
      onShortcut((id) => {
        if (id !== "maximize") return;
        const api = apiRef.current;
        const panel = api?.activePanel;
        if (!api || !panel) return;
        if (api.hasMaximizedGroup()) api.exitMaximizedGroup();
        else api.maximizeGroup(panel);
        return true;
      }),
    [],
  );

  // タブがあふれた帯は、選んでいないタブをアイコンだけにする（lib/crowded-tabs.ts）
  const dockRootRef = useRef<HTMLDivElement>(null);
  useCrowdedTabStrips(dockRootRef);

  // アンマウント時に預けた関数を外す（古いapiを掴んだままにしない）
  useEffect(() => {
    return () => registerPanelHost?.(null);
  }, [registerPanelHost]);


  // dockviewのテーマクラスはOSのライト/ダークに追従しない。高さ・角丸といった
  // 構造的な変数だけをテーマクラスから借り、色は `unibridge-dock` 側で
  // globals.cssのトークンに差し替えている（詳細はglobals.cssのコメント）。
  return (
    <div className={styles.dockviewContainer} ref={dockRootRef}>
      <DockviewReact
        components={panelComponents}
        tabComponents={tabComponents}
        rightHeaderActionsComponent={addTabButton}
        onReady={onReady}
        className="unibridge-dock"
        // タブを運ぶとき、ほかのタブが避けて余白を開ける（dockview 組み込みの 'smooth'）
        theme={dockTheme}
        // 浮いた窓はタブの帯を掴んで動かす（別の題名の帯を付けない）
        floatingGroupDragHandle="tabbar"
      />
    </div>
  );
}
