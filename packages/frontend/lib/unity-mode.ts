import { setUnityMode, submitSceneSaveJob } from "./api";
import { refreshUnityStatus } from "./unity-status-feed";
import { awaitJobDone } from "./jobs";

/**
 * 常駐のモードを切り替える。**未保存のシーンは先に保存する**（履歴に控えを取る scene-save）。
 *
 * 切り替えると常駐を止めるので、保存しないとメモリ上の変更が消える（以前は黙って消えていた）。
 * backend も未保存があると断る（`unity_mode_unsaved_scenes`）。ここで保存してから頼む。
 * 一度もファイルに保存していないシーンは保存先が無いので、backend に断られてそのまま失敗する
 */
export async function switchUnityModeSaving(
  next: "batch" | "gui",
  saveLabel: (scenePath: string) => string,
): Promise<{ wantedMode: "batch" | "gui" }> {
  const st = await refreshUnityStatus();
  const paths = st.dirtyScenePaths ?? [];
  for (const scenePath of paths) {
    const job = await submitSceneSaveJob(scenePath, saveLabel(scenePath));
    await awaitJobDone(job.id, "menus.save_scene_failed");
  }
  // 保存したことが常駐の状態に写るまで待つ（Unity 側は2秒ごとに見直す）
  for (let i = 0; paths.length > 0 && i < 10; i++) {
    const again = await refreshUnityStatus();
    if (!again.dirtyScenes) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return setUnityMode(next);
}
