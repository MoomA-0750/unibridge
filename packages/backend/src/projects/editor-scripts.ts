import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { reportLog } from "../logs/bus.js";

// ---------------------------------------------------------------------------
// Unity側スクリプト（UnibridgeTools.cs / UnibridgeUpload.cs）の配置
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
export const EDITOR_SCRIPTS = ["UnibridgeTools.cs", "UnibridgeUpload.cs"] as const;
export type EditorScriptName = (typeof EDITOR_SCRIPTS)[number];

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

export function scriptState(projectPath: string, name: EditorScriptName): ScriptState {
  const source = readSource(name);
  if (!source) return "no-source";

  let placed: Buffer;
  try {
    placed = fs.readFileSync(destPath(projectPath, name));
  } catch {
    return "missing";
  }
  return placed.equals(source) ? "up-to-date" : "stale";
}

/** そのプロジェクトでUnity操作・アップロードが使える状態か（書き込まずに調べる） */
export function readScriptStates(projectPath: string): Record<EditorScriptName, ScriptState> {
  return {
    "UnibridgeTools.cs": scriptState(projectPath, "UnibridgeTools.cs"),
    "UnibridgeUpload.cs": scriptState(projectPath, "UnibridgeUpload.cs"),
  };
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
      continue;
    }

    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, source);
      if (state === "stale") result.updated.push(name);
      else result.placed.push(name);
    } catch (e) {
      result.failed.push({ name, reason: e instanceof Error ? e.message : String(e) });
      continue;
    }

    if (isTrackedByGit(projectPath, name)) result.tracked.push(name);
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

/** そのファイルがgitで追跡されているか（追跡済みには exclude が効かない） */
function isTrackedByGit(projectPath: string, name: EditorScriptName): boolean {
  const gitDir = path.join(projectPath, ".git");
  if (!fs.existsSync(gitDir)) return false;
  try {
    // 追跡状況はindexを読まないと分からないのでgitに聞く。
    // 失敗したら「追跡していない」扱いでよい（excludeを書いても害はない）
    execFileSync("git", ["ls-files", "--error-unmatch", `Assets/Editor/${name}`], {
      cwd: projectPath,
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

function excludeFromGit(projectPath: string): void {
  const excludePath = path.join(projectPath, ".git", "info", "exclude");
  if (!fs.existsSync(path.join(projectPath, ".git"))) return;

  // .meta はUnityが生成する。これも一緒に無視しないと結局差分に出る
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
  if (result.placed.length) parts.push(`配置 ${result.placed.join(", ")}`);
  if (result.updated.length) parts.push(`更新 ${result.updated.join(", ")}`);
  if (result.failed.length) {
    parts.push(
      `失敗 ${result.failed.map((f) => `${f.name}(${f.reason})`).join(", ")}`
    );
  }
  if (result.tracked.length) {
    parts.push(
      `gitで追跡されているため差分に残ります: ${result.tracked.join(", ")}` +
        `（git rm --cached で外せます）`
    );
  }
  return parts.length > 0 ? parts.join(" / ") : null;
}
