using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Win32;

namespace Unibridge.App;

/// <summary>設定の窓で変える値（config.json）。backend には環境変数で渡す。</summary>
sealed class AppSettings
{
    public string? ProjectsRoot { get; set; }
    public string? UnityEditorPath { get; set; }
    public int? RedisPort { get; set; }
    public int? BackendPort { get; set; }
    public int? FrontPort { get; set; }
    /// <summary>auto（口に Redis が立っていればそれを使う。無ければ同梱のを起こす）／external（下の host:port の Redis だけを使う。同梱のは起こさない）</summary>
    public string RedisMode { get; set; } = "auto";
    /// <summary>external のときの接続先（空なら 127.0.0.1）</summary>
    public string? RedisHost { get; set; }
    public string? RedisPassword { get; set; }
    /// <summary>auto / ja / en</summary>
    public string Language { get; set; } = "auto";
    public bool SetupShown { get; set; }

    static readonly JsonSerializerOptions Json = new() { WriteIndented = true, DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull };

    public static AppSettings Load(string path)
    {
        try { if (File.Exists(path)) return JsonSerializer.Deserialize<AppSettings>(File.ReadAllText(path), Json) ?? new(); }
        catch { }
        return new();
    }

    public void Save(string path)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path, JsonSerializer.Serialize(this, Json));
    }

    // ---- ログオン時の自動起動（HKCU\...\Run。管理者不要、タスクマネージャーでも切れる） ----
    const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    public static bool GetAutoStart()
    {
        using var k = Registry.CurrentUser.OpenSubKey(RunKey);
        return k?.GetValue("unibridge") != null;
    }
    public static void SetAutoStart(bool on)
    {
        using var k = Registry.CurrentUser.CreateSubKey(RunKey);
        if (on) k.SetValue("unibridge", "\"" + Environment.ProcessPath + "\"");
        else k.DeleteValue("unibridge", false);
    }
}
