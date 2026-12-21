// L4: 「レシピ全体に1つの戻り点ができる」という主張を実際に確かめる。使い捨て。
// 3ステップ走ったレシピを、履歴のエントリ1件で実行前に戻せるか。
process.env.UNITY_DAEMON_MODE = "batch";

import { execFileSync } from "child_process";

const { setCurrentProject, getCurrentProject } = await import("../src/projects/manager.js");
const testProject = process.env.UNIBRIDGE_TEST_PROJECT;
if (!testProject) throw new Error("Set UNIBRIDGE_TEST_PROJECT to a disposable test project ID");
setCurrentProject(testProject);
const proj = getCurrentProject()!;

const { listHistory, planRevert, revertToEntry } = await import("../src/history/store.js");

function gitStatus(): string {
  return execFileSync("git", ["-c", "core.quotepath=false", "status", "--short"], {
    cwd: proj.path, encoding: "utf-8",
  }).trim();
}

console.log("\n==== 戻す前 ====");
console.log(gitStatus().split("\n").map((l) => "  " + l).join("\n"));

const entries = listHistory(proj.id, proj.path, 5).entries as any[];
const target = entries.find((e) => e.job === "tool-adapter-run");
if (!target) {
  console.log("  ★レシピの履歴が見つかりません");
  process.exit(1);
}
console.log(`\n  戻す先: ${target.id} / ${target.assetPath} / ${target.detail.kind}` +
  ` / ${target.detail.stepCount}ステップ / 申告=${target.detail.writes}`);

// **今のファイルのsha256を添えないと戻せない**（見ていたものと違うなら断る）。
// 画面はこれを一覧から持ってくる。ここでは立て直して渡す
const plan = planRevert(proj.id, proj.path, target.id);
const done = revertToEntry(target.id, plan.currentSha256);
console.log(`  戻しました: ${done.assetPath} / 破棄した変更 ${done.discardedChanges}件`);

console.log("\n==== 戻した後 ====");
console.log(gitStatus().split("\n").map((l) => "  " + l).join("\n"));
process.exit(0);
