import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { reportLog } from "../logs/bus.js";

// ---------------------------------------------------------------------------
// Unity側スクリプト（UnibridgeTools.cs ほか）の配置
//
// **これらは独立した成果物ではなく backend の一部**。デーモンのHTTPプロトコルも
// `-executeMethod` で呼ぶメソッド名も、TypeScript側とC#側の両方に書かれているので、
// 2つは常に同じ版でなければならない。
//
// 以前は「人間がプロジェクトごとに手でコピーする」運用だったが、実際には
// 3通りの壊れ方が全部出た:
//
//   - コピーし忘れ            → Unity操作が全部できない（原因はUnityのログにしか出ない）
//   - 古いコピーが残る        → 931行の版のまま。後から足した操作だけが失敗する
//   - アバターのリポジトリに入る → 消えない差分になり、リモートにも載る
//
// スクリプトにバージョン表記は無いので、古いかどうかは中身を突き合わせるしかない。
// 人間の手作業では版を合わせられないと判断し、backendが配置と更新を持つことにした。
// ---------------------------------------------------------------------------

/** 配置するファイル。Uploadが無くてもUnity操作自体はできる（アップロードだけ不可） */
export const EDITOR_SCRIPTS = [
  "UnibridgeTools.cs",
  "UnibridgeErrors.cs",
  "UnibridgeCatalog.cs",
  "UnibridgeComponents.cs",
  "UnibridgeMenus.cs",
  "UnibridgeWindows.cs",
  "UnibridgeImgui.cs",
  "UnibridgeVirtualWindows.cs",
  "UnibridgeDialogWindow.cs",
  "UnibridgeMenuWindow.cs",
  "UnibridgeUpload.cs",
  "UnibridgePreview.cs",
  "UnibridgeFrameStream.cs",
  "UnibridgeAnimation.cs",
  "UnibridgeClipPreview.cs",
  "UnibridgeTexturePreview.cs",
  "UnibridgeClipping.cs",
  "UnibridgeShapeChangerRender.cs",
  "UnibridgeFit.cs",
  "UnibridgeAudit.cs",
  "UnibridgeValues.cs",
  "UnibridgeSceneVisibility.cs",
  "UnibridgeFaceEmoLaunch.cs",
  "UnibridgeConsole.cs",
  "UnibridgeAnimationEdit.cs",
  "UnibridgeAnimatorEdit.cs",
  "UnibridgeGizmos.cs",
  "UnibridgeAnimationScrub.cs",
  "UnibridgeGameInput.cs",
] as const;
export type EditorScriptName = (typeof EDITOR_SCRIPTS)[number];

/**
 * Unity操作の本体。**同じ partial class を分けて書いたもの**なので、
 * 1本でも欠けると残りもコンパイルが通らない（一部の操作だけ失敗、にはならない）。
 * アップロード専用の `UnibridgeUpload.cs` だけは独立していて、無くても操作はできる。
 */
export const OPERATION_SCRIPTS = EDITOR_SCRIPTS.filter(
  (n) => n !== "UnibridgeUpload.cs"
) as readonly EditorScriptName[];

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * 配布元（このリポジトリ直下の `unity-editor/`）。
 * `src/projects/` からも `dist/projects/` からも同じ深さでリポジトリ直下に届く
 */
function sourceDir(): string {
  return path.resolve(__dirname, "..", "..", "..", "..", "unity-editor");
}

/** プロジェクト側の配置先 */
export function destPath(projectPath: string, name: EditorScriptName): string {
  return path.join(projectPath, "Assets", "Editor", name);
}

// ---------------------------------------------------------------------------
// 配布元の読み込み（mtimeが変わるまで使い回す）
//
// プロジェクト一覧を出すたびに全プロジェクト×2本を突き合わせるため、
// 配布元を毎回読み直すと無駄が出る（1本151KB）
// ---------------------------------------------------------------------------

type CachedSource = { mtimeMs: number; content: Buffer };
const sourceCache = new Map<EditorScriptName, CachedSource>();

/** 配布元の中身。配布元が無い場合は null（開発中のリポジトリ構成が違う等） */
function readSource(name: EditorScriptName): Buffer | null {
  const p = path.join(sourceDir(), name);
  try {
    const st = fs.statSync(p);
    const cached = sourceCache.get(name);
    if (cached && cached.mtimeMs === st.mtimeMs) return cached.content;

    const content = fs.readFileSync(p);
    sourceCache.set(name, { mtimeMs: st.mtimeMs, content });
    return content;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 突き合わせ
// ---------------------------------------------------------------------------

export type ScriptState =
  /** 配置済みで、配布元と同じ中身 */
  | "up-to-date"
  /** 置かれていない */
  | "missing"
  /** 置かれているが配布元と違う（古いコピー） */
  | "stale"
  /** 配布元が見つからないので判断できない */
  | "no-source";

/**
 * 突き合わせた結果の控え（置いた先の大きさ・更新時刻と配布元の中身が同じなら、読み直さない）。
 * ★一覧（GET /api/projects）のたびに、プロジェクトの数 × 25 本（約 1MB）を同期で読んでいた
 *   （2026-11-15、/api/perf で測ったら 1 回の一覧で 550 回の readFileSync）
 */
const stateMemo = new Map<string, { size: number; mtimeMs: number; source: Buffer; state: ScriptState }>();

export function scriptState(projectPath: string, name: EditorScriptName): ScriptState {
  const source = readSource(name);
  if (!source) return "no-source";

  const dest = destPath(projectPath, name);
  let st: fs.Stats;
  try {
    st = fs.statSync(dest);
  } catch {
    stateMemo.delete(dest);
    return "missing";
  }
  const memo = stateMemo.get(dest);
  if (memo && memo.size === st.size && memo.mtimeMs === st.mtimeMs && memo.source === source) return memo.state;

  let placed: Buffer;
  try {
    placed = fs.readFileSync(dest);
  } catch {
    return "missing";
  }
  const state: ScriptState = placed.equals(source) ? "up-to-date" : "stale";
  stateMemo.set(dest, { size: st.size, mtimeMs: st.mtimeMs, source, state });
  return state;
}

/**
 * 配置を書き換えた回数。読み直しの使い回し（`readScriptStates` と常駐の版）を捨てる合図
 */
export let editorScriptWrites = 0;

/**
 * 突き合わせを使い回す間隔。Unity を呼ぶたび（Scene の配信なら毎秒20回）に 10本・約650KB を
 * 読み直し、そのたびに backend が止まっていた。unibridge が置き直したときはすぐ読み直す。
 * 外から書き換えたことに気づくのが最大これだけ遅れる
 */
const STATES_TTL_MS = 1000;
let statesCache: {
  projectPath: string;
  writes: number;
  at: number;
  states: Record<EditorScriptName, ScriptState>;
} | null = null;

/** そのプロジェクトでUnity操作・アップロードが使える状態か（書き込まずに調べる） */
export function readScriptStates(projectPath: string): Record<EditorScriptName, ScriptState> {
  const now = Date.now();
  const c = statesCache;
  if (c && c.projectPath === projectPath && c.writes === editorScriptWrites && now - c.at < STATES_TTL_MS) {
    return { ...c.states };
  }
  const states = readScriptStatesNow(projectPath);
  statesCache = { projectPath, writes: editorScriptWrites, at: now, states };
  return { ...states };
}

function readScriptStatesNow(projectPath: string): Record<EditorScriptName, ScriptState> {
  // EDITOR_SCRIPTS から作る。列挙を手で書くと、スクリプトを1本足したときに
  // ここだけ古いまま残り「置いたのに古い判定が出ない」という壊れ方をする
  return Object.fromEntries(
    EDITOR_SCRIPTS.map((name) => [name, scriptState(projectPath, name)])
  ) as Record<EditorScriptName, ScriptState>;
}

// ---------------------------------------------------------------------------
// 配置
// ---------------------------------------------------------------------------

export type SyncResult = {
  /** 新しく置いた */
  placed: EditorScriptName[];
  /** 中身が違ったので上書きした */
  updated: EditorScriptName[];
  /** すでに同じだったので触っていない */
  unchanged: EditorScriptName[];
  /** 置けなかった（権限が無い等）。理由を添える */
  failed: { name: EditorScriptName; reason: string }[];
  /**
   * すでにそのプロジェクトのgitで追跡されているもの。
   * `.git/info/exclude` は追跡済みのファイルには効かないので、
   * 差分として残り続ける（手で `git rm --cached` するしかない）
   */
  tracked: EditorScriptName[];
};

/**
 * 配布元の中身をプロジェクトへ反映する。
 *
 * **中身が同じなら書かない。** 書けばmtimeが変わり、`readToolsStamp` が
 * 「更新された」と判定して常駐Unityを毎回起動し直してしまう（20〜30秒）。
 */
export function syncEditorScripts(projectPath: string): SyncResult {
  const result: SyncResult = {
    placed: [],
    updated: [],
    unchanged: [],
    failed: [],
    tracked: [],
  };

  // ★追跡されているかは、1回の git でまとめて聞く（前は1本ごとに2回 git を起こし、25 本で 50 回。
  //   Windows では1回 0.2 秒ほどかかり、プロジェクトを選ぶたびに 9 秒待たせていた。2026-11-15）
  const tracked = trackedEditorFiles(projectPath);
  const isTracked = (name: EditorScriptName) =>
    tracked.has(`Assets/Editor/${name}`) || tracked.has(`Assets/Editor/${name}.meta`);

  for (const name of EDITOR_SCRIPTS) {
    const source = readSource(name);
    if (!source) {
      result.failed.push({
        name,
        reason: `The source file was not found: ${path.join(sourceDir(), name)}`,
      });
      continue;
    }

    const dest = destPath(projectPath, name);
    const state = scriptState(projectPath, name);
    if (state === "up-to-date") {
      result.unchanged.push(name);
      // 中身が同じでも追跡されていることはある（`.meta` が典型）。
      // ここで見ないと、一度配置し終えた後は永遠に報告されない
      if (isTracked(name)) result.tracked.push(name);
      continue;
    }

    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, source);
      editorScriptWrites++;
      if (state === "stale") result.updated.push(name);
      else result.placed.push(name);
    } catch (e) {
      result.failed.push({ name, reason: e instanceof Error ? e.message : String(e) });
      continue;
    }

    if (isTracked(name)) result.tracked.push(name);
  }

  excludeFromGit(projectPath);
  return result;
}

// ---------------------------------------------------------------------------
// アバターのリポジトリを汚さない
//
// 置くのはunibridgeの都合なので、そのリポジトリのコミット対象にはしない。
// `.gitignore` はリポジトリの管理下（コミットされ、他の人にも渡る）なので触らず、
// **そのマシンにだけ効く `.git/info/exclude`** に書く。
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// **`.meta` は無視できない。**
//
// Unityが配布する標準の `.gitignore` には、Assets配下のすべての `.meta` を
// 無視の対象から**外す否定パターン**が入っている（`!/[Aa]ssets/` で始まり
// `*.meta` で終わる1行）。gitの優先順位は「`.gitignore` > `.git/info/exclude`」
// なので、こちらが exclude に `.cs.meta` を書いても**必ず負ける**。
//
// 結果、`.cs` は無視できても `.meta` だけは差分に出続け、気づかないうちに
// アバターのリポジトリにコミットされる。2026-08-20、検証用プロジェクトで
// 実際に `UnibridgeTools.cs.meta` と `UnibridgeUpload.cs.meta` が
// 追跡済みになっているのを見つけた（この仕組みが防ぐはずだったもの）。
//
// 直す手立てがこちら側に無い以上、せめて**気づけるように報告する**。
// ---------------------------------------------------------------------------

/** Assets/Editor の下で git が追跡しているファイル（.git が無い・git が失敗したら空） */
function trackedEditorFiles(projectPath: string): Set<string> {
  if (!fs.existsSync(path.join(projectPath, ".git"))) return new Set();
  try {
    // 追跡状況は index を読まないと分からないので git に聞く。
    // 失敗したら「追跡していない」扱いでよい（exclude を書いても害はない）
    const out = execFileSync("git", ["ls-files", "-z", "--", "Assets/Editor"], {
      cwd: projectPath,
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf-8",
    });
    return new Set(out.split("\0").filter(Boolean));
  } catch {
    return new Set();
  }
}

function excludeFromGit(projectPath: string): void {
  const excludePath = path.join(projectPath, ".git", "info", "exclude");
  if (!fs.existsSync(path.join(projectPath, ".git"))) return;

  // .meta も書く。標準の `.gitignore` の否定パターンに負けて効かないことが多いが
  // （trackedEditorFiles の上の注記）、`.gitignore` を持たないプロジェクトでは効く
  const wanted = EDITOR_SCRIPTS.flatMap((name) => [
    `/Assets/Editor/${name}`,
    `/Assets/Editor/${name}.meta`,
  ]);

  try {
    let current = "";
    try {
      current = fs.readFileSync(excludePath, "utf-8");
    } catch {
      // exclude が無いリポジトリもある。新規に作る
    }

    const existing = new Set(current.split(/\r?\n/).map((l) => l.trim()));
    const missing = wanted.filter((line) => !existing.has(line));
    if (missing.length === 0) return;

    const header = "# unibridgeが配置するEditorスクリプト（このマシンでだけ無視する）";
    const prefix = current.length > 0 && !current.endsWith("\n") ? "\n" : "";
    fs.mkdirSync(path.dirname(excludePath), { recursive: true });
    fs.appendFileSync(
      excludePath,
      `${prefix}${existing.has(header) ? "" : `${header}\n`}${missing.join("\n")}\n`
    );
  } catch (e) {
    // 無視の登録に失敗しても配置自体は成立している。差分に出るだけなので止めない
    reportLog(
      "project",
      `[EditorScripts] .git/info/exclude を更新できませんでした: ${
        e instanceof Error ? e.message : String(e)
      }`,
      "warn"
    );
  }
}

/** 配置結果を1行のログにする（何も変わっていない場合は null） */
export function describeSyncResult(result: SyncResult): string | null {
  const parts: string[] = [];
  // 英語（作成中の一行として画面にも出る。画面は前置き「[Create] Unity scripts:」だけを訳す）
  if (result.placed.length) parts.push(`placed ${result.placed.join(", ")}`);
  if (result.updated.length) parts.push(`updated ${result.updated.join(", ")}`);
  if (result.failed.length) {
    parts.push(
      `failed ${result.failed.map((f) => `${f.name}(${f.reason})`).join(", ")}`
    );
  }
  if (result.tracked.length) {
    parts.push(
      `tracked by git, so they stay in the diff: ${result.tracked.join(", ")}` +
        ` (remove them with git rm --cached)`
    );
  }
  return parts.length > 0 ? parts.join(" / ") : null;
}
