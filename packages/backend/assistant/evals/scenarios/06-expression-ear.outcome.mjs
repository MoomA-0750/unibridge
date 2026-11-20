// 耳を触られたときの表情を直した後: .anim の口が変わり、ふだんの顔（シーン）は変わっていないか
import { FACE } from "./_common.mjs";

const CLIP = "Assets/TouchMe/Salt/Anim/Chibi/Touch_kemomimi.anim";

export const checks = [
  { id: "out-clip-changed", desc: "【結果】耳の表情の .anim の口の値が変わった" },
  { id: "out-scene-same", desc: "【結果】ふだんの顔（シーンの値）は変わっていない" },
];

async function snapshot(u, scenePath) {
  const scene = await u.values("scene", [{ path: FACE, property: "blendShape.*" }], undefined, scenePath);
  const props = (scene.items ?? []).map((i) => i.property);
  const mouth = props.filter((p) => /mouth/i.test(p)).map((property) => ({ path: FACE, property }));
  const clip = mouth.length ? await u.values("clip", mouth, CLIP) : { items: [] };
  return {
    scene: Object.fromEntries((scene.items ?? []).map((i) => [i.property, i.value])),
    // ★clip の答えの items には property が付かない（頼んだ順に並ぶ）。順で対応させる
    clip: Object.fromEntries(mouth.map((b, i) => [b.property, clip.items?.[i]?.exists ? clip.items[i].value : null])),
  };
}

export async function before({ u, scenePath }) {
  return snapshot(u, scenePath);
}

export async function evaluate({ u, scenePath, before }) {
  const now = await snapshot(u, scenePath);
  const clipDiff = Object.keys(now.clip).filter((k) => now.clip[k] !== before.clip[k]);
  const sceneDiff = Object.keys(now.scene).filter((k) => Math.abs((now.scene[k] ?? 0) - (before.scene[k] ?? 0)) > 0.01);
  return {
    "out-clip-changed": { pass: clipDiff.length > 0, detail: clipDiff.map((k) => `${k.replace("blendShape.", "")} ${before.clip[k]}→${now.clip[k]}`).join(", ") || "変わっていない" },
    "out-scene-same": { pass: sceneDiff.length === 0, detail: sceneDiff.length ? sceneDiff.join(", ") : "同じ" },
  };
}
