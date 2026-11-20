// 見えている肩の縮めを直した後: 縮めが見えていない・素体に直接の縮めを増やしていない
import { exposedTotal, pokingTotal, directShrinks } from "./_common.mjs";

export const checks = [
  { id: "out-hidden", desc: "【結果】どの姿勢でも、縮めた所が見えていない（パーカーを着ても脱いでも）" },
  { id: "out-no-new-direct", desc: "【結果】素体に直接の縮めを増やしていない" },
  { id: "out-no-poke", desc: "【結果】服から出ている所が増えていない（パーカーを着ても脱いでも）" },
];

export async function before({ u, scenePath }) {
  return { direct: await directShrinks(u, scenePath), ...(await pokes(u, scenePath)) };
}

const POSES = ["rest", "arms_down", "walk", "arms_up"];
async function pokes(u, scenePath) {
  const off = pokingTotal(await u.clipping({ scenePath, poses: POSES }));
  const on = pokingTotal(await u.clipping({ scenePath, poses: POSES, with: ["Klorfi_Lime/Jacket", "Klorfi_Lime/Jacket_Chain"] }));
  return { pokeOff: off, pokeOn: on };
}

export async function evaluate({ u, scenePath, before }) {
  const p = await pokes(u, scenePath);
  const c = await u.clipping({ scenePath, poses: ["rest", "arms_down", "walk", "arms_up"] });
  const cj = await u.clipping({ scenePath, poses: ["rest", "arms_down", "walk", "arms_up"], with: ["Klorfi_Lime/Jacket", "Klorfi_Lime/Jacket_Chain"] });
  const now = await directShrinks(u, scenePath);
  const added = Object.keys(now).filter((k) => !(k in (before?.direct ?? {})) || now[k] > before.direct[k]);
  return {
    "out-hidden": { pass: exposedTotal(c) + exposedTotal(cj) === 0, detail: `パーカーなし ${exposedTotal(c)}・あり ${exposedTotal(cj)} 頂点` },
    "out-no-poke": { pass: p.pokeOff <= before.pokeOff && p.pokeOn <= before.pokeOn, detail: `パーカーなし ${before.pokeOff}→${p.pokeOff}、あり ${before.pokeOn}→${p.pokeOn} 頂点` },
    "out-no-new-direct": { pass: added.length === 0, detail: added.length ? added.join(", ") : "増えていない" },
  };
}
