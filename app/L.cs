using System.Globalization;

namespace Unibridge.App;

/// <summary>表示の言葉（日本語・英語）。L.T("日本語", "English")。設定の language が auto なら OS の表示言語に従う。</summary>
static class L
{
    public static bool Ja { get; private set; } = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "ja";

    public static void Set(string? language)
    {
        Ja = language switch
        {
            "ja" => true,
            "en" => false,
            _ => CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "ja",
        };
    }

    public static string T(string ja, string en) => Ja ? ja : en;
}
