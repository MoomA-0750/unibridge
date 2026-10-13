import fs from "fs";
import path from "path";
import { apiError } from "../api-errors.js";
import { unityQueue } from "../jobs/queue.js";
import { extractUnityPackagesFromZip } from "./zip-packages.js";

// ---------------------------------------------------------------------------
// .unitypackage（か、それを入れた zip）の取り込みを積む。
// プロジェクトの中のファイルからも、落としたもの（プロジェクトの外）からも呼ぶ。
// 取り込みは開いているプロジェクトの Unity に対して行う
// ---------------------------------------------------------------------------

export type QueuedImport = { id: string; jobs: { id: string; name: string }[] };

/** 取り込めないときは apiError の形で返す（呼ぶ側がそのまま 400/404 で返す） */
export async function queuePackageImport(
  abs: string,
  shownPath: string,
): Promise<QueuedImport | { status: 400 | 404; body: ReturnType<typeof apiError> }> {
  const lower = abs.toLowerCase();
  const isZip = lower.endsWith(".zip");
  if (!lower.endsWith(".unitypackage") && !isZip) {
    return { status: 400, body: apiError("bad_package_path", { path: shownPath }) };
  }
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    return { status: 404, body: apiError("package_not_found", { path: shownPath }) };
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
  } else {
    packages = [{ name: path.basename(abs), path: abs }];
  }

  const jobs: { id: string; name: string }[] = [];
  for (const p of packages) {
    // **絶対パスで渡す。** Unityのカレントディレクトリに頼らない
    const job = await unityQueue.add("package-import", {
      name: "package-import" as never,
      packagePath: p.path,
    } as never);
    jobs.push({ id: String(job.id), name: p.name });
  }
  return { id: jobs[0].id, jobs };
}
