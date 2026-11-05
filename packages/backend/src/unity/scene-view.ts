/**
 * Scene の表示の指定（カンマ区切り: wire・shadedWire・grid・noSkybox・gizmos（選んだ物のギズモ）・gizmosAll（すべての物のギズモ））。知らない語は捨てる。
 * 何も無ければ undefined（ふつうの描き方）
 */
export function sceneViewFlags(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const known = new Set(["wire", "shadedWire", "grid", "noSkybox", "gizmos", "gizmosAll"]);
  const flags = v.split(",").map((x) => x.trim()).filter((x) => known.has(x));
  return flags.length ? [...new Set(flags)].sort().join(",") : undefined;
}

