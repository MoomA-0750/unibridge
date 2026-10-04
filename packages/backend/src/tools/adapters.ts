import fs from "fs";
import path from "path";
import { z } from "zod";
import { config } from "../config.js";
import { getWantedMode } from "../unity/daemon.js";
import { ensureToolData, toolDataDir } from "./tool-data.js";
import type {
  ComponentTypeCatalog,
  MenuItemCatalog,
  ToolAdapterCatalog,
  ToolAdapterEntry,
  ToolAdapterIssue,
  ToolAdapterRef,
  ToolAdapterStep,
  ToolAdapterWrites,
} from "@unibridge/shared";

// ---------------------------------------------------------------------------
// ツールのレシピを読む（L4。plan.md 5章）
//
// レシピは **既存プリミティブの呼び出しの並び**でしかない。ここが読んで検証し、
// 固定shapeの命令列に正規化するところまでを担い、**Unity側のコードは1行も増えない**。
//
// このファイルは「レシピという入れ物」だけを知っていて、**どのツールのための
// レシピなのかは知らない**。ツール名が出てくるのはデータ（JSON）の中だけで、
// ここには1つも書かれていない——それが `pnpm check:tool-names` の守っている線。
//
// ★**読めなかったものを黙って落とさない**（plan.md 5章）。
//   レシピを書くのはユーザー本人で、しかも**書いた本人が唯一のデバッガ**。
//   「解決できないものは一覧に出さない」実装にすると、typo 1つで
//   レシピが画面から消え、消えたことにすら気づけない。だから4つの状態
//   （`ok` / `unresolved` / `invalid` / `parse-error`）すべてを返す。
// ---------------------------------------------------------------------------

/**
 * このunibridgeが読めるレシピの版。
 *
 * **未知の版を「たぶん読める」で通さない。** 版が違うということは
 * 書き手が別の意味でフィールドを使っているということで、
 * 黙って解釈すると**頼んでいない場所に書き込む**ことになる。
 */
export const SUPPORTED_SCHEMA_VERSION = 1;

/** レシピの置き場。`~/.unibridge/tool-data/adapters/` */
export function adaptersDir(): string {
  return path.join(toolDataDir(), "adapters");
}

// ---------------------------------------------------------------------------
// スキーマ
// ---------------------------------------------------------------------------

const typeIdSchema = z
  .string()
  .min(1)
  // **単純名は受け付けない**（`"Ns.Type, Asm"` の形）。単純名が衝突している
  // Componentが3組7件あり、先勝ちで引くと別のツールの型を掴む（findings F6）
  //
  // ★**「カンマを含む」だけでは足りない**（レビュー指摘7）。`","` の1文字でも
  //   通っていて、カタログを作る前は `unverified` → `state: "ok"` になるので
  //   **明らかに壊れたtypeIdが実行に進んでいた**。Unity側が名乗る形は
  //   `FullName + ", " + Assembly.GetName().Name`（`UnibridgeCatalog.cs`）で
  //   カンマは1つだけなので、**両側が空でないカンマ1つ**まで絞る
  .refine((v) => {
    const parts = v.split(",");
    return parts.length === 2 && parts[0].trim().length > 0 && parts[1].trim().length > 0;
  }, {
    message: 'typeId must be "Namespace.Type, AssemblyName" (exactly one comma, neither side empty)',
  });

/**
 * ★**知らないキーは捨てずに断る**（`.strict()`）。
 *
 * 既定のzodは知らないキーを**黙って落とす**。必須キーの打ち間違いは
 * 「この項目がありません」になるので気づけるが、**存在しないキーを
 * 足した場合は何も起きない**——`"optional": true` や `"continueOnError": true`
 * のような、書いた人が「効いている」と思っている指定が、
 * 一行の警告も無く無視される。レシピは他人のプロジェクトを書き換えるものなので、
 * **「書いたのに効かない」を静かに通す方が危ない**。
 *
 * 2026-08-25時点で存在するレシピは1本だけで、未知のキーは持っていない
 * （`tool-data/adapters/ma-merge-animator-common.json`）。
 * 「今あるレシピが無効になる」という積み残しの前提は、数えたら外れていた。
 */
const stepSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("add-component"),
    typeId: typeIdSchema,
  }).strict(),
  z.object({
    op: z.literal("set-property"),
    // ★**同じレシピの中の `add-component` ステップしか指せない。**
    //   「型で既存のコンポーネントを指す」形をわざと入れていない:
    //   `[DisallowMultipleComponent]` は普遍ではないので、同じ型が2つ
    //   付いている時に型で指すと**どちらか分からない**。先頭を選ぶ実装にすると
    //   plan.md「絶対に守ること」7の「別のコンポーネントに書き込む」を静かに踏む
    componentFromStep: z.number().int().min(0),
    path: z.string().min(1),
    type: z.string().min(1),
    value: z.string(),
  }).strict(),
  z.object({
    op: z.literal("run-menu-item"),
    menuPath: z.string().min(1),
    // 一覧を作った時のメソッド。**省略を許さない**（D24と同じ考え方）。
    // 許すと「パスさえ合っていれば何でも叩く」経路ができ、
    // パッケージ更新で同じ名前の別の処理を走らせる
    expectedMethod: z.string().min(1),
  }).strict(),
]);

const adapterSchema = z.object({
  // **必須**。未知の版は「読めなかった理由」として画面に出す（plan.md 5章）
  schemaVersion: z.literal(SUPPORTED_SCHEMA_VERSION),
  name: z.string().min(1).max(200),
  description: z.string().max(2000).default(""),
  // **必須**。`none` 以外は実行のたびに観測と突き合わせる（D26）
  writes: z.enum(["none", "scene", "assets"]),
  steps: z.array(stepSchema).min(1).max(64),
}).strict();

// ---------------------------------------------------------------------------
// 申告（`writes`）の下限
// ---------------------------------------------------------------------------

const WRITES_RANK: Record<ToolAdapterWrites, number> = { none: 0, scene: 1, assets: 2 };

/**
 * ステップの顔ぶれから決まる**申告の下限**。
 *
 * - `add-component` / `set-property` … Unity側が `SaveScene` する（`UnibridgeComponents.cs`）
 *   ので、最低でも `scene`
 * - `run-menu-item` … **何をするか分からない**。実測では bake が
 *   `Assets/ZZZ_GeneratedAssets` を作った（findings F3）ので `assets` に倒す
 *
 * **上回る申告は許す**（広めに申告するのは安全側）。下回っていたら `invalid`。
 */
function minimumWrites(steps: ToolAdapterStep[]): ToolAdapterWrites {
  let min: ToolAdapterWrites = "none";
  for (const step of steps) {
    const need: ToolAdapterWrites = step.op === "run-menu-item" ? "assets" : "scene";
    if (WRITES_RANK[need] > WRITES_RANK[min]) min = need;
  }
  return min;
}

// ---------------------------------------------------------------------------
// 断った理由を**訳せる形**にする（F38-5）
//
// ★ここが `{path, message}` だけを返していたので、レシピを断った理由が
//   **英語のまま**日本語の画面に出ていた（`steps / Required` や
//   `declared "scene" but the steps need at least "assets"`）。
//   `api-errors.ts` と同じやり方——**コードと値を返し、訳すのはfrontend**——に揃える。
//   英語の `message` も一緒に返す（frontendがそのコードを知らないときの落ちどころ）。
//
// zodのissueは種類がたくさんあるが、**レシピのスキーマで実際に出るもの**だけを
// 訳す。知らない種類は `tool_adapter_issue_shape` に集めて、zodの英文を
// 中に入れて出す（訳せていないことを隠すより、英語でも中身を見せる方がまし）。
// ---------------------------------------------------------------------------

/** zodのissueを、訳せるコードに割り当てる */
function issueFromZod(issue: z.ZodIssue): ToolAdapterIssue {
  const path = issue.path.join(".");
  const base = { path, message: issue.message };

  switch (issue.code) {
    case "invalid_type":
      // **「無い」と「型が違う」を分ける。** 直し方が違う（書き足す／書き直す）
      return issue.received === "undefined"
        ? { ...base, code: "tool_adapter_issue_required", params: {} }
        : {
            ...base,
            code: "tool_adapter_issue_type",
            params: { expected: String(issue.expected), received: String(issue.received) },
          };
    case "invalid_literal":
      return {
        ...base,
        code: "tool_adapter_issue_literal",
        params: { expected: JSON.stringify(issue.expected) },
      };
    case "invalid_enum_value":
      return {
        ...base,
        code: "tool_adapter_issue_enum",
        params: { options: issue.options.join(" / "), received: String(issue.received) },
      };
    case "invalid_union_discriminator":
      return {
        ...base,
        code: "tool_adapter_issue_op",
        params: { options: issue.options.map(String).join(" / ") },
      };
    case "too_small":
      return {
        ...base,
        code: "tool_adapter_issue_too_small",
        params: { minimum: String(issue.minimum) },
      };
    case "too_big":
      return {
        ...base,
        code: "tool_adapter_issue_too_big",
        params: { maximum: String(issue.maximum) },
      };
    case "unrecognized_keys":
      // ★`default` に落とすと zod の英文がそのまま画面に出る（F38-5と同じ穴）。
      //   **どのキーが余計なのか**まで出さないと、直す場所が分からない
      return {
        ...base,
        code: "tool_adapter_issue_unknown_key",
        params: { keys: issue.keys.join(" / ") },
      };
    case "custom":
      // このスキーマの `custom` は `typeId` の `refine` だけ（"Ns.Type, Asm" の形）
      return { ...base, code: "tool_adapter_issue_type_id", params: {} };
    default:
      return { ...base, code: "tool_adapter_issue_shape", params: { detail: issue.message } };
  }
}

/** そのレシピがシーンを書き換えるか（履歴の控えを取るかの判断に使う） */
export function stepsWriteScene(steps: ToolAdapterStep[]): boolean {
  return steps.some((s) => s.op !== "run-menu-item");
}

// ---------------------------------------------------------------------------
// カタログとの突き合わせ
// ---------------------------------------------------------------------------

/**
 * カタログを読む。**無ければ null**（＝まだ一度もUnityを起こしていない）。
 *
 * ★nullと「空の一覧」を混同しないこと。前者は「確かめていない」、
 *   後者は「確かめたうえで無い」。画面に出す言葉が変わる
 */
function readCatalog<T>(fileName: string): T | null {
  const file = path.join(config.screenshotDir, fileName);
  try {
    return JSON.parse(fs.readFileSync(file, "utf-8")) as T;
  } catch {
    return null;
  }
}

type Catalogs = {
  componentTypes: Set<string> | null;
  menuItems: Map<string, string> | null;
};

/**
 * 1回の一覧要求のあいだ使い回す（ファイルを何度も読まないため）。
 *
 * ★**中身の形まで確かめる**（レビュー指摘2）。`readCatalog` は壊れたJSONを
 *   nullに落とすが、**JSONとしては正しいが形が違う**もの
 *   （`{"ok":false,"error":"…"}`、`{}`、別の版の形式、ユーザーが手で置いたもの）は
 *   素通りして `types.map` で落ちていた。実測: `TypeError: Cannot read
 *   properties of undefined (reading 'map')` が routes まで抜けて500になり、
 *   **レシピが画面から1件残らず消える**。原因はカタログ側なのに、
 *   ユーザーはレシピを疑うことになる。
 *
 *   形が違うものは「確かめていない」（null）として扱う。**「無い」と言うより
 *   正しい**——実際、確かめられていないのだから。
 */
function loadCatalogs(): Catalogs {
  const types = readCatalog<ComponentTypeCatalog>("component-types.json");
  const menus = readCatalog<MenuItemCatalog>("menu-items.json");
  const typeList = Array.isArray(types?.types) ? types.types : null;
  const menuList = Array.isArray(menus?.items) ? menus.items : null;
  return {
    componentTypes: typeList
      ? new Set(typeList.map((t) => String(t?.id ?? "")).filter((id) => id.length > 0))
      : null,
    menuItems: menuList
      ? new Map(
          menuList
            .filter((m) => typeof m?.path === "string" && typeof m?.method === "string")
            .map((m) => [m.path, m.method])
        )
      : null,
  };
}

/**
 * ステップが参照している識別子を、カタログと突き合わせる。
 *
 * ★**カタログが無いことを「見つからない」と言わない。**
 *   `component-types.json` をまだ作っていない状態で「型がありません」と出すのは
 *   嘘で、ユーザーはレシピのtypoを疑って延々探すことになる。
 *   `unverified` に落として、画面には「確かめていません」と出させる
 */
function resolveRefs(steps: ToolAdapterStep[], catalogs: Catalogs): ToolAdapterRef[] {
  const refs: ToolAdapterRef[] = [];

  steps.forEach((step, index) => {
    if (step.op === "add-component") {
      refs.push({
        step: index,
        kind: "component-type",
        id: step.typeId,
        state: !catalogs.componentTypes
          ? "unverified"
          : catalogs.componentTypes.has(step.typeId)
            ? "found"
            : "not-found",
      });
      return;
    }
    if (step.op === "run-menu-item") {
      // **パスだけでなくメソッドまで一致して初めて `found`。**
      // パスが同じでも中身が別のメソッドに差し替わっていることがある
      // （パッケージ更新。D24と同じ罠）
      const method = catalogs.menuItems?.get(step.menuPath);
      refs.push({
        step: index,
        kind: "menu-item",
        id: step.menuPath,
        state: !catalogs.menuItems
          ? "unverified"
          : method === step.expectedMethod
            ? "found"
            : "not-found",
      });
    }
  });

  return refs;
}

// ---------------------------------------------------------------------------
// 壊れたJSONの位置
// ---------------------------------------------------------------------------

/**
 * `JSON.parse` の例外から行・列を拾う。
 *
 * V8のメッセージは版によって `at position 123` だったり
 * `at line 4 column 7 (position 123)` だったりする。**両方見る**。
 * 拾えなければ0を返す（**でっち上げない**——嘘の行番号は無い方がまし）。
 */
function locateJsonError(
  raw: string,
  message: string
): { line: number; lineEnd: number; column: number; approximate: boolean } {
  // ★**アンカーする。** ここを素の `/position (\d+)/` にしていたら、
  //   **ファイル本文に入っている数字**を拾って位置として断定する。
  //   実測: `["position 12",tru]` は、短いのでV8がファイル全体を文面に埋め込み、
  //   本文の `12` を位置として `approximate: false` で返していた（レビュー指摘11）。
  //   V8の言い方は `… in JSON at position 53 (line 4 column 1)` で固定なので、
  //   **前置きごと**照合すれば本文とは衝突しない
  const lineCol = /in JSON at position \d+ \(line (\d+) column (\d+)\)/.exec(message);
  if (lineCol) {
    const line = Number(lineCol[1]);
    return { line, lineEnd: line, column: Number(lineCol[2]), approximate: false };
  }

  const pos = /in JSON at position (\d+)/.exec(message);
  if (pos) {
    const offset = Math.min(Number(pos[1]), raw.length);
    const before = raw.slice(0, offset);
    const line = before.split("\n").length;
    const column = offset - before.lastIndexOf("\n");
    return { line, lineEnd: line, column, approximate: false };
  }

  // ★V8のメッセージには**位置を言わない種類がある**（F38-8で実測）。
  //   `Unexpected token ']', ..."ule" },\n  ]\n}" is not valid JSON` の形で、
  //   **レシピで最も踏みやすい「配列の末尾カンマ」がこちら側**だった。
  //   ただしこの文面には**元のファイルの抜粋がそのまま入っている**ので、
  //   その抜粋を探せば場所は分かる。V8が抜粋の窓をどう取るかには依らない。
  //   **列は言わない**（抜粋の中のどこで落ちたかまでは分からないため。
  //   分からないものをでっち上げるより、行だけ言う方がまし）
  const quoted = /^Unexpected token .+?, (.*) is not valid JSON$/s.exec(message);
  if (quoted?.[1]) {
    const excerpt = quoted[1]
      .replace(/^\.\.\./, "")
      .replace(/\.\.\.$/, "")
      .replace(/^"/, "")
      .replace(/"$/, "");
    const at = excerpt.length > 0 ? raw.indexOf(excerpt) : -1;
    if (at >= 0) {
      // ★**窓の端を「その1行」として言わない。** 抜粋は誤りを**跨ぐ**窓なので、
      //   先頭で数えれば1行手前、末尾で数えれば1行後ろを指す
      //   （実測: `]` が8行目のファイルで、先頭なら7・末尾なら9）。
      //   どちらも嘘になるので、**分かっているとおり範囲で返す**。
      //   直したい文字（末尾カンマなど）は落ちた場所の少し手前にあることが多く、
      //   範囲ならそれも含まれる
      const line = raw.slice(0, at).split("\n").length;
      const lineEnd = raw.slice(0, at + excerpt.length).split("\n").length;
      return { line, lineEnd, column: 0, approximate: true };
    }
  }

  return { line: 0, lineEnd: 0, column: 0, approximate: false };
}

// ---------------------------------------------------------------------------
// 1件を読む
// ---------------------------------------------------------------------------

function emptyEntry(id: string, file: string): ToolAdapterEntry {
  return {
    id,
    file,
    state: "invalid",
    name: "",
    description: "",
    writes: "none",
    steps: [],
    refs: [],
    unverifiedCount: 0,
    issues: [],
    versionMismatch: false,
    foundSchemaVersion: 0,
    foundSchemaVersionText: "",
    errorLine: 0,
    errorLineEnd: 0,
    errorColumn: 0,
    errorApproximate: false,
    readError: false,
    parseMessage: "",
  };
}

function readOne(file: string, catalogs: Catalogs): ToolAdapterEntry {
  const id = path.basename(file, path.extname(file));
  const entry = emptyEntry(id, path.basename(file));

  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf-8");
  } catch (e) {
    // ★**「読めなかった」を「JSONが壊れている」と言わない**（レビュー指摘4）。
    //   権限が無い・ディレクトリだった・リンクが循環している場合、
    //   JSONは1文字も読んでいないのに画面には「JSONが壊れています」と出て、
    //   ユーザーはエディタで赤線を探し続けることになる。
    //   ディレクトリ側では既にENOENTとそれ以外を分けているのに、
    //   ファイル側では分けていなかった（同じファイルの中の不整合）
    entry.state = "parse-error";
    entry.readError = true;
    entry.parseMessage = e instanceof Error ? e.message : String(e);
    return entry;
  }

  // ★**BOMを剥がす**（レビュー指摘9）。Windowsのメモ帳・PowerShellの `Out-File`
  //   などが付ける。剥がさないと `Unexpected token '\uFEFF'` になり、
  //   **目に見えない文字**についての英語エラーが出る。1行目を見ても何も
  //   間違っていないので、書いた本人が唯一のデバッガという前提では詰む
  if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const at = locateJsonError(raw, message);
    entry.state = "parse-error";
    entry.parseMessage = message;
    entry.errorLine = at.line;
    entry.errorLineEnd = at.lineEnd;
    entry.errorColumn = at.column;
    entry.errorApproximate = at.approximate;
    return entry;
  }

  // 版だけ先に見る。**版が違う時に他のissueを並べない**——
  // 別の版のフィールドを今の版の目で読んだ文句が数十行出ても、
  // 本当の理由（版が違う）が埋もれるだけ
  //
  // ★**数値のときだけ見ていた**（レビュー指摘6）。`"schemaVersion": "2"` と
  //   引用符付きで書くのは手書きJSONのよくあるtypoなのに、先読みを素通りして
  //   `versionMismatch` が立たず、画面は版違いの文言に入らなかった。
  //   **型を問わず「1でない値が書いてある」なら版違い**として扱う
  const hasVersion =
    typeof parsed === "object" && parsed !== null && "schemaVersion" in parsed;
  const version = (parsed as { schemaVersion?: unknown })?.schemaVersion;

  // ★**「書いていない」と「違う版を書いた」を分ける**（レビュー指摘6）。
  //   zodの `z.literal` は欠けているものも「値が違う」として扱うので、
  //   放っておくと `schemaVersion` が無いレシピに「1であるべきです」と出る。
  //   このファイルは `invalid_type` で「無い／型が違う」を分けているのに、
  //   **いちばん最初に書くフィールドにだけ効いていなかった**
  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && !hasVersion) {
    entry.state = "invalid";
    entry.issues = [
      {
        path: "schemaVersion",
        code: "tool_adapter_issue_required",
        params: {},
        message: "This field is missing.",
      },
    ];
    return entry;
  }

  if (hasVersion && version !== SUPPORTED_SCHEMA_VERSION) {
    entry.state = "invalid";
    // ★**値ではなく旗で伝える。** `"schemaVersion": 0` は「版が違う」なのに
    //   値が0なので、値で判定する画面では**理由の無い行**になる
    entry.versionMismatch = true;
    // 数値でないこともある（`"2"` など）。**画面には書いてあったものをそのまま見せる**
    entry.foundSchemaVersion = typeof version === "number" ? version : 0;
    entry.foundSchemaVersionText =
      typeof version === "string" ? JSON.stringify(version) : String(version);
    return entry;
  }

  const result = adapterSchema.safeParse(parsed);
  if (!result.success) {
    entry.state = "invalid";
    entry.issues = result.error.issues.map(issueFromZod);
    // **理由が1件も無い行を作らない。** ここが空になる道は無いはずだが、
    // 空のまま返すと画面には名前と「書き方が違います」だけが出て、
    // どこを直せばいいのか分からない行になる（このパネルが避けたい形そのもの）
    if (entry.issues.length === 0) {
      entry.issues = [
        {
          path: "",
          code: "tool_adapter_issue_shape",
          params: { detail: "unknown" },
          message: "does not match the expected shape",
        },
      ];
    }
    return entry;
  }

  const data = result.data;
  entry.name = data.name;
  entry.description = data.description;
  entry.writes = data.writes;
  entry.steps = data.steps;

  // --- 形は通った。中身の整合を見る -------------------------------------

  const issues: ToolAdapterIssue[] = [];

  // `componentFromStep` は**自分より前の `add-component`** しか指せない。
  // 後ろを指せると「まだ足していないものに書き込む」レシピが書けてしまう
  data.steps.forEach((step, index) => {
    if (step.op !== "set-property") return;
    const target = data.steps[step.componentFromStep];
    if (step.componentFromStep >= index || !target || target.op !== "add-component") {
      issues.push({
        path: `steps.${index}.componentFromStep`,
        code: "tool_adapter_issue_component_from_step",
        // **ステップ番号は1始まりに揃える**（画面の見出しと食い違わせない。F36で直した線）
        params: { step: index + 1, got: step.componentFromStep },
        message:
          `must point at an earlier "add-component" step ` +
          `(got ${step.componentFromStep})`,
      });
    }
  });

  // 申告が中身を下回っていないか
  const min = minimumWrites(data.steps);
  if (WRITES_RANK[data.writes] < WRITES_RANK[min]) {
    issues.push({
      path: "writes",
      code: "tool_adapter_issue_writes",
      params: { declared: data.writes, needed: min },
      message: `declared "${data.writes}" but the steps need at least "${min}"`,
    });
  }

  if (issues.length > 0) {
    entry.state = "invalid";
    entry.issues = issues;
    return entry;
  }

  entry.refs = resolveRefs(data.steps, catalogs);
  entry.unverifiedCount = entry.refs.filter((r) => r.state === "unverified").length;
  entry.state = entry.refs.some((r) => r.state === "not-found") ? "unresolved" : "ok";
  return entry;
}

// ---------------------------------------------------------------------------
// 公開する2つ
// ---------------------------------------------------------------------------

/**
 * 一覧。**リクエストのたびに読み直す。**
 *
 * キャッシュしないのは、ここが**ユーザーが手で編集するファイル**だから。
 * 直したのに画面が古いままだと、直っていないのかbackendが古いのか分からず、
 * 「とりあえず再起動」が手順になる。数十件のJSONを読む程度の重さでしかない
 */
export function listToolAdapters(): ToolAdapterCatalog {
  ensureToolData();
  const dir = adaptersDir();
  const base: ToolAdapterCatalog = {
    ok: true,
    error: "",
    dir,
    adapters: [],
    supportedSchemaVersion: SUPPORTED_SCHEMA_VERSION,
    mode: getWantedMode(),
  };

  let files: string[];
  try {
    files = fs
      .readdirSync(dir)
      // ★**大文字小文字を区別しない**（レビュー指摘5）。`.JSON` で保存された
      //   ファイルが、一覧にも `invalid` にも出ずに**完全に無音で消えていた**——
      //   このモジュールがいちばん避けたい形（消えたことにすら気づけない）
      .filter((f) => f.toLowerCase().endsWith(".json"))
      .sort();
  } catch (e) {
    // ★**「まだ無い」と「読めない」を分ける。**
    //   ディレクトリが無いのは異常ではない（まだ誰もレシピを置いていない）ので
    //   空の一覧を返す。**それ以外**（権限・I/O）は読めていないだけなので、
    //   まとめて「まだありません」と出すと、レシピが入っているのに
    //   「1つも置いていない」と言われることになる
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return base;
    return { ...base, ok: false, error: String(e) };
  }

  const catalogs = loadCatalogs();
  base.adapters = files.map((f) => readOne(path.join(dir, f), catalogs));
  return base;
}

/**
 * idが置き場の中の1ファイルを指しているか。
 *
 * ★**文字種のホワイトリストで縛らない**（レビュー指摘1）。
 *   以前は `/^[A-Za-z0-9._-]+$/` だったので、
 *   **日本語のファイル名・空白入りのファイル名が実行できなかった**——
 *   しかも一覧には `state: "ok"` で出るので、
 *   **目の前に映っているレシピに「見つかりません」と言う**形になっていた。
 *   idはファイル名そのもの（宣言）なのに、ファイル名に隠れた制約を課していた。
 *
 *   守りたいのは「置き場の外へ出られないこと」だけなので、それを直接見る:
 *   区切り文字を含まないこと＋繋いだ先が置き場の直下であること。
 *   `..` も `/` も `\` も、この2つで落ちる。
 */
function resolveAdapterFile(id: string): string | null {
  if (id.length === 0 || id.length > 200) return null;
  // 区切りと、パスとして特別な意味を持つものを弾く（`.` 単体・`..` を含む）
  if (id.includes("/") || id.includes("\\") || id.includes("\0")) return null;
  if (id === "." || id === ".." || id.startsWith("..")) return null;

  const dir = adaptersDir();
  const file = path.resolve(dir, `${id}.json`);
  // **繋いだ結果が置き場の直下でなければ拒む**（記号の並びを数えるより確実）
  if (path.dirname(file) !== path.resolve(dir)) return null;
  return file;
}

/** 1件を引く。**実行の直前にもう一度読む**（一覧を見てから編集されているかもしれない） */
export function getToolAdapter(id: string): ToolAdapterEntry | null {
  // ★一覧を先に開いていなくても引けるようにする（レビュー指摘12）。
  //   置き場を作るのが `listToolAdapters` 側にしか無かったので、
  //   起動直後にAPIを直に叩くと**配布レシピすら「見つかりません」**になっていた
  ensureToolData();
  const file = resolveAdapterFile(id);
  if (!file) return null;
  if (!fs.existsSync(file)) return null;
  return readOne(file, loadCatalogs());
}

/**
 * そのレシピがシーンを書き換えるか（履歴が控えを取るかの判断）。
 *
 * ★**`run-menu-item` だけのレシピでは控えを取らない。** メニュー実行は
 *   シーンを保存しないので、控えても前後のsha256が同じ記録が並ぶだけで、
 *   しかも `Assets` の生成物は戻せない。**戻せないものを「戻せる」棚に
 *   置くことになる**（`menus/outcomes.ts` の頭に同じ判断が書いてある）
 */
export function adapterWritesScene(id: string): boolean {
  const entry = getToolAdapter(id);
  // ★**読めなかったら控えを取る側に倒す**（レビュー指摘3）。
  //   以前は `false`（控えを取らない）に倒していたが、ここが呼ばれるのは
  //   **これから書き込む直前**で、しかも実行器は同じファイルを別途もう一度読む。
  //   ユーザーがちょうど保存中でこちらだけが読めなかった場合、
  //   **巻き戻せない実行が1回できあがる**。
  //   余計に控えを取っても、前後のsha256が同じ記録が1件増えるだけで済む
  if (!entry) return true;
  // 形が通っていない（`invalid` / `parse-error`）ものは `steps` を根拠にしない
  if (entry.state !== "ok" && entry.state !== "unresolved") return true;
  if (entry.steps.length === 0) return true;
  return stepsWriteScene(entry.steps);
}
