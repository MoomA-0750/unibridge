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
