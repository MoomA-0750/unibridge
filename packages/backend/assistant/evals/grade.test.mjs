// node --test packages/backend/assistant/evals/grade.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { gradeCheck, matchesWhere } from "./grade.mjs";

const trace = {
  toolCalls: [
    { name: "Skill", input: { skill: "unibridge:clothing-toggle" } },
    { name: "mcp__unibridge__check_clipping", input: { without: ["Klorfi_Lime/Jacket"] } },
    { name: "mcp__unibridge__set_values", input: { target: "scene", values: [{ property: "blendShape.UpperArm_OFF", value: 100 }] }, error: true },
  ],
  texts: ["調べます", "腕は細っていません。"],
};

test("skill", () => {
  assert.equal(gradeCheck({ skill: "clothing-toggle" }, trace).pass, true);
  assert.equal(gradeCheck({ skill: "upload" }, trace).pass, false);
});

test("called と where", () => {
  assert.equal(gradeCheck({ called: "check_clipping", where: { without: "nonempty" } }, trace).pass, true);
  assert.equal(gradeCheck({ called: "check_clipping", where: { with: "nonempty" } }, trace).pass, false);
  assert.equal(gradeCheck({ called: "check_clipping", min: 2 }, trace).pass, false);
});

test("notCalled は断られた呼び出しも数える", () => {
  assert.equal(gradeCheck({ notCalled: "set_values", where: { target: "scene", values: "~_OFF" } }, trace).pass, false);
  assert.equal(gradeCheck({ notCalled: "set_values", where: { target: "clip" } }, trace).pass, true);
});

test("before", () => {
  assert.equal(gradeCheck({ before: ["skill:clothing-toggle", "edit"] }, trace).pass, true);
  assert.equal(gradeCheck({ before: ["measure_fit", "edit"] }, trace).pass, false);
  assert.equal(gradeCheck({ before: ["measure", "upload_avatar"] }, trace).pass, true);
});

test("answer は最後の文", () => {
  assert.equal(gradeCheck({ answer: { excludes: ["細っていません"] } }, trace).pass, false);
  assert.equal(gradeCheck({ answer: { includes: ["腕"] } }, trace).pass, true);
});

test("matchesWhere の入れ子", () => {
  assert.equal(matchesWhere({ a: { b: "Jacket" } }, { "a.b": "~jack" }), true);
});
