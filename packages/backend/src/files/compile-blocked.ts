import fs from "fs";
import path from "path";
import { moveToTrash } from "./trash.js";

/** 失敗が、スクリプトのコンパイルエラーで Unity が起きられなかったためか */
export function isCompileBlocked(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  if (e.name === "UnityCompileError") return true;
  // ログの抜粋にだけコンパイルエラーが出る形（Unity が終了コードで終わった）も拾う
  return (e as { code?: unknown }).code === "unity_compile_error" || /\berror CS\d+/.test(e.message);
}

/**
 * Unity を通さずに、アセットと .meta を OS のゴミ箱へ移す。
 * ★壊れたスクリプトがあると Unity は起きず、削除も Unity の仕事なので、画面から抜け出せなくなる
 *   （スクリプトの入ったフォルダを複製しただけで、そうなる）。使うのは削除だけ。
 *   ほかの操作は GUID を保つのに Unity が要る
 */
export async function trashAssetWithoutUnity(projectRoot: string, assetPath: string): Promise<void> {
  const assets = path.resolve(projectRoot, "Assets");
  const abs = path.resolve(projectRoot, assetPath);
  if (!abs.startsWith(assets + path.sep)) throw new Error(`Not inside Assets: ${assetPath}`);
  await moveToTrash(abs);
  // 本体は移った後なので、.meta が残っても「削除しませんでした」とは言わない（残った .meta は Unity が捨てる）
  if (fs.existsSync(abs + ".meta")) await moveToTrash(abs + ".meta").catch(() => {});
}
