namespace Unibridge.Tray;

/// <summary>
/// 置き場と口。フェーズ4で config.json と設定の窓から埋める。今はコマンドラインの上書きだけ。
///   --root &lt;dir&gt;（node\ redis\ packages\ frontend\ がある所。既定はこの exe の場所）
///   --data &lt;dir&gt;（redis・logs・config を置く所。既定 %LOCALAPPDATA%\unibridge）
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

    public string LogDir => Path.Combine(Data, "logs");
    public string Url => $"http://127.0.0.1:{FrontPort}/";

    public static AppConfig FromArgs(string[] args)
    {
        string? Get(string name)
        {
            for (int i = 0; i < args.Length - 1; i++) if (args[i] == name) return args[i + 1];
            return null;
        }
        int Port(string name, int d) => int.TryParse(Get(name), out var v) ? v : d;
        var def = new AppConfig();
        var data = Get("--data");
        return new AppConfig
        {
            Root = (Get("--root") ?? def.Root).TrimEnd('\\'),
            Data = (data ?? def.Data).TrimEnd('\\'),
            RedisPort = Port("--redis-port", def.RedisPort),
            BackendPort = Port("--backend-port", def.BackendPort),
            FrontPort = Port("--front-port", def.FrontPort),
            IsolatedConfig = data != null,
        };
    }
}
