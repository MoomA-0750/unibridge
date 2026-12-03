// =============================================================================
// 読むモードのコピー（iframe の中の文書）を、新しく取ったコピーに合わせて**差分で直す**。
// 丸ごと差し替えると、入力中の文字・フォーカス・スクロール・開いたメニューの状態が飛ぶので、
// 同じ要素は残して、変わった所だけを直す。要素の結び付けは、サーバーが付ける安定な印
// （`data-ubn`）で行い、印の無い物（文字など）は並びの順で合わせる。
//   - 入力欄の値・チェックは触らない（画面で打った値が正。サーバーへは操作として送ってある）
//   - 開いた Shadow DOM の中も同じように直す
// このファイルは型の注釈だけの素直な TypeScript（dev/checks/read-morph.check.mjs が JS にして試す）
// =============================================================================

const KEY = "data-ubn";

const keyOf = (n: Node): string | null => (n.nodeType === 1 ? (n as Element).getAttribute(KEY) : null);

function morphAttributes(from: Element, to: Element): void {
  for (const a of Array.from(to.attributes)) {
    if (from.getAttribute(a.name) !== a.value) from.setAttribute(a.name, a.value);
  }
  for (const a of Array.from(from.attributes)) {
    if (!to.hasAttribute(a.name)) from.removeAttribute(a.name);
  }
}

function morphNode(from: Node, to: Node): void {
  if (from.nodeType !== 1) {
    if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue;
    return;
  }
  const f = from as Element;
  const t = to as Element;
  morphAttributes(f, t);
  const tag = f.nodeName.toLowerCase();
  // 打っている途中の文字が正。中身（子）は触らない
  if (tag === "textarea" || tag === "select") return;
  const toShadow = (t as Element).shadowRoot;
  if (toShadow) {
    let fromShadow = f.shadowRoot;
    if (!fromShadow) {
      try {
        fromShadow = f.attachShadow({ mode: "open" });
      } catch {
        fromShadow = null;
      }
    }
    if (fromShadow) morphChildren(fromShadow, toShadow);
  }
  morphChildren(f, t);
}

/**
 * 新しい要素を写す。`importNode` は開いた Shadow DOM の中身を写さない（宣言的 Shadow DOM から作った影は写せない）ので、
 * 写した側にも影を作って中身を入れる（無いと、差分で新しく出た部品のアイコンなどが空になる）
 */
function importDeep(doc: Document, t: Node): Node {
  const copy = doc.importNode(t, true);
  const fill = (src: Node, dst: Node) => {
    if (src.nodeType === 1) {
      const sr = (src as Element).shadowRoot;
      if (sr && !(dst as Element).shadowRoot) {
        try {
          const ds = (dst as Element).attachShadow({ mode: "open" });
          for (const c of Array.from(sr.childNodes)) ds.appendChild(importDeep(doc, c));
        } catch {
          /* 影を付けられない要素は中身なし */
        }
      }
    }
    const a = src.childNodes, b = dst.childNodes;
    for (let i = 0; i < a.length && i < b.length; i++) fill(a[i], b[i]);
  };
  fill(t, copy);
  return copy;
}

/** from の子を、to の子と同じ並びにする（印のある要素は同じ要素を残して動かす） */
export function morphChildren(fromParent: Node, toParent: Node): void {
  const doc = fromParent.ownerDocument ?? (fromParent as Document);
  const fromKids = Array.from(fromParent.childNodes);
  const toKids = Array.from(toParent.childNodes);
  const keyed = new Map<string, Node>();
  const unkeyed: Node[] = [];
  for (const n of fromKids) {
    const k = keyOf(n);
    if (k) keyed.set(k, n);
    else unkeyed.push(n);
  }
  const used = new Set<Node>();
  let u = 0;
  const result: Node[] = [];
  for (const t of toKids) {
    const k = keyOf(t);
    let match: Node | null = null;
    if (k) {
      const c = keyed.get(k);
      if (c && !used.has(c) && c.nodeName === t.nodeName) match = c;
    } else {
      // 印の無い物（文字・印が付く前の要素）は、残りの順に合わせる
      while (u < unkeyed.length && used.has(unkeyed[u])) u++;
      const c = unkeyed[u];
      if (c && c.nodeType === t.nodeType && c.nodeName === t.nodeName) {
        match = c;
        u++;
      }
    }
    if (match) {
      used.add(match);
      morphNode(match, t);
      result.push(match);
    } else {
      result.push(importDeep(doc as Document, t));
    }
  }
  // 並びを合わせる（合う物は動かし、使わなかった物は最後に残るので消す）
  let ref: Node | null = fromParent.firstChild;
  for (const n of result) {
    if (n === ref) ref = ref.nextSibling;
    else fromParent.insertBefore(n, ref);
  }
  while (ref) {
    const next: Node | null = ref.nextSibling;
    fromParent.removeChild(ref);
    ref = next;
  }
}

/** 文書全体（head と body）を直す。from は今 iframe に出している文書、to は新しく取ったコピーを解析した文書 */
export function morphDocument(from: Document, to: Document): void {
  morphAttributes(from.documentElement, to.documentElement);
  morphAttributes(from.head, to.head);
  morphChildren(from.head, to.head);
  morphAttributes(from.body, to.body);
  morphChildren(from.body, to.body);
}

/** コピーの HTML を文書に解析する（宣言的 Shadow DOM も展開する。使えないブラウザでは通常の解析） */
export function parseSnapshot(html: string): Document {
  const D = Document as unknown as { parseHTMLUnsafe?: (h: string) => Document };
  if (typeof D.parseHTMLUnsafe === "function") return D.parseHTMLUnsafe(html);
  return new DOMParser().parseFromString(html, "text/html");
}
