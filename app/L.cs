using System.Globalization;
using System.Resources;

namespace Unibridge.App;

/// <summary>
/// 画面の言葉。文言は Strings.resx（英語・既定）と Strings.ja.resx（日本語）に置く。
/// 言語は Windows の表示言語（CurrentUICulture）に従い、日本語以外と訳の無い文言は英語に戻る（ResourceManager の既定の動き）。
/// アプリの中に言語の切り替えは持たない。
/// </summary>
static class L
{
    static readonly ResourceManager Res = new("Unibridge.App.Strings", typeof(L).Assembly);

    /// <summary>そのままの文言</summary>
    public static string S(string key) => Res.GetString(key, CultureInfo.CurrentUICulture) ?? key;

    /// <summary>{0} などを差し込む文言（数・日付は表示言語の書式）</summary>
    public static string F(string key, params object?[] args) => string.Format(CultureInfo.CurrentUICulture, S(key), args);

    /// <summary>
    /// 数で単数・複数が変わる文言。キーは "{base}One" と "{base}Other" の 2 つを置く。
    /// 日本語には区別が無いので両方に同じ文を置く。args には count も含めて渡す。
    /// </summary>
    public static string P(string baseKey, long count, params object?[] args) => F(baseKey + (count == 1 ? "One" : "Other"), args);
}
