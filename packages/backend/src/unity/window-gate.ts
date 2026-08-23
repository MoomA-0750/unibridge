import { config } from "../config.js";
import { CodedError } from "../api-errors.js";
import { isSpawnedUnityRunning } from "./process.js";
import { getDaemonStatus } from "./daemon.js";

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
  // モードは常駐単位（daemon.ts の wantedMode）。設定がbatchなら、今の常駐が
  // たまたまGUIでも次のリクエストで batch に戻される。設定を見るのが正しい
  if (config.unityDaemon.mode !== "gui") {
    throw new CodedError("editor_window_not_gui", {
      mode: getDaemonStatus().mode ?? config.unityDaemon.mode,
    });
  }

  // `requiresGui` のジョブ（アップロード）は常駐を落として自前のUnityを起動する。
  // その間は窓が存在しない。ここで断らないと、ロックファイルを掴まれた状態で
  // 常駐を起こそうとして分かりにくい失敗になる
  if (isSpawnedUnityRunning()) {
    throw new CodedError("editor_window_unity_busy");
  }
}
