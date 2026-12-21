// 独立レビューで挙がった指摘のうち、**Unity無しで確かめられるもの**を実測する。使い捨て。
//
// 見たいのは5つ:
//   1. `"schemaVersion": 0` が**理由の出る行**になるか（値ではなく旗で見る）
//   2. 形が違うレシピの `issues` が必ず1件以上あるか（理由の無い行を作らない）
//   3. レシピの置き場が**読めない**ときに「まだ無い」と言わないか
//   4. カタログが片方だけある状態で、`unresolved` と `unverified` が両方出るか
//   5. カタログに**今のモード**が載るか（バッジをモードで引くため）
import fs from "fs";
import os from "os";
import path from "path";

// 本物の ~/.unibridge/tool-data を触らない。**実測のために持ち物を壊さない**
const tmpToolData = fs.mkdtempSync(path.join(os.tmpdir(), "l4-review-"));
process.env.UNIBRIDGE_TOOL_DATA_DIR = tmpToolData;

// カタログを**片方だけ**置いた場所を見せる（menu-items.json は置かない）
const tmpShots = fs.mkdtempSync(path.join(os.tmpdir(), "l4-shots-"));
const realShots = process.env.SCREENSHOT_DIR ?? path.join(os.homedir(), ".local", "share", "unibridge", "screenshots");
fs.copyFileSync(
  path.join(realShots, "component-types.json"),
  path.join(tmpShots, "component-types.json")
);
process.env.SCREENSHOT_DIR = tmpShots;

const adaptersDirPath = path.join(tmpToolData, "adapters");
fs.mkdirSync(adaptersDirPath, { recursive: true });

const W = (s: string) => console.log(s);

function put(name: string, body: unknown) {
  fs.writeFileSync(
    path.join(adaptersDirPath, `${name}.json`),
    typeof body === "string" ? body : JSON.stringify(body, null, 2),
    "utf-8"
  );
}

// 実在する型を1つ借りる（このファイルはdev/なのでツール名を書いてよいが、
// カタログから引けば書かずに済む）
const realType: string = JSON.parse(
  fs.readFileSync(path.join(tmpShots, "component-types.json"), "utf-8")
).types[0].id;

put("v-zero", { schemaVersion: 0, name: "版が0", writes: "scene", steps: [] });
put("v-negative", { schemaVersion: -1, name: "版が負", writes: "scene", steps: [] });
put("bad-shape", { schemaVersion: 1, name: "形が違う", writes: "scene" });
put("not-json", "{ this is not json ");
put("mixed", {
  schemaVersion: 1,
  name: "無いものと確かめていないものが混ざる",
  writes: "assets",
  steps: [
    { op: "add-component", typeId: "No.Such.Type, No.Such.Assembly" },
    { op: "run-menu-item", menuPath: "GameObject/Doesn't Matter", expectedMethod: "X" },
  ],
});
put("fine", {
  schemaVersion: 1,
  name: "普通に読めるレシピ",
  writes: "scene",
  steps: [{ op: "add-component", typeId: realType }],
});

const { listToolAdapters } = await import("../src/tools/adapters.js");

W("");
W("==== 1〜2. 読めなかったレシピに、必ず理由が付くか ====");
{
  const cat = listToolAdapters();
  W(`  ok=${cat.ok} / mode=${cat.mode} / ${cat.adapters.length}件`);
  for (const a of cat.adapters) {
    const reason =
      a.state === "parse-error"
        ? `行${a.errorLine}:${a.errorColumn}`
        : a.versionMismatch
          ? `版が違う（読んだ値=${a.foundSchemaVersion}）`
          : a.issues.length > 0
            ? `issues ${a.issues.length}件: ${a.issues[0].path || "（根）"} ${a.issues[0].message}`
            : a.state === "unresolved"
              ? `無い参照 ${a.refs.filter((r) => r.state === "not-found").length}件 / ` +
                `確かめていない ${a.unverifiedCount}件`
              : "—";
    const bad = a.state !== "ok" && !a.versionMismatch && a.issues.length === 0
      && a.state !== "parse-error" && a.state !== "unresolved";
    W(`  ${bad ? "★" : " "} ${a.id.padEnd(12)} ${a.state.padEnd(12)} ${reason}`);
  }
  W("  ★が付いた行＝理由が1つも出ない行（このパネルが一番避けたい形）");
}

W("");
W("==== 4. 無い参照と、確かめていない参照が同じレシピに混ざる場合 ====");
{
  const cat = listToolAdapters();
  const a = cat.adapters.find((x) => x.id === "mixed")!;
  W(`  state=${a.state} / unverifiedCount=${a.unverifiedCount}`);
  for (const r of a.refs) W(`    ステップ${r.step + 1} ${r.kind}: ${r.state} (${r.id})`);
  W("  期待: 型は not-found、メニューは unverified（menu-items.json を置いていないため）");
  W("        → 画面は「無いもの」を並べたうえで「確かめていないものもある」と添える");
}

W("");
W("==== 3. 置き場が読めないとき ====");
{
  fs.chmodSync(adaptersDirPath, 0o000);
  try {
    const cat = listToolAdapters();
    W(`  ok=${cat.ok} / error=${cat.error.slice(0, 60)}`);
    W(`  件数=${cat.adapters.length}`);
    W("  期待: ok=false（「まだ1つも置いていない」と言わない）");
  } finally {
    fs.chmodSync(adaptersDirPath, 0o755);
  }
}

W("");
W("==== 片付け ====");
fs.rmSync(tmpToolData, { recursive: true, force: true });
fs.rmSync(tmpShots, { recursive: true, force: true });
W("  一時ディレクトリを消しました");
process.exit(0);
