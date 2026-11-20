// unibridge の Claude パネルの手順を、指示ではなく仕組みで守らせるフック（2026-11-20）。
//
// 指示に「上げる前に audit_avatar」「着脱を作ったら着た・脱いだの両方を測る」と書いても、守られないことがあった
// （おちびソルトで、パーカーの着脱を作って測らずに「腕は細っていない」と答え、腕が細いまま上がった）。
// 会話の記録（transcript）から道具を呼んだ順を読み、抜けていれば止めて理由を返す。
//
//   pre-upload: upload_avatar の前。最後に変えた後に audit_avatar を呼んでいなければ止める
//   stop:       返答を終える前。Object Toggle などの着脱を作った後に、check_clipping を without（脱いだ状態）で
//               呼んでいなければ、一度だけ止めて測らせる。変えた後に audit_avatar が無ければそれも促す
//
// 判定に使えない（記録が読めない等）ときは何もしない（止めない）。
import fs from "node:fs";

const mode = process.argv[2];

/** 衣装・メニュー・値を変える道具（これの後に audit_avatar が要る） */
const EDIT_TOOLS = new Set([
  "set_values", "set_property", "add_component", "remove_component", "edit_gameobjects", "edit_animator",
  "add_prefab", "delete_gameobject", "place_download", "import_download", "duplicate_material", "run_menu_item",
  "copy_from_project",
]);

function readInput() {
  try {
    return JSON.parse(fs.readFileSync(0, "utf8"));
  } catch {
    return null;
  }
}

/** 記録から、この会話で呼んだ unibridge の道具を順に（名前と入力） */
function toolCalls(transcriptPath) {
  const calls = [];
  let text;
  try {
    text = fs.readFileSync(transcriptPath, "utf8");
  } catch {
    return null;
  }
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const content = entry?.message?.content;
    // 利用者の発言（道具の答えではないもの）で、新しい番（turn）が始まる
    if (entry?.type === "user") {
      const isToolResult = Array.isArray(content) && content.some((p) => p?.type === "tool_result");
      if (!isToolResult) {
        calls.turnStart = calls.length;
        calls.userText = typeof content === "string" ? content : Array.isArray(content) ? content.map((p) => p?.text ?? "").join("\n") : "";
        calls.lastText = "";
      }
      continue;
    }
    if (entry?.type !== "assistant" || !Array.isArray(content)) continue;
    for (const part of content) if (part?.type === "text" && typeof part.text === "string" && part.text.trim()) calls.lastText = part.text;
    for (const part of content) {
      if (part?.type !== "tool_use" || typeof part.name !== "string") continue;
      const m = /^mcp__unibridge__(.+)$/.exec(part.name);
      if (m) calls.push({ name: m[1], input: part.input ?? {} });
    }
  }
  return calls;
}

const lastIndex = (calls, pred) => {
  for (let i = calls.length - 1; i >= 0; i--) if (pred(calls[i])) return i;
  return -1;
};

/** 着脱を作る呼び出し（Object Toggle を付ける・その設定を変える） */
const isToggleEdit = (c) =>
  (c.name === "add_component" && /ObjectToggle/i.test(String(c.input.componentType ?? c.input.type ?? ""))) ||
  (c.name === "set_property" && /ObjectToggle/i.test(JSON.stringify(c.input)));

const input = readInput();

// pre-file: Unity のアセットのファイル（.anim・.mat・.controller・.unity・.prefab・.asset）を Bash・Read・Grep で読ませない。
//   指示に書いても、マテリアルのテクスチャや表情の値を grep で探していた（2026-11-20 の試験）。ファイルには
//   プレハブの既定値・非破壊ツールの結果が出てこず、読み違える。Unity に読ませる道具を理由に添えて断る
if (mode === "pre-file") {
  const ti = input?.tool_input ?? {};
  const text = [ti.command, ti.file_path, ti.path, ti.pattern, ti.glob].filter((x) => typeof x === "string").join(" ");
  const m = /\.(anim|mat|controller|unity|prefab|asset|overrideController)\b/i.exec(text);
  // git の履歴を見るだけ（git log・show --stat など）は通す
  const gitOnly = input?.tool_name === "Bash" && /^\s*git\s+(log|show\s+--stat|status|diff\s+--stat)\b/.test(String(ti.command ?? ""));
  if (m && !gitOnly) {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason:
          `Unity のアセットのファイル（.${m[1]}）は直接読まないでください。Unity が使う値と違うことがあります。` +
          "表情の .anim は get_clip_values、.controller は read_animator、マテリアルは read_values の target material（テクスチャの欄も読めます）、" +
          "シーン・プレハブの値は read_values・get_inspector で読んでください。",
      },
    }));
  }
  process.exit(0);
}

if (!input?.transcript_path) process.exit(0);
const calls = toolCalls(input.transcript_path);
if (!calls) process.exit(0);

if (mode === "pre-upload") {
  const lastEdit = lastIndex(calls, (c) => EDIT_TOOLS.has(c.name));
  const lastAudit = lastIndex(calls, (c) => c.name === "audit_avatar");
  if (lastEdit >= 0 && lastAudit < lastEdit) {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason:
          "この会話でアバターを変えたあと、まだ audit_avatar で点検していません。audit_avatar を呼び、error があれば直してから、もう一度 upload_avatar を呼んでください。",
      },
    }));
  }
  process.exit(0);
}

if (mode === "stop") {
  // 一度止めたあとの終了は通す（同じ理由で何度も止めない）
  if (input.stop_hook_active) process.exit(0);
  const reasons = [];
  // この番で作った着脱だけを見る（前の番の分で、関係の無い返答を止めない）
  const toggleAt = lastIndex(calls, isToggleEdit);
  const lastToggle = toggleAt >= (calls.turnStart ?? 0) ? toggleAt : -1;
  if (lastToggle >= 0) {
    const measuredOff = calls.slice(lastToggle + 1).some(
      (c) => c.name === "check_clipping" && Array.isArray(c.input.without) && c.input.without.length > 0,
    );
    if (!measuredOff) {
      reasons.push(
        "着脱（Object Toggle）を作ったあと、脱いだ状態を測っていません。服の着脱なら、check_clipping を without にその服の物を入れて呼び、exposedHidden が 0 か（脱いだら細い・穴が見える所が無いか）を確かめてから答えてください（既定で脱いでいる服は with で着た状態も）。服ではない小物の切り替えなら、その旨を一言書いて終えてかまいません。",
      );
    }
  }
  const lastEdit = lastIndex(calls, (c) => EDIT_TOOLS.has(c.name));
  const lastAudit = lastIndex(calls, (c) => c.name === "audit_avatar");
  if (lastToggle >= 0 && lastEdit >= 0 && lastAudit < lastEdit) {
    reasons.push("着脱・メニューを変えたあと、audit_avatar で点検していません。点検して error があれば直してください。");
  }
  // ★日本語で頼まれたのに英語で答えた（2026-11-20 の試験。道具が断られたあと「I haven't changed anything…」）
  const ja = /[ぁ-んァ-ヶ一-龠]/;
  // 選択肢・カードの塊（```…```）は除いて、文の地の部分で日本語が少なければ英語の返答とみなす
  const prose = (calls.lastText ?? "").replace(/```[\s\S]*?```/g, "").replace(/`[^`]*`/g, "");
  const jaChars = (prose.match(/[ぁ-んァ-ヶ一-龠]/g) ?? []).length;
  const latin = (prose.match(/[A-Za-z]/g) ?? []).length;
  if (ja.test(calls.userText ?? "") && prose.length > 40 && jaChars < latin * 0.5) {
    reasons.push("利用者は日本語で書いています。返答を日本語で書き直してください（作業はやり直さなくてかまいません）。");
  }
  if (reasons.length) process.stdout.write(JSON.stringify({ decision: "block", reason: reasons.join("\n") }));
  process.exit(0);
}
