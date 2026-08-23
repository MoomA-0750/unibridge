/**
 * F28-8の「GUIにしてから増えた差分」を、Unityを起こさずに測る使い捨て。
 *
 * 見たいのはgitの側の振る舞いだけ（控えを取る → 何かが書き換わる → 差が出る）。
 * Unityの起動に20〜270秒かける必要は無い。**ただし本物の
 * `snapshotBeforeGuiLaunch` / `guiWriteReport` をそのまま呼ぶ**（写経しない）。
 */
import { getCurrentProject } from "../src/projects/manager.js";
import { guiWriteReport, snapshotBeforeGuiLaunch } from "../src/unity/gui-writes.js";
import fs from "fs";
import path from "path";

const project = getCurrentProject();
console.log("project:", project?.path ?? "(未選択)");
if (!project) process.exit(1);

console.log("--- batchのとき（何も見ない） ---");
console.log(await guiWriteReport(false, project.path));

console.log("--- 控えを取る前にGUIで聞かれたら ---");
console.log(await guiWriteReport(true, project.path));

console.log("--- 控えを取る ---");
await snapshotBeforeGuiLaunch(project.path);
console.log(await guiWriteReport(true, project.path));

// ツールが勝手に書いた体で1本作る
const victim = path.join(project.path, "ProjectSettings", "UnibridgeGuiWriteProbe.txt");
fs.writeFileSync(victim, "F28-8 probe\n");
try {
  console.log("--- ツールが1本書いた後 ---");
  const after = await guiWriteReport(true, project.path);
  console.log(JSON.stringify(after, null, 2));

  console.log("--- 別プロジェクトを開いている扱い ---");
  console.log(await guiWriteReport(true, "/tmp/some-other-project"));
} finally {
  fs.rmSync(victim, { force: true });
}

console.log("--- 片付けた後（増えた分が消えるか） ---");
console.log(await guiWriteReport(true, project.path));
