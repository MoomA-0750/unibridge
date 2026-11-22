namespace Unibridge.App;

/// <summary>
/// 置き場と口。config.json（設定の窓）を読み、コマンドラインで上書きできる。
///   --root &lt;dir&gt;（node\ redis\ packages\ frontend\ がある所。既定はこの exe の場所）
///   --data &lt;dir&gt;（redis・logs・config・config.json を置く所の試験用の別置き。既定 %LOCALAPPDATA%\unibridge）
///   --redis-port --backend-port --front-port
/// </summary>
sealed class AppConfig
{
    public string Root { get; init; } = AppContext.BaseDirectory.TrimEnd('\\');
    public string Data { get; init; } = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "unibridge");
    public int RedisPort { get; init; } = 6391;
    public int BackendPort { get; init; } = 3001;
    public int FrontPort { get; init; } = 3000;
    /// <summary>true のとき backend に UNIBRIDGE_CONFIG_DIR=Data\config を渡す（試験用の別の置き場）</summary>
    public bool IsolatedConfig { get; init; }
    public AppSettings Settings { get; init; } = new();
    public string SettingsPath { get; init; } = "";

    public string LogDir => Path.Combine(Data, "logs");
    public string Url => $"http://127.0.0.1:{FrontPort}/";
    /// <summary>backend の設定・データの置き場（unibridge の既定は ~/.unibridge）</summary>
    public string ConfigDir => IsolatedConfig ? Path.Combine(Data, "config") : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".unibridge");
    public string DownloadsDir => Path.Combine(ConfigDir, "browser", "downloads");
    public string ProjectsRoot => Settings.ProjectsRoot is { Length: > 0 } p ? p : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "UnityProjects");

    public static AppConfig FromArgs(string[] args)
    {
        string? Get(string name)
        {
            for (int i = 0; i < args.Length - 1; i++) if (args[i] == name) return args[i + 1];
            return null;
        }
        var def = new AppConfig();
        var data = Get("--data");
        var dataDir = (data ?? def.Data).TrimEnd('\\');
        var settingsPath = data != null
            ? Path.Combine(dataDir, "config.json")
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "unibridge", "config.json");
        var s = AppSettings.Load(settingsPath);
        int Port(string name, int? fromSettings, int d) => int.TryParse(Get(name), out var v) ? v : fromSettings ?? d;
        L.Set(s.Language);
        return new AppConfig
        {
            Root = (Get("--root") ?? def.Root).TrimEnd('\\'),
            Data = dataDir,
            RedisPort = Port("--redis-port", s.RedisPort, def.RedisPort),
            BackendPort = Port("--backend-port", s.BackendPort, def.BackendPort),
            FrontPort = Port("--front-port", s.FrontPort, def.FrontPort),
            IsolatedConfig = data != null,
            Settings = s,
            SettingsPath = settingsPath,
        };
    }
}
