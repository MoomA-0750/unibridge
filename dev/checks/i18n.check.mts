// 画面の言語の決め方と、英語の複数形（packages/frontend/lib/i18n）
//   cd packages/backend && npx tsx ../../dev/checks/i18n.check.mts
import assert from "node:assert/strict";
import { localeFromAcceptLanguage, localeFromTags } from "../../packages/frontend/lib/i18n/locale.ts";
import { translate, hasKey } from "../../packages/frontend/lib/i18n/index.ts";
import { ja } from "../../packages/frontend/lib/i18n/ja.ts";
import { en } from "../../packages/frontend/lib/i18n/en.ts";

// いちばん手前の言語が日本語なら日本語、それ以外（分からないときも）は英語
assert.equal(localeFromAcceptLanguage("ja,en-US;q=0.9"), "ja");
assert.equal(localeFromAcceptLanguage("ja-JP"), "ja");
assert.equal(localeFromAcceptLanguage("en-US,ja;q=0.5"), "en");
assert.equal(localeFromAcceptLanguage("fr-FR,ja;q=0.8"), "en");
assert.equal(localeFromAcceptLanguage(null), "en");
assert.equal(localeFromAcceptLanguage(""), "en");
assert.equal(localeFromTags([]), "en");

// 二つの辞書のキーがそろっている（足りなければ tsc でも落ちる。実行時にも確かめる）
const jaKeys = Object.keys(ja).sort();
const enKeys = Object.keys(en).sort();
assert.deepEqual(enKeys, jaKeys, "ja.ts と en.ts のキーが食い違う");
for (const k of jaKeys) {
  // 差し込みの名前が両方で同じ（片方だけにあると、値が出ないか {name} のまま出る）
  const names = (s: string) => [...s.matchAll(/(?<!(?:zero|one|two|few|many|other|=\d+)\s*)\{(\w+)[},]/g)].map((m) => m[1]).sort();
  assert.deepEqual([...new Set(names(en[k as keyof typeof en]))], [...new Set(names(ja[k as keyof typeof ja]))], `差し込みが食い違う: ${k}`);
}
assert.ok(!Object.values(en).some((s) => /\((s|es)\)/.test(s)), "英語に (s) の書き方が残っている");

// 複数形の枝（ICU の plural の一部）
assert.ok(hasKey("language.system"));
const probe = (tpl: string, params: Record<string, string | number>, locale: "ja" | "en" = "en") => {
  (en as Record<string, string>)["__probe"] = tpl;
  (ja as Record<string, string>)["__probe"] = tpl;
  try {
    return translate(locale, "__probe" as never, params);
  } finally {
    delete (en as Record<string, string>)["__probe"];
    delete (ja as Record<string, string>)["__probe"];
  }
};
assert.equal(probe("{count, plural, one {# item} other {# items}}", { count: 1 }), "1 item");
assert.equal(probe("{count, plural, one {# item} other {# items}}", { count: 2 }), "2 items");
assert.equal(probe("{count, plural, one {# item} other {# items}}", { count: 1200 }), "1,200 items");
assert.equal(probe("{count, plural, =0 {None} one {# item} other {# items}} in {name}", { count: 0, name: "A" }), "None in A");
assert.equal(probe("Delete {count, plural, one {{name}} other {# objects}}?", { count: 1, name: "Cube" }), "Delete Cube?");
assert.equal(probe("Delete {count, plural, one {{name}} other {# objects}}?", { count: 3, name: "Cube" }), "Delete 3 objects?");
// 数が渡らないときは other の枝（# はそのまま）
assert.equal(probe("{count, plural, one {# item} other {# items}}", { name: "x" }), "# items");
// 日本語には区別が無い（other に落ちる）
assert.equal(probe("{count, plural, one {# 件} other {# 件}}", { count: 1 }, "ja"), "1 件");

console.log("i18n: ok");

// Windows アプリの文言（app/Strings.resx が英語・既定、Strings.ja.resx が日本語）
{
  const { readFileSync } = await import("node:fs");
  const read = (f: string) =>
    new Map([...readFileSync(new URL(`../../app/${f}`, import.meta.url), "utf8").matchAll(/<data name="([^"]+)"[^>]*>\s*<value>([\s\S]*?)<\/value>/g)].map((m) => [m[1], m[2]]));
  const resEn = read("Strings.resx");
  const resJa = read("Strings.ja.resx");
  assert.deepEqual([...resEn.keys()].sort(), [...resJa.keys()].sort(), "Strings.resx と Strings.ja.resx のキーが食い違う");
  const holes = (s: string) => [...new Set([...s.matchAll(/\{(\d+)[}:]/g)].map((m) => m[1]))].sort();
  for (const [k, v] of resEn) assert.deepEqual(holes(resJa.get(k)!), holes(v), `差し込みが食い違う: ${k}`);
  // L.S / L.F / L.P で引くキーが resx にある
  const { readdirSync } = await import("node:fs");
  const dir = new URL("../../app/", import.meta.url);
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".cs"))) {
    const src = readFileSync(new URL(f, dir), "utf8");
    for (const m of src.matchAll(/L\.(S|F|P)\("(\w+)"/g)) {
      const keys = m[1] === "P" ? [`${m[2]}One`, `${m[2]}Other`] : [m[2]];
      for (const k of keys) assert.ok(resEn.has(k), `${f}: resx に無いキー ${k}`);
    }
    for (const m of src.matchAll(/L\.S\(([\w.]+) \? "(\w+)" : "(\w+)"\)/g)) for (const k of [m[2], m[3]]) assert.ok(resEn.has(k), `${f}: resx に無いキー ${k}`);
  }
  console.log("i18n (Windows): ok");
}

// Unity 側の失敗（UnibridgeError.cs の `ub:<code>{…} 英語`）と、文字列で運ぶ失敗の理由（12-05）
{
  const { readFileSync, readdirSync } = await import("node:fs");
  const { localizeReason, parseCodedText } = await import("../../packages/frontend/lib/i18n/index.ts");
  const { unityCodedError } = await import("../../packages/backend/src/unity/coded-error.ts");
  const { CodedError, errorText } = await import("../../packages/backend/src/api-errors.ts");

  // Unity のログ行（例外の前置き付き）から CodedError を作る
  const line = '[Error] [UnibridgeTools] ApplyAnimatorEdit failed: UnibridgeError: ub:animator.parameter_not_found{"name":"Sp\\"eed"} Parameter not found: Sp"eed\n  at UnibridgeTools.X ()';
  const e = unityCodedError(["[UnityDaemon] other", line]);
  assert.ok(e instanceof CodedError);
  assert.equal(e!.code, "unity.animator.parameter_not_found");
  assert.deepEqual(e!.params, { name: 'Sp"eed' });
  assert.equal(e!.message, 'Parameter not found: Sp"eed');
  assert.equal(unityCodedError(["[Error] [UnibridgeTools] Foo failed: plain"]), null);

  // ジョブの失敗の理由として運び、画面で訳す（日本語・英語・辞書に無い code は英語の本文）
  const reason = errorText(e);
  assert.equal(parseCodedText(reason)?.code, "unity.animator.parameter_not_found");
  assert.equal(localizeReason("ja", reason), 'パラメーターが見つかりません: Sp"eed');
  assert.equal(localizeReason("en", reason), 'Parameter not found: Sp"eed');
  assert.equal(localizeReason("ja", 'ub:unity.nope.unknown{"a":"1"} Something failed'), "Something failed");
  assert.equal(localizeReason("ja", "plain text"), "plain text");
  // 前後の文は残す・キーそのもの（ジョブの名前）も引ける
  assert.equal(localizeReason("en", "Upload: ub:job_label.revert_claude_reply{} Revert Claude's reply"), "Upload: Revert Claude's reply");
  assert.equal(localizeReason("ja", 'ub:job_label.write_back_blueprint_id{"id":"avtr_1"} x'), "アップロードしたアバターの Blueprint ID（avtr_1）の書き戻し");
  // backend の CodedError（MESSAGES の code）も同じ形で運べる
  assert.equal(localizeReason("ja", errorText(new CodedError("stale_view", {}))), ja["error.stale_view"]);

  // Unity 側で使う code がすべて辞書（ja・en）にある（実行時に組み立てる animator の kind は展開する）
  const dir = new URL("../../unity-editor/", import.meta.url);
  const used = new Set<string>();
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".cs"))) {
    const src = readFileSync(new URL(f, dir), "utf8");
    for (const m of src.matchAll(/UnibridgeError(?:\(|\.Text\()\s*\$?"([^"]+)"/g)) {
      const code = m[1];
      if (code.includes("{kind}")) for (const k of ["state", "state_machine", "blend_tree"]) used.add(code.replace("{kind}", k));
      else used.add(code);
    }
  }
  assert.ok(used.size > 150, `Unity 側の code が少なすぎる（${used.size}）`);
  for (const code of used) assert.ok(`error.unity.${code}` in ja, `辞書に無い Unity 側の code: ${code}`);
  // Unity 側の例外・エラー行に日本語を書かない
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".cs"))) {
    readFileSync(new URL(f, dir), "utf8").split("\n").forEach((l, i) => {
      if (/throw new \w*(Exception|Error)\(|LogError\(/.test(l) && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(l))
        assert.fail(`${f}:${i + 1}: Unity 側の失敗の文に日本語がある`);
    });
  }
  console.log(`i18n (Unity 側の失敗 ${used.size} 件): ok`);
}

// backend が返すエラーコード（api-errors.ts）には、すべて訳がある（無いと日本語の画面に英語が出る）
{
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../../packages/backend/src/api-errors.ts", import.meta.url), "utf8");
  const codes = [...src.matchAll(/^\s*\| "([a-z0-9_]+)"/gm)].map((m) => m[1]);
  assert.ok(codes.length > 100, `code が少なすぎる（${codes.length}）`);
  assert.deepEqual(codes.filter((c) => !(`error.${c}` in ja)), [], "辞書に無いエラーコード");
  console.log(`i18n (backend のエラーコード ${codes.length} 件): ok`);
}
