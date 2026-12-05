using System;
using System.Text;

/// <summary>
/// 画面に出る失敗（例外・エラーのログ行）の、英語の取り決め。
///
/// 本文は <c>ub:&lt;code&gt;{&lt;差し込みの JSON&gt;} &lt;英語の本文&gt;</c> の形にする。例:
/// <c>ub:animator.parameter_not_found{"name":"Speed"} Parameter not found: Speed</c>。
/// backend（packages/backend/src/unity/coded-error.ts）がこれを見つけて CodedError（code は <c>unity.&lt;code&gt;</c>）に直し、
/// 画面が辞書の <c>error.unity.&lt;code&gt;</c> で訳す。辞書に無い・古い backend のときは英語の本文が出る。
///
/// ★日本語の文を Unity 側に書かない（英語の画面に日本語のまま出ていた。decisions.md 12-05）。
///   code は小文字・数字・_ を . で区切ったもの。差し込みの名前は英語。
/// </summary>
public class UnibridgeError : Exception
{
    public readonly string Code;

    /// <param name="code">例 "animator.parameter_not_found"</param>
    /// <param name="english">英語の本文（1 行。差し込みは埋めた形で）</param>
    /// <param name="kv">差し込み。名前と値を交互に（"name", o.paramName, "index", 3）</param>
    public UnibridgeError(string code, string english, params object[] kv) : base(Text(code, english, kv))
    {
        Code = code;
    }

    /// <summary>例外にせず、ログ行（Debug.LogError）に同じ取り決めの本文を書くとき</summary>
    public static string Text(string code, string english, params object[] kv)
    {
        var sb = new StringBuilder();
        sb.Append("ub:").Append(code).Append('{');
        for (int i = 0; i + 1 < kv.Length; i += 2)
        {
            if (i > 0) sb.Append(',');
            Quote(sb, Convert.ToString(kv[i]));
            sb.Append(':');
            Quote(sb, kv[i + 1] == null ? "" : Convert.ToString(kv[i + 1], System.Globalization.CultureInfo.InvariantCulture));
        }
        sb.Append("} ");
        // 本文は 1 行に収める（backend は行の終わりまでを本文として読む）
        sb.Append((english ?? "").Replace("\r", " ").Replace("\n", " "));
        return sb.ToString();
    }

    static void Quote(StringBuilder sb, string s)
    {
        sb.Append('"');
        foreach (char c in s ?? "")
        {
            switch (c)
            {
                case '"': sb.Append("\\\""); break;
                case '\\': sb.Append("\\\\"); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4"));
                    else sb.Append(c);
                    break;
            }
        }
        sb.Append('"');
    }
}
