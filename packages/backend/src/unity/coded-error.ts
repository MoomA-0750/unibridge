import { CODED_TEXT, CodedError, type ApiErrorParams } from "../api-errors.js";

/**
 * Unity 側の失敗の本文（C# の `UnibridgeError`。`ub:<code>{…} <英語>`）を、ログ行の中から探して
 * CodedError（code は `unity.<code>`）にする。見つからなければ null（今までどおりの英語の失敗にする）。
 *
 * 例外は `[UnibridgeTools] Xxx failed: UnibridgeError: ub:… ` のように前置き付きで、
 * 例外の型や TargetInvocationException に包まれた形でも行の途中に出るので、行のどこにあっても拾う
 */
export function unityCodedError(lines: readonly string[]): CodedError | null {
  for (const line of lines) {
    const parsed = parseCodedText(line);
    if (parsed) return new CodedError(`unity.${parsed.code}`, parsed.params, parsed.message || parsed.code);
  }
  return null;
}

/** `ub:<code>{…} <本文>` を読む（行のどこにあってもよい） */
export function parseCodedText(text: string): { code: string; params: ApiErrorParams; message: string } | null {
  const m = CODED_TEXT.exec(text);
  if (!m) return null;
  let params: ApiErrorParams = {};
  try {
    const raw = JSON.parse(m[2]) as Record<string, unknown>;
    params = Object.fromEntries(
      Object.entries(raw).map(([k, v]) => [k, typeof v === "number" ? v : String(v ?? "")]),
    );
  } catch {
    return null;
  }
  return { code: m[1], params, message: m[3].trim() };
}
