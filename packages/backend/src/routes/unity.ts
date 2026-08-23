import { Hono } from "hono";
import path from "path";
import { config } from "../config.js";
import { getDaemonStatus } from "../unity/daemon.js";
import { guiWriteReport } from "../unity/gui-writes.js";
import { getCurrentProject } from "../projects/manager.js";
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

// ---------------------------------------------------------------------------
// GET /api/unity/gui-writes
//
// GUI常駐にしてから**プロジェクトに増えた差分**（F28-8）。
//
// batchでは、Unityはこちらが頼んだことしかしない。GUIでは、インストール
// されているエディタ拡張が自分で動いてファイルを書き換える。実測では、
// unibridgeが1バイトも書いていないのに `ProjectSettings.asset` が
// 書き換わっていた。人のアバターのリポジトリでは「身に覚えのない差分」になる。
//
// ★**犯人を指す仕組みではない。** ここに出るのは「GUIで起こす直前の
//   `git status` との差」だけで、ユーザー自身がunibridgeから行った編集も混ざる。
//   画面側でも「ツールが書いた」とは言わない
//
// ★`/status` に混ぜない。あちらは5秒ごとに叩かれるが、こちらは `git status` を
//   毎回回すので、見たい時にだけ取りに来る形にする
// ---------------------------------------------------------------------------
unityRouter.get("/gui-writes", async (c) => {
  // ★`getDaemonStatus().mode` は**動いている時しか入らない**。落ちた後こそ
  //   「何が書き換わったのか」を見たいので、設定側のモードで判定する。
  //   書き換えはディスクに残っていて、常駐が終わっても消えない
  const gui = config.unityDaemon.mode === "gui";
  const project = getCurrentProject();
  return c.json(await guiWriteReport(gui, project?.path ?? null));
});
