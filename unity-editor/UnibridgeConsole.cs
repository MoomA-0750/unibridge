using System;
using System.Collections.Generic;
using System.Text;
using UnityEditor;
using UnityEngine;

// ---------------------------------------------------------------------------
// Unity の Console と同じもの（画面の Console パネルの「Unity」）。
//
// Unity が出したログ（ツールの Debug.Log・警告・エラー・例外。コンパイルの失敗も）を、スタックトレース
// ごと常駐の中に控える。unibridge 自身の通常の行（[Unibridge…]）は Unity の Console にも出るが、
// 画面の Console の「unibridge」側に出ているので、ここには入れない（警告・エラーは入れる）。
//
// 呼び出し:
//   ReadUnityConsole -since N
//     → [UnibridgeConsole] {"cleared":C,"last":L,"items":[{"seq":..,"time":..,"type":"Log|Warning|Error|Exception|Assert","message":"..","stack":".."}]}
//   ClearUnityConsole → 控えを空にする（Unity の Console の Clear と同じ）
// ---------------------------------------------------------------------------
public static partial class UnibridgeTools
{
    private class ConsoleEntry
    {
        public long seq;
        public long time;
        public string type;
        public string message;
        public string stack;
    }

    private const int ConsoleMax = 2000;
    private const int ConsoleReadMax = 300;
    private const int ConsoleStackMax = 6000;
    private static readonly object consoleLock = new object();
    private static readonly LinkedList<ConsoleEntry> consoleEntries = new LinkedList<ConsoleEntry>();
    private static long consoleSeq;
    /// <summary>消した時点の番号（画面はこれより前を消す）</summary>
    private static long consoleCleared;

    [InitializeOnLoadMethod]
    private static void HookUnityConsole()
    {
        Application.logMessageReceivedThreaded -= OnUnityConsoleLog;
        Application.logMessageReceivedThreaded += OnUnityConsoleLog;
    }

    private static void OnUnityConsoleLog(string condition, string stackTrace, LogType type)
    {
        if (condition == null) return;
        // 自分の通常の行は入れない（画面の Console の unibridge 側に出ている。結果の行で埋まらないように）
        if (type == LogType.Log && condition.StartsWith("[Unibridge")) return;
        if (condition.StartsWith("[UnibridgeConsole]")) return;
        // ★unibridge が画面なしで窓を描く（仮の窓）ときに Unity が出す「OnGUI の外で呼んだ」類の
        //   エラーは入れない。本物の Unity の画面では出ないもので、Inspector を開くたびに何十件も出た
        if (stackTrace != null && stackTrace.Contains("UnibridgeTools:HeadlessImguiPass")
            && condition.Contains("outside an editor OnGUI")) return;
        var e = new ConsoleEntry
        {
            time = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            type = type.ToString(),
            message = condition.Length > 20000 ? condition.Substring(0, 20000) : condition,
            stack = string.IsNullOrEmpty(stackTrace)
                ? ""
                : stackTrace.Length > ConsoleStackMax ? stackTrace.Substring(0, ConsoleStackMax) : stackTrace,
        };
        lock (consoleLock)
        {
            e.seq = ++consoleSeq;
            consoleEntries.AddLast(e);
            while (consoleEntries.Count > ConsoleMax) consoleEntries.RemoveFirst();
        }
    }

    public static void ReadUnityConsole()
    {
        try
        {
            long since = 0;
            long.TryParse(GetArg("-since") ?? "0", out since);
            var picked = new List<ConsoleEntry>();
            long last, cleared;
            lock (consoleLock)
            {
                foreach (ConsoleEntry e in consoleEntries)
                    if (e.seq > since && e.seq > consoleCleared) picked.Add(e);
                last = consoleSeq;
                cleared = consoleCleared;
            }
            // 多すぎたら新しい方を残す（古い方は「途中を飛ばした」として画面に出す）
            bool skipped = picked.Count > ConsoleReadMax;
            if (skipped) picked = picked.GetRange(picked.Count - ConsoleReadMax, ConsoleReadMax);
            var sb = new StringBuilder();
            sb.Append("{\"cleared\":").Append(cleared).Append(",\"last\":").Append(last)
              .Append(",\"skipped\":").Append(skipped ? "true" : "false").Append(",\"items\":[");
            for (int i = 0; i < picked.Count; i++)
            {
                ConsoleEntry e = picked[i];
                if (i > 0) sb.Append(',');
                sb.Append("{\"seq\":").Append(e.seq)
                  .Append(",\"time\":").Append(e.time)
                  .Append(",\"type\":\"").Append(EscapeJson(e.type))
                  .Append("\",\"message\":\"").Append(EscapeJson(e.message))
                  .Append("\",\"stack\":\"").Append(EscapeJson(e.stack)).Append("\"}");
            }
            sb.Append("]}");
            Debug.Log("[UnibridgeConsole] " + sb);
        }
        catch (Exception ex)
        {
            Debug.LogError($"[UnibridgeTools] ReadUnityConsole failed: {ex}");
            Done(1);
            return;
        }
        Done(0);
    }

    public static void ClearUnityConsole()
    {
        lock (consoleLock)
        {
            consoleCleared = consoleSeq;
            consoleEntries.Clear();
        }
        Debug.Log("[UnibridgeConsole] {\"ok\":true}");
        Done(0);
    }
}
