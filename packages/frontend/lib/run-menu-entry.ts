import type { MenuItemEntry } from "@unibridge/shared";
import { fetchEditorWindows } from "./api";
import { unityWindowTitle } from "./unity-windows";

/** 窓をタブで開ける相手（PanelHost の一部） */
type WindowOpener = { openUnityWindow: (id: number, title: string) => void } | null | undefined;

/**
 * ツールのメニュー項目を Unity で実行する（メニューからも、ホットキーからも）。
 * ★実行して開いた窓は、窓の名前のタブで出す（Window の項目でツールの窓を開くなど）
 */
export async function runMenuEntry(
  entry: MenuItemEntry,
  runItem: (entry: MenuItemEntry) => Promise<unknown>,
  panelHost: WindowOpener,
  /** もう開いていても、実行のあとタブに出す窓（「FaceEmo を開く」の本体の窓） */
  show?: (type: string) => boolean,
): Promise<void> {
  let before = new Set<number>();
  try {
    before = new Set((await fetchEditorWindows()).items.map((w) => w.id));
  } catch {
    // 窓の一覧が取れなくても実行はする
  }
  await runItem(entry);
  try {
    const after = await fetchEditorWindows();
    for (const w of after.items) {
      if ((before.has(w.id) && !show?.(w.type)) || !w.capturable || w.type === "UnibridgeMenuWindow") continue;
      panelHost?.openUnityWindow(w.id, unityWindowTitle(w));
    }
  } catch {
    // 取れなければ、窓の一覧のパネルから開ける
  }
}

