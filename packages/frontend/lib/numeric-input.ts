// ---------------------------------------------------------------------------
// 数値の欄（Inspector）の入力。Unity の数値欄と同じ 2 つを足す。
// - 数式: `1+2`・`(3+1)*2` のように打つと計算して入れる。演算子から始めると今の値に対する計算
//   （`*2` は 2 倍、`/2` は半分）。`-3`・`+5` は今までどおり数としてそのまま入れる
// - ラベルの左右ドラッグで値を変える（ScrubLabel）
// eval は使わない（文字を 1 つずつ読む）
// ---------------------------------------------------------------------------

type Token = { t: "num"; v: number } | { t: "op"; v: string };

function tokenize(src: string): Token[] | null {
  const out: Token[] = [];
  // 全角の数字・記号・読点（日本語入力の名残）も受ける
  const s = src
    .replace(/[０-９．＋－＊／（）]/g, (c) => "0123456789.+-*/()"["０１２３４５６７８９．＋－＊／（）".indexOf(c)])
    .replace(/×/g, "*")
    .replace(/÷/g, "/")
    .replace(/,/g, ".")
    .replace(/\s+/g, "");
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/[0-9.]/.test(c)) {
      const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(s.slice(i));
      if (!m) return null;
      out.push({ t: "num", v: Number(m[0]) });
      i += m[0].length;
    } else if ("+-*/()".includes(c)) {
      out.push({ t: "op", v: c });
      i += 1;
    } else {
      return null;
    }
  }
  return out;
}

/** 数式を計算する。読めなければ null */
function evaluate(tokens: Token[]): number | null {
  let pos = 0;
  const peek = () => tokens[pos];
  const expr = (): number | null => {
    let left = term();
    if (left === null) return null;
    for (let t = peek(); t && t.t === "op" && (t.v === "+" || t.v === "-"); t = peek()) {
      pos += 1;
      const right = term();
      if (right === null) return null;
      left = t.v === "+" ? left + right : left - right;
    }
    return left;
  };
  const term = (): number | null => {
    let left = unary();
    if (left === null) return null;
    for (let t = peek(); t && t.t === "op" && (t.v === "*" || t.v === "/"); t = peek()) {
      pos += 1;
      const right = unary();
      if (right === null) return null;
      left = t.v === "*" ? left * right : left / right;
    }
    return left;
  };
  const unary = (): number | null => {
    const t = peek();
    if (t && t.t === "op" && (t.v === "-" || t.v === "+")) {
      pos += 1;
      const v = unary();
      return v === null ? null : t.v === "-" ? -v : v;
    }
    return primary();
  };
  const primary = (): number | null => {
    const t = peek();
    if (!t) return null;
    if (t.t === "num") {
      pos += 1;
      return t.v;
    }
    if (t.v === "(") {
      pos += 1;
      const v = expr();
      if (v === null || peek()?.t !== "op" || (peek() as { v: string }).v !== ")") return null;
      pos += 1;
      return v;
    }
    return null;
  };
  const v = expr();
  return v !== null && pos === tokens.length && Number.isFinite(v) ? v : null;
}

/**
 * 打った文字を数にする。`current` は今の値（`*2` のような、演算子から始まる式に使う）。読めなければ null。
 * 数だけなら今までと同じ値（`Number(raw)`）
 */
export function parseNumeric(raw: string, current?: number): number | null {
  const text = raw.trim();
  if (text === "") return null;
  const plain = Number(text);
  if (Number.isFinite(plain)) return plain;
  const tokens = tokenize(text);
  if (!tokens || tokens.length === 0) return null;
  const first = tokens[0];
  // `*` `/` から始まる: 今の値に対する計算（`-`・`+` は数の符号）
  if (first.t === "op" && (first.v === "*" || first.v === "/")) {
    if (current === undefined || !Number.isFinite(current)) return null;
    return evaluate([{ t: "num", v: current }, ...tokens]);
  }
  return evaluate(tokens);
}

/** ラベルのドラッグ 1 画素あたりの変化量（Unity と同じ: 値が大きいほど速く、Shift で 10 倍・Alt で 1/10） */
export function scrubStep(value: number, integer: boolean, e: { shiftKey: boolean; altKey: boolean }): number {
  const base = integer ? 0.25 : Math.max(1, Math.sqrt(Math.abs(value))) * 0.03;
  return base * (e.shiftKey ? 10 : 1) * (e.altKey ? 0.1 : 1);
}

/** 画面に出す数（浮動小数点の誤差の尾を落とす） */
export function formatScrubbed(value: number, integer: boolean): string {
  if (integer) return String(Math.round(value));
  return String(Number(value.toPrecision(7)));
}

/** 数の欄の表示。Unity と同じく有効 7 桁にする（float の誤差の `-0.70000005` を `-0.7` に）。数でなければそのまま */
export function formatFloat(text: string): string {
  const n = Number(text);
  return text.trim() !== "" && Number.isFinite(n) && !Number.isInteger(n) ? String(Number(n.toPrecision(7))) : text;
}
