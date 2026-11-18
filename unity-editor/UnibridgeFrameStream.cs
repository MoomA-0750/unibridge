using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEditor;

// ---------------------------------------------------------------------------
// Scene・Game の配信用の、つなぎっぱなしの線（常駐の `/preview-stream`）。
//
// `/run` で `RenderPreviewFrame` を1枚ずつ頼むと、1枚ごとに「接続 → 列に積む → 次の update で
// 描く → ReadPixels で GPU を待つ → ファイルに書く → backend が読む」を払う。960×544 で
// Unity の中 10ms、頼んで返るまで 26ms かかり、30fps が天井だった。
//
// ここでは backend が線を1本つないだまま、1行ずつ「この引数で1枚」（{id, args}）を送る。
// メインスレッドは update ごとに頼まれた分を描き、画素は AsyncGPUReadback で
// **GPU を待たずに**読む（読み終わるのは数 tick 後）。読めた順に、同じ線へ
// [4バイト長][JSON の見出し][4バイト長][画素] で返す。ファイルは使わない。
//
// 視点の無い1枚（自動で寄せる）は backend が今までどおり `/run` で頼む（寄せた結果の
// ログを読むため）。ここで扱うのは視点のある Scene と Game と、Preview タブの選んだ物（`-objectPreview 1`）。
// ---------------------------------------------------------------------------
public static partial class UnibridgeTools
{
    [Serializable]
    private class FrameWant
    {
        public int id;
        public string[] args;
        /// <summary>受け取った時刻（描き始めまでの待ちを測る）</summary>
        [NonSerialized] public long receivedTicks;
    }

    private class FrameStreamConn
    {
        public readonly Queue<FrameWant> wants = new Queue<FrameWant>();
        public readonly BlockingCollection<byte[]> outbox = new BlockingCollection<byte[]>();
        public volatile bool closed;
    }

    private class PendingReadback
    {
        public FrameStreamConn conn;
        public int id;
        public int width;
        public int height;
        public AsyncGPUReadbackRequest request;
        /// <summary>"rgba" か "nv12"</summary>
        public string format = "rgba";
        public double renderMs;
        public double queueMs;
        public long startedTicks;
    }

    private static readonly List<FrameStreamConn> frameStreams = new List<FrameStreamConn>();
    private static readonly List<PendingReadback> pendingReadbacks = new List<PendingReadback>();

    /// <summary>読みかけの1枚の上限。GPU が数枚遅れて返すので、その分だけ先に描いておける</summary>
    // WaitReadbackInline が true の今は、読み終わってから積むので「読みかけ」は溜まらない（1 tick に描く枚数の上限としてだけ効く）
    private const int MaxPendingReadbacks = 3;

    /// <summary>受信スレッドで呼ぶ。線が切れるまで戻らない</summary>
    private static void HandleFrameStream(TcpClient client, NetworkStream stream)
    {
        // 頼みは間が空く（止まっている間は来ない）ので、読みの上限は掛けない
        client.ReceiveTimeout = 0;
        client.SendTimeout = 5000;
        byte[] head = Encoding.ASCII.GetBytes(
            "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nConnection: close\r\n\r\n");
        stream.Write(head, 0, head.Length);
        stream.Flush();

        var conn = new FrameStreamConn();
        lock (frameStreams) frameStreams.Add(conn);

        var writer = new Thread(() =>
        {
            try
            {
                foreach (byte[] msg in conn.outbox.GetConsumingEnumerable())
                {
                    stream.Write(msg, 0, msg.Length);
                }
            }
            catch
            {
                // 相手が切った
            }
            conn.closed = true;
        })
        {
            IsBackground = true,
            Name = "UnibridgeFrameWriter",
        };
        writer.Start();

        try
        {
            var reader = new StreamReader(stream, new UTF8Encoding(false));
            string line;
            while (!conn.closed && !daemonStopping && (line = reader.ReadLine()) != null)
            {
                if (line.Length == 0) continue;
                FrameWant want;
                try
                {
                    want = JsonUtility.FromJson<FrameWant>(line);
                }
                catch
                {
                    continue;
                }
                if (want == null) continue;
                want.receivedTicks = DateTime.UtcNow.Ticks;
                lock (conn.wants) conn.wants.Enqueue(want);
            }
        }
        catch
        {
            // 切れた
        }
        finally
        {
            conn.closed = true;
            lock (frameStreams) frameStreams.Remove(conn);
            conn.outbox.CompleteAdding();
            writer.Join(2000);
        }
    }

    /// <summary>
    /// メインスレッド（常駐のポンプ）から毎 tick 呼ぶ。読み終わった1枚を返し、頼まれた分を描く
    /// </summary>
    /// <summary>
    /// 描いた後、読み終わるのをこの時間までは同じ tick の中で待つ。★次の tick（約10ms おき）まで
    /// 待つと、GPU から読めるまでが 21〜32ms に揺れ、間が空いて見えた（2026-11-03、tofu）
    /// </summary>
    private const int ReadbackSpinMs = 4;

    /// <summary>描いたらその場で読み終わるまで待つ（RenderFrameForStream）</summary>
    private const bool WaitReadbackInline = true;

    private static void PumpFrameStreams()
    {
        CompleteReadbacks();
        RequestFrames();
        if (pendingReadbacks.Count == 0) return;
        // WaitReadbackInline が true の今は、ここに来る分はもう読み終わっていて、下の待ちは1回目で抜ける（false に戻したとき用に残す）
        GL.Flush();
        var sw = System.Diagnostics.Stopwatch.StartNew();
        while (pendingReadbacks.Count > 0 && sw.ElapsedMilliseconds < ReadbackSpinMs)
        {
            if (!CompleteReadbacks()) Thread.Sleep(0);
        }
    }

    /// <summary>読み終わった順に返す（GPU は頼んだ順に終える）。1枚でも返したら true</summary>
    private static bool CompleteReadbacks()
    {
        bool any = false;
        while (pendingReadbacks.Count > 0)
        {
            PendingReadback p = pendingReadbacks[0];
            if (!p.request.done) p.request.Update();
            if (!p.request.done) break;
            any = true;
            pendingReadbacks.RemoveAt(0);
            if (p.conn.closed) continue;
            if (p.request.hasError)
            {
                SendFrameError(p.conn, p.id, "GPU readback failed");
                continue;
            }
            byte[] pixels = p.request.GetData<byte>().ToArray();
            double readbackMs = (DateTime.UtcNow.Ticks - p.startedTicks) / (double)TimeSpan.TicksPerMillisecond;
            SendFrame(p.conn, p.id, p.width, p.height, p.format, pixels, p.renderMs, readbackMs, p.queueMs);
        }
        return any;
    }

    /// <summary>頼まれた分を描く（読みかけが上限に達するまで）</summary>
    private static void RequestFrames()
    {
        FrameStreamConn[] conns;
        lock (frameStreams)
        {
            if (frameStreams.Count == 0) return;
            conns = frameStreams.ToArray();
        }
        foreach (FrameStreamConn conn in conns)
        {
            while (pendingReadbacks.Count < MaxPendingReadbacks && !conn.closed)
            {
                FrameWant want;
                lock (conn.wants)
                {
                    if (conn.wants.Count == 0) break;
                    want = conn.wants.Dequeue();
                }
                RenderFrameForStream(conn, want);
            }
        }
    }

    private static void RenderFrameForStream(FrameStreamConn conn, FrameWant want)
    {
        long started = DateTime.UtcNow.Ticks;
        double queueMs = want.receivedTicks > 0 ? (started - want.receivedTicks) / (double)TimeSpan.TicksPerMillisecond : 0;
        var sw = System.Diagnostics.Stopwatch.StartNew();
        // GetArg・TryLoadScene などは常駐の引数（requestArgs）を読む
        string[] saved = requestArgs;
        requestArgs = want.args ?? new string[0];
        try
        {
            int width = Mathf.Clamp(ParseIntArg("-width", 960), 64, 3840);
            int height = Mathf.Clamp(ParseIntArg("-height", 540), 64, 2160);
            TryLoadScene(out string _, true);

            if (GetArg("-gameView") == "1")
            {
                Camera gameCam = FindGameCamera();
                if (gameCam == null)
                {
                    SendFrameError(conn, want.id, "no-game-camera");
                    return;
                }
                Texture2D tex = RenderGameCamera(gameCam, width, height);
                SendFrame(conn, want.id, width, height, "rgb24", tex.GetRawTextureData(), sw.Elapsed.TotalMilliseconds, 0);
                return;
            }

            RenderTexture rt;
            bool objectPreview = GetArg("-objectPreview") == "1";
            if (objectPreview)
            {
                // Preview タブの、選んだ物だけを描く絵（UnibridgePreview.cs）。視点は yaw・pitch・distance（寄り）だけ
                rt = RenderObjectPreviewForStream(width, height, out string why);
                if (rt == null || !SystemInfo.supportsAsyncGPUReadback)
                {
                    SendFrameError(conn, want.id, why ?? "no-async-readback");
                    return;
                }
            }
            else
            {
                if (!TryReadPose(out PreviewPose pose))
                {
                    SendFrameError(conn, want.id, "no-pose");
                    return;
                }
                List<GameObject> outline = ResolveOutlineTargets(GetArg("-selectedId"));
                rt = RenderPreviewToTarget(pose, width, height, outline);
            }

            if (!SystemInfo.supportsAsyncGPUReadback)
            {
                Texture2D tex = ReadPreviewTarget(width, height);
                SendFrame(conn, want.id, width, height, "rgb24", tex.GetRawTextureData(), sw.Elapsed.TotalMilliseconds, 0);
                return;
            }
            // ★NV12 で頼まれたら、GPU で上下を返した NV12（YUV420）にしてから読む（読む量が RGBA の 3/8、
            //   backend の ffmpeg が上下を返す・色を直す手間も無くなる。2026-11-19）。作れなければ RGBA のまま
            string format = "rgba";
            RenderTexture source = rt;
            if (GetArg("-nv12") == "1" && width % 2 == 0 && height % 2 == 0)
            {
                RenderTexture nv12 = ConvertToNv12(rt, width, height);
                if (nv12 != null)
                {
                    source = nv12;
                    format = "nv12";
                }
            }
            // 頼んだ時点の中身を読む（この後で描き先を使い回しても、前の1枚は壊れない）
            AsyncGPUReadbackRequest request = format == "nv12"
                ? AsyncGPUReadback.Request(source, 0, TextureFormat.R8)
                : AsyncGPUReadback.Request(source, 0, TextureFormat.RGBA32);
            // ★読み終わるのを次の tick まで持ち越すと、読めるまでが 12〜40ms に揺れた（tick の間隔と、
            //   Unity が読み出しを片付ける時機次第）。描くのは小さい1枚で GPU は数 ms で終わるので、
            //   ここで待ち切る（2026-11-13、cramgent からの実測で揺れの元がここだった）
            if (WaitReadbackInline) request.WaitForCompletion();
            pendingReadbacks.Add(new PendingReadback
            {
                conn = conn,
                id = want.id,
                width = width,
                height = height,
                format = format,
                request = request,
                renderMs = sw.Elapsed.TotalMilliseconds,
                queueMs = queueMs,
                startedTicks = started,
            });
        }
        catch (Exception e)
        {
            SendFrameError(conn, want.id, e.Message);
        }
        finally
        {
            requestArgs = saved;
        }
    }

    // --- NV12 にする（GPU で） ------------------------------------------------
    // 出す絵: 幅 W・高さ H×1.5 の 1 チャンネル。上から H 行が明るさ（Y）、残り H/2 行が U・V を交互に並べたもの。
    // 行は絵の上から並べる（ffmpeg の vflip を要らなくする）。色の式は ffmpeg の既定（BT.601・limited）に合わせる
    // （今までの「RGBA を ffmpeg が yuv420p に直す」と同じ色になるように）
    private const string Nv12ShaderSource = @"
Shader ""Hidden/UnibridgeNV12"" {
  Properties { _MainTex ("""", 2D) = ""white"" {} }
  SubShader {
    ZTest Always Cull Off ZWrite Off
    Pass {
      CGPROGRAM
      #pragma vertex vert_img
      #pragma fragment frag
      #include ""UnityCG.cginc""
      sampler2D _MainTex;
      float4 _Nv12Size; // x=W y=H z=ガンマに戻す(1/0)
      float3 rgbAt(float2 uv) {
        float3 c = tex2D(_MainTex, uv).rgb;
        if (_Nv12Size.z > 0.5) c = LinearToGammaSpace(c);
        return saturate(c);
      }
      float4 frag (v2f_img i) : SV_Target {
        float W = _Nv12Size.x; float H = _Nv12Size.y;
        float r = floor(i.uv.y * H * 1.5);
        float x = floor(i.uv.x * W);
        if (r < H) {
          float3 c = rgbAt(float2((x + 0.5) / W, 1.0 - (r + 0.5) / H));
          return (16.0 + 65.481 * c.r + 128.553 * c.g + 24.966 * c.b) / 255.0;
        }
        float cr = r - H;
        float cx = floor(x * 0.5);
        // 2×2 の真ん中を拾う（双線形で 4 画素の平均になる）
        float3 c = rgbAt(float2((2.0 * cx + 1.0) / W, 1.0 - (2.0 * cr + 1.0) / H));
        float u = 128.0 - 37.797 * c.r - 74.203 * c.g + 112.0 * c.b;
        float v = 128.0 + 112.0 * c.r - 93.786 * c.g - 18.214 * c.b;
        return (fmod(x, 2.0) < 0.5 ? u : v) / 255.0;
      }
      ENDCG
    }
  }
}";
    private static Material nv12Material;
    private static bool nv12Failed;
    private static RenderTexture nv12Target;

    /// <summary>描いた絵を NV12 の 1 チャンネルの絵にする。作れなければ null（RGBA のまま読む）</summary>
    private static RenderTexture ConvertToNv12(RenderTexture src, int width, int height)
    {
        if (nv12Failed) return null;
        try
        {
            if (nv12Material == null)
            {
                Shader shader = ShaderUtil.CreateShaderAsset(Nv12ShaderSource, false);
                if (shader == null || !shader.isSupported || ShaderUtil.ShaderHasError(shader))
                {
                    nv12Failed = true;
                    Debug.LogWarning("[UnibridgeTools] NV12 のシェーダーを作れなかったので、RGBA のまま送ります");
                    return null;
                }
                shader.hideFlags = HideFlags.HideAndDontSave;
                nv12Material = new Material(shader) { hideFlags = HideFlags.HideAndDontSave };
            }
            int h = height * 3 / 2;
            if (nv12Target == null || nv12Target.width != width || nv12Target.height != h)
            {
                if (nv12Target != null) { nv12Target.Release(); UnityEngine.Object.DestroyImmediate(nv12Target); }
                nv12Target = new RenderTexture(width, h, 0, RenderTextureFormat.R8, RenderTextureReadWrite.Linear)
                {
                    hideFlags = HideFlags.HideAndDontSave,
                    filterMode = FilterMode.Point,
                };
                nv12Target.Create();
            }
            bool toGamma = QualitySettings.activeColorSpace == ColorSpace.Linear && src.sRGB;
            nv12Material.SetVector("_Nv12Size", new Vector4(width, height, toGamma ? 1f : 0f, 0f));
            src.filterMode = FilterMode.Bilinear;
            Graphics.Blit(src, nv12Target, nv12Material);
            return nv12Target;
        }
        catch (Exception e)
        {
            nv12Failed = true;
            Debug.LogWarning($"[UnibridgeTools] NV12 にできなかったので、RGBA のまま送ります: {e.Message}");
            return null;
        }
    }

    private static void SendFrame(FrameStreamConn conn, int id, int width, int height, string format, byte[] pixels,
                                  double renderMs, double readbackMs, double queueMs = 0)
    {
        string json =
            $"{{\"id\":{id},\"ok\":true,\"width\":{width},\"height\":{height},\"format\":\"{format}\"," +
            $"\"renderMs\":{renderMs.ToString("0.0", System.Globalization.CultureInfo.InvariantCulture)}," +
            $"\"readbackMs\":{readbackMs.ToString("0.0", System.Globalization.CultureInfo.InvariantCulture)}," +
            $"\"queueMs\":{queueMs.ToString("0.0", System.Globalization.CultureInfo.InvariantCulture)}}}";
        Enqueue(conn, json, pixels);
    }

    private static void SendFrameError(FrameStreamConn conn, int id, string error)
    {
        string safe = (error ?? "").Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\n", " ");
        Enqueue(conn, $"{{\"id\":{id},\"ok\":false,\"error\":\"{safe}\"}}", new byte[0]);
    }

    private static void Enqueue(FrameStreamConn conn, string json, byte[] body)
    {
        if (conn.closed) return;
        byte[] head = Encoding.UTF8.GetBytes(json);
        var msg = new byte[8 + head.Length + body.Length];
        WriteBe(msg, 0, head.Length);
        Buffer.BlockCopy(head, 0, msg, 4, head.Length);
        WriteBe(msg, 4 + head.Length, body.Length);
        Buffer.BlockCopy(body, 0, msg, 8 + head.Length, body.Length);
        try
        {
            conn.outbox.Add(msg);
        }
        catch (InvalidOperationException)
        {
            // 閉じた後
        }
    }

    private static void WriteBe(byte[] buf, int offset, int value)
    {
        buf[offset] = (byte)(value >> 24);
        buf[offset + 1] = (byte)(value >> 16);
        buf[offset + 2] = (byte)(value >> 8);
        buf[offset + 3] = (byte)value;
    }
}
