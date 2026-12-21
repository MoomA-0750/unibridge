import os from "os";

/**
 * Unityに渡すグラフィックスAPIの強制指定を決める。
 *
 * 常駐（daemon.ts）と毎回起動（process.ts）の両方が同じ判断をする必要があるので
 * ここに集約している。片方だけ直すと、常駐は上がるのにアップロードだけ落ちる、
 * という切り分けの難しい壊れ方をする。
 *
 * - **Linux**: バッチモードは `-force-vulkan`（gcoのRTX 3060 / Xvfb で実測済み）。
 *   GUIモードは XvfbがDRI3非対応で Vulkan が上がらないため `-force-glcore`
 *   （`dev/done/phase3-vrchat-upload/findings.md`）。
 * - **Windows**: Linuxと同じ組み合わせで動いている。Windows の検証機（RTX 3060）で実測済み。
 * - **macOS**: VulkanもOpenGLも無い（Appleが両方サポートしていない）ので `-force-metal`。
 *   GUI・バッチの区別は無い。
 */
export function graphicsApiArg(gui: boolean): string {
  if (os.platform() === "darwin") return "-force-metal";
  return gui ? "-force-glcore" : "-force-vulkan";
}
