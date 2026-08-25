// L5: ★**知らないキーを断るようになったか**（積み残しの `.strict()`）。使い捨て。
//
// 確かめたいのは2つだけ:
//   1. **いま在るレシピが壊れていない**こと（`.strict()` を入れた副作用が無い）
//   2. 存在しないキーを足したレシピが `invalid` になり、
//      **どのキーが余計なのか**が理由に出ること
//
// なぜ気にするのか: 既定のzodは知らないキーを**黙って落とす**。
// `"continueOnError": true` のような、書いた人が効いていると思っている指定が
// 一行の警告も無く無視される。レシピは他人のプロジェクトを書き換えるものなので、
// 「書いたのに効かない」を静かに通す方が危ない。
//
// ★**Unityは要らない。Redisも要らない。** 読むのはローダだけ。
import fs from "fs";
import path from "path";

const log: string[] = [];
function W(s: string) { console.log(s); log.push(s); }

const { listToolAdapters, adaptersDir } = await import("../src/tools/adapters.js");

const PROBE = "zz-probe-strict";
const SEED = "ma-merge-animator-common";
const probeFile = path.join(adaptersDir(), `${PROBE}.json`);

// `listToolAdapters()` が返すのは一覧そのものではなく**カタログ**（`.adapters` を持つ）
function all() {
  return listToolAdapters().adapters;
}
function find(id: string) {
  return all().find((a) => a.id === id);
}

try {
  W("");
  W("==== 1. いま在るレシピが壊れていないか ====");
  {
    // `ok` まで行くにはカタログ（Unityが作る）が要る。**ここで見たいのは
    // 「読めたか」だけ**なので、`invalid` でなければ通ったと見なす
    for (const a of all()) {
      const parsed = a.state !== "invalid" && a.state !== "parse-error";
      W(`  ${a.id}: ${a.state} … ${parsed ? "★読めた" : "★読めなくなった（後退）"}`);
      if (!parsed) W(`      issues=${JSON.stringify(a.issues)}`);
    }
  }

  W("");
  W("==== 2. 知らないキーを足したら断るか ====");
  {
    const seed = JSON.parse(fs.readFileSync(path.join(adaptersDir(), `${SEED}.json`), "utf-8"));
    // **ありそうな勘違いを2つ**。どちらも今までは黙って捨てられていた
    const probe = {
      ...seed,
      name: "知らないキーを足したレシピ（実測用）",
      continueOnError: true,                       // 根に足す
      steps: [{ ...seed.steps[0], optional: true }], // ステップに足す
    };
    fs.writeFileSync(probeFile, JSON.stringify(probe, null, 2), "utf-8");

    const a = find(PROBE);
    W(`  状態: ${a?.state}`);
    for (const i of a?.issues ?? []) {
      W(`    ${i.path || "(根)"}: ${i.code} / ${JSON.stringify(i.params)}`);
    }

    const codes = (a?.issues ?? []).map((i) => i.code);
    const hit = codes.filter((c) => c === "tool_adapter_issue_unknown_key").length;
    W("");
    W("  期待: state=invalid、理由は tool_adapter_issue_unknown_key が2件（根とステップ）");
    W(`  結果: ${a?.state === "invalid" ? "★断った" : "★断らなかった（.strict()が効いていない）"}`);
    W(`        理由の件数=${hit}${hit === 2 ? "（想定どおり）" : "（想定と違う）"}`);
    // ★**英文が漏れていないか**も見る。画面に出るのは訳文であって zod の文面ではない
    const leaked = (a?.issues ?? []).filter(
      (i) => i.code === "tool_adapter_issue_shape" && /Unrecognized/i.test(String(i.params.detail))
    );
    W(`        zodの英文に落ちたもの=${leaked.length}件${leaked.length === 0 ? "" : "（訳せていない）"}`);
  }
} catch (e) {
  W(`  ★例外: ${String(e)}`);
} finally {
  W("");
  W("==== 片付け ====");
  fs.rmSync(probeFile, { force: true });
  W(`  実測用のレシピを消しました: ${path.basename(probeFile)}`);
  fs.writeFileSync("/tmp/l5-strict-schema.txt", log.join("\n"), "utf-8");
  W("  /tmp/l5-strict-schema.txt に控えました");
}
