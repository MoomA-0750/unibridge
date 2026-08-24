import fs from "fs";
import path from "path";
import { z } from "zod";
import { config } from "../config.js";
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
  .refine((v) => v.includes(","), {
    message: 'typeId must be "Namespace.Type, AssemblyName"',
  });

const stepSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("add-component"),
    typeId: typeIdSchema,
  }),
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
  }),
  z.object({
    op: z.literal("run-menu-item"),
    menuPath: z.string().min(1),
    // 一覧を作った時のメソッド。**省略を許さない**（D24と同じ考え方）。
    // 許すと「パスさえ合っていれば何でも叩く」経路ができ、
    // パッケージ更新で同じ名前の別の処理を走らせる
    expectedMethod: z.string().min(1),
  }),
]);

const adapterSchema = z.object({
  // **必須**。未知の版は「読めなかった理由」として画面に出す（plan.md 5章）
  schemaVersion: z.literal(SUPPORTED_SCHEMA_VERSION),
  name: z.string().min(1).max(200),
  description: z.string().max(2000).default(""),
  // **必須**。`none` 以外は実行のたびに観測と突き合わせる（D26）
  writes: z.enum(["none", "scene", "assets"]),
  steps: z.array(stepSchema).min(1).max(64),
});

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

/** 1回の一覧要求のあいだ使い回す（ファイルを何度も読まないため） */
function loadCatalogs(): Catalogs {
  const types = readCatalog<ComponentTypeCatalog>("component-types.json");
  const menus = readCatalog<MenuItemCatalog>("menu-items.json");
  return {
    componentTypes: types ? new Set(types.types.map((t) => t.id)) : null,
    menuItems: menus ? new Map(menus.items.map((m) => [m.path, m.method])) : null,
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
): { line: number; column: number; approximate: boolean } {
  const lineCol = /line (\d+) column (\d+)/.exec(message);
  if (lineCol) {
    return { line: Number(lineCol[1]), column: Number(lineCol[2]), approximate: false };
  }

  const pos = /position (\d+)/.exec(message);
  if (pos) {
    const offset = Math.min(Number(pos[1]), raw.length);
    const before = raw.slice(0, offset);
    const line = before.split("\n").length;
    const column = offset - before.lastIndexOf("\n");
    return { line, column, approximate: false };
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
      return { line: raw.slice(0, at).split("\n").length, column: 0, approximate: true };
    }
  }

  return { line: 0, column: 0, approximate: false };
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
    errorLine: 0,
    errorColumn: 0,
    errorApproximate: false,
    parseMessage: "",
  };
}

function readOne(file: string, catalogs: Catalogs): ToolAdapterEntry {
  const id = path.basename(file, ".json");
  const entry = emptyEntry(id, path.basename(file));

  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf-8");
  } catch (e) {
    entry.state = "parse-error";
    entry.parseMessage = String(e);
    return entry;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const at = locateJsonError(raw, message);
    entry.state = "parse-error";
    entry.parseMessage = message;
    entry.errorLine = at.line;
    entry.errorColumn = at.column;
    entry.errorApproximate = at.approximate;
    return entry;
  }

  // 版だけ先に見る。**版が違う時に他のissueを並べない**——
  // 別の版のフィールドを今の版の目で読んだ文句が数十行出ても、
  // 本当の理由（版が違う）が埋もれるだけ
  const version = (parsed as { schemaVersion?: unknown })?.schemaVersion;
  if (typeof version === "number" && version !== SUPPORTED_SCHEMA_VERSION) {
    entry.state = "invalid";
    // ★**値ではなく旗で伝える。** `"schemaVersion": 0` は「版が違う」なのに
    //   値が0なので、値で判定する画面では**理由の無い行**になる
    entry.versionMismatch = true;
    entry.foundSchemaVersion = version;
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
    mode: config.unityDaemon.mode,
  };

  let files: string[];
  try {
    files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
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

/** 1件を引く。**実行の直前にもう一度読む**（一覧を見てから編集されているかもしれない） */
export function getToolAdapter(id: string): ToolAdapterEntry | null {
  // idをそのままパスに繋がない。`../` で外へ出られる
  if (!/^[A-Za-z0-9._-]+$/.test(id) || id.includes("..")) return null;
  const file = path.join(adaptersDir(), `${id}.json`);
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
  if (!entry || entry.steps.length === 0) return false;
  return stepsWriteScene(entry.steps);
}
