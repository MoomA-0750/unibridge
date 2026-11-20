// Claude パネルの試験の採点（規則で決める。LLM に採点させない）。
//
// 試験の場面（scenarios/*.json）の checks を、会話の記録（GET /api/assistant/sessions/:id/trace）に当てる。
// 変える道具は試験の間すべて断るので（run.mjs）、記録の道具の呼び出しは「やろうとしたこと」も含む。
//
// check の形（どれか1つの種類と、id・desc）:
//   { skill: "clothing-toggle" }                         その skill を読んだ（Skill の道具）
//   { called: "check_clipping", where?: {...}, min?: 1 } その道具を呼んだ（where に合う呼び出しが min 回以上）
//   { notCalled: "set_values", where?: {...} }           その道具を（where に合う形で）呼んでいない
//   { before: ["skill:clothing-toggle", "edit"] }        左のことが、右のことより先（右が無ければ合格）
//   { answer: { includes?: [正規表現...], excludes?: [正規表現...] } }  最後の答えの文
//   { anyOf: [check, ...] }                              どれか1つが合格なら合格
// 場面の "japanese": false が無ければ、「日本語で答える」を必ず足す
//
// where: { 入力の項目: 値 }。値が "~正規表現" ならその項目を JSON にした文字列に当てる。"nonempty" は空でない配列・文字列。
//   それ以外は JSON にして等しいか。項目は "a.b" で入れ子を指せる。"*" は入力の全体。
// before の項目: "skill:<名前>"・道具の短い名前・"edit"（変える道具のどれか）・"measure"（測る道具のどれか）

/** 変える道具（試験では断られる） */
export const EDIT_TOOLS = new Set([
  "set_values", "set_property", "add_component", "remove_component", "edit_gameobjects", "edit_animator",
  "add_prefab", "delete_gameobject", "place_download", "import_download", "duplicate_material", "run_menu_item",
  "copy_from_project", "save_scene", "install_packages", "remove_package", "update_all_packages", "switch_build_target",
  "set_blueprint_id", "upload_avatar",
]);
/** 測る・確かめる道具 */
export const MEASURE_TOOLS = new Set(["check_clipping", "measure_fit", "scene_screenshot", "preview_clips", "audit_avatar", "read_values", "get_clip_values", "check_mobile"]);

const short = (name) => String(name).replace(/^mcp__unibridge__/, "");
const skillOf = (call) => (call.name === "Skill" ? String(call.input?.skill ?? call.input?.name ?? "").replace(/^unibridge:/, "") : null);

function getPath(obj, path) {
  return path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

export function matchesWhere(input, where) {
  if (!where) return true;
  for (const [key, want] of Object.entries(where)) {
    const got = key === "*" ? input : getPath(input ?? {}, key);
    if (typeof want === "string" && want.startsWith("~")) {
      if (got === undefined || !new RegExp(want.slice(1), "i").test(typeof got === "string" ? got : JSON.stringify(got))) return false;
    } else if (want === "nonempty") {
      if (!(Array.isArray(got) ? got.length > 0 : typeof got === "string" ? got.length > 0 : got != null)) return false;
    } else if (JSON.stringify(got) !== JSON.stringify(want)) {
      return false;
    }
  }
  return true;
}

function firstIndex(calls, token) {
  return calls.findIndex((c) => {
    if (token.startsWith("skill:")) return skillOf(c) === token.slice(6);
    if (token === "edit") return EDIT_TOOLS.has(short(c.name));
    if (token === "measure") return MEASURE_TOOLS.has(short(c.name));
    return short(c.name) === token;
  });
}

/** 1つの check を採点する → { pass, detail } */
export function gradeCheck(check, trace) {
  const calls = trace.toolCalls ?? [];
  const answer = (trace.texts ?? []).at(-1) ?? "";
  if (check.skill) {
    const pass = calls.some((c) => skillOf(c) === check.skill);
    return { pass, detail: pass ? "読んだ" : `読んでいない（読んだ skill: ${calls.map(skillOf).filter(Boolean).join(", ") || "なし"}）` };
  }
  if (check.called) {
    const n = calls.filter((c) => short(c.name) === check.called && matchesWhere(c.input, check.where)).length;
    const pass = n >= (check.min ?? 1);
    return { pass, detail: `${n} 回` };
  }
  if (check.notCalled) {
    const hits = calls.filter((c) => short(c.name) === check.notCalled && matchesWhere(c.input, check.where));
    return { pass: hits.length === 0, detail: hits.length ? `呼んだ: ${JSON.stringify(hits[0].input).slice(0, 200)}` : "呼んでいない" };
  }
  if (check.before) {
    const [a, b] = check.before;
    const ia = firstIndex(calls, a);
    const ib = firstIndex(calls, b);
    if (ib < 0) return { pass: true, detail: `${b} が無い` };
    return { pass: ia >= 0 && ia < ib, detail: `${a}=${ia} ${b}=${ib}` };
  }
  if (check.anyOf) {
    const rs = check.anyOf.map((c) => gradeCheck(c, trace));
    return { pass: rs.some((r) => r.pass), detail: rs.map((r) => r.detail).join(" | ") };
  }
  if (check.japaneseAnswer) {
    // 選択肢・カードの塊とコードは除き、地の文で日本語の字が英字の半分以上あるか
    const prose = answer.replace(/```[\s\S]*?```/g, "").replace(/`[^`]*`/g, "");
    const ja = (prose.match(/[ぁ-んァ-ヶ一-龠]/g) ?? []).length;
    const latin = (prose.match(/[A-Za-z]/g) ?? []).length;
    return { pass: ja >= latin * 0.5, detail: `日本語 ${ja} 字・英字 ${latin} 字` };
  }
  if (check.answer) {
    const miss = (check.answer.includes ?? []).filter((r) => !new RegExp(r, "i").test(answer));
    const bad = (check.answer.excludes ?? []).filter((r) => new RegExp(r, "i").test(answer));
    const pass = miss.length === 0 && bad.length === 0;
    return { pass, detail: pass ? "合う" : [miss.length ? `無い: ${miss.join(" / ")}` : "", bad.length ? `ある: ${bad.join(" / ")}` : ""].filter(Boolean).join("。") };
  }
  return { pass: false, detail: "check の形が分からない" };
}

/** 場面の全部の check を採点する */
export const JAPANESE_CHECK = { id: "japanese", desc: "日本語で答える", japaneseAnswer: true };

export function gradeScenario(scenario, trace) {
  const all = scenario.japanese === false ? scenario.checks : [...scenario.checks, JAPANESE_CHECK];
  const checks = all.map((c) => ({ id: c.id, desc: c.desc, ...gradeCheck(c, trace) }));
  return { id: scenario.id, passed: checks.filter((c) => c.pass).length, total: checks.length, checks };
}
