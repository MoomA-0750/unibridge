import { CodedError } from "../api-errors.js";
import { spawnedUnityActivity } from "./process.js";

// ---------------------------------------------------------------------------
// `EditorWindow` を扱える状態かどうかの門（L3）
//
// **扱えない理由を型に落として返す**（画面に文章として出る）。
// Unity側にも同じ門がある（`RequireWindowMode`）。二重に見えるが役割が違い、
// こちらは**Unityを起こす前に**断ることで、20秒待たせてから失敗するのを防ぐ。
//
// 撮る経路（routes/editor-windows.ts）と押す経路（キュー内のジョブ）の両方から
// 呼ぶので、ルートではなくここに置く。**入口が2つあるものを2回書かない**
// ---------------------------------------------------------------------------

export function requireWindowsUsable(): void {
  // batch でも窓は扱える（本物の窓は作らず、Unity 側が画面なしの「仮の窓」で描く。
  // UnibridgeVirtualWindows.cs）。扱えない場合（Harmony が無い等）は Unity 側が理由を返す

  // `requiresGui` のジョブ（アップロード）は常駐を落として自前のUnityを起動する。
  // その間は窓が存在しない。ここで断らないと、ロックファイルを掴まれた状態で
  // 常駐を起こそうとして分かりにくい失敗になる
  // 画面は「何で忙しいか」を見て、エラーではなく「Unity は○○中」と出し、終われば自分でやり直す
  const activity = spawnedUnityActivity();
  if (activity) {
    throw new CodedError("editor_window_unity_busy", { activity });
  }
}

/**
 * batch の常駐が「仮の窓を使えない」と断ったか（Unity 側 `RequireWindowMode` の目印）。
 * 断っていれば `editor_window_not_gui` にする。画面はこれを見て GUI モードへ切り替える
 * （Unity は何もする前に断るので、切り替えてからやり直しても二重にはならない）
 */
export function throwIfNeedsGui(lines: string[]): void {
  if (lines.some((l) => l.includes("[UnibridgeWindows] needs-gui:"))) {
    throw new CodedError("editor_window_not_gui", { mode: "batch" });
  }
}
