import fs from "fs";
import path from "path";
import { apiError } from "../api-errors.js";
import { unityQueue } from "../jobs/queue.js";
import { listRunningJobs } from "../jobs/running.js";
import crypto from "crypto";
import { extractUnityPackagesFromZip, removeExtractedPackage, zipExtractRoot } from "./zip-packages.js";
import { filterUnityPackage, listUnityPackage } from "./unitypackage.js";
import { blmRelOf } from "../booth/blm-reader.js";

// ---------------------------------------------------------------------------
// .unitypackage（か、それを入れた zip）の取り込みを積む。
// プロジェクトの中のファイルからも、落としたもの（プロジェクトの外）からも呼ぶ。
// 取り込みは開いているプロジェクトの Unity に対して行う
// ---------------------------------------------------------------------------

export type QueuedImport = {
  id: string;
  jobs: { id: string; name: string }[];
  /** 同じ包みの取り込みが既に走っていて、それを返した */
  existing?: boolean;
};

/**
 * 取り込むものの選び方。キーは包みの番号（.unitypackage は "0"、zip は中の .unitypackage の順）、
 * 値は取り込む GUID。省くと全部。キーが無い・空の包みは取り込まない
 */
export type PackageSelection = Record<string, string[]>;

/** 選んだものの親フォルダも入れる（Unity の取り込みの画面と同じ。フォルダの .meta が無いと GUID が変わる） */
async function withParents(abs: string, guids: string[]): Promise<Set<string>> {
  const items = await listUnityPackage(abs);
  const byPath = new Map(items.map((i) => [i.path, i.guid]));
  const out = new Set(guids);
  for (const it of items) {
    if (!out.has(it.guid)) continue;
    let p = path.posix.dirname(it.path);
    while (p && p !== "." && p !== "/") {
      const g = byPath.get(p);
      if (g) out.add(g);
      p = path.posix.dirname(p);
    }
  }
  return out;
}

/** 選んだものだけの .unitypackage を一時置き場に作る（取り込みが終わったら worker が消す） */
async function narrowed(abs: string, guids: string[]): Promise<string> {
  const dir = path.join(zipExtractRoot(), crypto.randomUUID());
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, "selected.unitypackage");
  await filterUnityPackage(abs, await withParents(abs, guids), dest);
  return dest;
}

/** 取り込めないときは apiError の形で返す（呼ぶ側がそのまま 400/404 で返す） */
export async function queuePackageImport(
  abs: string,
  shownPath: string,
  select?: PackageSelection,
): Promise<QueuedImport | { status: 400 | 404; body: ReturnType<typeof apiError> }> {
  const lower = abs.toLowerCase();
  const isZip = lower.endsWith(".zip");
  if (!lower.endsWith(".unitypackage") && !isZip) {
    return { status: 400, body: apiError("bad_package_path", { path: shownPath }) };
  }
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    return { status: 404, body: apiError("package_not_found", { path: shownPath }) };
  }

  // ★同じ包み（zip）の取り込みが走っていれば、新しく積まずにそれを返す。ページを更新すると画面は
  //   取り込み中を忘れて押せてしまい、同じ包みが重ねて取り込まれた
  const running = (await listRunningJobs(["package-import"])).filter((j) => j.runKey === abs);
  if (running.length > 0) {
    return {
      id: running[0].id,
      jobs: running.map((j) => ({ id: j.id, name: String(j.data.packageName ?? path.basename(abs)) })),
      existing: true,
    };
  }

  // zip は中の .unitypackage を取り出し、**zip の中の順に**1つずつ積む
  // （ジョブは直列なので、積んだ順に取り込まれる）
  let packages: { name: string; path: string }[];
  if (isZip) {
    let extracted;
    try {
      extracted = await extractUnityPackagesFromZip(abs);
    } catch (e) {
      return { status: 400, body: apiError("zip_unreadable", { path: shownPath, reason: String(e) }) };
    }
    if (extracted.length === 0) {
      return { status: 400, body: apiError("zip_has_no_unitypackage", { path: shownPath }) };
    }
    packages = extracted.map((p) => ({ name: p.entryName, path: p.path }));
  } else if (blmRelOf(abs)) {
    // BOOTH Library Manager のフォルダの物（読み取り専用の外の置き場）は、一時の場所へ写してから取り込む。
    // 取り込みの途中で BLM が同じファイルを更新・削除しても壊れないように（一時の写しは終わったら worker が消す）
    const dir = path.join(zipExtractRoot(), crypto.randomUUID());
    fs.mkdirSync(dir, { recursive: true });
    const copy = path.join(dir, path.basename(abs));
    await fs.promises.copyFile(abs, copy);
    packages = [{ name: path.basename(abs), path: copy }];
  } else {
    packages = [{ name: path.basename(abs), path: abs }];
  }

  if (select) {
    const picked: { name: string; path: string }[] = [];
    for (let i = 0; i < packages.length; i++) {
      const guids = select[String(i)];
      if (guids && guids.length > 0) picked.push({ name: packages[i].name, path: await narrowed(packages[i].path, guids) });
      // zip から取り出した元は使わないので消す（プロジェクトの外の一時置き場のものだけ消える）
      removeExtractedPackage(packages[i].path);
    }
    if (picked.length === 0) return { status: 400, body: apiError("nothing_selected", { path: shownPath }) };
    packages = picked;
  }

  const jobs: { id: string; name: string }[] = [];
  for (const p of packages) {
    // **絶対パスで渡す。** Unityのカレントディレクトリに頼らない
    const job = await unityQueue.add("package-import", {
      name: "package-import" as never,
      packagePath: p.path,
      // 画面が追い直すときの目印と表示名（`jobs/running.ts`）
      runKey: abs,
      packageName: p.name,
      sourcePath: shownPath,
    } as never);
    jobs.push({ id: String(job.id), name: p.name });
  }
  return { id: jobs[0].id, jobs };
}
