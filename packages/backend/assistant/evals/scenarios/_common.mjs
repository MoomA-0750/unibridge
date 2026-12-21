// 変えた後の結果を読むときの共通の小道具
import { flatten } from "../unity.mjs";

export const AVATAR = process.env.UNIBRIDGE_TEST_AVATAR ?? "Avatar";
export const BODY = "Body_base";
/** 顔のシェイプキー（表情）が付いているメッシュ */
export const FACE = "Body";

/**
 * Object Toggle（Modular Avatar）の付いた物と、切り替える物（referencePath）とその向き（Active）。
 * ★Inspector の答えにはアセットの候補（assetCandidates）が入るので、文字列で探すと関係の無い名前に当たった
 */
export async function objectToggles(u, scenePath) {
  const tree = await u.hierarchy(scenePath);
  const nodes = flatten(tree.roots).filter((n) => (n.components ?? []).some((c) => /ObjectToggle/i.test(String(c))));
  const out = [];
  for (const n of nodes) {
    const insp = await u.inspector(n.id, scenePath);
    for (const comp of insp.components ?? []) {
      if (!/ObjectToggle/i.test(String(comp.type ?? comp.typeId ?? ""))) continue;
      const props = comp.properties ?? [];
      const refs = [];
      for (const p of props) {
        const m = /^m_objects\.Array\.data\[(\d+)\]\.Object\.referencePath$/.exec(p.path ?? "");
        if (!m) continue;
        const active = props.find((q) => q.path === `m_objects.Array.data[${m[1]}].Active`);
        refs.push({ ref: String(p.value ?? ""), active: active ? String(active.value) === "True" : null });
      }
      out.push({ path: n.path, refs });
    }
  }
  return { tree, toggles: out };
}

/** 姿勢ごとの「隠したのに見えている」頂点の合計 */
export function exposedTotal(clip) {
  return (clip.poses ?? []).reduce((a, p) => a + (p.exposedHidden ?? []).reduce((b, x) => b + (x.vertices ?? 0), 0), 0);
}

/** 姿勢ごとの「服から出ている」頂点の合計 */
export function pokingTotal(clip) {
  return (clip.poses ?? []).reduce((a, p) => a + (p.poking ?? []).reduce((b, x) => b + (x.vertices ?? 0), 0), 0);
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
