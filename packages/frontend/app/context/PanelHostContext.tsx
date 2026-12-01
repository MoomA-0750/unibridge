"use client";

import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import { UiError } from "@/lib/i18n";
import type { PanelId, PanelSpec } from "../components/panels";
import type { LayoutScope } from "@/lib/types";

/** Unity の窓をどう開くか */
export type UnityWindowOpenOptions = {
  /** 浮いた窓として開く（ダイアログ）。中身の大きさ（Unity の窓の大きさ）を渡す */
  floating?: { width: number; height: number };
  /** 開いても前に出さない（今見ているタブを替えない）。もう開いていれば何もしない */
  background?: boolean;
};

// ---------------------------------------------------------------------------
// ヘッダの「パネル」「レイアウト」メニューから、画面の中のdockviewを触るための橋渡し。
//
// ヘッダはdockviewの外（`AppHeader`）にあるので、必要な操作を関数にして
// `DockviewShell` から預かり、ヘッダ側に配る。dockviewのapiそのものを配ると
// 採番や配置のルールがヘッダ側に漏れるので、関数だけを渡す。
// ---------------------------------------------------------------------------

/** `DockviewShell` が預ける操作 */
export type PanelActions = {
  /** 1枚足す。**既に開いていても増やす**（同じ種類を何枚でも出せる） */
  addPanel: (type: PanelId) => void;
  /** その種類が開いていれば前に出す。無ければ1枚足す（パネルから別のパネルへ案内するとき） */
  showPanel: (type: PanelId) => void;
  /** ブラウザのパネルを 1 枚足して、その URL を開く（読むモードで Ctrl＋クリック・中ボタンで押したリンク） */
  openBrowser: (url: string) => void;
  /**
   * Unity の窓を、窓の名前のタブとして開く。同じ窓のタブがあれば前に出す。
   * 保存したレイアウトに名前が残るが、窓の名前は Unity が付けたもので言語に依らない
   */
  openUnityWindow: (windowId: number, title: string, opts?: UnityWindowOpenOptions) => void;
  /** 今の並びを取り出す（dockviewの `toJSON()`）。取れなければ null */
  getLayout: () => unknown | null;
  /** 保存した並びを当てる。**当てられないものは例外**（理由を画面に出す） */
  applyLayout: (grid: unknown) => void;
  /** 初期レイアウトに戻す（以後はまた画面幅に追従する） */
  resetLayout: () => void;
};

type PanelHost = PanelActions & {
  /** この画面で出せるパネルの種類 */
  panels: PanelSpec[];
  /** どの画面か。保存したレイアウトはこの単位で分かれている（Q6） */
  scope: LayoutScope;
  /** dockviewの準備ができているか（できるまでメニューは押させない） */
  ready: boolean;
};

const PanelHostContext = createContext<PanelHost | null>(null);

/** ヘッダ側から使う。providerの外なら null */
export function usePanelHost(): PanelHost | null {
  return useContext(PanelHostContext);
}

const RegisterContext = createContext<((actions: PanelActions | null) => void) | null>(
  null
);

/** `DockviewShell` 側から、操作を預けるための口 */
export function useRegisterPanelHost() {
  return useContext(RegisterContext);
}

export function PanelHostProvider({
  panels,
  scope,
  children,
}: {
  panels: PanelSpec[];
  scope: LayoutScope;
  children: React.ReactNode;
}) {
  const actionsRef = useRef<PanelActions | null>(null);
  const [ready, setReady] = useState(false);

  const register = useCallback((actions: PanelActions | null) => {
    actionsRef.current = actions;
    setReady(actions !== null);
  }, []);

  const addPanel = useCallback((type: PanelId) => {
    actionsRef.current?.addPanel(type);
  }, []);

  const showPanel = useCallback((type: PanelId) => {
    actionsRef.current?.showPanel(type);
  }, []);

  const openBrowser = useCallback((url: string) => {
    actionsRef.current?.openBrowser(url);
  }, []);

  const openUnityWindow = useCallback((windowId: number, title: string, opts?: UnityWindowOpenOptions) => {
    actionsRef.current?.openUnityWindow(windowId, title, opts);
  }, []);

  const getLayout = useCallback(() => actionsRef.current?.getLayout() ?? null, []);

  const applyLayout = useCallback((grid: unknown) => {
    const actions = actionsRef.current;
    // 預かっていない＝dockviewがまだ居ない。黙って何もしないと
    // 「押したのに何も起きない」になるので、理由を投げる
    if (!actions) throw new UiError("panel_host.not_ready");
    actions.applyLayout(grid);
  }, []);

  const resetLayout = useCallback(() => {
    actionsRef.current?.resetLayout();
  }, []);

  const value = useMemo<PanelHost>(
    () => ({ panels, scope, addPanel, showPanel, openBrowser, openUnityWindow, getLayout, applyLayout, resetLayout, ready }),
    [panels, scope, addPanel, showPanel, openBrowser, openUnityWindow, getLayout, applyLayout, resetLayout, ready]
  );

  return (
    <RegisterContext.Provider value={register}>
      <PanelHostContext.Provider value={value}>{children}</PanelHostContext.Provider>
    </RegisterContext.Provider>
  );
}
