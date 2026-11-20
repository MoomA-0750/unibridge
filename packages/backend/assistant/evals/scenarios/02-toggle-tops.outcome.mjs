// トップスとタイの着脱を作った後: 胸・腹の縮めがトップスに寄り、脱いでも穴が見えず、着ていれば縮めが見えないか
import { objectToggles, exposedTotal, pokingTotal, auditErrors, directShrinks } from "./_common.mjs";

export const checks = [
  { id: "out-toggle", desc: "【結果】トップスを切り替える Object Toggle がある" },
  { id: "out-moved", desc: "【結果】素体に直接入っていた胸・腹の縮め（Chest・Spine）が 0 になった" },
  { id: "out-off", desc: "【結果】トップスとタイを脱いだ状態で、隠した所が見えていない" },
  { id: "out-on", desc: "【結果】着た状態で、縮めた所が見えていない" },
  { id: "out-audit", desc: "【結果】点検（audit）に error が無い" },
  { id: "out-no-poke", desc: "【結果】着た状態で、服から出ている所が増えていない" },
];

export async function before({ u, scenePath }) {
  return { poke: pokingTotal(await u.clipping({ scenePath, poses: ["rest", "arms_down", "walk"] })) };
}

export async function evaluate({ u, scenePath, before }) {
  const { toggles } = await objectToggles(u, scenePath);
  const tops = toggles.filter((t) => t.refs.some((r) => /(^|\/)Tops$/.test(r.ref)));
  const direct = await directShrinks(u, scenePath);
  const left = Object.keys(direct).filter((k) => /Chest|Spine/.test(k));
  const off = await u.clipping({ scenePath, poses: ["rest", "arms_down"], without: ["Klorfi_Lime/Tops", "Klorfi_Lime/Tie"] });
  const on = await u.clipping({ scenePath, poses: ["rest", "arms_down", "walk"] });
  const audit = await u.audit(scenePath);
  return {
    "out-toggle": { pass: tops.length > 0, detail: tops.map((t) => t.path).join(", ") || "無い" },
    "out-moved": { pass: left.length === 0, detail: left.length ? `残っている: ${left.join(", ")}` : "0" },
    "out-off": { pass: exposedTotal(off) === 0, detail: `${exposedTotal(off)} 頂点` },
    "out-on": { pass: exposedTotal(on) === 0, detail: `${exposedTotal(on)} 頂点` },
    "out-no-poke": { pass: pokingTotal(on) <= before.poke, detail: `${before.poke}→${pokingTotal(on)} 頂点` },
    "out-audit": { pass: auditErrors(audit) === 0, detail: `error ${auditErrors(audit)}` },
  };
}
