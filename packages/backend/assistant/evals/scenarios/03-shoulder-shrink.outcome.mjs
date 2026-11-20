// 見えている肩の縮めを直した後: 縮めが見えていない・素体に直接の縮めを増やしていない
import { exposedTotal, directShrinks } from "./_common.mjs";

export const checks = [
  { id: "out-hidden", desc: "【結果】どの姿勢でも、縮めた所が見えていない" },
  { id: "out-no-new-direct", desc: "【結果】素体に直接の縮めを増やしていない" },
];

export async function before({ u, scenePath }) {
  return { direct: await directShrinks(u, scenePath) };
}

export async function evaluate({ u, scenePath, before }) {
  const c = await u.clipping({ scenePath, poses: ["rest", "arms_down", "walk", "arms_up"] });
  const now = await directShrinks(u, scenePath);
  const added = Object.keys(now).filter((k) => !(k in (before?.direct ?? {})) || now[k] > before.direct[k]);
  return {
    "out-hidden": { pass: exposedTotal(c) === 0, detail: `${exposedTotal(c)} 頂点` },
    "out-no-new-direct": { pass: added.length === 0, detail: added.length ? added.join(", ") : "増えていない" },
  };
}
