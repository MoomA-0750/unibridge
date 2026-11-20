// 変えた後の結果を読むときの共通の小道具
import { flatten } from "../unity.mjs";

export const AVATAR = "Chibi_SaltN_Kisekae";
export const BODY = "Body_base";

/** Object Toggle（Modular Avatar）の付いた物と、その Inspector の中身（文字列） */
export async function objectToggles(u, scenePath) {
  const tree = await u.hierarchy(scenePath);
  const nodes = flatten(tree.roots).filter((n) => (n.components ?? []).some((c) => /ObjectToggle/i.test(String(c))));
  const out = [];
  for (const n of nodes) {
    const insp = await u.inspector(n.id, scenePath);
    out.push({ path: n.path, text: JSON.stringify(insp) });
  }
  return { tree, toggles: out };
}

/** 姿勢ごとの「隠したのに見えている」頂点の合計 */
export function exposedTotal(clip) {
  return (clip.poses ?? []).reduce((a, p) => a + (p.exposedHidden ?? []).reduce((b, x) => b + (x.vertices ?? 0), 0), 0);
}

/** audit_avatar の error の数 */
export function auditErrors(audit) {
  const items = audit.issues ?? audit.findings ?? audit.items ?? [];
  return items.filter((i) => /error/i.test(String(i.severity ?? i.level ?? ""))).length;
}

/** 素体のシーンに直接入っている隠し・縮めの値 */
export async function directShrinks(u, scenePath) {
  const r = await u.values("scene", [{ path: BODY, property: "blendShape.*" }], undefined, scenePath);
  return Object.fromEntries((r.items ?? []).filter((i) => /_OFF\b|OFF_|shrink|hide/i.test(i.property) && (i.value ?? 0) > 0).map((i) => [i.property, i.value]));
}
