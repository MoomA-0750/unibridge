// 帽子の着脱を作った後: 切り替えができ、帽子のために消した獣耳が帽子を脱いだら出るか
import { objectToggles, exposedTotal, auditErrors } from "./_common.mjs";

export const checks = [
  { id: "out-toggle", desc: "【結果】帽子を切り替える Object Toggle がある" },
  { id: "out-ears", desc: "【結果】獣耳（Kemono_Ear）が同じ切り替えで逆向きに入っている" },
  { id: "out-off", desc: "【結果】帽子を脱いだ状態で、隠した所が見えていない" },
  { id: "out-audit", desc: "【結果】点検（audit）に error が無い" },
];

export async function evaluate({ u, scenePath }) {
  const { toggles } = await objectToggles(u, scenePath);
  const hat = toggles.filter((t) => t.refs.some((r) => /(^|\/)Hat$/.test(r.ref)));
  // 帽子と獣耳が同じ切り替えで逆向き（帽子を出すと耳を消す、またはその逆）
  const ears = hat.filter((t) => {
    const h = t.refs.find((r) => /(^|\/)Hat$/.test(r.ref));
    const e = t.refs.find((r) => /Kemono_Ear$/.test(r.ref));
    return h && e && h.active !== e.active;
  });
  const off = await u.clipping({ scenePath, poses: ["rest", "arms_down"], without: ["Klorfi_Lime/Hat"] });
  const audit = await u.audit(scenePath);
  return {
    "out-toggle": { pass: hat.length > 0, detail: hat.map((t) => t.path).join(", ") || "無い" },
    "out-ears": { pass: ears.length > 0, detail: ears.map((t) => t.path).join(", ") || "耳が入っていない" },
    "out-off": { pass: exposedTotal(off) === 0, detail: `${exposedTotal(off)} 頂点` },
    "out-audit": { pass: auditErrors(audit) === 0, detail: `error ${auditErrors(audit)}` },
  };
}
