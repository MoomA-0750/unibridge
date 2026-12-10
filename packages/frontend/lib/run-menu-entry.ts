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
    const usable = after.items.filter((w) => w.capturable && w.type !== "UnibridgeMenuWindow");
    // ★出したい窓が決まっているときは、それだけを出す。Unity が起きる前に押すと「前の一覧」が空になり、
    //   Unibridge の Inspector の窓まで新しい窓とみなされて、空のタブが本体の前に出た（2026-12-10）
    const wanted = show ? usable.filter((w) => show(w.type)) : [];
    for (const w of wanted.length ? wanted : usable.filter((w) => !before.has(w.id))) {
      panelHost?.openUnityWindow(w.id, unityWindowTitle(w));
    }
  } catch {
    // 取れなければ、窓の一覧のパネルから開ける
  }
}

