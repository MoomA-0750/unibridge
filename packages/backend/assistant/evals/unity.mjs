// 試験で「変えた後の結果」を読むための、backend の口の薄い包み（Claude を通さずに直接読む）。
// 場面の outcome（scenarios/NN-<id>.outcome.mjs）が使う。プロジェクトは試験用の写し（--apply-project）
export function unityClient(base, project) {
  const headers = { "Content-Type": "application/json", "X-Unibridge-Project": project };
  async function api(method, p, body) {
    const res = await fetch(base + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = { raw: text }; }
    if (!res.ok) throw new Error(`${method} ${p} → ${res.status} ${text.slice(0, 300)}`);
    return json;
  }
  /** Unity の仕事を積んで、終わるまで待つ */
  async function job(body) {
    const { id } = await api("POST", "/api/jobs", body);
    for (let i = 0; i < 60; i++) {
      const j = await api("GET", `/api/jobs/${id}?wait=10000&logs=0`);
      if (j.status === "completed" || j.state === "completed") return j;
      if (j.status === "failed" || j.state === "failed") throw new Error(`job ${body.name} failed: ${JSON.stringify(j).slice(0, 300)}`);
    }
    throw new Error(`job ${body.name} timeout`);
  }
  return {
    api,
    job,
    /** Hierarchy の木（読み直してから） */
    async hierarchy(scenePath) {
      await job({ name: "hierarchy-dump", scenePath });
      return api("GET", "/api/hierarchy");
    },
    /** 1つの物の Inspector（読み直してから） */
    async inspector(targetId, scenePath) {
      await job({ name: "inspector-dump", targetId, scenePath });
      return api("GET", "/api/inspector");
    },
    /** 値を読む（kind: scene・clip・material） */
    values(kind, bindings, clipPath, scenePath) {
      return api("POST", "/api/preview/values", { kind, bindings, ...(clipPath ? { clipPath } : {}), ...(scenePath ? { scenePath } : {}) });
    },
    clipping(body) {
      return api("POST", "/api/preview/clipping", body);
    },
    audit(scenePath) {
      return api("POST", "/api/preview/audit", { scenePath, fresh: true });
    },
  };
}

/** 木を平らにして、道筋つきで返す */
export function flatten(roots, prefix = "") {
  const out = [];
  for (const n of roots ?? []) {
    const p = prefix ? `${prefix}/${n.name}` : n.name;
    out.push({ ...n, path: p });
    out.push(...flatten(n.children, p));
  }
  return out;
}
