import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import type { OnLog } from "../logs/bus.js";
import { projectPathFor, setProjectPathResolver } from "./manager.js";
import { baseProjectOf, isMirrorKey, mirrorFolderOf } from "./scope.js";

// ---------------------------------------------------------------------------
// アップロード用のプロジェクトの写し。
//
// ★Unity は1つのプロジェクトを1つしか開けず、アップロード（ビルドと送信で約3分）の間は常駐を止めて
//   別の Unity を起動していた。その間は編集も Claude の書き込みも順番待ちになった（2026-11-12）。
//   そこでアップロードはプロジェクトの写し（`<mirrors>/<id>`）で走らせる。写しは「<id>@upload」という
//   プロジェクトとして、自分の Unity・仕事の列を持つ（projects/scope.ts）。
//
// 走らせる前に、元のプロジェクトの未保存のシーンを保存し、元から写しへ変わった分だけ写す
// （Windows は robocopy、ほかは rsync）。Library・Temp・Logs・obj・.git は写さない。
// Library は初めての1回だけまるごと写す（写さないと、写しの Unity が全部を取り込み直して長くかかる）。
// 写しの Library はその後は写しの Unity が自分で保つ。VRChat のログインは Unity のエディタの設定
// （プロジェクトの外）にあるので、写しでもそのまま使える
// ---------------------------------------------------------------------------

/** 写さないフォルダ（プロジェクトの直下だけ） */
const SKIP_TOP = ["Library", "Temp", "Logs", "obj", ".git", "UserSettings/Search.index"];

export function mirrorPathFor(projectId: string): string {
  return path.join(config.uploadMirror.dir, mirrorFolderOf(projectId));
}

// 写しの id（<id>@upload）は、写しの置き場のフォルダを指す
setProjectPathResolver((id) => (isMirrorKey(id) ? mirrorPathFor(id) : null));

function run(cmd: string, args: string[], onLog: OnLog | undefined, okCodes: (code: number) => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true });
    let tail = "";
    const keep = (b: Buffer) => {
      tail = (tail + b.toString()).slice(-2000);
    };
    p.stdout.on("data", keep);
    p.stderr.on("data", keep);
    p.on("error", reject);
    p.on("exit", (code) => {
      if (okCodes(code ?? 1)) resolve();
      else {
        void onLog?.(`[Mirror] ${cmd} が失敗しました (${code}): ${tail.trim().slice(-500)}`);
        reject(new Error(`${cmd} exited with ${code}`));
      }
    });
  });
}

/** src の中身を dst へ揃える（dst だけにある物は消す）。skip はプロジェクトの直下の名前 */
async function mirrorDir(src: string, dst: string, skip: string[], onLog?: OnLog, tolerant = false): Promise<void> {
  fs.mkdirSync(dst, { recursive: true });
  if (process.platform === "win32") {
    // robocopy は 0〜7 が成功（1 = 写した、2 = 余分を消した…）。/XD は元と写しの両方の道筋で外す
    const xd = skip.flatMap((n) => [path.join(src, n), path.join(dst, n)]);
    await run(
      "robocopy",
      [src, dst, "/MIR", "/XD", ...xd, "/R:1", "/W:1", "/MT:16", "/NFL", "/NDL", "/NJH", "/NJS", "/NP"],
      onLog,
      // 開いている Unity が掴んでいるファイル（Library の中）は写せないことがある。Library は写しの
      // Unity が足りない分を作り直すので、写せなかった分があっても続ける
      (c) => c < (tolerant ? 16 : 8),
    );
    return;
  }
  await run(
    "rsync",
    ["-a", "--delete", ...skip.map((n) => `--exclude=/${n}`), `${src}/`, `${dst}/`],
    onLog,
    (c) => c === 0 || (tolerant && c === 23 /* 一部を写せなかった */),
  );
}

// ---------------------------------------------------------------------------
// 揃えている間の鍵と、どの時点の内容を上げているかの控え。
//
// ★写しで上げている間に元を書き換えても、上げるものには入らない（揃えた時点の内容で上がる）。
//   黙っていると「直したのに上がっていない」になるので、揃えた時刻を控え、画面はそれより後の変更が
//   次のアップロードから入ることを出す。揃えている最中（数秒〜初回は1分ほど）に書き換わると写しが
//   半端になるので、その間だけ元のプロジェクトを書き換える仕事を待たせる
// ---------------------------------------------------------------------------

const syncing = new Map<string, Promise<void>>();
export type MirrorSnapshot = { jobId: string; jobName: string; at: number };
const snapshots = new Map<string, MirrorSnapshot>();

/** 写しを揃えている最中なら、終わるまで待つ（元のプロジェクトを書き換える仕事が呼ぶ） */
export async function mirrorSyncSettled(projectId: string): Promise<boolean> {
  const p = syncing.get(baseProjectOf(projectId));
  if (!p) return false;
  await p.catch(() => undefined);
  return true;
}

/** そのプロジェクトの写しを最後に揃えた時点（どの仕事のためか） */
export function mirrorSnapshot(projectId: string): MirrorSnapshot | null {
  return snapshots.get(baseProjectOf(projectId)) ?? null;
}

/**
 * 写しを元のプロジェクトに揃える。初めてなら Library も写す。
 * 返すのは写しの道筋
 */
export async function syncMirror(projectId: string, onLog?: OnLog, job?: { id: string; name: string }): Promise<string> {
  const base = baseProjectOf(projectId);
  let release!: () => void;
  const lock = new Promise<void>((r) => (release = r));
  syncing.set(base, lock);
  try {
    // 送り先ごとの写し（<id>~<送り先>@upload）なら、その写しを揃える
    const dst = await syncMirrorNow(base, onLog, isMirrorKey(projectId) ? mirrorPathFor(projectId) : undefined);
    if (job) snapshots.set(base, { jobId: job.id, jobName: job.name, at: Date.now() });
    return dst;
  } finally {
    if (syncing.get(base) === lock) syncing.delete(base);
    release();
  }
}

async function syncMirrorNow(base: string, onLog?: OnLog, into?: string): Promise<string> {
  const src = projectPathFor(base);
  const dst = into ?? mirrorPathFor(base);
  const started = Date.now();
  const first = !fs.existsSync(path.join(dst, "Library"));
  await onLog?.(first
    ? `[Mirror] アップロード用の写しを作ります（初めてなので Library も写します。数分かかることがあります）: ${dst}`
    : `[Mirror] アップロード用の写しを、変わった分だけ揃えます: ${dst}`);
  await mirrorDir(src, dst, SKIP_TOP, onLog);
  if (first && fs.existsSync(path.join(src, "Library"))) {
    await mirrorDir(path.join(src, "Library"), path.join(dst, "Library"), [], onLog, true);
  }
  await clearStaleScriptCache(dst, onLog);
  await onLog?.(`[Mirror] 写しを揃えました（${((Date.now() - started) / 1000).toFixed(1)} 秒）`);
  return dst;
}

/** Assets の下のスクリプト（.cs・.asmdef・.asmref）の道筋の一覧 */
function scriptList(root: string): string {
  const out: string[] = [];
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(cs|asmdef|asmref)$/i.test(e.name)) out.push(path.relative(root, p).replace(/\\/g, "/"));
    }
  };
  walk(path.join(root, "Assets"));
  return out.sort().join("\n");
}

/**
 * スクリプトが増えた・減ったら、写しの Library/Bee（スクリプトのビルドの控え）を消す。
 * ★送り先を切り替えた写しで、Unity が前に作った送り先ごとのビルドの控え（ファイルの一覧）を使い回し、
 *   あとから足したスクリプト（UnibridgeAudit.cs）が入らずにコンパイルエラーになった（2026-11-13、salt-avatar
 *   の Android。アップロードが止まった）。消しても Unity が次に作り直す（1 分ほど）
 */
async function clearStaleScriptCache(dst: string, onLog?: OnLog): Promise<void> {
  const library = path.join(dst, "Library");
  if (!fs.existsSync(library)) return;
  const stampFile = path.join(library, "unibridge-scripts.txt");
  const now = scriptList(dst);
  let before: string | null = null;
  try {
    before = fs.readFileSync(stampFile, "utf-8");
  } catch {
    before = null;
  }
  if (before === now) return;
  // 控えが無い（この仕組みより前の写し）ときも、一度は消して揃える
  try {
    fs.rmSync(path.join(library, "Bee"), { recursive: true, force: true });
    await onLog?.("[Mirror] スクリプトが増えた・減ったので、写しのスクリプトのビルドの控えを消しました（Unity が作り直します）");
  } catch (e) {
    await onLog?.(`[Mirror] スクリプトのビルドの控えを消せませんでした: ${e instanceof Error ? e.message : String(e)}`);
    return;
  }
  fs.writeFileSync(stampFile, now, "utf-8");
}

/**
 * 写しから写しへ、Assets と ProjectSettings の変わった分だけ揃える（Library は写さない）。
 * 先の送り先（PC）のビルドが Assets に書いた物（同期パラメータの並びなど）を、ほかの送り先の写しへ渡す
 */
export async function copyMirrorAssets(fromKey: string, toKey: string, onLog?: OnLog): Promise<void> {
  const from = mirrorPathFor(fromKey);
  const to = mirrorPathFor(toKey);
  for (const dir of ["Assets", "ProjectSettings"]) {
    if (fs.existsSync(path.join(from, dir))) await mirrorDir(path.join(from, dir), path.join(to, dir), [], onLog);
  }
  await clearStaleScriptCache(to, onLog);
}
