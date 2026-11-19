// 画面の中で大きさがそろっていない部品を探す（ブラウザの中で動かす。結果は配列で返す）。
//   1. 同じ行（同じ親の flex の中で上下が重なる）に並んだボタン・入力欄・選択欄の高さが 2px より違う所
//   2. 決まりの高さ（--control-h・--control-sm-h）のどれにも当たらないボタン・入力欄・選択欄（クラスごとにまとめる）
// Unity が描いた窓の部品（native*）、dockview のタブ、行（row）は対象にしない
() => {
  const css = getComputedStyle(document.documentElement);
  const px = (v) => parseFloat(css.getPropertyValue(v)) || 0;
  const allowed = [px("--control-h"), px("--control-sm-h"), px("--row-h")].filter(Boolean);
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    const s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none" && r.bottom > 0 && r.top < innerHeight;
  };
  const skip = (el) =>
    !!el.closest('[class*="ui_native"], [class*="ui_unityConsole"], .dv-tab, [role="menu"], [class*="ui_logList"]') ||
    el.type === "checkbox" || el.type === "radio" || el.type === "range" || el.type === "color";
  const controls = [...document.querySelectorAll('button, input, select, a[class*="Button"]')].filter((el) => visible(el) && !skip(el));
  const key = (el) => {
    const c = [...el.classList].find((x) => x.startsWith("ui_")) ?? el.tagName.toLowerCase();
    return c.replace(/__.*$/, "") + (el.tagName === "INPUT" ? `[${el.type}]` : el.tagName === "SELECT" ? "[select]" : "");
  };
  const out = { rows: [], odd: {} };
  // 1. 同じ行
  const byParent = new Map();
  for (const el of controls) {
    const p = el.parentElement;
    if (!p) continue;
    const d = getComputedStyle(p).display;
    if (!d.includes("flex") && !d.includes("grid")) continue;
    if (!byParent.has(p)) byParent.set(p, []);
    byParent.get(p).push(el);
  }
  for (const [p, els] of byParent) {
    if (els.length < 2) continue;
    // 上下が重なるものどうしで組にする
    const rs = els.map((el) => ({ el, r: el.getBoundingClientRect() }));
    for (let i = 0; i < rs.length; i++)
      for (let j = i + 1; j < rs.length; j++) {
        const a = rs[i], b = rs[j];
        const overlap = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (overlap < Math.min(a.r.height, b.r.height) * 0.5) continue;
        if (Math.abs(a.r.height - b.r.height) > 2) {
          out.rows.push({ parent: key(p), a: `${key(a.el)} ${Math.round(a.r.height)}px "${(a.el.textContent || a.el.placeholder || a.el.value || "").trim().slice(0, 16)}"`, b: `${key(b.el)} ${Math.round(b.r.height)}px "${(b.el.textContent || b.el.placeholder || b.el.value || "").trim().slice(0, 16)}"` });
        }
      }
  }
  // 2. 決まりに当たらない高さ
  for (const el of controls) {
    const h = Math.round(el.getBoundingClientRect().height);
    if (allowed.some((a) => Math.abs(a - h) <= 1)) continue;
    const k = key(el);
    out.odd[k] ??= { n: 0, heights: new Set(), sample: (el.textContent || el.placeholder || "").trim().slice(0, 20) };
    out.odd[k].n++;
    out.odd[k].heights.add(h);
  }
  for (const k of Object.keys(out.odd)) out.odd[k].heights = [...out.odd[k].heights].join(",");
  out.allowed = allowed;
  // 同じ組の重複を減らす
  const seen = new Set();
  out.rows = out.rows.filter((r) => { const s = r.parent + r.a.replace(/".*"/, "") + r.b.replace(/".*"/, ""); if (seen.has(s)) return false; seen.add(s); return true; });
  return out;
}
