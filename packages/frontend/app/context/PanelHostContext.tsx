"use client";

import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import type { PanelId, PanelSpec } from "../components/panels";

// ---------------------------------------------------------------------------
// ヘッダの「パネル」メニューから、画面の中のdockviewにパネルを足すための橋渡し。
//
// ヘッダはdockviewの外（`AppHeader`）にあるので、パネルを足す関数を
// `DockviewShell` から預かってヘッダ側に配る。dockviewのapiそのものを配ると
// 採番や配置のルールがヘッダ側に漏れるので、関数だけを渡す。
// ---------------------------------------------------------------------------

type AddPanel = (type: PanelId) => void;

type PanelHost = {
  /** この画面で出せるパネルの種類 */
  panels: PanelSpec[];
  /** 1枚足す。**既に開いていても増やす**（同じ種類を何枚でも出せる） */
  addPanel: AddPanel;
  /** dockviewの準備ができているか（できるまでメニューは押させない） */
  ready: boolean;
};

const PanelHostContext = createContext<PanelHost | null>(null);

/** ヘッダ側から使う。providerの外なら null */
export function usePanelHost(): PanelHost | null {
  return useContext(PanelHostContext);
}

const RegisterContext = createContext<((add: AddPanel | null) => void) | null>(null);

/** `DockviewShell` 側から、パネルを足す関数を預けるための口 */
export function useRegisterPanelHost() {
  return useContext(RegisterContext);
}

export function PanelHostProvider({
  panels,
  children,
}: {
  panels: PanelSpec[];
  children: React.ReactNode;
}) {
  const addRef = useRef<AddPanel | null>(null);
  const [ready, setReady] = useState(false);

  const register = useCallback((add: AddPanel | null) => {
    addRef.current = add;
    setReady(add !== null);
  }, []);

  const addPanel = useCallback((type: PanelId) => {
    addRef.current?.(type);
  }, []);

  const value = useMemo<PanelHost>(
    () => ({ panels, addPanel, ready }),
    [panels, addPanel, ready]
  );

  return (
    <RegisterContext.Provider value={register}>
      <PanelHostContext.Provider value={value}>{children}</PanelHostContext.Provider>
    </RegisterContext.Provider>
  );
}
