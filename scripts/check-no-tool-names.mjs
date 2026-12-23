#!/usr/bin/env node
/**
 * 特定のエディタ拡張の名前が、製品コードにベタ書きされていないかを検査する（D18）。
 *
 * この方針の出所はユーザーの言葉そのもの:
 *
 *   「独自実装するものは特定のツールだけに対応するものではなく
 *     グローバルに効く部分にして、無理なら全く別の形態を考える
 *     （例えば個別ツールに対応させる実装を拡張機能的に入れられるようにするとか）」
 *
 * 守るのが難しいのは、破るのが**その場では常に楽**だから。「NDMFのときだけ
 * こうする」と1行書けば目の前の問題は消える。消えるので、レビューでも
 * 「動いているから」で通ってしまう。だから人間の意志ではなく検査で止める。
 *
 * 個別ツールへの対応が本当に要るなら、コードに条件分岐を足すのではなく
 * `~/.unibridge/tool-data/` のデータ（D17）として外に出す。データなら
 * ユーザーが足せるし、unibridgeの版と独立に更新できる。
 *
 * **禁じるのは「振る舞い」であって「言及」ではない。**
 * 実測で分かったことをコメントに書く（「NDMFのbakeがこの経路で消える」等）のは
 * むしろ必要で、消すとコードが読めなくなる。だからコメント行は検査しない。
 * 見たいのは `if (typeName.StartsWith("nadena.dev"))` や
 * `ExecuteMenuItem("Tools/NDM Framework/...")` のような、**そのツールが在ることを
 * 前提に動く**コードのほうなので、コメントを除いた行だけを対象にする。
 *
 * 使い方:  node scripts/check-no-tool-names.mjs
 * 終了コード: 0 = 違反なし / 1 = 違反あり
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * 検査対象。**製品コードだけ**。
 * dev/ は設計文書、probe/ は実測用の使い捨てで、どちらも名指しして構わない
 */
const SCAN_DIRS = ["packages", "unity-editor", "scripts"];
const SCAN_EXTS = new Set([".ts", ".tsx", ".cs", ".mjs", ".js"]);

const SKIP_DIR_NAMES = new Set([
  "node_modules",
  ".next",
  "dist",
  "build",
  ".git",
  "dev", // 設計文書。ここでは名指ししてよい
]);

/** このファイル自身は、禁止語そのものを持つので当然除外する */
const SKIP_FILES = new Set([path.resolve(root, "scripts/check-no-tool-names.mjs")]);

/**
 * 禁止する語は **`tool-data/known-tools.json` から読む**（D18）。
 *
 * ここに直接書かないのは、この検査スクリプト自身が「特定ツールの知識を
 * コードに持つ」ことになってしまうから。ツールを足すときに触るのは
 * データ1箇所だけ、という形を検査器の側でも守る。
 *
 * 読むのは**配布元**（リポジトリの `tool-data/`）で、`~/.unibridge/tool-data/`
 * ではない。CIや他人のクローンでも同じ結果が出る必要があるため
 */
function loadForbidden() {
  const file = path.join(root, "tool-data", "known-tools.json");
  const data = JSON.parse(fs.readFileSync(file, "utf-8"));
  const out = [];
  for (const tool of data.tools ?? []) {
    for (const pattern of tool.patterns ?? []) {
      out.push({ re: new RegExp(pattern, "i"), label: tool.label ?? tool.id });
    }
  }
  if (out.length === 0) {
    throw new Error(`${file} からパターンを1つも読めませんでした`);
  }
  return out;
}

const FORBIDDEN = loadForbidden();

/**
 * 例外。ここに足すときは**理由を必ず書く**。
 * 「動かすために要る」は理由ではない（それは常に真なので何も選別しない）。
 *
 * `match` を付けた例外は、そのファイルの**その形の行だけ**を通す（ファイル全体は通さない）。
 * 行番号ではなく行の形で指すのは、行番号は編集のたびにずれるから。
 * Claude への説明文はテンプレート文字列の中にあり、行の後ろにコメントで印を付けられない
 * （付けると説明文に混ざる）ので、印ではなくここに書く。
 * `match` が1行も通さなくなった例外は、古い例外として失敗にする（例外が黙って広がらないように）
 *
 * データ（`tool-data/`）へ移さずに例外にしたものの共通の事情: `~/.unibridge/tool-data/` は
 * 初回に複製したあと**上書きしない**ので、unibridge の更新で直した中身が今の利用者に届かない。
 * unibridge と一緒に直していく説明文や確かめた型の一覧をデータにすると、古いまま固まる。
 */
const ALLOW = [
  {
    file: "packages/frontend/lib/i18n/ja.ts",
    why:
      "ユーザー向けの説明文。「QuestではlilToon等のシェーダーは通らない」のような" +
      "案内は、具体名を出さないと役に立たない。**分岐の条件には使っていない**",
  },
  {
    file: "packages/frontend/lib/i18n/en.ts",
    why: "同上（ja.ts の対訳）",
  },
  {
    file: "packages/backend/assistant/unibridge-mcp.mjs",
    match: /^\s*"|description: "|note: "/,
    why: "Claude に見せる道具の説明文と注意書き（文字列）。i18n と同じく、具体名を出さないと Claude がどの部品の話か分からない。分岐の条件には使っていない",
  },
  {
    file: "packages/backend/assistant/unibridge-mcp.mjs",
    match: /modularAvatarPreview/,
    why:
      "Unity（UnibridgeClipping.cs）が返す欄の名前を Claude へそのまま渡しているだけ。" +
      "欄の名前を変えると両側と記録が食い違う",
  },
  {
    file: "packages/backend/src/jobs/worker.ts",
    match: /console\.log\(/,
    why: "ログの文言。待った理由を読む人に伝えるため。分岐の条件には使っていない",
  },
  {
    file: "packages/frontend/lib/own-components.ts",
    match: /^\s*"nadena\.dev\.modular_avatar\.core\.\w+, nadena\.dev\.modular-avatar\.core": \{\},$/,
    why:
      "Unity の行を映して描いてよいと画面で確かめた型の一覧（OWN_MIRRORS）。Unity 本体や VRChat SDK の型と同じ並びの" +
      "表示の都合で、型の中身で分岐はしない。確かめた型が増えるたびに直すので、上書きしない tool-data に移すと届かなくなる",
  },
  {
    file: "unity-editor/UnibridgeAudit.cs",
    match: /nadena\.dev\.ndmf|NDMF/,
    why:
      "audit_avatar の「ビルドされる姿で点検する」は、非破壊ツールの焼き込みを呼ぶことそのもの。型は名前で探し、" +
      "入っていなければ焼かずに今のシーンを点検する（入っていないプロジェクトでも動く）。手順は reflection で呼ぶ API の形で、データで書けない",
  },
  {
    file: "unity-editor/UnibridgeClipping.cs",
    match: /"ModularAvatar(MergeArmature|ShapeChanger)"|modularAvatarPreview/,
    why:
      "体の突き抜けの点検で、衣装の根と、素体に効かせるシェイプキーの消し方を知るため。型は名前で探し、" +
      "無ければ衣装の手がかりが無いだけで点検は続く。中身（どの欄を読むか）が型ごとの読み方で、データで書けない",
  },
  {
    file: "unity-editor/UnibridgeTools.cs",
    match: /NdmfResetMenu = |NDMF のプレビュー|nadena\.dev\.ndmf\.preview/,
    why:
      "書き換えのあとに残る古いプレビューを作り直す。無ければメニューが無いだけで何もしない。" +
      "プレビューの型を探して状態を見る部分が reflection で、データで書けない",
  },
  {
    file: "unity-editor/UnibridgeUpload.cs",
    match: /KRT\.VRCQuestTools|VRCQuestTools がビルド/,
    why:
      "ビルドの中でシェーダーを変換する部品が付いていれば、変換前のシェーダーの指摘を数えない（数えるとモバイルに上げられない）。" +
      "型名をデータに出す道は backend からアップロードの引数に渡すことになり、アップロードの経路を変える危険に見合わないので見送った",
  },
  {
    file: "packages/backend/assistant/evals/run.mjs",
    match: /Enable Previews\|NDM Framework/,
    why:
      "評価用ハーネスが、変えさせる流し方で自動許可してよい安全な操作（プレビューを入れる）を見分けるため。" +
      "製品の振る舞いではなく、評価シナリオ側の許可判定で、データに移すと評価の前提が利用者環境で変わってしまう",
  },
  {
    file: "packages/frontend/app/components/HierarchyPanel.tsx",
    match: /FACEEMO_(LAUNCH_MENU|WINDOW_TYPE)|FaceEmo が、アバターの行/,
    why:
      "Unity 側（UnibridgeFaceEmoLaunch.cs）のメニュー名と、起動ボタンを出すか決める型名を映しているだけ。" +
      "両側で同じ文字列でないとボタンが繋がらず、型が無いプロジェクトではボタン自体が出ない",
  },
  {
    file: "unity-editor/UnibridgeFaceEmoLaunch.cs",
    match: /FaceEmoLaunchMenu = |Suzuryg\.FaceEmo\./,
    why:
      "選んだアバターで顔の表情の編集画面を開く機能そのもの。型は名前で探し、入っていなければメニューは押せない。" +
      "非公開の関数を順に呼ぶ手順が reflection で、データで書けない",
  },
  {
    file: "unity-editor/UnibridgeShapeChangerRender.cs",
    match: /"ModularAvatarShapeChanger"|NDMF が描く/,
    why:
      "シェイプキーの上書きを画面の描画に反映するため、型名で探して直列化された欄を読む。" +
      "無ければ一覧が空なだけで描画は続く。どの欄を読むかが型ごとの読み方で、データで書けない",
  },
  {
    file: "unity-editor/UnibridgeValues.cs",
    match: /ModularAvatar(Controls|ShapeChanger|ObjectToggle)|Modular Avatar (Shape Changer|Object Toggle)/,
    why:
      "値を上書きしている部品を controlledBy として返し、「書いたのに変わらない」を Claude が取り違えないようにする。" +
      "型は名前で探し、無ければ一覧が空なだけ。どの欄を読むかが型ごとの読み方で、データで書けない",
  },
];

for (const a of ALLOW) {
  if (!a.why || !a.why.trim()) throw new Error(`例外 ${a.file} に理由（why）がありません`);
}

/**
 * コメントだけの行か。
 *
 * 行全体がコメントの場合だけを落とす。`doThing(); // NDMFのため` のように
 * コードの後ろに付いた場合は**落とさない**（コード側が本体なので）。
 * ブロックコメントの途中行（` * ...`）も落とす
 */
function isCommentOnly(line) {
  const t = line.trim();
  return t.startsWith("//") || t.startsWith("*") || t.startsWith("/*");
}

function* walk(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIR_NAMES.has(e.name)) continue;
      yield* walk(full);
    } else if (SCAN_EXTS.has(path.extname(e.name))) {
      yield full;
    }
  }
}

const violations = [];
const usedAllows = new Set();

for (const dir of SCAN_DIRS) {
  for (const file of walk(path.join(root, dir))) {
    if (SKIP_FILES.has(path.resolve(file))) continue;
    const rel = path.relative(root, file);
    if (ALLOW.some((a) => a.file === rel && !a.match)) continue;
    const lineAllows = ALLOW.filter((a) => a.file === rel && a.match);

    const lines = fs.readFileSync(file, "utf-8").split(/\r?\n/);
    lines.forEach((line, i) => {
      if (isCommentOnly(line)) return;
      const allowed = lineAllows.find((a) => a.match.test(line));
      if (allowed) {
        // 例外の行でも、禁止語が無ければ「使われた」と数えない
        if (FORBIDDEN.some((f) => f.re.test(line))) usedAllows.add(allowed);
        return;
      }
      // 同じツールが複数のパターンで当たっても1件として数える
      const hit = new Set();
      for (const f of FORBIDDEN) {
        if (f.re.test(line) && !hit.has(f.label)) {
          hit.add(f.label);
          violations.push({ rel, line: i + 1, label: f.label, text: line.trim() });
        }
      }
    });
  }
}

const stale = ALLOW.filter((a) => a.match && !usedAllows.has(a));
if (stale.length > 0) {
  console.error("[check-no-tool-names] 1行も通していない例外があります。消すか、match を今の行に合わせてください:\n");
  for (const a of stale) console.error(`  ${a.file}  ${a.match}`);
  process.exit(1);
}

if (violations.length === 0) {
  console.log("[check-no-tool-names] OK - 製品コードに特定ツール名のベタ書きはありません");
  process.exit(0);
}

console.error(
  `[check-no-tool-names] 特定ツールの名前が製品コードに ${violations.length} 件あります。\n` +
    "個別ツールへの対応はコードの分岐ではなく ~/.unibridge/tool-data/ のデータで表現してください。\n"
);
for (const v of violations) {
  console.error(`  ${v.rel}:${v.line}  [${v.label}]`);
  console.error(`      ${v.text.slice(0, 160)}`);
}
process.exit(1);
