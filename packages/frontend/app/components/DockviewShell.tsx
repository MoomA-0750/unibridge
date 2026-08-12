"use client";

import { useCallback, useEffect, useRef } from "react";
import {
  DockviewReact,
  type DockviewApi,
  type DockviewReadyEvent,
} from "dockview-react";
import "dockview-react/dist/styles/dockview.css";
import { panelComponents, type PanelId, type PanelSpec } from "./panels";
import { PanelTab } from "./PanelTab";
import { useRegisterPanelHost } from "../context/PanelHostContext";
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

function addPanelOfType(
  api: DockviewApi,
  type: PanelId,
  title: string,
  position?: Parameters<DockviewApi["addPanel"]>[0]["position"]
) {
  return api.addPanel({
    id: nextPanelId(api, type),
    component: type,
    tabComponent: "panelTab",
    title,
    // タブがアイコンを出すために種類を持たせる（IDから引くとインスタンスの採番と混ざる）
    params: { type },
    position,
  });
}

function buildLayout(
  api: DockviewApi,
  isMobile: boolean,
  panels: PanelSpec[],
  primaryId: PanelId | undefined,
) {
  api.clear();

  // **メニューに並ぶ種類と、最初から開く種類は別。**
  // 設定のように「必要な時に開くもの」を初期レイアウトに混ぜると、
  // 常時タブを1枚占領するうえに初期表示のタブまで変わる
  const opened = panels.filter((p) => p.initial !== false);

  // スマホ幅、または左に固定するパネルの指定が無いときは
  // 全パネルを1グループのタブにまとめる（並べ替えドラッグ不要）
  const primary = isMobile ? undefined : primaryId;

  if (!primary) {
    let previousId: string | null = null;
    for (const p of opened) {
      const panel = addPanelOfType(
        api,
        p.id,
        p.title,
        previousId ? { referencePanel: previousId, direction: "within" } : undefined
      );
      previousId = panel.id;
    }
    activateFirst(api, opened[0]?.id);
    return;
  }

  // タブレット/PC幅: 指定されたパネルを左に固定し、残りは右側で1グループのタブにする
  const primarySpec = opened.find((p) => p.id === primary);
  addPanelOfType(api, primary, primarySpec?.title ?? primary);
  let previousId: string | null = null;
  for (const p of opened.filter((p) => p.id !== primary)) {
    const panel = addPanelOfType(
      api,
      p.id,
      p.title,
      previousId
        ? { referencePanel: previousId, direction: "within" }
        : { referencePanel: primary, direction: "right" }
    );
    previousId = panel.id;
  }
  activateFirst(api, opened.find((p) => p.id !== primary)?.id);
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
 * @param primaryId タブレット/PC幅で左に固定するパネル（省略時は全部タブにまとめる）
 */
export function DockviewShell({
  panels,
  primaryId,
}: {
  panels: PanelSpec[];
  primaryId?: PanelId;
}) {
  const apiRef = useRef<DockviewApi | null>(null);
  const isMobileRef = useRef<boolean | null>(null);
  const registerPanelHost = useRegisterPanelHost();

  // 幅の区分が変わった時だけ再構築する（リサイズのたびにパネルを壊さないため）。
  // 現在のapiインスタンスに対して未構築かどうかで判定する必要がある — 単に
  // 「その幅は構築済みか」で判定すると、React Strict Modeの開発時二重実行で
  // onReadyが2回呼ばれた際、1回目（すぐ破棄される旧インスタンス）で構築済みと
  // 記録されてしまい、2回目（実際に使われるインスタンス）への構築がスキップされてしまう
  const applyLayoutForWidth = useCallback(
    (force = false) => {
      const api = apiRef.current;
      if (!api) return;
      const isMobile = window.innerWidth <= MOBILE_BREAKPOINT;
      if (!force && isMobileRef.current === isMobile) return;
      isMobileRef.current = isMobile;
      buildLayout(api, isMobile, panels, primaryId);
    },
    [panels, primaryId],
  );

  const onReady = useCallback(
    (event: DockviewReadyEvent) => {
      apiRef.current = event.api;
      applyLayoutForWidth(true);

      // ヘッダの「パネル」メニューから1枚足せるようにする。
      // 追加先は「今見ているグループ」（位置を指定しなければそこに入る）
      registerPanelHost?.((type: PanelId) => {
        const api = apiRef.current;
        if (!api) return;
        const spec = panels.find((p) => p.id === type);
        const panel = addPanelOfType(api, type, spec?.title ?? type);
        panel.api.setActive();
      });
    },
    [applyLayoutForWidth, panels, registerPanelHost],
  );

  useEffect(() => {
    const onResize = () => applyLayoutForWidth(false);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [applyLayoutForWidth]);

  // アンマウント時に預けた関数を外す（古いapiを掴んだままにしない）
  useEffect(() => {
    return () => registerPanelHost?.(null);
  }, [registerPanelHost]);

  // dockviewのテーマクラスはOSのライト/ダークに追従しない。高さ・角丸といった
  // 構造的な変数だけをテーマクラスから借り、色は `unibridge-dock` 側で
  // globals.cssのトークンに差し替えている（詳細はglobals.cssのコメント）。
  return (
    <div className={styles.dockviewContainer}>
      <DockviewReact
        components={panelComponents}
        tabComponents={tabComponents}
        onReady={onReady}
        className="dockview-theme-dark unibridge-dock"
      />
    </div>
  );
}
