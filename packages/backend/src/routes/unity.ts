import { Hono } from "hono";
import path from "path";
import { getDaemonStatus } from "../unity/daemon.js";
import { isUnityRunning } from "../unity/process.js";

export const unityRouter = new Hono();

// ---------------------------------------------------------------------------
// GET /api/unity/status
// 常駐Unityの状態。画面上部のバーに出して「今なぜ遅いのか」を分かるようにする
// ---------------------------------------------------------------------------
unityRouter.get("/status", (c) => {
  const status = getDaemonStatus();

  // 常駐を使わない使い捨ての起動（FBX・unitypackageのインポート）も
  // ユーザーから見れば「Unityが動いている」なので拾う
  const state =
    status.state === "stopped" && isUnityRunning() ? "running" : status.state;

  return c.json({
    state,
    projectName: status.projectPath ? path.basename(status.projectPath) : undefined,
    // どちらのモードで常駐しているか（L3）。
    // batch では EditorWindow を撮る・押すができないので、画面側がその旨を出せるようにする
    mode: status.mode,
  });
});
