// =============================================================================
// UnibridgeTools.cs
// Unity Editor側の処理群。
//
// 2通りの呼ばれ方をする:
//   - 常駐モード（既定） … StartDaemon で待ち受け、backendがHTTPで指示を投げる
//   - バッチ実行         … 従来どおり -executeMethod で1回だけ実行して終了する
// どちらでも各メソッドの本体は共通で、引数の入口と終了の出口だけが切り替わる。
//
// 配置先: Assets/Editor/UnibridgeTools.cs
// =============================================================================

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using UnityEngine;
using UnityEngine.UIElements;
using UnityEditor;
using UnityEditor.SceneManagement;

public static partial class UnibridgeTools
{
    // -------------------------------------------------------------------------
    // 共通: 引数の取得と終了処理
    //
    // 呼び出し方が2通りある:
    //   (a) 従来のバッチ実行  … -executeMethod で起動され、引数はコマンドライン、
    //                          終了は EditorApplication.Exit
    //   (b) 常駐（デーモン）  … StartDaemon で待ち受け、引数はリクエストで渡され、
    //                          終了コードは記録するだけでプロセスは生かし続ける
    //
    // 各メソッドの本体は(a)(b)で共通。差し替えるのはこの「入口」と「出口」だけ。
    // 引数をコマンドラインと同じ文字列配列の形で受け取ることで、GetArgの
    // 解釈ロジックをそのまま再利用できる。
    // -------------------------------------------------------------------------

    /// <summary>非nullなら常駐のリクエストを処理中。その場合はこちらを引数として使う</summary>
    private static string[] requestArgs = null;

    /// <summary>常駐のリクエスト処理中に Done() で記録される終了コード</summary>
    private static int daemonExitCode = 0;

    private static string GetArg(string name)
    {
        string[] args = requestArgs ?? System.Environment.GetCommandLineArgs();
        for (int i = 0; i < args.Length - 1; i++)
        {
            if (args[i] == name) return args[i + 1];
        }
        return null;
    }

    /// <summary>
    /// 処理の終了。バッチ実行ではプロセスを終了し、常駐では終了コードを記録するだけ。
    /// 呼び出し側は従来どおり Done(1); return; で以降の処理を飛ばす。
    /// </summary>
    private static void Done(int code)
    {
        if (requestArgs != null)
        {
            daemonExitCode = code;
            return;
        }
        EditorApplication.Exit(code);
    }

    // -------------------------------------------------------------------------
    // シーンをロードするユーティリティ
    // 優先順位:
    //   1. コマンドライン引数 -scenePath
    //   2. 環境変数 UNIBRIDGE_SCENE_PATH
    //   3. Assets 以下の最初の .unity ファイル（自動検出）
    //
    // 【重要】既に開いているシーンは開き直さない（findings.md F3）
    // 常駐モードでは1つのUnityが連続してリクエストを処理する。無条件に
    // OpenScene(Single) を呼ぶと、前のリクエストがシーン上に作ったものが
    // 警告もログも無しに消える。NDMF の Manual bake がまさにこれで、
    // 生成した Plum(Clone) は消えるのに Assets 側の生成物だけがディスクに残る。
    //
    // しかも bake 後の scene.isDirty は False のままなので、「未保存の変更が
    // あるかどうか」では判定できない。**パスの一致だけ**で判定する。
    // 明示的な要求が無い場合は、今開いているシーンをそのまま使う。
    // -------------------------------------------------------------------------
    private static bool TryLoadScene(out string loadedPath) => TryLoadScene(out loadedPath, false);

    /// <param name="quiet">「既に開いています」を書かない。映像の配信はコマごとに呼ぶので、
    /// ★毎コマ同じ行がログに積もっていた（2026-11-15）</param>
    private static bool TryLoadScene(out string loadedPath, bool quiet)
    {
        loadedPath = null;

        // 1. コマンドライン引数
        string scenePath = GetArg("-scenePath");

        // 2. 環境変数
        if (string.IsNullOrEmpty(scenePath))
            scenePath = System.Environment.GetEnvironmentVariable("UNIBRIDGE_SCENE_PATH");

        // 既に開いているシーンで足りるなら、開き直さずにそれを使う。
        // 明示要求が無い（scenePath が空）場合も、今開いているものを優先する。
        // 自動検出は「まだ何も開いていない」ときの最後の手段に降格させる。
        if (IsSceneAlreadyOpen(scenePath, out loadedPath, quiet)) return true;

        // 3. 自動検出
        if (string.IsNullOrEmpty(scenePath))
        {
            string[] guids = AssetDatabase.FindAssets("t:Scene", new[] { "Assets" });
            if (guids.Length == 0)
            {
                Debug.LogWarning("[UnibridgeTools] シーンが見つかりませんでした。空のシーンでキャプチャします。");
                return false;
            }
            // 最後に更新されたものを選ぶ。画面のシーン一覧（GET /api/scenes）も同じ順で先頭を選ぶ。
            // ★前は名前順（Scene フォルダ優先）で、起動直後の1枚目（「Unity で開く」の撮影）だけ
            //   画面と違うシーン（New Scene 1）を開き、Scene に何も映らなかった（2026-10-15）
            scenePath = guids
                .Select(g => AssetDatabase.GUIDToAssetPath(g))
                .OrderByDescending(p => File.GetLastWriteTimeUtc(p))
                .ThenBy(p => p)
                .First();
        }

        // 自動検出の結果が既に開いているものと同じなら、やはり開き直さない
        if (IsSceneAlreadyOpen(scenePath, out loadedPath, quiet)) return true;

        Debug.Log($"[UnibridgeTools] シーンを開きます: {scenePath}");
        var scene = EditorSceneManager.OpenScene(scenePath, OpenSceneMode.Single);
        if (!scene.IsValid())
        {
            Debug.LogError($"[UnibridgeTools] {UnibridgeError.Text("tools.scene_open_failed", $"Could not open the scene: {scenePath}", "path", scenePath)}");
            return false;
        }

        loadedPath = scenePath;
        return true;
    }

    /// <summary>
    /// 今開いているシーンで要求を満たせるかを判定する（findings.md F3）。
    /// wanted が空なら「何か有効なシーンが開いていればそれでよい」、
    /// wanted があれば「そのパスが開いていること」を要求する。
    ///
    /// パス比較は大文字小文字を区別しない。macOS/Windows のファイルシステムが
    /// 区別しない以上、区別して「別のシーンだ」と誤判定して開き直すほうが害が大きい
    /// （開き直しは前のリクエストの成果を無言で消す）。
    ///
    /// Prefabモード中は active.path が空になるためここでは false を返し、
    /// 従来どおり OpenScene に進む（＝Prefabステージを閉じてシーンに戻る）。
    /// </summary>
    private static bool IsSceneAlreadyOpen(string wanted, out string openPath, bool quiet = false)
    {
        openPath = null;

        var active = EditorSceneManager.GetActiveScene();
        // ★Play 中はアクティブなシーンが元のシーンでないことがある（エミュレータ系が作るシーンなど）。
        //   開いているシーンの中から探し、見つかればそれをアクティブにする。Play 中は OpenScene が
        //   使えない（InvalidOperationException）ので、見つからないときも開き直さずに今のものを使う
        if (EditorApplication.isPlaying && !string.IsNullOrEmpty(wanted))
        {
            for (int i = 0; i < UnityEngine.SceneManagement.SceneManager.sceneCount; i++)
            {
                var sc = UnityEngine.SceneManagement.SceneManager.GetSceneAt(i);
                if (sc.isLoaded && string.Equals(NormalizeAssetPath(sc.path), NormalizeAssetPath(wanted),
                                                 StringComparison.OrdinalIgnoreCase))
                {
                    if (sc != active) UnityEngine.SceneManagement.SceneManager.SetActiveScene(sc);
                    openPath = sc.path;
                    return true;
                }
            }
            if (!quiet) Debug.LogWarning($"[UnibridgeTools] Play 中なので {wanted} を開けません。今のシーンのまま進めます: {active.path}");
            openPath = active.path;
            return active.IsValid();
        }
        if (!active.IsValid() || !active.isLoaded || string.IsNullOrEmpty(active.path))
            return false;

        if (!string.IsNullOrEmpty(wanted)
            && !string.Equals(NormalizeAssetPath(active.path), NormalizeAssetPath(wanted),
                              StringComparison.OrdinalIgnoreCase))
        {
            // ★重ねて開いているシーン（Additive）の1つなら、閉じずにそれをアクティブにする
            //   （開き直すと、重ねたほかのシーンが閉じてしまう）
            for (int i = 0; i < UnityEngine.SceneManagement.SceneManager.sceneCount; i++)
            {
                var sc = UnityEngine.SceneManagement.SceneManager.GetSceneAt(i);
                if (sc.isLoaded && string.Equals(NormalizeAssetPath(sc.path), NormalizeAssetPath(wanted), StringComparison.OrdinalIgnoreCase))
                {
                    UnityEngine.SceneManagement.SceneManager.SetActiveScene(sc);
                    openPath = sc.path;
                    return true;
                }
            }
            return false;
        }

        openPath = active.path;
        if (!quiet) Debug.Log($"[UnibridgeTools] シーンは既に開いています。開き直しません: {openPath}");
        return true;
    }

    /// <summary>
    /// 編集したシーンを保存する。**Play 中は保存しない**（Unity が許さない。Play 中の変更は抜けると
    /// 消える。画面が Play 中の注意を出す）。Unity の Editor でも Play 中の変更はそのまま効いて保存されない
    /// </summary>
    private static void SaveEditedScene(UnityEngine.SceneManagement.Scene scene)
    {
        if (EditorApplication.isPlayingOrWillChangePlaymode)
        {
            Debug.Log($"[UnibridgeTools] Play 中なので保存しません（抜けると消えます）: {scene.path}");
            return;
        }
        EditorSceneManager.MarkSceneDirty(scene);
        EditorSceneManager.SaveScene(scene);
        Debug.Log($"[UnibridgeTools] シーンを保存しました: {scene.path}");
        // 重ねて開いているほかのシーン（Additive）も、変わっていれば一緒に保存する
        for (int i = 0; i < UnityEngine.SceneManagement.SceneManager.sceneCount; i++)
        {
            var other = UnityEngine.SceneManagement.SceneManager.GetSceneAt(i);
            // ★NDMF のプレビューなどパッケージが開くシーン（Packages/...）まで保存していた。
            //   Assets の下のシーンだけにする（2026-11-15）
            if (other == scene || !other.isLoaded || !other.isDirty || !IsProjectScene(other)) continue;
            EditorSceneManager.SaveScene(other);
            Debug.Log($"[UnibridgeTools] 重ねて開いているシーンも保存しました: {other.path}");
        }
    }

    private static string NormalizeAssetPath(string path)
    {
        if (string.IsNullOrEmpty(path)) return path;
        return path.Replace('\\', '/').TrimEnd('/');
    }

    // -------------------------------------------------------------------------
    // 自動フレーミング。
    // Phase 0の実測でアバターがフレームの約2%しか写っていなかった問題への対応。
    // VRCSDKの型に直接依存すると、SDK未導入プロジェクトでのコンパイルが壊れるため、
    // 「シーン内の全Renderer」から汎用的にバウンディングボックスを求める方式にした。
    //
    // **シーンのカメラを動かす版（`FrameCameraOnContent`）は消した。**
    // 動かした結果が開いたまま残り、次の保存でシーンファイルに書き込まれていた
    // （findings F21-6）。撮影・ストリームとも `AutoPose` で視点を計算し、
    // 専用カメラ（`HideFlags.HideAndDontSave`）で描く。
    // -------------------------------------------------------------------------

    /// <summary>
    /// シーンの中身が収まる「中心」と「そこからの距離」を求める。
    /// 撮影の自動フレーミングと、プレビューの初期視点の**両方**がこれを使う。
    /// 求め方を1か所にしておかないと、撮った絵と流れている絵の構図がずれる。
    /// </summary>
    private static bool TryComputeContentFrame(Camera cam, GameObject focus, out Vector3 center, out float distance)
    {
        center = Vector3.zero;
        distance = 1f;

        // 注視対象があれば、その配下のRendererだけを見る。
        //
        // **どのツールにも依存しない。** 「指したものに寄る」だけの機能で、
        // 使う側（メニュー実行の結果・Hierarchyの選択など）が対象を決める。
        // 対象の配下にRendererが1つも無い場合は**黙ってシーン全体に落とさない**。
        // falseを返して呼び出し側に「寄れなかった」と言わせる（F21-1）
        if (focus != null)
        {
            Renderer[] focused = focus.GetComponentsInChildren<Renderer>(false)
                .Where(r => r.enabled)
                .ToArray();

            if (focused.Length == 0)
            {
                Debug.LogWarning($"[UnibridgeTools] {focus.name} の配下にRendererが無く、寄せられません");
                return false;
            }

            return ComputeFrameFromRenderers(cam, focused, out center, out distance);
        }

        // アバターは基本的にSkinnedMeshRenderer（ボーン・ブレンドシェイプのため）。
        // 地面・環境オブジェクトは通常ただのMeshRendererで、しかも巨大なことが多く、
        // 全Rendererを合成するとそちらに引っ張られてアバターが小さく写ってしまう
        // （実機で確認: 地面を含めるとdistance=4.5になり、アバターが画面の一部にしか
        // 写らなかった）。SkinnedMeshRendererがあればそちらだけを優先する
        Renderer[] renderers = UnityEngine.Object.FindObjectsOfType<SkinnedMeshRenderer>()
            .Where(r => r.gameObject.activeInHierarchy && r.enabled)
            .Cast<Renderer>()
            .ToArray();

        if (renderers.Length == 0)
        {
            renderers = UnityEngine.Object.FindObjectsOfType<Renderer>()
                .Where(r => r.gameObject.activeInHierarchy && r.enabled)
                .ToArray();
        }

        if (renderers.Length == 0)
        {
            Debug.LogWarning("[UnibridgeTools] Rendererが見つからず、カメラの自動フレーミングをスキップします");
            return false;
        }

        return ComputeFrameFromRenderers(cam, renderers, out center, out distance);
    }

    /// <summary>
    /// Rendererの集合から「中心」と「そこからの距離」を求める。
    /// シーン全体を見る場合も、注視対象の配下だけを見る場合もここに合流する。
    /// </summary>
    private static bool ComputeFrameFromRenderers(Camera cam, Renderer[] renderers, out Vector3 center, out float distance)
    {
        Bounds bounds = ContentBounds(renderers[0]);
        for (int i = 1; i < renderers.Length; i++)
            bounds.Encapsulate(ContentBounds(renderers[i]));

        // bounds.extents.magnitude（3次元対角線の半分）を単純に球の半径として使うと、
        // T字ポーズで腕を広げた分まで含めた対角線基準になり、実際に必要な距離より
        // かなり遠くなってしまう（実機で確認: これだとdistance=4.5でアバターが
        // 画面の一部にしか写らなかった）。「縦方向はvFOV、横方向はhFOVでそれぞれ
        // ちょうど収まる距離」を別々に計算し、大きい方を採用する方式に直した
        float halfHeight = Mathf.Max(bounds.extents.y, 0.01f);
        float halfWidth = Mathf.Max(bounds.extents.x, bounds.extents.z, 0.01f);

        float vFovRad = cam.fieldOfView * Mathf.Deg2Rad;
        float hFovRad = 2f * Mathf.Atan(Mathf.Tan(vFovRad * 0.5f) * cam.aspect);

        float distanceForHeight = halfHeight / Mathf.Tan(vFovRad * 0.5f);
        float distanceForWidth = halfWidth / Mathf.Tan(hFovRad * 0.5f);

        // 余白として1.15倍（EARSの「十分な大きさ」を満たしつつ多少の余白は残す）
        distance = Mathf.Max(distanceForHeight, distanceForWidth) * 1.15f;
        center = bounds.center;

        Debug.Log($"[UnibridgeTools] カメラを自動フレーミングしました（center={bounds.center}, halfHeight={halfHeight:F2}, halfWidth={halfWidth:F2}, distance={distance:F2}）");
        return true;
    }

    /// <summary>
    /// 寄せるときに使う、そのRendererの中身の範囲（ワールド座標）。
    ///
    /// **SkinnedMeshRenderer の `bounds` は中身の大きさではない。** カリング用に
    /// 作者が自由に設定できる値で、画面外で消えないよう巨大にしてあるアバターがある
    /// （Chocolat は全メッシュが ±162.9m。これで寄せると325m先から撮ることになり、
    /// アバターが点になって写らなかった）。メッシュ自体の範囲を、
    /// Rendererのある位置へ写して使う
    /// </summary>
    private static Bounds ContentBounds(Renderer r)
    {
        if (!(r is SkinnedMeshRenderer smr) || smr.sharedMesh == null) return r.bounds;

        Bounds local = smr.sharedMesh.bounds;
        Matrix4x4 m = smr.transform.localToWorldMatrix;
        Bounds world = new Bounds(m.MultiplyPoint3x4(local.center), Vector3.zero);
        for (int i = 0; i < 8; i++)
        {
            Vector3 corner = local.center + Vector3.Scale(local.extents, new Vector3(
                (i & 1) == 0 ? -1 : 1,
                (i & 2) == 0 ? -1 : 1,
                (i & 4) == 0 ? -1 : 1));
            world.Encapsulate(m.MultiplyPoint3x4(corner));
        }
        return world;
    }

    // -------------------------------------------------------------------------
    // 注視対象（-focusId）
    //
    // 「増えたものを見せてほしい」に応えるための汎用の口。**特定のツールを
    // 知らない**——メニュー実行の結果でも、Hierarchyの選択でも、
    // GlobalObjectId を渡せば同じように寄る。
    //
    // 引けなかったときに黙ってシーン全体へ落とすことは**しない**。
    // 保存されていないオブジェクトのidはInstanceID由来で、ドメインリロードを
    // 跨ぐと振り直される可能性がある（F21-1）。「寄ったつもりで全体が写っている」
    // のが一番たちが悪いので、状態をログ行として返して呼び出し側に言わせる。
    // -------------------------------------------------------------------------

    /// <summary>注視対象の解決結果。frontendがそのまま文言に使えるよう文字列で持つ</summary>
    private const string FocusStateNone = "none";
    private const string FocusStateOk = "ok";
    private const string FocusStateUnresolved = "unresolved";
    private const string FocusStateNoRenderers = "no-renderers";

    /// <summary>
    /// `-focusId` を読んで解決する。指定が無ければ `focus = null` / `none`。
    /// 解決できた場合だけ `focus` が入る。
    /// </summary>
    private static string ResolveFocusTarget(out GameObject focus)
    {
        focus = null;
        string focusId = GetArg("-focusId");
        if (string.IsNullOrEmpty(focusId)) return FocusStateNone;

        if (!GlobalObjectId.TryParse(focusId, out GlobalObjectId gid))
        {
            Debug.LogWarning($"[UnibridgeTools] 注視対象のidをパースできません: {focusId}");
            return FocusStateUnresolved;
        }

        var go = GlobalObjectId.GlobalObjectIdentifierToObjectSlow(gid) as GameObject;
        if (go == null)
        {
            Debug.LogWarning($"[UnibridgeTools] 注視対象が見つかりません: {focusId}");
            return FocusStateUnresolved;
        }

        focus = go;
        return FocusStateOk;
    }

    /// <summary>
    /// 寄せるために解決する。**描けない対象は解決できなかったのと同じ扱い**にする。
    /// 「見つかったが何も写らない」は、呼ぶ側から見れば寄れていないのと変わらない。
    /// </summary>
    private static string ResolveFocusForFraming(out GameObject focus)
    {
        string state = ResolveFocusTarget(out focus);
        if (focus == null) return state;

        if (!focus.GetComponentsInChildren<Renderer>(false).Any(r => r.enabled))
        {
            Debug.LogWarning($"[UnibridgeTools] {focus.name} の配下にRendererが無く、寄せられません");
            focus = null;
            return FocusStateNoRenderers;
        }

        return FocusStateOk;
    }

    /// <summary>
    /// 注視の結果を1行で報告する。backendがこれを拾ってfrontendへ渡す。
    /// **指定が無かったときは何も出さない**（毎フレーム流れると他のログが読めない）
    /// </summary>
    private static void ReportFocus(string state, GameObject focus)
    {
        if (state == FocusStateNone) return;
        string name = focus != null ? focus.name : "";
        Debug.Log($"[UnibridgePreview] focus {{\"state\":\"{state}\",\"name\":\"{EscapeJson(name)}\"}}");
    }

    // -------------------------------------------------------------------------
    // プレビュー（ストリームと視点操作。S8）
    //
    // 呼び出し: RenderPreviewFrame -out <path> [-width 960 -height 540 -quality 75]
    //           [-targetX .. -targetY .. -targetZ .. -yaw .. -pitch .. -distance ..]
    //           [-focusId <GlobalObjectId>]
    //
    // 視点はUnity側に持たない。frontendが持っていて毎回渡ってくる。常駐は
    // ドメインリロードや起動し直しで静的フィールドを失うので、こちらが正を持つと
    // 「画面では動かしたのにUnityは元の位置」という食い違いが起きる。
    // 視点が渡ってこなかった1枚目だけ、自動フレーミングした視点を計算して返す。
    // -------------------------------------------------------------------------

    /// <summary>軌道カメラの視点。注視点を中心に、方位角・仰角・距離で表す</summary>
    private struct PreviewPose
    {
        public Vector3 target;
        public float yaw;
        public float pitch;
        public float distance;
        /// <summary>平行投影（Unity の Scene ビューの Iso）。写る高さは透視で注視点の距離に写る高さと同じにする</summary>
        public bool ortho;
    }

    /// <summary>
    /// プレビュー専用のカメラ。
    ///
    /// **シーンの Camera.main は絶対に使わない。** 撮影（CaptureScreenshot）は
    /// シーンのカメラのTransformを直接動かしているが、あちらは毎回シーンを
    /// 開き直すので巻き戻る。ストリームは開き直さないため、同じことをすると
    /// 次の編集の SaveScene で**動かしたカメラがシーンに焼き付く**。
    /// `HideFlags.HideAndDontSave` はそのうえでの二重の歯止め。
    /// </summary>
    private static Camera previewCamera;

    /// <summary>描画先の使い回し。毎フレーム作り直すと確保だけで時間を食う</summary>
    private static RenderTexture previewRt;
    private static Texture2D previewTex;

    private static Camera EnsurePreviewCamera()
    {
        // シーンを開き直すとGameObjectごと消えるが、Unityの == null は
        // 破棄済みオブジェクトにも true を返すのでこの判定で拾える
        if (previewCamera != null) return previewCamera;

        var go = new GameObject("_UnibridgePreviewCamera");
        go.hideFlags = HideFlags.HideAndDontSave;
        Camera cam = go.AddComponent<Camera>();
        cam.clearFlags = CameraClearFlags.Skybox;
        cam.fieldOfView = 60f;
        cam.nearClipPlane = 0.01f;
        cam.farClipPlane = 1000f;
        // 自動描画には参加させない。cam.Render() で必要な時だけ描く
        cam.enabled = false;
        previewCamera = cam;
        return cam;
    }

    private static void ApplyPose(Camera cam, PreviewPose pose)
    {
        Quaternion rot = Quaternion.Euler(pose.pitch, pose.yaw, 0f);
        cam.transform.rotation = rot;
        cam.transform.position = pose.target - (rot * Vector3.forward) * pose.distance;
        cam.orthographic = pose.ortho;
        if (pose.ortho) cam.orthographicSize = pose.distance * Mathf.Tan(cam.fieldOfView * 0.5f * Mathf.Deg2Rad);
    }

    private static float ParseFloatArg(string name, float fallback)
    {
        string raw = GetArg(name);
        float v;
        if (string.IsNullOrEmpty(raw)) return fallback;
        return float.TryParse(raw, System.Globalization.NumberStyles.Float,
                              System.Globalization.CultureInfo.InvariantCulture, out v)
            ? v
            : fallback;
    }

    private static int ParseIntArg(string name, int fallback)
    {
        string raw = GetArg(name);
        int v;
        if (string.IsNullOrEmpty(raw)) return fallback;
        return int.TryParse(raw, out v) ? v : fallback;
    }

    /// <summary>引数に視点が載っていれば読む。1つでも欠けていたら「無し」とする</summary>
    private static bool TryReadPose(out PreviewPose pose)
    {
        pose = new PreviewPose();
        if (string.IsNullOrEmpty(GetArg("-distance"))) return false;

        pose.target = new Vector3(
            ParseFloatArg("-targetX", 0f),
            ParseFloatArg("-targetY", 0f),
            ParseFloatArg("-targetZ", 0f));
        pose.yaw = ParseFloatArg("-yaw", 180f);
        pose.pitch = ParseFloatArg("-pitch", 0f);
        pose.distance = Mathf.Max(ParseFloatArg("-distance", 3f), 0.01f);
        pose.ortho = GetArg("-ortho") == "1";
        return true;
    }

    /// <summary>
    /// 自動フレーミングの結果を軌道カメラの形で返す。
    /// 撮影と同じ `TryComputeContentFrame` を使うので、**構図は撮影と一致する**。
    /// </summary>
    private static PreviewPose AutoPose(Camera cam, GameObject focus)
    {
        Vector3 center;
        float distance;
        bool framed = TryComputeContentFrame(cam, focus, out center, out distance);

        // 注視対象に寄れなかった場合はシーン全体で取り直す。
        // **黙って落とすのではない**——呼び出し側が `ReportFocus` で状態を返している
        if (!framed && focus != null)
            framed = TryComputeContentFrame(cam, null, out center, out distance);

        if (!framed)
        {
            center = Vector3.zero;
            distance = 3f;
        }

        // 撮影と同じ「やや正面」の向き
        Vector3 direction = new Vector3(0f, 0.15f, -1f).normalized;
        Vector3 euler = Quaternion.LookRotation(direction).eulerAngles;

        var pose = new PreviewPose { target = center, distance = distance };
        // eulerAngles は 0〜360 で返る。frontend側で仰角を ±89 に丸めるので、
        // ここで ±180 の範囲に直しておかないと初期値が丸めに引っかかる
        pose.pitch = euler.x > 180f ? euler.x - 360f : euler.x;
        pose.yaw = euler.y > 180f ? euler.y - 360f : euler.y;
        return pose;
    }

    private static string PoseJson(PreviewPose p)
    {
        var c = System.Globalization.CultureInfo.InvariantCulture;
        return "{"
            + $"\"targetX\":{p.target.x.ToString("F4", c)},"
            + $"\"targetY\":{p.target.y.ToString("F4", c)},"
            + $"\"targetZ\":{p.target.z.ToString("F4", c)},"
            + $"\"yaw\":{p.yaw.ToString("F3", c)},"
            + $"\"pitch\":{p.pitch.ToString("F3", c)},"
            + $"\"distance\":{p.distance.ToString("F4", c)}"
            + "}";
    }

    // -------------------------------------------------------------------------
    // 選んだ物の縁取りと、押した点の物を引く（Unity の Scene ビューと同じ）
    //
    // プレビューのカメラは cam.Render() で描くだけなので、Scene ビューが描く選択の縁取りは
    // 付かない。描いた後に、選んだ物の Renderer を形だけ別の絵（マスク）に描き、その縁を
    // オレンジで重ねる。押した点の物は、全部の Renderer を番号の色で描いて、その点の色を読む。
    // シェーダーは画面なしの常駐でもプロジェクトに置かずに使えるよう、文字列から作る
    // -------------------------------------------------------------------------

    private const string SelectionShaderSource = @"
Shader ""Hidden/UnibridgeSelection"" {
  Properties { _MainTex ("""", 2D) = ""black"" {} }
  SubShader {
    // 0: 形だけを白で描く（隠れている所も縁取る。Unity と同じ）
    Pass {
      ZTest Always ZWrite Off Cull Off
      CGPROGRAM
      #pragma vertex vert
      #pragma fragment frag
      #include ""UnityCG.cginc""
      float4 vert(float4 v : POSITION) : SV_POSITION { return UnityObjectToClipPos(v); }
      fixed4 frag() : SV_Target { return 1; }
      ENDCG
    }
    // 1: マスクの縁（外側 2px）をオレンジで重ねる
    Pass {
      ZTest Always ZWrite Off Cull Off
      Blend SrcAlpha OneMinusSrcAlpha
      CGPROGRAM
      #pragma vertex vert_img
      #pragma fragment frag
      #include ""UnityCG.cginc""
      sampler2D _MainTex;
      float4 _MainTex_TexelSize;
      fixed4 frag(v2f_img i) : SV_Target {
        float c = tex2D(_MainTex, i.uv).r;
        float m = 0;
        for (int x = -2; x <= 2; x++)
          for (int y = -2; y <= 2; y++)
            m = max(m, tex2D(_MainTex, i.uv + float2(x, y) * _MainTex_TexelSize.xy).r);
        return fixed4(1, 0.4, 0, saturate(m - c));
      }
      ENDCG
    }
    // 2: 押した点を引く。Renderer ごとの番号を色で描く（手前の物が残る）
    Pass {
      ZTest LEqual ZWrite On Cull Off
      CGPROGRAM
      #pragma vertex vert
      #pragma fragment frag
      #include ""UnityCG.cginc""
      float4 _UnibridgeId;
      float4 vert(float4 v : POSITION) : SV_POSITION { return UnityObjectToClipPos(v); }
      float4 frag() : SV_Target { return _UnibridgeId; }
      ENDCG
    }
  }
}";

    private static Material selectionMaterial;
    private static bool selectionMaterialFailed;

    private static Material SelectionMaterial()
    {
        if (selectionMaterial != null) return selectionMaterial;
        if (selectionMaterialFailed) return null;
        Shader shader = ShaderUtil.CreateShaderAsset(SelectionShaderSource, false);
        if (shader == null || ShaderUtil.ShaderHasError(shader) || !shader.isSupported)
        {
            // 縁取り・引くのが効かないだけで、絵は描ける。毎フレーム作り直さない
            selectionMaterialFailed = true;
            Debug.LogWarning("[UnibridgePreview] 選択の縁取りのシェーダーを作れませんでした");
            return null;
        }
        shader.hideFlags = HideFlags.HideAndDontSave;
        selectionMaterial = new Material(shader) { hideFlags = HideFlags.HideAndDontSave };
        return selectionMaterial;
    }

    /// <summary>縁取る物の id（カンマ区切りで複数）と、引いた結果（毎フレーム GlobalObjectId を引くと遅いので控える）</summary>
    private static string outlineId;
    private static List<GameObject> outlineGos = new List<GameObject>();

    private static List<GameObject> ResolveOutlineTargets(string ids)
    {
        if (string.IsNullOrEmpty(ids)) return null;
        // 引けていた物が消えたら（シーンを開き直した等）引き直す
        if (ids == outlineId && outlineGos.Count > 0 && outlineGos.TrueForAll(g => g != null)) return outlineGos;
        // ★1つも見つからなかったときは控えが効かず、配信の1コマごとに引き直していた（2026-11-15）。
        //   見つからなかったことは少しのあいだ控える（その間に物ができても、遅れて縁取るだけ）
        double now = EditorApplication.timeSinceStartup;
        if (ids == outlineId && outlineGos.Count == 0 && now < outlineMissUntil) return outlineGos;
        outlineId = ids;
        outlineGos = GameObjectsOfIds(ids);
        outlineMissUntil = outlineGos.Count == 0 ? now + 1.0 : 0;
        return outlineGos;
    }
    private static double outlineMissUntil;

    // ------------------------------------------------------------------
    // Scene の目（隠す）と、押せなくする印（Unity の SceneVisibilityManager）。
    // 隠した物は Scene の絵に描かず、押せなくした物は押しても囲んでも引かない（Unity と同じ）。
    // 毎フレーム全部の物を見ると遅いので、隠した Renderer は印か木が変わったときだけ数え直す
    // ------------------------------------------------------------------
    private static List<Renderer> hiddenRenderers;
    private static bool visibilityHooked;

    private static void HookVisibility()
    {
        if (visibilityHooked) return;
        visibilityHooked = true;
        SceneVisibilityManager.visibilityChanged += () => hiddenRenderers = null;
        EditorApplication.hierarchyChanged += () => hiddenRenderers = null;
        EditorSceneManager.sceneOpened += (_, __) => hiddenRenderers = null;
    }

    private static bool IsSceneHidden(GameObject go) => SceneVisibilityManager.instance.IsHidden(go, false);

    private static bool IsScenePickable(GameObject go) =>
        !SceneVisibilityManager.instance.IsPickingDisabled(go, false) && !IsSceneHidden(go);

    private static List<Renderer> HiddenRenderers()
    {
        HookVisibility();
        if (hiddenRenderers != null) return hiddenRenderers;
        var list = new List<Renderer>();
        List<Renderer> all = CollectSceneRenderers();
        foreach (Renderer r in all)
        {
            GameObject owner = r.gameObject;
            if (IsPreviewProxy(r))
            {
                Renderer original = PreviewProxyOriginal(r, all);
                if (original == null) continue;
                owner = original.gameObject;
            }
            if (IsSceneHidden(owner)) list.Add(r);
        }
        hiddenRenderers = list;
        return list;
    }

    /// <summary>形を描ける Renderer（メッシュを持つものだけ。パーティクルなどは除く）と、その部分メッシュの数</summary>
    private static int DrawableSubmeshes(Renderer r)
    {
        if (r == null || !r.enabled || !r.gameObject.activeInHierarchy) return 0;
        if (r is SkinnedMeshRenderer smr) return smr.sharedMesh != null ? smr.sharedMesh.subMeshCount : 0;
        if (r is MeshRenderer)
        {
            var mf = r.GetComponent<MeshFilter>();
            return mf != null && mf.sharedMesh != null ? mf.sharedMesh.subMeshCount : 0;
        }
        return 0;
    }

    /// <summary>
    /// NDMF（Modular Avatar など）のプレビューが置く仮の Renderer か。プレビュー中は元の Renderer の
    /// 代わりにこれが描かれる。保存されず（DontSave）、Hierarchy にも出ない
    /// </summary>
    private const string PreviewProxyPrefix = "Proxy renderer for ";

    private static bool IsPreviewProxy(Renderer r)
    {
        return (r.gameObject.hideFlags & HideFlags.DontSave) != 0 && r.name.StartsWith(PreviewProxyPrefix, StringComparison.Ordinal);
    }

    /// <summary>開いているシーンの、形を描ける Renderer（Hierarchy に出る物と、NDMF の仮の物）</summary>
    private static List<Renderer> CollectSceneRenderers()
    {
        var list = new List<Renderer>();
        for (int s = 0; s < UnityEngine.SceneManagement.SceneManager.sceneCount; s++)
        {
            UnityEngine.SceneManagement.Scene scene = UnityEngine.SceneManagement.SceneManager.GetSceneAt(s);
            if (!scene.isLoaded) continue;
            foreach (GameObject root in scene.GetRootGameObjects())
                foreach (Renderer r in root.GetComponentsInChildren<Renderer>(false))
                {
                    if (DrawableSubmeshes(r) == 0) continue;
                    bool hidden = (r.gameObject.hideFlags & (HideFlags.HideInHierarchy | HideFlags.DontSave)) != 0;
                    if (!hidden || IsPreviewProxy(r)) list.Add(r);
                }
        }
        return list;
    }

    /// <summary>
    /// 仮の Renderer の元。名前（「Proxy renderer for 元の名前」）が同じ物のうち、いちばん近くにある物。
    /// NDMF は対応を外に出していないので、名前と位置で当てる
    /// </summary>
    private static Renderer PreviewProxyOriginal(Renderer proxy, List<Renderer> renderers)
    {
        string name = proxy.name.Substring(PreviewProxyPrefix.Length);
        Vector3 at = proxy.bounds.center;
        Renderer best = null;
        float bestDist = float.MaxValue;
        foreach (Renderer r in renderers)
        {
            if (r == proxy || r.name != name || IsPreviewProxy(r)) continue;
            float d = (r.bounds.center - at).sqrMagnitude;
            if (d < bestDist)
            {
                bestDist = d;
                best = r;
            }
        }
        return best;
    }

    private static void DrawSelectionOutline(Camera cam, RenderTexture target, List<GameObject> selectedList)
    {
        Material mat = SelectionMaterial();
        if (mat == null || selectedList == null) return;
        var renderers = new List<Renderer>();
        var replaced = new HashSet<Renderer>();
        List<Renderer> all = CollectSceneRenderers();
        var hidden = new HashSet<Renderer>(HiddenRenderers());
        foreach (GameObject selected in selectedList)
        {
            if (selected == null || !selected.activeInHierarchy) continue;
            CollectOutlineRenderers(selected, all, renderers, replaced);
        }
        renderers.RemoveAll(r => hidden.Contains(r));
        if (renderers.Count == 0) return;
        DrawOutlineMask(cam, target, mat, renderers);
    }

    private static void CollectOutlineRenderers(GameObject selected, List<Renderer> all, List<Renderer> renderers, HashSet<Renderer> replaced)
    {
        // ★NDMF のプレビュー中は元の Renderer が描かれず、形も古い。代わりに描かれている仮の物で縁取る
        foreach (Renderer r in all)
        {
            if (!IsPreviewProxy(r)) continue;
            Renderer original = PreviewProxyOriginal(r, all);
            if (original == null || !original.transform.IsChildOf(selected.transform)) continue;
            if (!renderers.Contains(r)) renderers.Add(r);
            replaced.Add(original);
        }
        foreach (Renderer r in selected.GetComponentsInChildren<Renderer>(false))
            if (!replaced.Contains(r) && DrawableSubmeshes(r) > 0 && !renderers.Contains(r)) renderers.Add(r);
    }

    private static void DrawOutlineMask(Camera cam, RenderTexture target, Material mat, List<Renderer> renderers)
    {
        RenderTextureFormat fmt = SystemInfo.SupportsRenderTextureFormat(RenderTextureFormat.R8)
            ? RenderTextureFormat.R8
            : RenderTextureFormat.ARGB32;
        RenderTexture mask = RenderTexture.GetTemporary(target.width, target.height, 0, fmt, RenderTextureReadWrite.Linear);
        var cb = new UnityEngine.Rendering.CommandBuffer { name = "UnibridgeSelectionOutline" };
        try
        {
            cb.SetRenderTarget(mask);
            cb.ClearRenderTarget(false, true, Color.clear);
            cb.SetViewProjectionMatrices(cam.worldToCameraMatrix, cam.projectionMatrix);
            foreach (Renderer r in renderers)
            {
                int n = DrawableSubmeshes(r);
                for (int i = 0; i < n; i++) cb.DrawRenderer(r, mat, i, 0);
            }
            cb.Blit(mask, target, mat, 1);
            Graphics.ExecuteCommandBuffer(cb);
        }
        finally
        {
            cb.Release();
            RenderTexture.ReleaseTemporary(mask);
        }
    }

    /// <summary>
    /// 押した点の物を引く。Unity の Scene ビューと同じく、Prefab の中の物を押したら、まず Prefab の
    /// いちばん外の根を選び、同じ Prefab の中を選んでいる状態で押したら押した物そのものを選ぶ
    /// 呼び出し: PickPreviewObject -x X -y Y -width W -height H（視点）[-currentId 今選んでいる物]
    /// </summary>
    public static void PickPreviewObject()
    {
        try
        {
            int width = Mathf.Clamp(ParseIntArg("-width", 960), 16, 1920);
            int height = Mathf.Clamp(ParseIntArg("-height", 540), 16, 1080);
            int x = Mathf.Clamp(ParseIntArg("-x", 0), 0, width - 1);
            int y = Mathf.Clamp(ParseIntArg("-y", 0), 0, height - 1);
            // 囲んで選ぶときは、(x, y) から幅・高さの枠（Unity の Scene ビューの四角で選ぶのと同じ）
            int rw = Mathf.Clamp(ParseIntArg("-rectWidth", 0), 0, width - x);
            int rh = Mathf.Clamp(ParseIntArg("-rectHeight", 0), 0, height - y);
            bool rect = rw > 0 && rh > 0;
            if (!rect)
            {
                rw = 1;
                rh = 1;
            }
            TryLoadScene(out string _);
            if (!TryReadPose(out PreviewPose pose))
            {
                Debug.LogError($"[UnibridgeTools] PickPreviewObject: {UnibridgeError.Text("tools.preview_pose_missing", $"No camera pose was given")}");
                Done(1);
                return;
            }
            Material mat = SelectionMaterial();
            if (mat == null)
            {
                Debug.LogError($"[UnibridgeTools] PickPreviewObject: {UnibridgeError.Text("tools.pick_shader_failed", $"Could not create the picking shader")}");
                Done(1);
                return;
            }
            Camera cam = EnsurePreviewCamera();
            cam.aspect = (float)width / height;
            ApplyPose(cam, pose);

            List<Renderer> all = CollectSceneRenderers();
            // ★隠した物・押せなくした物は引かない（Unity と同じく、後ろの物が引ける）。仮の物は元の物の印で決める
            var renderers = new List<Renderer>();
            foreach (Renderer r in all)
            {
                GameObject owner = r.gameObject;
                if (IsPreviewProxy(r))
                {
                    Renderer original = PreviewProxyOriginal(r, all);
                    if (original != null) owner = original.gameObject;
                }
                if (IsScenePickable(owner)) renderers.Add(r);
            }

            RenderTexture rt = RenderTexture.GetTemporary(width, height, 24, RenderTextureFormat.ARGB32, RenderTextureReadWrite.Linear);
            var cb = new UnityEngine.Rendering.CommandBuffer { name = "UnibridgePick" };
            var px = new Texture2D(rw, rh, TextureFormat.RGBA32, false, true);
            RenderTexture active = RenderTexture.active;
            var hits = new List<int>();
            try
            {
                // ★先に一度カメラで描く。スキンのメッシュ（体・服）は描かれるときに形が作られるので、
                //   起動し直した直後など描いていない間に引くと、何も写っていない扱いになった
                cam.targetTexture = rt;
                cam.Render();
                cam.targetTexture = null;

                cb.SetRenderTarget(rt);
                cb.ClearRenderTarget(true, true, Color.clear);
                cb.SetViewProjectionMatrices(cam.worldToCameraMatrix, cam.projectionMatrix);
                for (int i = 0; i < renderers.Count; i++)
                {
                    int id = i + 1;
                    // ★色ではなくベクトルで渡す。リニアのプロジェクト（VRChat）では色は変換されて番号が崩れる
                    cb.SetGlobalVector("_UnibridgeId", new Vector4((id & 255) / 255f, ((id >> 8) & 255) / 255f, ((id >> 16) & 255) / 255f, 1f));
                    int n = DrawableSubmeshes(renderers[i]);
                    for (int k = 0; k < n; k++) cb.DrawRenderer(renderers[i], mat, k, 2);
                }
                Graphics.ExecuteCommandBuffer(cb);
                RenderTexture.active = rt;
                // ★コマンドで描いた絵は、cam.Render() の絵と上下の向きが違う。UV が上から始まる環境
                //   （Vulkan・D3D・Metal）では読み出しの行と画面の行が同じ向きになる（tofu の Vulkan で、
                //   下から数えると脚の間を押してパーカーが引けた）。そうでない環境（OpenGL）は下から数える
                int row = SystemInfo.graphicsUVStartsAtTop ? y : height - y - rh;
                px.ReadPixels(new Rect(x, row, rw, rh), 0, 0);
                px.Apply();
                var seen = new HashSet<int>();
                foreach (Color32 c in px.GetPixels32())
                {
                    int index = c.r | (c.g << 8) | (c.b << 16);
                    if (index > 0 && index <= renderers.Count && seen.Add(index)) hits.Add(index);
                }
            }
            finally
            {
                RenderTexture.active = active;
                cb.Release();
                RenderTexture.ReleaseTemporary(rt);
                UnityEngine.Object.DestroyImmediate(px);
            }

            // NDMF の仮の物に当たったら、元の物を選ぶ（仮の物は Hierarchy に出ない）
            var objects = new List<GameObject>();
            foreach (int index in hits)
            {
                Renderer hitRenderer = renderers[index - 1];
                if (IsPreviewProxy(hitRenderer)) hitRenderer = PreviewProxyOriginal(hitRenderer, all);
                if (hitRenderer != null && !objects.Contains(hitRenderer.gameObject)) objects.Add(hitRenderer.gameObject);
            }

            if (rect)
            {
                // 囲んだときは、写っている物そのもの（Prefab の根に寄せない）
                var sb = new StringBuilder("{\"ids\":[");
                for (int i = 0; i < objects.Count; i++)
                {
                    if (i > 0) sb.Append(',');
                    sb.Append('"').Append(EscapeJson(GlobalObjectId.GetGlobalObjectIdSlow(objects[i]).ToString())).Append('"');
                }
                sb.Append("]}");
                Debug.Log("[UnibridgePreview] pickrect " + sb);
                Done(0);
                return;
            }

            if (objects.Count == 0)
            {
                Debug.Log("[UnibridgePreview] pick {\"id\":\"\",\"name\":\"\"}");
                Done(0);
                return;
            }
            GameObject hit = objects[0];
            GameObject pick = hit;
            GameObject prefabRoot = PrefabUtility.GetOutermostPrefabInstanceRoot(hit);
            if (prefabRoot != null && prefabRoot != hit)
            {
                GameObject current = null;
                string currentId = GetArg("-currentId");
                if (!string.IsNullOrEmpty(currentId) && GlobalObjectId.TryParse(currentId, out GlobalObjectId cgid))
                    current = GlobalObjectId.GlobalObjectIdentifierToObjectSlow(cgid) as GameObject;
                // 同じ Prefab の中（根を含む）を選んでいれば、押した物そのもの。そうでなければ根（Unity と同じ。
                // エプロンを選んでいるときに袖を押すと袖になる）
                bool inside = current != null && current.transform.IsChildOf(prefabRoot.transform);
                pick = inside ? hit : prefabRoot;
            }
            string pickId = GlobalObjectId.GetGlobalObjectIdSlow(pick).ToString();
            Debug.Log($"[UnibridgePreview] pick {{\"id\":\"{EscapeJson(pickId)}\",\"name\":\"{EscapeJson(pick.name)}\"}}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] PickPreviewObject failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    /// <summary>線を描く材質（Unity の Handles と同じ組み込みのシェーダー。頂点の色 × _Color）</summary>
    private static Material lineMaterial;

    private static Material LineMaterial()
    {
        if (lineMaterial != null) return lineMaterial;
        Shader shader = Shader.Find("Hidden/Internal-Colored");
        if (shader == null) return null;
        lineMaterial = new Material(shader) { hideFlags = HideFlags.HideAndDontSave };
        lineMaterial.SetInt("_SrcBlend", (int)UnityEngine.Rendering.BlendMode.SrcAlpha);
        lineMaterial.SetInt("_DstBlend", (int)UnityEngine.Rendering.BlendMode.OneMinusSrcAlpha);
        lineMaterial.SetInt("_Cull", (int)UnityEngine.Rendering.CullMode.Off);
        lineMaterial.SetInt("_ZWrite", 0);
        return lineMaterial;
    }

    /// <summary>
    /// 形を線で描く（Unity の Wireframe・Shaded Wireframe）。only のときは深さを見ない（裏の線も見える）。
    /// 重ねるときは描いた絵の深さを見て、手前の面の線だけを少し手前に寄せて描く
    /// </summary>
    private static void DrawWireframe(Camera cam, RenderTexture target, List<Renderer> hidden, bool only)
    {
        Material mat = LineMaterial();
        if (mat == null) return;
        var skip = new HashSet<Renderer>(hidden);
        var cb = new UnityEngine.Rendering.CommandBuffer { name = "UnibridgeWireframe" };
        try
        {
            cb.SetRenderTarget(target);
            cb.SetViewProjectionMatrices(cam.worldToCameraMatrix, cam.projectionMatrix);
            mat.SetColor("_Color", only ? new Color(0.85f, 0.85f, 0.85f, 0.3f) : new Color(0f, 0f, 0f, 0.18f));
            mat.SetInt("_ZTest", (int)(only ? UnityEngine.Rendering.CompareFunction.Always : UnityEngine.Rendering.CompareFunction.LessEqual));
            mat.SetFloat("_ZBias", only ? 0f : -1f);
            foreach (Renderer r in CollectSceneRenderers())
            {
                if (skip.Contains(r) || !r.enabled || !r.gameObject.activeInHierarchy) continue;
                int n = DrawableSubmeshes(r);
                for (int i = 0; i < n; i++) cb.DrawRenderer(r, mat, i, 0);
            }
            bool was = GL.wireframe;
            GL.wireframe = true;
            try { Graphics.ExecuteCommandBuffer(cb); }
            finally { GL.wireframe = was; }
        }
        finally
        {
            cb.Release();
        }
    }

    private static Mesh gridMesh;

    /// <summary>
    /// 床のグリッド（Unity の Scene ビューと同じ、高さ 0 の面）。目盛りは寄りに合わせて 10 倍ずつ変え、
    /// 細かい目盛りは薄く出す。物の後ろに隠れる線は描かない
    /// </summary>
    private static void DrawGrid(Camera cam, RenderTexture target, PreviewPose pose)
    {
        Material mat = LineMaterial();
        if (mat == null) return;
        float dist = Mathf.Max(0.05f, pose.distance);
        float major = Mathf.Pow(10f, Mathf.Floor(Mathf.Log10(dist)));
        float minor = major / 10f;
        if (gridMesh == null) gridMesh = new Mesh { hideFlags = HideFlags.HideAndDontSave };
        var verts = new List<Vector3>();
        var colors = new List<Color>();
        var idx = new List<int>();
        Vector3 c = pose.target;
        void Lines(float step, int count, float alpha)
        {
            float cx = Mathf.Round(c.x / step) * step;
            float cz = Mathf.Round(c.z / step) * step;
            float half = step * count;
            for (int i = -count; i <= count; i++)
            {
                float fade = alpha * (1f - Mathf.Abs(i) / (float)(count + 1));
                var col = new Color(0.5f, 0.5f, 0.5f, fade);
                float x = cx + i * step;
                float z = cz + i * step;
                idx.Add(verts.Count); verts.Add(new Vector3(x, 0f, cz - half)); colors.Add(new Color(col.r, col.g, col.b, 0f));
                idx.Add(verts.Count); verts.Add(new Vector3(x, 0f, cz)); colors.Add(col);
                idx.Add(verts.Count); verts.Add(new Vector3(x, 0f, cz)); colors.Add(col);
                idx.Add(verts.Count); verts.Add(new Vector3(x, 0f, cz + half)); colors.Add(new Color(col.r, col.g, col.b, 0f));
                idx.Add(verts.Count); verts.Add(new Vector3(cx - half, 0f, z)); colors.Add(new Color(col.r, col.g, col.b, 0f));
                idx.Add(verts.Count); verts.Add(new Vector3(cx, 0f, z)); colors.Add(col);
                idx.Add(verts.Count); verts.Add(new Vector3(cx, 0f, z)); colors.Add(col);
                idx.Add(verts.Count); verts.Add(new Vector3(cx + half, 0f, z)); colors.Add(new Color(col.r, col.g, col.b, 0f));
            }
        }
        Lines(major, 10, 0.55f);
        Lines(minor, 20, 0.25f);
        gridMesh.Clear();
        gridMesh.SetVertices(verts);
        gridMesh.SetColors(colors);
        gridMesh.SetIndices(idx, MeshTopology.Lines, 0);
        var cb = new UnityEngine.Rendering.CommandBuffer { name = "UnibridgeGrid" };
        try
        {
            mat.SetColor("_Color", Color.white);
            mat.SetInt("_ZTest", (int)UnityEngine.Rendering.CompareFunction.LessEqual);
            mat.SetFloat("_ZBias", 0f);
            cb.SetRenderTarget(target);
            cb.SetViewProjectionMatrices(cam.worldToCameraMatrix, cam.projectionMatrix);
            cb.DrawMesh(gridMesh, Matrix4x4.identity, mat, 0, 0);
            Graphics.ExecuteCommandBuffer(cb);
        }
        finally
        {
            cb.Release();
        }
    }

    /// <summary>指定した視点で描き先（previewRt）に描く。`outline` は縁取る物</summary>
    private static RenderTexture RenderPreviewToTarget(PreviewPose pose, int width, int height, List<GameObject> outline = null)
    {
        // Animation パネルで時間をなぞっている間は、その時刻の値を描く間だけ当てる
        List<Action> scrub = BeginScrubForRender() ?? new List<Action>();
        // Shape Changer の縮めを描く間だけ当てる（NDMF のプレビューが無い Unity でも、ビルドと同じ形で描く）
        ApplyShapeChangersForRender(scrub);
        try { return RenderPreviewToTargetInner(pose, width, height, outline); }
        finally { EndScrubForRender(scrub); }
    }

    // -------------------------------------------------------------------------
    // 光をそろえる。★常駐（窓の無い Unity）は、Unity を起こし直した直後など、環境光（空から来る光の
    //   球面調和）をすぐ作り直さないことがあり、同じ向きで撮った比べる絵の色味が途中で変わった
    //   （髪の色の2段階の比較で、後の1枚だけ全体が黄色っぽかった。2026-11-13、本人の指摘）。
    //   シーンが変わったら・外のファイルを読み込んだら、描く前に環境光を作り直す。
    //   撮った絵には光の印（向きの光の色・強さ・向きと環境光の設定）を添え、比べる絵の光が同じか分かるようにする
    // -------------------------------------------------------------------------

    private static int lightingSceneHandle = -1;
    private static bool lightingStale = true;

    private static void EnsureEnvironmentLighting()
    {
        int handle = UnityEngine.SceneManagement.SceneManager.GetActiveScene().handle;
        if (!lightingStale && handle == lightingSceneHandle) return;
        lightingSceneHandle = handle;
        lightingStale = false;
        try { DynamicGI.UpdateEnvironment(); } catch (Exception) { /* 描けないことはない */ }
    }

    /// <summary>今の光の印（同じなら同じ光で撮った）。向きの光と環境光の設定から作る</summary>
    private static string LightingSignature()
    {
        var c = System.Globalization.CultureInfo.InvariantCulture;
        var parts = new List<string>();
        foreach (Light l in UnityEngine.Object.FindObjectsOfType<Light>())
        {
            if (l == null || !l.enabled || !l.gameObject.activeInHierarchy || l.type != LightType.Directional) continue;
            Vector3 e = l.transform.rotation.eulerAngles;
            parts.Add($"{l.color.r:0.00}/{l.color.g:0.00}/{l.color.b:0.00}x{l.intensity.ToString("0.00", c)}@{e.x:0}/{e.y:0}");
        }
        parts.Sort(StringComparer.Ordinal);
        // ★実際に当たっている環境光（球面調和）も入れる。設定が同じでも、Unity を起こした直後は
        //   まだ作られておらず、最初の1枚だけ色味が違った（2026-11-13、tofu で確かめた）
        var sh = RenderSettings.ambientProbe;
        float shSum = 0f;
        for (int ch = 0; ch < 3; ch++) for (int k = 0; k < 9; k++) shSum += sh[ch, k] * (ch * 9 + k + 1);
        parts.Add($"sh:{shSum.ToString("0.000", c)}");
        Color sky = RenderSettings.ambientSkyColor;
        parts.Add($"amb:{RenderSettings.ambientMode}:{RenderSettings.ambientIntensity.ToString("0.00", c)}:{sky.r:0.00}/{sky.g:0.00}/{sky.b:0.00}");
        string text = string.Join(";", parts);
        using (var md5 = System.Security.Cryptography.MD5.Create())
            return BitConverter.ToString(md5.ComputeHash(Encoding.UTF8.GetBytes(text))).Replace("-", "").Substring(0, 8).ToLowerInvariant();
    }

    private static RenderTexture RenderPreviewToTargetInner(PreviewPose pose, int width, int height, List<GameObject> outline)
    {
        EnsureEnvironmentLighting();
        Camera cam = EnsurePreviewCamera();
        // ★配信で枠の大きさを変えている間は、描く大きさ（エンコーダの大きさ）はそのままで、縦横比だけ新しい枠に
        //   合わせて描く（`-aspect`）。画面は絵を枠に引き伸ばして出すので形は正しく、エンコーダを作り直す
        //   待ち（220〜300ms）が要らない。枠が落ち着いてから本当の大きさに替える（2026-11-19）
        float aspectArg = ParseFloatArg("-aspect", 0f);
        cam.aspect = aspectArg > 0.05f && aspectArg < 20f ? aspectArg : (float)width / height;
        ApplyPose(cam, pose);

        if (previewRt == null || previewRt.width != width || previewRt.height != height)
        {
            if (previewRt != null)
            {
                previewRt.Release();
                UnityEngine.Object.DestroyImmediate(previewRt);
            }
            previewRt = new RenderTexture(width, height, 24, RenderTextureFormat.ARGB32);
        }

        // 隠した物（Hierarchy の目）は描かない。描いたら元に戻す
        List<Renderer> hidden = HiddenRenderers();
        var turnedOff = new List<Renderer>();
        foreach (Renderer r in hidden)
            if (r != null && !r.forceRenderingOff)
            {
                r.forceRenderingOff = true;
                turnedOff.Add(r);
            }
        // Scene の表示（Scene の上の「表示」で選ぶ）。撮る仕事が -sceneView を渡したときだけ効く
        string view = "," + (GetArg("-sceneView") ?? "") + ",";
        bool wire = view.Contains(",wire,");
        bool shadedWire = view.Contains(",shadedWire,");
        bool grid = view.Contains(",grid,");
        bool noSkybox = view.Contains(",noSkybox,");
        bool gizmosAll = view.Contains(",gizmosAll,");
        bool gizmos = gizmosAll || view.Contains(",gizmos,");
        CameraClearFlags clear = cam.clearFlags;
        Color background = cam.backgroundColor;
        bool msaa = cam.allowMSAA;
        bool hdr = cam.allowHDR;
        // ★重ねる線とグリッドは、描いた絵の深さで隠れる所を決める。MSAA・HDR のときカメラは別の
        //   描き先に描いて色だけを写すので、深さが残らず、線が1本も出なかった。その間だけ切る
        if (shadedWire || grid || gizmos)
        {
            cam.allowMSAA = false;
            cam.allowHDR = false;
        }
        if (noSkybox)
        {
            // Unity の Scene ビューで空を切ったときの色
            cam.clearFlags = CameraClearFlags.SolidColor;
            cam.backgroundColor = new Color(0.192f, 0.192f, 0.192f, 1f);
        }
        try
        {
            cam.targetTexture = previewRt;
            if (wire)
            {
                // ワイヤーフレーム: 空（か地の色）だけ描いて、形は線で描く
                int mask = cam.cullingMask;
                cam.cullingMask = 0;
                cam.Render();
                cam.cullingMask = mask;
            }
            else cam.Render();
            cam.targetTexture = null;
        }
        finally
        {
            cam.clearFlags = clear;
            cam.backgroundColor = background;
            cam.allowMSAA = msaa;
            cam.allowHDR = hdr;
            foreach (Renderer r in turnedOff) if (r != null) r.forceRenderingOff = false;
        }
        if (wire || shadedWire) DrawWireframe(cam, previewRt, hidden, wire);
        if (grid) DrawGrid(cam, previewRt, pose);
        if (outline != null && outline.Count > 0) DrawSelectionOutline(cam, previewRt, outline);
        if (gizmos) DrawSceneGizmos(cam, previewRt, outline, gizmosAll);
        return previewRt;
    }

    /// <summary>描き先（previewRt）を CPU へ読む（GPU を待つ）。返すTexture2Dは使い回し</summary>
    private static Texture2D ReadPreviewTarget(int width, int height)
    {
        if (previewTex == null || previewTex.width != width || previewTex.height != height)
        {
            if (previewTex != null) UnityEngine.Object.DestroyImmediate(previewTex);
            previewTex = new Texture2D(width, height, TextureFormat.RGB24, false);
        }
        RenderTexture active = RenderTexture.active;
        RenderTexture.active = previewRt;
        previewTex.ReadPixels(new Rect(0, 0, width, height), 0, 0);
        previewTex.Apply();
        RenderTexture.active = active;
        return previewTex;
    }

    /// <summary>指定した視点で1枚描いて読む。返すTexture2Dは使い回しなので保持しないこと。`outline` は縁取る物</summary>
    private static Texture2D RenderPreviewTexture(PreviewPose pose, int width, int height, List<GameObject> outline = null)
    {
        RenderPreviewToTarget(pose, width, height, outline);
        return ReadPreviewTarget(width, height);
    }

    /// <summary>
    /// ストリーム用に1枚描く。
    ///
    /// **シーンは必要な時だけ開く。** 撮影は毎回開き直しているが、それが実測で
    /// 450msのうち320msを占めていた（`dev/done/preview-stream/findings.md`）。
    /// 毎フレーム払える額ではないうえ、開き直すと編集中のシーンの状態も巻き戻る。
    /// </summary>
    /// <summary>
    /// Game ビューに映すカメラ。Unity と同じく、有効なカメラのうち描く順（depth）が最後のもの
    /// （画面に最後に描かれて見えるもの）。こちらのプレビュー用の隠しカメラと、描き先を持つカメラは除く
    /// </summary>
    private static Camera FindGameCamera()
    {
        Camera best = null;
        foreach (Camera c in Camera.allCameras)
        {
            if (c == null || c == previewCamera || c.targetTexture != null) continue;
            if ((c.gameObject.hideFlags & HideFlags.HideInHierarchy) != 0) continue;
            if (best == null || c.depth >= best.depth) best = c;
        }
        return best;
    }

    /// <summary>シーンのカメラで描く。描き先と縦横比は一時的に変えて、終わったら戻す（位置には触らない）</summary>
    private static Texture2D RenderGameCamera(Camera cam, int width, int height)
    {
        if (previewRt == null || previewRt.width != width || previewRt.height != height)
        {
            if (previewRt != null) previewRt.Release();
            previewRt = new RenderTexture(width, height, 24, RenderTextureFormat.ARGB32);
        }
        if (previewTex == null || previewTex.width != width || previewTex.height != height)
            previewTex = new Texture2D(width, height, TextureFormat.RGB24, false);
        RenderTexture prevTarget = cam.targetTexture;
        RenderTexture prevActive = RenderTexture.active;
        try
        {
            cam.targetTexture = previewRt;
            cam.aspect = (float)width / height;
            cam.Render();
            RenderTexture.active = previewRt;
            previewTex.ReadPixels(new Rect(0, 0, width, height), 0, 0);
            previewTex.Apply();
        }
        finally
        {
            cam.targetTexture = prevTarget;
            cam.ResetAspect();
            RenderTexture.active = prevActive;
        }
        return previewTex;
    }

    /// <summary>
    /// 描いた1枚を書き出す。既定は JPEG。`-format raw` なら**符号化せず画素をそのまま**
    /// （RGB24、下の行から順）書く。backend が動画（H.264）にまとめて符号化するときに使う。
    /// JPEG にしてから解き直すと、その分の時間と画質を失う
    /// </summary>
    private static void WritePreviewImage(Texture2D tex, string outPath, int quality)
    {
        byte[] bytes = GetArg("-format") == "raw" ? tex.GetRawTextureData() : tex.EncodeToJPG(quality);
        // 書いている途中の絵を掴まれないよう、別名で書いてから置き換える
        string tmp = outPath + ".tmp";
        Directory.CreateDirectory(Path.GetDirectoryName(outPath));
        File.WriteAllBytes(tmp, bytes);
        if (File.Exists(outPath)) File.Delete(outPath);
        File.Move(tmp, outPath);
    }

    public static void RenderPreviewFrame()
    {
        try
        {
            string outPath = GetArg("-out");
            if (string.IsNullOrEmpty(outPath))
            {
                Debug.LogError($"[UnibridgeTools] RenderPreviewFrame: {UnibridgeError.Text("tools.preview_out_missing", $"-out is not specified")}");
                Done(1);
                return;
            }

            // ★1枚ずつ撮るときは滑らかさが要らないので、画素の細かい画面（Retina の広いパネル）向けに 4K まで撮る
            //   （ストリームは 1920×1080 のまま。2026-11-19）
            int width = Mathf.Clamp(ParseIntArg("-width", 960), 64, 3840);
            int height = Mathf.Clamp(ParseIntArg("-height", 540), 64, 2160);
            int quality = Mathf.Clamp(ParseIntArg("-quality", 75), 1, 100);

            // 開き直さない判定は TryLoadScene 側に移した（findings.md F3）。
            // ここにだけあった歯止めが、他の8箇所の呼び出しには無かったのが問題だった
            TryLoadScene(out string _);

            // Game ビュー: シーンのカメラから見た絵（カメラは動かさない）
            if (GetArg("-gameView") == "1")
            {
                Camera gameCam = FindGameCamera();
                if (gameCam == null)
                {
                    Debug.LogError("[UnibridgePreview] no-game-camera There is no enabled camera in the scene to show the Game view");
                    Done(1);
                    return;
                }
                WritePreviewImage(RenderGameCamera(gameCam, width, height), outPath, quality);
                Done(0);
                return;
            }

            PreviewPose pose;
            bool computed = !TryReadPose(out pose);
            if (computed)
            {
                // 注視対象は**視点を計算するときだけ**効く。視点が渡ってきている
                // 間は frontend が持っているものをそのまま使う（寄せた結果の視点も
                // 1枚目で返しているので、以後は普通の視点操作として続く）
                string focusState = ResolveFocusForFraming(out GameObject focus);
                ReportFocus(focusState, focus);

                EnsurePreviewCamera().aspect = (float)width / height;
                // 構図の名前（目元・顔・上半身・全身）で頼まれたら、アバターの正面からその構図で撮る
                string framing = GetArg("-framing");
                if (string.IsNullOrEmpty(framing) || !TryFramingPose(focus, framing, out pose))
                    pose = AutoPose(EnsurePreviewCamera(), focus);
            }

            // 選んでいる物を縁取る（Unity の Scene ビューと同じ）
            List<GameObject> outline = ResolveOutlineTargets(GetArg("-selectedId"));
            WritePreviewImage(RenderPreviewTexture(pose, width, height, outline), outPath, quality);

            // **自分で計算した時だけ**返す。渡された視点をそのまま返してはいけない。
            // frontendは「視点を持っていない時に返ってきたもの」を採用するので、
            // 渡したものを返すと、視点を捨てた直後に**捨てたはずの視点が
            // そのまま復活する**（実機で確認: 「フレームに合わせる」が効かなかった）
            if (computed) Debug.Log($"[UnibridgePreview] pose {PoseJson(pose)}");
            Debug.Log($"[UnibridgePreview] lighting {LightingSignature()}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] RenderPreviewFrame failed: {e}");
            Done(1);
            return;
        }

        Done(0);
    }

    // -------------------------------------------------------------------------
    // スクリーンショット取得
    // 呼び出し: -executeMethod UnibridgeTools.CaptureScreenshot [-scenePath Assets/scene/foo.unity]
    //           [-focusId <GlobalObjectId>]
    // -------------------------------------------------------------------------
    public static void CaptureScreenshot()
    {
        try
        {
            // 出力先ディレクトリ（環境変数 UNIBRIDGE_SCREENSHOT_DIR が優先）
            string dir = System.Environment.GetEnvironmentVariable("UNIBRIDGE_SCREENSHOT_DIR")
                         ?? Path.Combine(Path.GetTempPath(), "unibridge", "screenshots");

            Directory.CreateDirectory(dir);
            string outPath = Path.Combine(dir, "latest.png");

            // シーンをロード
            TryLoadScene(out string loadedScene);

            // 既定は 1280x720（アップロードのサムネイルもこれ）。Scene パネルは枠の大きさを渡す
            int width  = Mathf.Clamp(ParseIntArg("-width", 1280), 64, 1920);
            int height = Mathf.Clamp(ParseIntArg("-height", 720), 64, 1920);

            // プレビューで視点を動かしていれば、その視点で撮る（Q28）。
            // **見えているものがそのまま撮れる**ようにするための分岐で、
            // ここではシーンのカメラを一切触らない
            PreviewPose posed;
            if (TryReadPose(out posed))
            {
                byte[] posedPng = RenderPreviewTexture(posed, width, height).EncodeToPNG();
                File.WriteAllBytes(outPath, posedPng);
                Debug.Log($"[UnibridgeTools] Screenshot saved: {outPath}");
                if (loadedScene != null)
                    Debug.Log($"[UnibridgeTools] Scene: {loadedScene}");
                Done(0);
                return;
            }

            // ---------------------------------------------------------------
            // 自動フレーミングして撮る。
            //
            // **シーンのカメラは触らない。** 以前はここで `Camera.main` の
            // Transformを直接動かしていた。それが成り立っていたのは
            // 「撮影は毎回シーンを開き直すので巻き戻る」という前提があったからで、
            // L2でその開き直しをやめた（F3の対処）ときに前提だけが消えた。
            // 結果、動かしたカメラが開いたまま残り、**次の保存でユーザーの
            // シーンファイルに書き込まれていた**（findings F21-6）。
            //
            // 視点が渡ってきた時の経路（上の分岐）は元から専用カメラを
            // 使っていたので、自動フレーミングもそちらに寄せる。
            // シーンを触る経路そのものが無くなり、
            // 「撮った絵と流れている絵の構図が一致する」も完全になる。
            // ---------------------------------------------------------------
            string captureFocusState = ResolveFocusForFraming(out GameObject captureFocus);
            ReportFocus(captureFocusState, captureFocus);

            EnsurePreviewCamera().aspect = (float)width / height;
            PreviewPose autoPose = AutoPose(EnsurePreviewCamera(), captureFocus);

            byte[] png = RenderPreviewTexture(autoPose, width, height).EncodeToPNG();
            File.WriteAllBytes(outPath, png);

            Debug.Log($"[UnibridgeTools] Screenshot saved: {outPath}");
            if (loadedScene != null)
                Debug.Log($"[UnibridgeTools] Scene: {loadedScene}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] CaptureScreenshot failed: {e}");
            Done(1);
            return;
        }

        Done(0);
    }

    // -------------------------------------------------------------------------
    // Hierarchy（GameObject階層）をJSONにダンプする（Phase 2 タスク1）
    // 呼び出し: -executeMethod UnibridgeTools.DumpHierarchy [-scenePath Assets/scene/foo.unity]
    // -------------------------------------------------------------------------

    [Serializable]
    private class GameObjectNode
    {
        public string id;
        public string name;
        public bool active;
        public string[] components;
        public float[] position;
        public float[] rotation;
        public float[] scale;
        // 親ノードの nodes 配列内インデックス。ルートは -1。
        // かつては GameObjectNode[] children を持つ木構造だったが、JsonUtility は
        // ネスト10段までしかシリアライズできず、それより深い階層が例外も出さずに
        // 静かに落ちていた（VRChatアバターの髪・耳・指ボーンは普通に10段を超える）。
        // フラット配列＋親インデックスに変えることで階層の深さに依存しなくなる。
        // 木の再構築は backend の routes/hierarchy.ts が行う
        public int parentIndex;
    }

    /// <summary>
    /// **ツリーには出てこないもの**——Prefabインスタンスから削除されたGameObject
    /// （`m_RemovedGameObjects` オーバーライド）1件分。
    ///
    /// 実体はPrefabアセット側に無傷で残っており、消えているのは「ここでは出さない」
    /// という指定だけ。ツリーは現在の中身を歩いているだけなので、これらは
    /// 原理的に出てこない。**戻す導線を作るには一覧として別に返すしかない。**
    /// </summary>
    [Serializable]
    private class RemovedGameObjectEntry
    {
        /// <summary>Prefabインスタンスのルート。idの形式はツリーのidと同じ</summary>
        public string instanceId;
        public string instanceName;
        /// <summary>
        /// Prefabアセット側の実体のGlobalObjectId。**これが戻すときの鍵**。
        /// 名前は重複しうるし一覧の並び順は次のダンプで変わりうるので、
        /// 一意で検証可能なものを使う（指し間違いは「別のものが復活する」事故になる）
        /// </summary>
        public string assetId;
        /// <summary>消えているGameObjectの名前（Prefabアセット側の名前）</summary>
        public string name;
        /// <summary>インスタンス側の元の親（インスタンスのルートを含むパス）。不明なら空</summary>
        public string parentPath;
        /// <summary>実体が残っているPrefabアセットのパス</summary>
        public string sourcePrefabPath;
        /// <summary>
        /// ここ（シーンか開いている Prefab）から戻せるか。いちばん外の Prefab の根の記録だけが戻せる。
        /// 入れ子の内側の根の記録は、外側の Prefab のファイルに書かれていて、そこを開かないと戻せない
        /// </summary>
        public bool revertable;
        /// <summary>記録が書かれている Prefab のファイル（revertable でないとき、開く先）</summary>
        public string holderPrefabPath;
    }

    /// <summary>
    /// Prefabインスタンスから削除された**コンポーネント**（`m_RemovedComponents`）1件分。
    ///
    /// GameObject版との違いは、**消えているものの居場所（GameObject）はツリーに
    /// ちゃんと居る**こと。無いのはInspectorに並ぶはずのコンポーネントだけなので、
    /// 「どのGameObjectから消えているか」を持つ（戻したあとはそのGameObjectを選ぶ）。
    /// </summary>
    [Serializable]
    private class RemovedComponentEntry
    {
        /// <summary>Prefabインスタンスのルート。idの形式はツリーのidと同じ</summary>
        public string instanceId;
        public string instanceName;
        /// <summary>Prefabアセット側の実体（コンポーネント）のGlobalObjectId。**戻すときの鍵**</summary>
        public string assetId;
        /// <summary>コンポーネントの型名（VRCPhysBone など）</summary>
        public string typeName;
        /// <summary>消えているコンポーネントが**付いているGameObject**のツリーのid</summary>
        public string gameObjectId;
        /// <summary>同・表示用のパス</summary>
        public string gameObjectPath;
        /// <summary>実体が残っているPrefabアセットのパス</summary>
        public string sourcePrefabPath;
        /// <summary>
        /// ここ（シーンか開いている Prefab）から戻せるか。いちばん外の Prefab の根の記録だけが戻せる。
        /// 入れ子の内側の根の記録は、外側の Prefab のファイルに書かれていて、そこを開かないと戻せない
        /// </summary>
        public bool revertable;
        /// <summary>記録が書かれている Prefab のファイル（revertable でないとき、開く先）</summary>
        public string holderPrefabPath;
    }

    [Serializable]
    private class HierarchyDump
    {
        // シーンモードなら scenePath、Prefabモードなら prefabPath にパスが入り、
        // もう片方は空文字になる（JsonUtilityはnull stringの扱いが不安定なため
        // 両方常に埋める方式にした）
        public string scenePath;
        public string prefabPath;
        // DFS順のフラット配列。親は必ず自分より前に現れる（parentIndex < 自身のindex）
        public GameObjectNode[] nodes;
        // ツリーに出てこない「削除オーバーライド」の一覧（相乗りさせている）
        public RemovedGameObjectEntry[] removedGameObjects;
        public RemovedComponentEntry[] removedComponents;
        // 重ねて開いているシーン（Additive。アクティブなシーンのほか）
        public ExtraSceneDump[] extraScenes = new ExtraSceneDump[0];
    }

    [Serializable]
    private class ExtraSceneDump
    {
        public string path;
        public string name;
        public bool dirty;
        public GameObjectNode[] nodes;
    }

    /// <summary>
    /// GameObjectの階層をDFSでフラットな配列に詰める。
    /// hierarchyPathがnullならシーンモード（idはGlobalObjectId）、
    /// 文字列（ルートは""）ならPrefabモード（idはPrefabルートからの相対パス）。
    /// PrefabUtility.LoadPrefabContentsが返すルートは一時的な非保存シーンの
    /// GameObjectであり、GlobalObjectIdの安定性が未検証だったため、Prefab
    /// モードではヒエラルキーパスで識別する方式にした（Phase 2タスク4）。
    ///
    /// 自分をoutにAppendしてから子を再帰処理するため、親のindexは必ず子より小さくなる。
    /// backend側は前から1パスで木を再構築できる。
    /// </summary>
    private static void FlattenNode(
        GameObject go,
        int parentIndex,
        List<GameObjectNode> outNodes,
        string hierarchyPath = null,
        List<(int node, GameObject go)> pendingIds = null)
    {
        Transform t = go.transform;
        // pendingIds があれば GlobalObjectId は後でまとめて引く（FillGlobalIds）
        if (hierarchyPath == null && pendingIds != null) pendingIds.Add((outNodes.Count, go));
        outNodes.Add(new GameObjectNode
        {
            id = hierarchyPath ?? (pendingIds != null ? "" : GlobalObjectId.GetGlobalObjectIdSlow(go).ToString()),
            name = go.name,
            active = go.activeSelf,
            components = go.GetComponents<Component>()
                .Where(c => c != null)
                .Select(c => c.GetType().Name)
                .ToArray(),
            position = new[] { t.localPosition.x, t.localPosition.y, t.localPosition.z },
            rotation = new[] { t.localEulerAngles.x, t.localEulerAngles.y, t.localEulerAngles.z },
            scale = new[] { t.localScale.x, t.localScale.y, t.localScale.z },
            parentIndex = parentIndex,
        });

        // 自分のindexは Add 直後の末尾。子はこれを親として登録する
        int myIndex = outNodes.Count - 1;

        for (int i = 0; i < t.childCount; i++)
        {
            Transform child = t.GetChild(i);
            string childPath = hierarchyPath == null
                ? null
                : (hierarchyPath.Length == 0 ? child.name : hierarchyPath + "/" + child.name);
            FlattenNode(child.gameObject, myIndex, outNodes, childPath, pendingIds);
        }
    }

    /// <summary>
    /// コンマ区切りの GlobalObjectId を GameObject に直す（読めない・見つからない物は飛ばす。順は保つ）。
    /// ★1つずつ GlobalObjectIdentifierToObjectSlow で引いていた。まとめて1回で引く（2026-11-15）
    /// </summary>
    private static List<GameObject> GameObjectsOfIds(string commaIds) =>
        GameObjectsOfIdsWithIds(commaIds).Select(x => x.go).ToList();

    /// <summary>GameObjectsOfIds と同じ。渡された id（前後の空白を除いたもの）も一緒に返す</summary>
    private static List<(string id, GameObject go)> GameObjectsOfIdsWithIds(string commaIds)
    {
        var texts = new List<string>();
        var gids = new List<GlobalObjectId>();
        foreach (string raw in (commaIds ?? "").Split(','))
        {
            string id = raw.Trim();
            if (id == "" || !GlobalObjectId.TryParse(id, out GlobalObjectId gid)) continue;
            texts.Add(id);
            gids.Add(gid);
        }
        var found = new List<(string id, GameObject go)>();
        if (gids.Count == 0) return found;
        var objs = new UnityEngine.Object[gids.Count];
        GlobalObjectId.GlobalObjectIdentifiersToObjectsSlow(gids.ToArray(), objs);
        for (int i = 0; i < objs.Length; i++)
            if (objs[i] is GameObject go) found.Add((texts[i], go));
        return found;
    }

    /// <summary>
    /// FlattenNode で後回しにした GlobalObjectId を1回で引く。
    /// ★物ごとに GetGlobalObjectIdSlow を呼んでいて、大きいシーンで一覧が重かった（2026-11-15）
    /// </summary>
    private static void FillGlobalIds(List<GameObjectNode> nodes, List<(int node, GameObject go)> pending)
    {
        if (pending.Count == 0) return;
        var objs = new UnityEngine.Object[pending.Count];
        for (int i = 0; i < pending.Count; i++) objs[i] = pending[i].go;
        var ids = new GlobalObjectId[pending.Count];
        GlobalObjectId.GetGlobalObjectIdsSlow(objs, ids);
        for (int i = 0; i < pending.Count; i++) nodes[pending[i].node].id = ids[i].ToString();
    }

    /// <summary>
    /// 表示用のヒエラルキーパス（"Plum/Costume" のような名前の連なり）。
    /// **識別子ではなく人間が読むためのもの**（同名の兄弟がいれば曖昧になる）。
    /// </summary>
    private static string TransformDisplayPath(Transform t)
    {
        if (t == null) return "";
        var parts = new List<string>();
        for (Transform cur = t; cur != null; cur = cur.parent) parts.Add(cur.name);
        parts.Reverse();
        return string.Join("/", parts);
    }

    /// <summary>
    /// ツリーのidを作る。dumpRoot が null ならシーンモード（GlobalObjectId）、
    /// そうでなければPrefabモード（ルートからのヒエラルキーパス。ルート自身は""）。
    /// </summary>
    private static string TreeIdOf(GameObject go, Transform dumpRoot)
    {
        return dumpRoot == null
            ? GlobalObjectId.GetGlobalObjectIdSlow(go).ToString()
            : HierarchyPathFromRoot(dumpRoot, go.transform);
    }

    /// <summary>
    /// Prefabインスタンスの削除オーバーライドを集める（**GameObjectとコンポーネントの両方**）。
    ///
    /// **ツリーの走査と同じ範囲を歩く**（シーンのルート群／読み込んだPrefabの中身）。
    /// Prefabインスタンスのルートごとに `GetRemovedGameObjects` / `GetRemovedComponents`
    /// を呼ぶ。入れ子Prefabでは内側のインスタンスもルートなので、同じものを2度拾わないよう
    /// (instanceId, assetId) で畳む。
    ///
    /// dumpRoot が null ならシーンモード、そうでなければPrefabモード（TreeIdOf 参照）。
    /// </summary>
    private static void CollectPrefabRemovals(
        GameObject go,
        Transform dumpRoot,
        List<RemovedGameObjectEntry> outGameObjects,
        List<RemovedComponentEntry> outComponents,
        HashSet<string> seen)
    {
        if (PrefabUtility.IsAnyPrefabInstanceRoot(go))
        {
            string instanceId = TreeIdOf(go, dumpRoot);
            // ★いちばん外の根の記録だけが、ここ（シーン・開いている Prefab）から戻せる。内側の根の記録は
            //   外側の Prefab のファイルに書かれている。ここで「戻す」を押すと、記録は消えずに同じ型の
            //   コンポーネントが足されていた（Chocolat-base の ModularAvatarMeshSettings）
            bool outermost = PrefabUtility.IsOutermostPrefabInstanceRoot(go);
            string holder = "";
            if (!outermost)
            {
                UnityEngine.Object inAsset = PrefabUtility.GetCorrespondingObjectFromSource(go);
                holder = inAsset != null ? AssetDatabase.GetAssetPath(inAsset) ?? "" : "";
            }

            foreach (var removed in PrefabUtility.GetRemovedGameObjects(go))
            {
                GameObject asset = removed.assetGameObject;
                if (asset == null)
                {
                    // 実体が辿れないものは戻しようがない。**黙って飲み込まず**ログに出す
                    Debug.LogWarning(
                        $"[UnibridgeTools] {go.name} の削除オーバーライドに実体の辿れないものがあります（一覧には出しません）");
                    continue;
                }

                string assetId = GlobalObjectId.GetGlobalObjectIdSlow(asset).ToString();
                if (!seen.Add(instanceId + " " + assetId)) continue;

                outGameObjects.Add(new RemovedGameObjectEntry
                {
                    instanceId = instanceId,
                    instanceName = go.name,
                    assetId = assetId,
                    name = asset.name,
                    parentPath = TransformDisplayPath(
                        removed.parentOfRemovedGameObjectInInstance != null
                            ? removed.parentOfRemovedGameObjectInInstance.transform
                            : null),
                    sourcePrefabPath = AssetDatabase.GetAssetPath(asset) ?? "",
                    revertable = outermost,
                    holderPrefabPath = holder,
                });
            }

            foreach (var removed in PrefabUtility.GetRemovedComponents(go))
            {
                Component asset = removed.assetComponent;
                GameObject owner = removed.containingInstanceGameObject;
                if (asset == null || owner == null)
                {
                    Debug.LogWarning(
                        $"[UnibridgeTools] {go.name} のコンポーネントの削除オーバーライドに実体の辿れないものがあります（一覧には出しません）");
                    continue;
                }

                string assetId = GlobalObjectId.GetGlobalObjectIdSlow(asset).ToString();
                if (!seen.Add(instanceId + " " + assetId)) continue;

                outComponents.Add(new RemovedComponentEntry
                {
                    instanceId = instanceId,
                    instanceName = go.name,
                    assetId = assetId,
                    typeName = asset.GetType().Name,
                    // **コンポーネントが消えていても、付いていたGameObjectはツリーに居る。**
                    // 戻したあとにそれを選べるよう、ツリーと同じ形式のidを返す
                    gameObjectId = TreeIdOf(owner, dumpRoot),
                    gameObjectPath = TransformDisplayPath(owner.transform),
                    sourcePrefabPath = AssetDatabase.GetAssetPath(asset) ?? "",
                    revertable = outermost,
                    holderPrefabPath = holder,
                });
            }
        }

        Transform t = go.transform;
        for (int i = 0; i < t.childCount; i++)
        {
            CollectPrefabRemovals(
                t.GetChild(i).gameObject, dumpRoot, outGameObjects, outComponents, seen);
        }
    }

    /// <summary>
    /// 同じ実体（assetId）の記録が、いちばん外の根と内側の根の両方に出ることがある（入れ子の段ごと）。
    /// 戻せる方（いちばん外）があればそれだけを残し、無ければ1件にまとめる
    /// </summary>
    private static List<T> PreferRevertable<T>(List<T> list, Func<T, string> key, Func<T, bool> revertable)
    {
        var withRevertable = new HashSet<string>(list.Where(revertable).Select(key));
        var seenKeys = new HashSet<string>();
        var result = new List<T>();
        foreach (T e in list)
        {
            string k = key(e);
            if (!revertable(e) && withRevertable.Contains(k)) continue;
            if (!revertable(e) && !seenKeys.Add(k)) continue;
            result.Add(e);
        }
        return result;
    }

    public static void DumpHierarchy()
    {
        try
        {
            string dir = System.Environment.GetEnvironmentVariable("UNIBRIDGE_SCREENSHOT_DIR")
                         ?? Path.Combine(Path.GetTempPath(), "unibridge", "screenshots");
            Directory.CreateDirectory(dir);

            TryLoadScene(out string loadedScene);
            var scene = EditorSceneManager.GetActiveScene();

            var nodes = new List<GameObjectNode>();
            var removedGO = new List<RemovedGameObjectEntry>();
            var removedComp = new List<RemovedComponentEntry>();
            var seen = new HashSet<string>();
            var pendingIds = new List<(int node, GameObject go)>();
            foreach (GameObject go in scene.GetRootGameObjects())
            {
                FlattenNode(go, -1, nodes, null, pendingIds);
                CollectPrefabRemovals(go, null, removedGO, removedComp, seen);
            }
            FillGlobalIds(nodes, pendingIds);

            var extras = new List<ExtraSceneDump>();
            for (int i = 0; i < UnityEngine.SceneManagement.SceneManager.sceneCount; i++)
            {
                var other = UnityEngine.SceneManagement.SceneManager.GetSceneAt(i);
                // ★ツールが内部で使うシーン（NDMF のプレビューの Packages/…/___NDMF Preview___.unity など）は出さない
                if (other == scene || !other.isLoaded || !NormalizeAssetPath(other.path ?? "").StartsWith("Assets/")) continue;
                var otherNodes = new List<GameObjectNode>();
                var otherPending = new List<(int node, GameObject go)>();
                foreach (GameObject go in other.GetRootGameObjects()) FlattenNode(go, -1, otherNodes, null, otherPending);
                FillGlobalIds(otherNodes, otherPending);
                extras.Add(new ExtraSceneDump { path = other.path, name = other.name, dirty = other.isDirty, nodes = otherNodes.ToArray() });
            }

            var dump = new HierarchyDump
            {
                scenePath = loadedScene ?? scene.path,
                prefabPath = "",
                nodes = nodes.ToArray(),
                extraScenes = extras.ToArray(),
                removedGameObjects = PreferRevertable(removedGO, e => e.assetId, e => e.revertable).ToArray(),
                removedComponents = PreferRevertable(removedComp, e => e.assetId, e => e.revertable).ToArray(),
            };

            string json = JsonUtility.ToJson(dump, true);
            string outPath = Path.Combine(dir, "hierarchy.json");
            File.WriteAllText(outPath, json);
            Debug.Log($"[UnibridgeTools] Hierarchy dumped: {outPath}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] DumpHierarchy failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    // -------------------------------------------------------------------------
    // Prefabアセットの階層をJSONにダンプする（Phase 2 タスク4）
    // 呼び出し: -executeMethod UnibridgeTools.DumpPrefabHierarchy -prefabPath Assets/Foo.prefab
    // -------------------------------------------------------------------------
    public static void DumpPrefabHierarchy()
    {
        GameObject root = null;
        try
        {
            string dir = System.Environment.GetEnvironmentVariable("UNIBRIDGE_SCREENSHOT_DIR")
                         ?? Path.Combine(Path.GetTempPath(), "unibridge", "screenshots");
            Directory.CreateDirectory(dir);

            string prefabPath = GetArg("-prefabPath");
            if (string.IsNullOrEmpty(prefabPath))
            {
                Debug.LogError("[UnibridgeTools] -prefabPath not specified");
                Done(1);
                return;
            }

            root = PrefabUtility.LoadPrefabContents(prefabPath);

            var nodes = new List<GameObjectNode>();
            FlattenNode(root, -1, nodes, "");

            var removedGO = new List<RemovedGameObjectEntry>();
            var removedComp = new List<RemovedComponentEntry>();
            CollectPrefabRemovals(root, root.transform, removedGO, removedComp, new HashSet<string>());

            var dump = new HierarchyDump
            {
                scenePath = "",
                prefabPath = prefabPath,
                nodes = nodes.ToArray(),
                removedGameObjects = PreferRevertable(removedGO, e => e.assetId, e => e.revertable).ToArray(),
                removedComponents = PreferRevertable(removedComp, e => e.assetId, e => e.revertable).ToArray(),
            };

            string json = JsonUtility.ToJson(dump, true);
            string outPath = Path.Combine(dir, "hierarchy.json");
            File.WriteAllText(outPath, json);
            Debug.Log($"[UnibridgeTools] Prefab hierarchy dumped: {prefabPath}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] DumpPrefabHierarchy failed: {e}");
            Done(1);
            return;
        }
        finally
        {
            if (root != null) PrefabUtility.UnloadPrefabContents(root);
        }
        Done(0);
    }

    // -------------------------------------------------------------------------
    // 指定したGameObjectのコンポーネント・プロパティをJSONにダンプする（Phase 2 タスク2）
    // 呼び出し: -executeMethod UnibridgeTools.DumpGameObjectDetail
    //           -targetId <GlobalObjectId文字列> [-scenePath Assets/scene/foo.unity]
    // -------------------------------------------------------------------------

    [Serializable]
    private class PropertyEntry
    {
        public string name;
        // 人間が読むための表示用の値。Vector3は"(1.000, 2.000, 3.000)"のように
        // 丸めてある。**編集の初期値にこれを使ってはいけない**（editValueを使う）
        public string value;
        // SerializedProperty.propertyPath。編集時に対象を再特定するための技術的な識別子
        public string path;
        // SerializedPropertyType名。編集時にどう値を書き戻すか判断するために使う
        public string type;
        // 編集可能なプロパティかどうか。判定は IsEditableProperty() が正
        public bool editable;
        // 編集用のフル精度な値。丸めた value をそのまま書き戻すと、1軸だけ直した
        // つもりで他の軸が丸め値で上書きされるため、表示用とは別に持つ。
        // 複合型はカンマ区切り（Vector3なら"0,1.2,0"、Quaternionは**オイラー角**、
        // Enumは options の添字、ObjectReferenceは"GUID:localFileId"）。
        // editable でない場合は空文字
        public string editValue;
        // Enumの選択肢（enumDisplayNames）。Enum以外では空配列
        public string[] options;
        // ObjectReferenceの参照先の型名（`PPtr<Material>` から取り出した `Material`）。
        // frontendはこれをキーに assetCandidates から選択肢を引く。
        // ObjectReference以外、または型を解決できなかった場合は空文字
        public string objectType;
        // ObjectReferenceの参照先がどちら側にあるか。"asset" / "scene" / ""（参照でない）。
        // frontendはこれで**アセットのドロップダウン**と**Hierarchyからの選択**を出し分ける。
        // アセット候補はダンプに同梱されるが、シーン内オブジェクトの候補は
        // frontendが既に持っているツリーそのものなので同梱しない
        public string refKind;
        // 配列プロパティ本体か（要素ではなく親行のほう）。frontendはこの行に
        // 「+」「−」を出す。**editable とは別**（配列そのものに値は書けない）
        public bool isArray;
        // 配列の要素数・うち変更されている数・出せなかった数。
        // **文言ではなく数で返す**（backendもUnity側も日本語を持たない方針。
        // 以前はここで "[3 件／変更あり 1件]" という日本語を組み立てており、
        // 英語表示のときも日本語が出ていた）。isArray が false のときは 0
        public int arraySize;
        // 配列の要素の型（SerializedProperty.arrayElementType。"PPtr<$VRCPhysBoneBase>"・"int" など）。
        // Claude の道具が、行を足した直後の（まだ読み出しに無い）要素に値を書くときの型に使う
        public string arrayElementType;
        public int arrayChangedCount;
        public int arrayNotShown;
        // 入れ子の深さ。0はコンポーネント直下。配列要素の中の構造体を出すために使う。
        // 見た目の字下げを name に埋め込まず、階層はデータとして持つ
        public int depth;
        // 配列要素の場合、その配列プロパティのpath。トップレベルのプロパティでは空文字。
        // frontendはこれを見て折りたたみのグループを作る。
        // （見た目の字下げを name に埋め込むのではなく、階層はデータ構造で表す）
        public string arrayOwnerPath;
        // このシーン/Prefabで**変更されている**か（`SerializedProperty.prefabOverride`）。
        // Unity本体のInspectorが太字＋青帯で出しているのと同じ判定。
        //
        // 以前は「値が型のゼロ値と違うか」を「既定値以外」と称して出していたが、
        // **参照は割り当てられていれば必ず非ゼロ**なので、インポートしたまま
        // 触っていないマテリアルまで「既定値以外」になっていた（ユーザーの指摘で発覚）。
        // 「値が入っているか」と「変更されたか」は別物で、実測では
        // どちらも他方の部分集合ではなかった（オーバーライドで0にする変更がある）。
        //
        // ComponentDetail.isPrefabInstance が false のときは常に false になる
        // （素のGameObjectには比較対象が無い）ので、frontendはそこで出し分ける
        public bool changed;
    }

    [Serializable]
    private class ComponentDetail
    {
        public string type;
        /// <summary>
        /// `"Namespace.Type, AssemblyName"`（D3''）。**添字と一緒に必ず送り返してもらう**。
        ///
        /// componentIndex は**こちらが何もしていなくてもずれる**（missing scriptの増減、
        /// Prefabアセット側の変更、`[RequireComponent]` の自動追加。findings.md F9で実測）。
        /// 添字だけで受けると、範囲内である限り**別のコンポーネントに黙って書き込む**。
        /// </summary>
        public string typeId;
        /// <summary>取り外せるか（Transform等はfalse）。ボタンを出すかの判断に使う</summary>
        public bool removable;
        public PropertyEntry[] properties;
        // Prefabインスタンスのコンポーネントか（`SerializedProperty.isInstantiatedPrefab`）。
        // falseなら prefabOverride は常にfalseなので、frontendは
        // 「変更ありのみ」の絞り込み自体を出さない
        public bool isPrefabInstance;
        /// <summary>
        /// Unity の Inspector がこのコンポーネントを描くエディターの型（`UnityEditor.GenericInspector` なら
        /// 既定の並び）。frontend が自前で描けるかを決めるのに使う
        /// </summary>
        public string editor;
        /// <summary>
        /// 既定の並びで、どの欄も自前で描ける型（数・文字・チェック・選択・ベクトル・色）で、
        /// 独自の描き方（PropertyDrawer・見出しなどの飾り）も付いていない。frontend はこれを自前で描く
        /// </summary>
        public bool ownable;
        /// <summary>上の部分だけを取ったとき、中身（properties）を省いたか</summary>
        public bool propertiesOmitted;
    }

    /// <summary>
    /// 参照の差し替え候補1件。`ref` が編集値そのもの（`GUID:localFileId`）。
    /// </summary>
    [Serializable]
    private class AssetCandidate
    {
        // 編集値。`GUID:localFileId`
        public string value;
        // 画面に出す名前。メインアセットは "Plum_Face"、
        // サブアセットは "Plum.fbx › Body"
        public string label;
        // 絞り込みと曖昧さの解消のために出す（同名のマテリアルが複数ありうる）
        public string assetPath;
        public bool isSubAsset;
    }

    /// <summary>参照先の型ごとの候補一覧。同じ型を何度も列挙しないようダンプ全体で1つ持つ</summary>
    [Serializable]
    private class AssetCandidateGroup
    {
        public string typeName;
        public AssetCandidate[] entries;
        // 上限で打ち切った件数。0以外なら**必ず画面に出す**（静かに切り捨てない）
        public int notListed;
    }

    [Serializable]
    private class GameObjectDetail
    {
        public string id;
        public string name;
        /// <summary>
        /// GameObject自身の欄（有効/無効・名前）。`components` には**混ぜない**——
        /// 混ぜると既存の componentIndex が全部1つずれる（履歴・レシピの添字が狂う）。
        /// 編集するときは componentIndex = -1 で送ってもらう
        /// </summary>
        public ComponentDetail gameObject;
        public ComponentDetail[] components;
        // このGameObjectに実際に出てきた参照型についてだけ集めた差し替え候補。
        // ドロップダウンを開いた瞬間に選択肢が揃うよう、ダンプに同梱している
        public AssetCandidateGroup[] assetCandidates;
        /// <summary>
        /// 上の部分だけ（GameObject の欄と先頭のコンポーネント＝Transform。候補なし）。-headerOnly のとき。
        /// ★衣装のメッシュは全部取ると 1〜3 秒・420KB かかり、その間 Unity がほかの要求を待たせていた
        /// </summary>
        public bool headerOnly;
    }

    /// <summary>
    /// SerializedPropertyの値を表示用の文字列に変換する。
    /// 型ごとに人間可読な形式にする（Vector3は"(x, y, z)"、ObjectReferenceは
    /// 参照先オブジェクトの名前、等）。未対応の型はpropertyType名をそのまま出す。
    /// </summary>
    private static string PropertyToDisplayString(SerializedProperty prop)
    {
        switch (prop.propertyType)
        {
            case SerializedPropertyType.Integer: return prop.intValue.ToString();
            case SerializedPropertyType.Boolean: return prop.boolValue.ToString();
            case SerializedPropertyType.Float: return prop.floatValue.ToString("F3");
            case SerializedPropertyType.String: return prop.stringValue;
            case SerializedPropertyType.Color:
            {
                Color c = prop.colorValue;
                return $"({c.r:F2}, {c.g:F2}, {c.b:F2}, {c.a:F2})";
            }
            case SerializedPropertyType.ObjectReference:
                return prop.objectReferenceValue != null ? prop.objectReferenceValue.name : "(None)";
            case SerializedPropertyType.LayerMask:
                return prop.intValue.ToString();
            case SerializedPropertyType.Enum:
                return (prop.enumValueIndex >= 0 && prop.enumValueIndex < prop.enumDisplayNames.Length)
                    ? prop.enumDisplayNames[prop.enumValueIndex]
                    : prop.enumValueIndex.ToString();
            case SerializedPropertyType.Vector2:
            {
                Vector2 v = prop.vector2Value;
                return $"({v.x:F3}, {v.y:F3})";
            }
            case SerializedPropertyType.Vector3:
            {
                Vector3 v = prop.vector3Value;
                return $"({v.x:F3}, {v.y:F3}, {v.z:F3})";
            }
            case SerializedPropertyType.Vector4:
            {
                Vector4 v = prop.vector4Value;
                return $"({v.x:F3}, {v.y:F3}, {v.z:F3}, {v.w:F3})";
            }
            case SerializedPropertyType.Quaternion:
            {
                Vector3 v = QuaternionToEuler(prop);
                return $"({v.x:F3}, {v.y:F3}, {v.z:F3})";
            }
            case SerializedPropertyType.Rect:
            {
                Rect r = prop.rectValue;
                return $"({r.x:F1}, {r.y:F1}, {r.width:F1}, {r.height:F1})";
            }
            case SerializedPropertyType.ArraySize:
                return prop.intValue.ToString();
            case SerializedPropertyType.Generic:
                return prop.isArray ? $"[{prop.arraySize}]" : "(...)";
            default:
                return prop.propertyType.ToString();
        }
    }

    /// <summary>
    /// floatを「パースし直すと元の値に戻る最短の表記」にする。
    ///
    /// 表示用の`F3`のような丸めた文字列を編集の初期値に使うと、1軸だけ直した
    /// つもりで他の軸が丸め値で書き戻されて壊れる。かといって`G9`決め打ちだと
    /// 0.3が"0.300000012"と出て入力欄として使い物にならないので、
    /// 短い方から試して往復できた最初のものを採る。
    /// </summary>
    private static string FloatToRoundTrip(float v)
    {
        var inv = System.Globalization.CultureInfo.InvariantCulture;

        // 1周目は指数表記を弾く。G書式は桁数が少ないと -10 を "-1E+01" にしてしまい、
        // 往復自体はできるものの入力欄に出す値としては読めたものではない
        for (int pass = 0; pass < 2; pass++)
        {
            for (int digits = 1; digits <= 9; digits++)
            {
                string s = v.ToString("G" + digits, inv);
                if (pass == 0 && s.IndexOf('E') >= 0) continue;
                if (float.TryParse(s, System.Globalization.NumberStyles.Float, inv, out float back) && back == v)
                    return s;
            }
        }
        // G9でfloatは必ず往復できるが、保険として最後の値を返す
        return v.ToString("G9", inv);
    }

    private static string Join(params float[] values)
    {
        return string.Join(",", values.Select(FloatToRoundTrip));
    }

    /// <summary>
    /// Transformの回転（m_LocalRotation）に対応する`m_LocalEulerAnglesHint`を返す。
    ///
    /// オイラー角 → クォータニオン → オイラー角は一意でないため、`eulerAngles`から
    /// 毎回導出すると`(0,0,270)`が`(0,0,-90)`相当に化けたり、ジンバルロック付近で
    /// 軸が入れ替わったりする。Unity本体のInspectorは「ユーザーが入力した
    /// オイラー角そのもの」をこの隠しフィールドに持たせて回避しているので、同じ手を使う。
    ///
    /// 実際の回転と食い違っている場合（スクリプトから直接クォータニオンを
    /// 書かれた等）はhintを信用せずnullを返す。
    /// </summary>
    private static SerializedProperty FindEulerHint(SerializedProperty rotation)
    {
        if (rotation.propertyType != SerializedPropertyType.Quaternion) return null;
        if (rotation.propertyPath != "m_LocalRotation") return null;
        return rotation.serializedObject.FindProperty("m_LocalEulerAnglesHint");
    }

    /// <summary>
    /// 回転を人間が扱うオイラー角にする。
    ///
    /// `m_LocalEulerAnglesHint` があり、かつ実際の回転と一致していればそれを使う。
    /// 一致しない場合（スクリプトから直接クォータニオンを書かれた等）はhintを
    /// 信用せず `eulerAngles` から導出する。
    ///
    /// **表示用と編集用で同じ値を返すためにここに集約している。**
    /// 片方だけhintを見ると、同じプロパティに2つの違う値が並ぶことになる
    /// （実測: 入力 `(-45, 400, 10)` は `eulerAngles` 経由だと `(315, 40, 10)` になる）。
    /// </summary>
    private static Vector3 QuaternionToEuler(SerializedProperty prop)
    {
        SerializedProperty hint = FindEulerHint(prop);
        if (hint != null)
        {
            Vector3 h = hint.vector3Value;
            if (Quaternion.Angle(Quaternion.Euler(h), prop.quaternionValue) < 0.01f)
                return h;
        }
        return prop.quaternionValue.eulerAngles;
    }

    /// <summary>
    /// SerializedPropertyの値を「編集用のフル精度な文字列」に変換する。
    /// 表示用の PropertyToDisplayString とは別物で、こちらは丸めない。
    /// 複合型はカンマ区切り、Enumは enumDisplayNames の添字。
    /// </summary>
    private static string PropertyToEditString(SerializedProperty prop)
    {
        switch (prop.propertyType)
        {
            case SerializedPropertyType.Integer:
            case SerializedPropertyType.LayerMask:
            case SerializedPropertyType.ArraySize:
                return prop.intValue.ToString(System.Globalization.CultureInfo.InvariantCulture);
            case SerializedPropertyType.Boolean:
                return prop.boolValue.ToString();
            case SerializedPropertyType.Float:
                return FloatToRoundTrip(prop.floatValue);
            case SerializedPropertyType.String:
                return prop.stringValue;
            case SerializedPropertyType.Enum:
                return prop.enumValueIndex.ToString(System.Globalization.CultureInfo.InvariantCulture);
            case SerializedPropertyType.Vector2:
            {
                Vector2 v = prop.vector2Value;
                return Join(v.x, v.y);
            }
            case SerializedPropertyType.Vector3:
            {
                Vector3 v = prop.vector3Value;
                return Join(v.x, v.y, v.z);
            }
            case SerializedPropertyType.Vector4:
            {
                Vector4 v = prop.vector4Value;
                return Join(v.x, v.y, v.z, v.w);
            }
            case SerializedPropertyType.Quaternion:
            {
                Vector3 e = QuaternionToEuler(prop);
                return Join(e.x, e.y, e.z);
            }
            case SerializedPropertyType.Color:
            {
                Color c = prop.colorValue;
                return Join(c.r, c.g, c.b, c.a);
            }
            case SerializedPropertyType.ObjectReference:
                // アセットは `GUID:localFileId`、シーン内は `GlobalObjectId`。
                // null（(None)）と、引けない参照は空文字。後者は IsEditableProperty() が
                // 編集不可に倒しているので、空文字が編集の初期値として使われるのは
                // (None) の場合だけになる
                return (RefKindOf(prop) == "scene"
                        ? TryGetSceneRef(prop.objectReferenceValue)
                        : TryGetAssetRef(prop.objectReferenceValue)) ?? "";
            default:
                return "";
        }
    }

    // 配列要素の表示上限。
    // frontendが折りたたんで表示するようになったため、既定値による省略はやめて
    // 全要素を出す方針にした（BlendShapeが756件あっても畳んでおけば邪魔にならず、
    // 「日本語名のBlendShapeがあるか見たい」といった用途に応えられる）。
    // これは暴走防止の保険で、超えた場合は未表示件数を明示する
    private const int ArrayExpandCap = 2000;

    // ここには以前 IsDefaultValue()（値が型のゼロ値と違うか）があり、その否定を
    // 「既定値以外」と称して親行の件数に出していた。**これは誤りだったので削除した。**
    //
    // 参照は割り当てられていれば必ず非ゼロなので、インポートしたまま触っていない
    // マテリアルまで「既定値以外」と表示されていた（2026-08-02、ユーザーの指摘で発覚）。
    // 「値が入っているか」と「このシーン/Prefabで変更されたか」は別物で、実測では
    // どちらも他方の部分集合ではなかった（オーバーライドで値を0にする変更があるため、
    // 「0でない」判定はそれを取りこぼす）。
    //
    // 「変更されたか」は PropertyEntry.changed（`prefabOverride`）が答える。

    // -------------------------------------------------------------------------
    // 参照（ObjectReference）の解決
    //
    // 参照には性質の違う2種類があり、識別方式が別物:
    //   (a) アセットへの参照（マテリアル・メッシュ）… GUIDが引ける → **今回の対象**
    //   (b) シーン内オブジェクトへの参照（ボーン・アンカー）… GUIDが引けない → 対象外
    // (b)を編集できるようにするには対象を選ぶUI（Hierarchyツリー）と
    // シーン/Prefabで別々の識別方式が要るため、今回はスコープ外にしている。
    // -------------------------------------------------------------------------

    /// <summary>型名 → System.Type の対応表。アセンブリ全走査は重いので1回で済ませる</summary>
    private static Dictionary<string, Type> _objectTypeCache;

    /// <summary>
    /// `SerializedProperty.type` の `PPtr&lt;Material&gt;` から参照先の System.Type を引く。
    ///
    /// **値がnullの `(None)` 欄でも型が取れる**のが要点（実測済み）。
    /// リフレクションでフィールド型を引く方法はネイティブ実装のコンポーネントで
    /// 使えない（複合型タスクのEnumで確認済み）が、この経路は効く。
    ///
    /// 解決できない場合はnullを返す。呼び出し側は「編集不可」に倒すこと
    /// （読めるのに保存で必ず落ちる、という状態を作らない）。
    /// </summary>
    private static Type ResolveObjectReferenceType(SerializedProperty prop)
    {
        string raw = prop.type ?? "";
        if (!raw.StartsWith("PPtr<") || !raw.EndsWith(">")) return null;

        // `PPtr<$VRCExpressionsMenu>` のように、スクリプト定義の型には `$` が付く
        string name = raw.Substring(5, raw.Length - 6).TrimStart('$');
        return ResolveTypeByName(name);
    }

    /// <summary>型名から UnityEngine.Object 派生の型を引く。見つからなければnull</summary>
    private static Type ResolveTypeByName(string name)
    {
        if (string.IsNullOrEmpty(name)) return null;

        if (_objectTypeCache == null)
        {
            _objectTypeCache = new Dictionary<string, Type>();
            foreach (var asm in AppDomain.CurrentDomain.GetAssemblies())
            {
                Type[] types;
                // 参照が揃っていないアセンブリは型の読み込みで落ちる。
                // 読めたぶんだけ使う（ここで例外を投げるとダンプ全体が失敗する）
                try { types = asm.GetTypes(); }
                catch (System.Reflection.ReflectionTypeLoadException e) { types = e.Types; }
                catch { continue; }

                foreach (Type t in types)
                {
                    if (t == null || !typeof(UnityEngine.Object).IsAssignableFrom(t)) continue;
                    // 同名の型が複数ある場合は先勝ち。UnityEngineのものを優先したいので
                    // アセンブリの走査順に依存しないよう、UnityEngine名前空間を上書き許可にする
                    if (!_objectTypeCache.ContainsKey(t.Name) ||
                        (t.Namespace != null && t.Namespace.StartsWith("UnityEngine")))
                    {
                        _objectTypeCache[t.Name] = t;
                    }
                }
            }
        }

        Type resolved;
        return _objectTypeCache.TryGetValue(name, out resolved) ? resolved : null;
    }

    /// <summary>
    /// アセットとして存在しうる型か（＝シーン内オブジェクトへの参照ではないか）。
    /// Component と GameObject はシーン内のオブジェクトを指すため対象外にする。
    /// </summary>
    private static bool IsAssetReferenceType(Type t)
    {
        if (t == null) return false;
        if (typeof(Component).IsAssignableFrom(t)) return false;
        if (t == typeof(GameObject)) return false;
        return typeof(UnityEngine.Object).IsAssignableFrom(t);
    }

    /// <summary>
    /// シーンの中のオブジェクトを指す `GlobalObjectId` 文字列。引けない場合はnull。
    /// ヒエラルキーのidと**同じ表現**にしてある（frontendはツリーの選択を
    /// そのまま編集値として送れる）。
    /// </summary>
    private static string TryGetSceneRef(UnityEngine.Object obj)
    {
        if (obj == null) return null;
        string id = GlobalObjectId.GetGlobalObjectIdSlow(obj).ToString();
        // 解決できないものは identifierType=0 の縮退したidになる。
        // これを編集値として渡すと戻せないので、引けなかった扱いにする
        return id.StartsWith("GlobalObjectId_V1-0-") ? null : id;
    }

    /// <summary>
    /// シーンの中のオブジェクトを指す型か（Component / GameObject）。
    /// `IsAssetReferenceType` のちょうど裏返しで、**この2つで全体を覆う**。
    /// </summary>
    private static bool IsSceneReferenceType(Type t)
    {
        if (t == null) return false;
        return typeof(Component).IsAssignableFrom(t) || t == typeof(GameObject);
    }

    /// <summary>
    /// その参照プロパティがどちら側を指すか。**現在値ではなく宣言された型で決める**
    /// （nullのときに現在値から判断できないため）。参照でなければ空文字
    /// </summary>
    private static string RefKindOf(SerializedProperty p)
    {
        if (p.propertyType != SerializedPropertyType.ObjectReference) return "";
        Type t = ResolveObjectReferenceType(p);
        if (IsSceneReferenceType(t)) return "scene";
        if (IsAssetReferenceType(t)) return "asset";
        return "";
    }

    /// <summary>
    /// アセットを指す `GUID:localFileId` を返す。引けない場合はnull。
    ///
    /// **GUIDだけでは足りない。** FBX内のメッシュはサブアセットなので、
    /// GUIDだけだとFBXのどのオブジェクトかを指せない（実測済み）。
    /// </summary>
    private static string TryGetAssetRef(UnityEngine.Object obj)
    {
        if (obj == null) return null;
        string guid;
        long localId;
        if (!AssetDatabase.TryGetGUIDAndLocalFileIdentifier(obj, out guid, out localId)) return null;
        if (string.IsNullOrEmpty(guid)) return null;
        return guid + ":" + localId.ToString(System.Globalization.CultureInfo.InvariantCulture);
    }

    /// <summary>
    /// 編集に対応しているプロパティかどうか。ここに足したら ApplyEditToProperty にも
    /// 足すこと（読めるのに保存で必ず落ちる、という状態を作らない）。
    ///
    /// 単純型に加え Vector2/3/4・Quaternion・Color・Enum・LayerMask、
    /// それに**アセットへの参照**（ObjectReference）が対象。
    /// Rect / Generic / ArraySize はアバター編集では必要性が低いので対象外。
    /// </summary>
    private static bool IsEditableProperty(SerializedProperty p)
    {
        SerializedPropertyType t = p.propertyType;

        if (t == SerializedPropertyType.ObjectReference)
        {
            Type refType = ResolveObjectReferenceType(p);

            // (b) シーン内のオブジェクトへの参照（D16）。ボーンやアンカーがこれで、
            // 以前は読み取り専用にしていた。これが無いと素の Transform フィールドを
            // 設定できず、設定済みの参照を直すこともできない
            if (IsSceneReferenceType(refType))
            {
                // 現在値があるのに GlobalObjectId を引けないものは編集不可。
                // 理由はアセット側と同じ（現在値が空に見えて、触っていないのに外れる）
                if (p.objectReferenceValue != null && TryGetSceneRef(p.objectReferenceValue) == null)
                    return false;
                return true;
            }

            if (!IsAssetReferenceType(refType)) return false;
            // 現在値があるのに GUID:localFileId を引けないもの（シーン内に埋め込まれた
            // マテリアル等）は編集不可にする。編集可能に見せると、ドロップダウンの
            // 現在値が空＝(None)に見えてしまい、触っていないのに参照が外れかねない
            if (p.objectReferenceValue != null && TryGetAssetRef(p.objectReferenceValue) == null)
                return false;
            return true;
        }

        return t == SerializedPropertyType.Integer
            || t == SerializedPropertyType.Boolean
            || t == SerializedPropertyType.Float
            || t == SerializedPropertyType.String
            || t == SerializedPropertyType.Vector2
            || t == SerializedPropertyType.Vector3
            || t == SerializedPropertyType.Vector4
            || t == SerializedPropertyType.Quaternion
            || t == SerializedPropertyType.Color
            || t == SerializedPropertyType.Enum
            || t == SerializedPropertyType.LayerMask;
    }

    /// <summary>
    /// frontendが候補を引くためのキー。編集可能なObjectReferenceのときだけ型名を返す。
    /// </summary>
    private static string ObjectTypeName(SerializedProperty p)
    {
        if (p.propertyType != SerializedPropertyType.ObjectReference) return "";
        Type t = ResolveObjectReferenceType(p);
        // シーン内参照でも型名を返す（frontendが「Transformを持つものだけ選べる」等の
        // 絞り込みに使う）。アセット候補の引き当てキーとしても従来どおり使える
        return (IsAssetReferenceType(t) || IsSceneReferenceType(t)) ? t.Name : "";
    }

    /// <summary>Enumの選択肢。Enum以外では空配列（JsonUtilityはnullを空配列にする）</summary>
    private static string[] EnumOptions(SerializedProperty p)
    {
        return p.propertyType == SerializedPropertyType.Enum
            ? p.enumDisplayNames
            : new string[0];
    }

    /// <summary>
    /// 配列プロパティの要素を list に展開する。
    ///
    /// 要素数が ArrayExpandAllMax 以下なら全部出す。それを超える場合は
    /// 既定値のままの要素を省いて「実際に設定されているもの」だけを出す
    /// （BlendShapeWeightは756件中ほとんどが0のため）。
    ///
    /// **省略した場合は必ずサマリ行を出す。** 静かに切り捨てると、
    /// Hierarchyの深さ制限バグ（dev/done/phase2-hierarchy-depth-fix/）と同じ
    /// 「動いているように見えて実はデータが欠けている」状態を作ってしまう。
    /// </summary>
    /// <summary>
    /// 配列要素に付ける人間可読なラベルを返す（無ければnull）。
    ///
    /// 今のところ SkinnedMeshRenderer の m_BlendShapeWeights だけが対象。
    /// VRChatアバターのBlendShapeは表情（口_あ等）・体型調整・衣装の変形で
    /// **名前にこそ意味がある**ため、添字だけでは実質使えない。
    ///
    /// 名前が引けないことでダンプ全体を失敗させてはいけない（あくまで付加情報で、
    /// 無くても既存機能は成立する）ので、判断できない場合はnullを返す。
    /// </summary>
    private static string[] TryGetArrayElementLabels(Component comp, SerializedProperty arrayProp)
    {
        if (arrayProp.propertyPath != "m_BlendShapeWeights") return null;

        var smr = comp as SkinnedMeshRenderer;
        Mesh mesh = smr != null ? smr.sharedMesh : null;
        if (mesh == null) return null;

        var names = new string[mesh.blendShapeCount];
        for (int i = 0; i < names.Length; i++)
        {
            names[i] = mesh.GetBlendShapeName(i);
        }
        return names;
    }

    // 配列要素の中身をいくつまで出すか。要素数×フィールド数で効くので、
    // ArrayExpandCap とは別に持つ
    private const int NestedExpandCap = 600;

    /// <summary>
    /// 構造体プロパティの中身を list に展開する（配列要素の内側で使う）。
    ///
    /// `SerializedProperty` の子孫を平坦に辿り、`depth` で階層をデータとして持つ。
    /// **終端は `GetEndProperty()` で判定する**（そうしないと隣の要素まで食い込む）。
    /// </summary>
    private static void ExpandNested(
        SerializedProperty parent,
        List<PropertyEntry> list,
        string arrayOwnerPath,
        int baseDepth,
        ref int budget)
    {
        SerializedProperty end = parent.GetEndProperty();
        SerializedProperty p = parent.Copy();
        int parentDots = CountDots(parent.propertyPath);

        while (p.NextVisible(true) && !SerializedProperty.EqualContents(p, end))
        {
            if (budget <= 0) return;
            budget--;

            bool editable = IsEditableProperty(p);
            list.Add(new PropertyEntry
            {
                name = p.displayName,
                value = PropertyToDisplayString(p),
                path = p.propertyPath,
                type = p.propertyType.ToString(),
                editable = editable,
                editValue = PropertyToEditString(p),
                options = EnumOptions(p),
                objectType = editable ? ObjectTypeName(p) : "",
                refKind = RefKindOf(p),
                isArray = p.propertyType == SerializedPropertyType.Generic && p.isArray,
                depth = baseDepth + (CountDots(p.propertyPath) - parentDots - 1),
                arrayOwnerPath = arrayOwnerPath,
                changed = p.prefabOverride,
            });
        }
    }

    private static int CountDots(string path)
    {
        int n = 0;
        for (int i = 0; i < path.Length; i++) if (path[i] == '.') n++;
        return n;
    }

    /// <summary>
    /// 配列プロパティの全要素を list に展開する。
    ///
    /// frontendが折りたたんで表示するため、要素数が多くても全部出す。
    /// 代わりに親行(parentEntry)へ「うち何件が変更されているか」を書き戻し、
    /// 畳んだままでも触られた要素の数が分かるようにする。
    /// </summary>
    private static void ExpandArrayElements(
        SerializedProperty arrayProp,
        List<PropertyEntry> list,
        string[] elementLabels,
        PropertyEntry parentEntry)
    {
        int size = arrayProp.arraySize;
        int shown = 0;
        int changed = 0;
        int notReached = 0;
        // 入れ子の展開はここで打ち止めにする（要素数×フィールド数で膨らむため）。
        // ArrayExpandCapと同じ方針で、静かに切り捨てず打ち切りを親行に出す
        int nestedBudget = NestedExpandCap;

        for (int i = 0; i < size; i++)
        {
            if (shown >= ArrayExpandCap) { notReached = size - i; break; }

            SerializedProperty el = arrayProp.GetArrayElementAtIndex(i);
            if (el.prefabOverride) changed++;

            // ラベルが引けない要素（メッシュ差し替えで件数が食い違う場合など）は
            // 添字だけにフォールバックする
            string label = (elementLabels != null && i < elementLabels.Length)
                ? elementLabels[i]
                : null;

            bool editable = IsEditableProperty(el);
            list.Add(new PropertyEntry
            {
                name = string.IsNullOrEmpty(label) ? $"[{i}]" : $"[{i}] {label}",
                value = PropertyToDisplayString(el),
                path = el.propertyPath,
                type = el.propertyType.ToString(),
                editable = editable,
                editValue = PropertyToEditString(el),
                options = EnumOptions(el),
                // マテリアルは m_Materials.Array.data[0] という**配列要素**にある。
                // ここに objectType を付け忘れると、目的そのもの（マテリアルの
                // 差し替え）が果たせない
                objectType = editable ? ObjectTypeName(el) : "",
                refKind = RefKindOf(el),
                isArray = el.propertyType == SerializedPropertyType.Generic && el.isArray,
                depth = 1,
                arrayOwnerPath = arrayProp.propertyPath,
                changed = el.prefabOverride,
            });
            shown++;

            // **要素が構造体なら中身も出す。**
            // リストの1件が `{ 対象オブジェクト, 有効/無効 }` のような組になっている
            // 拡張は多く、要素を「(...)」としか出せないとリストを持つコンポーネントは
            // 実質編集できない（D15を入れてもリストに空の行が増えるだけになる）
            if (el.propertyType == SerializedPropertyType.Generic && !el.isArray)
            {
                ExpandNested(el, list, arrayProp.propertyPath, 2, ref nestedBudget);
            }
        }

        // 親行に件数を書き戻す。畳んだままでも触られた要素の数が分かるようにする。
        // 「うち0件が…」を出さない・打ち切りを必ず明示する、という判断は
        // frontend側（`arrayLabel`）へ移した
        // **文言はfrontendが組み立てる。** ここは数だけ返す
        parentEntry.value = "";
        parentEntry.arraySize = size;
        parentEntry.arrayElementType = arrayProp.arrayElementType;
        parentEntry.arrayChangedCount = changed;
        // 入れ子の打ち切りも「出せなかった」に含める（静かに切り捨てない）
        parentEntry.arrayNotShown = notReached + (nestedBudget <= 0 ? 1 : 0);
    }

    /// <summary>
    /// コンポーネントの直下の可視プロパティを列挙する。
    /// NextVisible(false)で兄弟だけを辿るので、ネストした構造体の中までは再帰しないが、
    /// **配列だけは中身を展開する**（マテリアルやBlendShapeWeightが要素数だけしか
    /// 見えず、Prefab Variantの差分がUIから分からなかったため。
    /// dev/done/phase2-prefab-variant-verify/ 参照）。
    /// </summary>
    /// <summary>
    /// 1コンポーネント分のダンプ。シーン版とPrefab版の両方から使う
    /// （どちらか片方だけ直して食い違う、という事故を避けるためここに集約する）。
    /// </summary>
    /// <summary>
    /// GameObject自身のうち、画面から書いてよい欄。
    ///
    /// 改変では元の服を隠す（チェックを外す）のが定番の手順なのに、
    /// これまでコンポーネントの値しか書けず、服を消すには削除しかなかった。
    /// タグ・レイヤーは SerializedProperty 経由だと未定義の名前も書けてしまうので、
    /// 選択肢から選ばせて `go.tag` / `go.layer` で書く（`TryApplyTagOrLayer`）
    /// </summary>
    private static readonly string[] GameObjectHeaderPaths = { "m_IsActive", "m_Name", "m_TagString", "m_Layer" };

    /// <summary>
    /// タグとレイヤーは、定義済みの名前から選ぶ欄として出す（Unity の見出しと同じ）。
    /// 書くときも SerializedProperty ではなく `go.tag` / `go.layer` を通す（未定義の名前は Unity が断る）。
    /// 選択肢は Tag Manager の今の中身。レイヤーは名前のある番号だけ
    /// </summary>
    private static string[] TagOptions() => UnityEditorInternal.InternalEditorUtility.tags;

    private static int[] NamedLayers() =>
        Enumerable.Range(0, 32).Where(i => !string.IsNullOrEmpty(LayerMask.LayerToName(i))).ToArray();

    private static PropertyEntry TagOrLayerEntry(GameObject go, string path, bool changed)
    {
        bool isTag = path == "m_TagString";
        string[] options = isTag ? TagOptions() : NamedLayers().Select(LayerMask.LayerToName).ToArray();
        int index = isTag ? Array.IndexOf(options, go.tag) : Array.IndexOf(NamedLayers(), go.layer);
        return new PropertyEntry
        {
            name = isTag ? "Tag" : "Layer",
            value = isTag ? go.tag : LayerMask.LayerToName(go.layer),
            path = path,
            type = "Enum",
            editable = index >= 0,
            editValue = index >= 0 ? index.ToString() : "",
            options = options,
            objectType = "",
            refKind = "",
            isArray = false,
            depth = 0,
            arrayOwnerPath = "",
            changed = changed,
        };
    }

    /// <summary>タグ・レイヤーを書く。書いたら true（それ以外の欄は false で、呼ぶ側が普通に書く）</summary>
    private static bool TryApplyTagOrLayer(UnityEngine.Object target, string path, string value)
    {
        if (!(target is GameObject go) || (path != "m_TagString" && path != "m_Layer")) return false;
        int index = ParseInt(value, "Enum");
        Undo.RecordObject(go, path == "m_TagString" ? "Tag" : "Layer");
        if (path == "m_TagString")
        {
            string[] tags = TagOptions();
            if (index < 0 || index >= tags.Length)
                throw new UnibridgeError("tools.tag_index_out_of_range", $"Tag index out of range: {index} ({tags.Length} options)", "index", index, "count", tags.Length);
            go.tag = tags[index];
        }
        else
        {
            int[] layers = NamedLayers();
            if (index < 0 || index >= layers.Length)
                throw new UnibridgeError("tools.layer_index_out_of_range", $"Layer index out of range: {index} ({layers.Length} options)", "index", index, "count", layers.Length);
            go.layer = layers[index];
        }
        PrefabUtility.RecordPrefabInstancePropertyModifications(go);
        return true;
    }

    private static ComponentDetail BuildGameObjectHeader(GameObject go)
    {
        var so = new SerializedObject(go);
        var list = new List<PropertyEntry>();
        foreach (string path in GameObjectHeaderPaths)
        {
            SerializedProperty p = so.FindProperty(path);
            if (p == null) continue;
            if (path == "m_TagString" || path == "m_Layer")
            {
                list.Add(TagOrLayerEntry(go, path, p.prefabOverride));
                continue;
            }
            list.Add(new PropertyEntry
            {
                name = p.displayName,
                value = PropertyToDisplayString(p),
                path = p.propertyPath,
                type = p.propertyType.ToString(),
                editable = IsEditableProperty(p),
                editValue = PropertyToEditString(p),
                options = EnumOptions(p),
                objectType = "",
                refKind = RefKindOf(p),
                isArray = false,
                depth = 0,
                arrayOwnerPath = "",
                changed = p.prefabOverride,
            });
        }
        return new ComponentDetail
        {
            type = "GameObject",
            typeId = MakeTypeId(typeof(GameObject)),
            removable = false,
            properties = list.ToArray(),
            isPrefabInstance = so.GetIterator().isInstantiatedPrefab,
        };
    }

    /// <summary>
    /// 編集の宛先。componentIndex = -1 は GameObject 自身（`BuildGameObjectHeader` の欄だけ）。
    /// それ以外は従来どおり添字と型を照合する
    /// </summary>
    private static UnityEngine.Object ResolveEditTarget(
        GameObject go, Component[] components, int index, string expectedTypeId, string path)
    {
        if (index != -1)
            return ResolveComponentAt(components, index, expectedTypeId, go.name);
        if (expectedTypeId != MakeTypeId(typeof(GameObject)))
            throw new Exception($"stale_view: componentIndex -1 should be the GameObject, but {expectedTypeId} was given");
        if (Array.IndexOf(GameObjectHeaderPaths, path) < 0)
            throw new UnibridgeError("tools.gameobject_field_not_editable", $"The GameObject's {path} can't be edited here", "path", path);
        return go;
    }

    /// <summary>
    /// コンポーネントの一覧。上の部分だけのとき（-headerOnly）は、先頭（Transform）と、frontend が
    /// 自前で描くもの（既定の並びで描ける型か、`ownTypes`（`;` 区切りの typeId）に挙げた型）だけ中身を入れ、
    /// ほかは型とエディターの名前だけにする（中身を全部取ると衣装のメッシュで 1〜3 秒かかる）。
    /// ★添字は Unity の並びのまま（編集は添字と typeId で送られる）
    /// </summary>
    private static ComponentDetail[] BuildComponentDetails(GameObject go, bool headerOnly, string ownTypes)
    {
        var own = new HashSet<string>((ownTypes ?? "").Split(new[] { ';' }, StringSplitOptions.RemoveEmptyEntries));
        var list = new List<ComponentDetail>();
        foreach (Component c in go.GetComponents<Component>())
        {
            if (c == null) continue;
            Type t = c.GetType();
            string editor = EditorTypeNameOf(c);
            bool ownable = editor == "UnityEditor.GenericInspector" && IsOwnableComponent(c);
            if (!headerOnly || list.Count == 0 || ownable || own.Contains(MakeTypeId(t)))
            {
                ComponentDetail d = BuildComponentDetail(c, GetArg("-deepAll") == "1" || own.Contains(MakeTypeId(t)));
                d.editor = editor;
                d.ownable = ownable;
                list.Add(d);
                continue;
            }
            list.Add(new ComponentDetail
            {
                type = t.Name,
                typeId = MakeTypeId(t),
                removable = IsRemovableComponentType(t),
                properties = new PropertyEntry[0],
                editor = editor,
                ownable = false,
                propertiesOmitted = true,
            });
        }
        return list.ToArray();
    }

    /// <summary>Inspector がこのコンポーネントを描くエディターの型の名前。分からなければ空</summary>
    private static string EditorTypeNameOf(Component c)
    {
        Editor ed = null;
        try
        {
            ed = Editor.CreateEditor(c);
            return ed != null ? ed.GetType().FullName : "";
        }
        catch
        {
            return "";
        }
        finally
        {
            if (ed != null) UnityEngine.Object.DestroyImmediate(ed);
        }
    }

    /// <summary>自前で描ける欄の型（frontend の OwnComponentBody と揃える）</summary>
    private static readonly HashSet<SerializedPropertyType> OwnablePropertyTypes = new HashSet<SerializedPropertyType>
    {
        SerializedPropertyType.Boolean, SerializedPropertyType.Integer, SerializedPropertyType.Float,
        SerializedPropertyType.String, SerializedPropertyType.Enum, SerializedPropertyType.Vector2,
        SerializedPropertyType.Vector3, SerializedPropertyType.Vector4, SerializedPropertyType.Color,
    };

    /// <summary>
    /// 既定の並びのとき、どの欄も自前で描けるか。配列・入れ子・参照・独自の描き方（PropertyDrawer、
    /// Header や Space などの飾り）が1つでもあれば描けない（Unity と違う見た目になる）
    /// </summary>
    private static bool IsOwnableComponent(Component c)
    {
        var so = new SerializedObject(c);
        SerializedProperty it = so.GetIterator();
        bool enter = true;
        while (it.NextVisible(enter))
        {
            enter = false;
            if (it.name == "m_Script" || it.name == "m_Enabled") continue;
            if (!OwnablePropertyTypes.Contains(it.propertyType)) return false;
            if (HasCustomDrawing(it)) return false;
        }
        return true;
    }

    private static System.Reflection.MethodInfo s_getHandler;

    /// <summary>
    /// PropertyDrawer や飾り（DecoratorDrawer）が付いているか。Unity の内部の
    /// `ScriptAttributeUtility.GetHandler` で調べる。調べられなければ「付いている」とみなす（自前で描かない）
    /// </summary>
    private static bool HasCustomDrawing(SerializedProperty p)
    {
        try
        {
            if (s_getHandler == null)
            {
                Type su = typeof(Editor).Assembly.GetType("UnityEditor.ScriptAttributeUtility");
                s_getHandler = su?.GetMethod("GetHandler",
                    System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic,
                    null, new[] { typeof(SerializedProperty) }, null);
            }
            if (s_getHandler == null) return true;
            object h = s_getHandler.Invoke(null, new object[] { p });
            if (h == null) return false;
            const System.Reflection.BindingFlags inst = System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic;
            var has = h.GetType().GetProperty("hasPropertyDrawer", inst);
            if (has == null || (bool)has.GetValue(h)) return true;
            var deco = h.GetType().GetField("m_DecoratorDrawers", inst)?.GetValue(h) as System.Collections.ICollection;
            return deco != null && deco.Count > 0;
        }
        catch
        {
            return true;
        }
    }

    private static ComponentDetail BuildComponentDetail(Component comp) => BuildComponentDetail(comp, false);

    private static ComponentDetail BuildComponentDetail(Component comp, bool deep)
    {
        bool isPrefabInstance;
        PropertyEntry[] properties = DumpComponentProperties(comp, out isPrefabInstance, deep);
        Type t = comp.GetType();
        return new ComponentDetail
        {
            type = t.Name,
            typeId = MakeTypeId(t),
            removable = IsRemovableComponentType(t),
            properties = properties,
            isPrefabInstance = isPrefabInstance,
        };
    }

    /// <param name="isPrefabInstance">
    /// Prefabインスタンスのコンポーネントか。偽なら prefabOverride は常に偽なので、
    /// frontendは「変更ありのみ」の絞り込みを出さない。
    /// **`SerializedProperty.isInstantiatedPrefab` をそのまま使う**
    /// （`PrefabUtility` 側の似た判定とは意味が微妙に違うため、
    /// `changed` の出どころと同じAPIに揃える）
    /// </param>
    private static PropertyEntry[] DumpComponentProperties(Component comp, out bool isPrefabInstance)
        => DumpComponentProperties(comp, out isPrefabInstance, false);

    /// <param name="deep">
    /// 入れ子の値（Light の Shadows のような、配列でない Generic）の中も出す（depth を 1 つずつ深くする）。
    /// frontend が型ごとに自前で描くもの（-ownTypes）だけ。ほかは従来どおり上の階層と配列の中身だけ
    /// </param>
    private static PropertyEntry[] DumpComponentProperties(Component comp, out bool isPrefabInstance, bool deep)
    {
        var so = new SerializedObject(comp);
        var list = new List<PropertyEntry>();
        SerializedProperty it = so.GetIterator();
        isPrefabInstance = it.isInstantiatedPrefab;
        bool enterChildren = true;
        while (it.NextVisible(enterChildren))
        {
            enterChildren = false;
            if (it.name == "m_Script") continue; // スクリプト参照は内部情報なので除外
            // 回転の入力値を保持するための内部フィールド。回転を編集すると
            // こちらも一緒に更新するので、独立した編集対象として出すと混乱を招く
            if (it.name == "m_LocalEulerAnglesHint") continue;
            bool editable = IsEditableProperty(it);
            var entry = new PropertyEntry
            {
                name = it.displayName,
                value = PropertyToDisplayString(it),
                path = it.propertyPath,
                type = it.propertyType.ToString(),
                editable = editable,
                editValue = PropertyToEditString(it),
                options = EnumOptions(it),
                objectType = editable ? ObjectTypeName(it) : "",
                refKind = RefKindOf(it),
                isArray = it.propertyType == SerializedPropertyType.Generic && it.isArray,
                depth = 0,
                arrayOwnerPath = "",
                changed = it.prefabOverride,
            };
            list.Add(entry);

            // 配列は中身も出す。文字列もSerializedProperty上はisArrayがtrueに
            // なることがあるため、Generic型のものだけを対象にする
            if (it.propertyType == SerializedPropertyType.Generic && it.isArray)
            {
                // イテレータ本体を進めずに済むよう、コピーに対して要素を辿る。
                // entry は展開処理の中で件数表示に差し替えられる
                ExpandArrayElements(it.Copy(), list, TryGetArrayElementLabels(comp, it), entry);
            }
            else if (deep && it.propertyType == SerializedPropertyType.Generic && it.hasVisibleChildren)
            {
                AddNestedChildren(it.Copy(), list, 1);
            }
        }
        return list.ToArray();
    }

    /// <summary>入れ子の値の中身を、深さを付けて足す（配列の中は辿らない）</summary>
    private static void AddNestedChildren(SerializedProperty parent, List<PropertyEntry> list, int depth)
    {
        if (depth > 3) return;
        SerializedProperty end = parent.GetEndProperty();
        SerializedProperty c = parent.Copy();
        if (!c.NextVisible(true)) return;
        while (!SerializedProperty.EqualContents(c, end))
        {
            bool editable = IsEditableProperty(c);
            bool nestedArray = c.propertyType == SerializedPropertyType.Generic && c.isArray;
            var entry = new PropertyEntry
            {
                name = c.displayName,
                value = PropertyToDisplayString(c),
                path = c.propertyPath,
                type = c.propertyType.ToString(),
                editable = editable,
                editValue = PropertyToEditString(c),
                options = EnumOptions(c),
                objectType = editable ? ObjectTypeName(c) : "",
                refKind = RefKindOf(c),
                isArray = nestedArray,
                depth = depth,
                arrayOwnerPath = "",
                changed = c.prefabOverride,
            };
            list.Add(entry);
            // ★入れ子の中の一覧（AAO の componentsSet.mainSet など）も、行と中身を出す（行を足し引きできるように）
            if (nestedArray)
                ExpandArrayElements(c.Copy(), list, null, entry);
            else if (c.propertyType == SerializedPropertyType.Generic && c.hasVisibleChildren)
                AddNestedChildren(c.Copy(), list, depth + 1);
            if (!c.NextVisible(false)) break;
        }
    }

    // 1つの型あたりの候補件数の上限。暴走防止の保険で、
    // 超えた場合は未列挙の件数を明示する（ArrayExpandCapと同じ方針。静かに切り捨てない）
    private const int AssetCandidateCap = 500;

    /// <summary>
    /// ダンプしたプロパティに出てきた参照型についてだけ、差し替え候補を集める。
    ///
    /// 別APIにせずダンプへ同梱しているのは、ドロップダウンを開いた瞬間に選択肢が
    /// 揃うようにするため（ジョブ種別もSSEの経路も増やさずに済む）。
    /// 列挙するのは**そのGameObjectに実際に出てきた型だけ**なので、
    /// プロジェクト全体のアセットを毎回舐めることにはならない。
    /// </summary>
    private static AssetCandidateGroup[] CollectAssetCandidates(ComponentDetail[] components)
    {
        var typeNames = new List<string>();
        foreach (ComponentDetail comp in components)
        {
            if (comp.properties == null) continue;
            foreach (PropertyEntry p in comp.properties)
            {
                if (!string.IsNullOrEmpty(p.objectType) && !typeNames.Contains(p.objectType))
                    typeNames.Add(p.objectType);
            }
        }

        var groups = new List<AssetCandidateGroup>();
        foreach (string typeName in typeNames)
        {
            AssetCandidateGroup group = BuildAssetCandidateGroup(typeName);
            if (group != null) groups.Add(group);
        }
        return groups.ToArray();
    }

    /// <summary>
    /// 指定した型のアセットを列挙する。**サブアセットも出す**
    /// （FBX内のメッシュ・マテリアルは `LoadAllAssetRepresentationsAtPath` でしか取れず、
    /// これを出さないとメッシュの差し替えが成立しない）。
    /// </summary>
    private static AssetCandidateGroup BuildAssetCandidateGroup(string typeName)
    {
        Type type = ResolveTypeByName(typeName);
        if (type == null) return null;

        var entries = new List<AssetCandidate>();
        int notListed = 0;

        foreach (string guid in AssetDatabase.FindAssets("t:" + typeName))
        {
            string path = AssetDatabase.GUIDToAssetPath(guid);
            if (string.IsNullOrEmpty(path)) continue;
            // シーンはアセットとして読み込めない（例外になる）ので除く
            if (path.EndsWith(".unity", StringComparison.OrdinalIgnoreCase)) continue;

            if (entries.Count >= AssetCandidateCap) { notListed++; continue; }

            string fileName = Path.GetFileName(path);

            UnityEngine.Object main = AssetDatabase.LoadMainAssetAtPath(path);
            if (main != null && type.IsInstanceOfType(main))
            {
                AddCandidate(entries, main, path, fileName, false, ref notListed);
            }

            // サブアセット（FBX内のメッシュ・マテリアル等）
            foreach (UnityEngine.Object rep in AssetDatabase.LoadAllAssetRepresentationsAtPath(path))
            {
                if (rep == null || !type.IsInstanceOfType(rep)) continue;
                AddCandidate(entries, rep, path, fileName, true, ref notListed);
            }
        }

        // 同じ名前のアセットが別フォルダにあることは珍しくないので、
        // 名前 → パスの順で並べて隣同士に来るようにする
        entries.Sort((a, b) =>
        {
            int byLabel = string.Compare(a.label, b.label, StringComparison.OrdinalIgnoreCase);
            return byLabel != 0 ? byLabel : string.Compare(a.assetPath, b.assetPath, StringComparison.OrdinalIgnoreCase);
        });

        return new AssetCandidateGroup
        {
            typeName = typeName,
            entries = entries.ToArray(),
            notListed = notListed,
        };
    }

    private static void AddCandidate(
        List<AssetCandidate> entries,
        UnityEngine.Object obj,
        string path,
        string fileName,
        bool isSubAsset,
        ref int notListed)
    {
        string reference = TryGetAssetRef(obj);
        // 参照として指せないものは候補に出さない
        // （選べるのに保存で必ず落ちる、という状態を作らない）
        if (reference == null) return;

        if (entries.Count >= AssetCandidateCap) { notListed++; return; }

        entries.Add(new AssetCandidate
        {
            value = reference,
            label = isSubAsset ? $"{fileName} › {obj.name}" : obj.name,
            assetPath = path,
            isSubAsset = isSubAsset,
        });
    }

    public static void DumpGameObjectDetail()
    {
        try
        {
            string dir = System.Environment.GetEnvironmentVariable("UNIBRIDGE_SCREENSHOT_DIR")
                         ?? Path.Combine(Path.GetTempPath(), "unibridge", "screenshots");
            Directory.CreateDirectory(dir);

            TryLoadScene(out string loadedScene);

            string targetId = GetArg("-targetId");
            if (string.IsNullOrEmpty(targetId))
            {
                Debug.LogError("[UnibridgeTools] -targetId not specified");
                Done(1);
                return;
            }

            if (!GlobalObjectId.TryParse(targetId, out GlobalObjectId gid))
            {
                Debug.LogError($"[UnibridgeTools] {UnibridgeError.Text("tools.global_object_id_invalid", $"Invalid GlobalObjectId: {targetId}", "id", targetId)}");
                Done(1);
                return;
            }

            UnityEngine.Object obj = GlobalObjectId.GlobalObjectIdentifierToObjectSlow(gid);
            GameObject go = obj as GameObject;
            if (go == null)
            {
                Debug.LogError($"[UnibridgeTools] {UnibridgeError.Text("tools.gameobject_not_found", $"GameObject not found: {targetId}", "target", targetId)}");
                Done(1);
                return;
            }

            var detail = new GameObjectDetail
            {
                id = targetId,
                name = go.name,
                gameObject = BuildGameObjectHeader(go),
                components = BuildComponentDetails(go, GetArg("-headerOnly") == "1", GetArg("-ownTypes")),
                headerOnly = GetArg("-headerOnly") == "1",
            };
            detail.assetCandidates = detail.headerOnly
                ? new AssetCandidateGroup[0]
                : CollectAssetCandidates(detail.components);

            string json = JsonUtility.ToJson(detail, true);
            string outPath = Path.Combine(dir, "inspector.json");
            File.WriteAllText(outPath, json);
            Debug.Log($"[UnibridgeTools] Inspector detail dumped: {outPath}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] DumpGameObjectDetail failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    // -------------------------------------------------------------------------
    // Prefab内の指定GameObjectのコンポーネント・プロパティをJSONにダンプする
    // （Phase 2 タスク4）
    // 呼び出し: -executeMethod UnibridgeTools.DumpPrefabGameObjectDetail
    //           -prefabPath Assets/Foo.prefab [-targetPath Armature/Hips]
    //           （-targetPath省略時はPrefabルート自身）
    // -------------------------------------------------------------------------
    public static void DumpPrefabGameObjectDetail()
    {
        GameObject root = null;
        try
        {
            string dir = System.Environment.GetEnvironmentVariable("UNIBRIDGE_SCREENSHOT_DIR")
                         ?? Path.Combine(Path.GetTempPath(), "unibridge", "screenshots");
            Directory.CreateDirectory(dir);

            string prefabPath = GetArg("-prefabPath");
            if (string.IsNullOrEmpty(prefabPath))
            {
                Debug.LogError("[UnibridgeTools] -prefabPath not specified");
                Done(1);
                return;
            }
            string targetPath = GetArg("-targetPath") ?? "";

            root = PrefabUtility.LoadPrefabContents(prefabPath);
            GameObject go = targetPath.Length == 0 ? root : root.transform.Find(targetPath)?.gameObject;
            if (go == null)
            {
                Debug.LogError($"[UnibridgeTools] {UnibridgeError.Text("tools.gameobject_not_found", $"GameObject not found: {targetPath}", "target", targetPath)}");
                Done(1);
                return;
            }

            var detail = new GameObjectDetail
            {
                id = targetPath,
                name = go.name,
                gameObject = BuildGameObjectHeader(go),
                components = BuildComponentDetails(go, GetArg("-headerOnly") == "1", GetArg("-ownTypes")),
                headerOnly = GetArg("-headerOnly") == "1",
            };
            detail.assetCandidates = detail.headerOnly
                ? new AssetCandidateGroup[0]
                : CollectAssetCandidates(detail.components);

            string json = JsonUtility.ToJson(detail, true);
            string outPath = Path.Combine(dir, "inspector.json");
            File.WriteAllText(outPath, json);
            Debug.Log($"[UnibridgeTools] Prefab GameObject detail dumped: {targetPath}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] DumpPrefabGameObjectDetail failed: {e}");
            Done(1);
            return;
        }
        finally
        {
            if (root != null) PrefabUtility.UnloadPrefabContents(root);
        }
        Done(0);
    }

    // -------------------------------------------------------------------------
    // 指定したGameObjectのプロパティを編集して保存する（Phase 2 タスク3）
    // 呼び出し: -executeMethod UnibridgeTools.ApplyGameObjectEdit
    //           -targetId <GlobalObjectId文字列> -editsPath <編集内容JSONのパス>
    //           [-scenePath Assets/scene/foo.unity]
    //
    // 対応する型は IsEditableProperty() を参照（単純型に加え Vector2/3/4・
    // Quaternion・Color・Enum・LayerMask、それに**アセットへの参照**）。
    // シーン内オブジェクトへの参照（ボーン・アンカー）、参照を外す操作、
    // 構造的な変更（GameObject/コンポーネントの追加削除）はスコープ外。
    // -------------------------------------------------------------------------

    [Serializable]
    private class PropertyEdit
    {
        public int componentIndex;
        /// <summary>
        /// その添字にあるはずの型（`"Ns.Type, Asm"`）。**必須**（D24）。
        /// 添字だけで受けると、範囲内である限り**別のコンポーネントに黙って書き込む**。
        /// 送られてこない呼び出しは通さない（ResolveComponentAt が拒否する）
        /// </summary>
        public string expectedTypeId;
        public string path;
        public string type;
        public string value;
    }

    [Serializable]
    private class PropertyEditRequest
    {
        public PropertyEdit[] edits;
    }

    /// <summary>
    /// カンマ区切りの値をfloat配列にする。要素数が合わない・数値として読めない場合は
    /// 例外を投げる（**呼び出し側はこの例外で保存ごと中断する**。中途半端に
    /// 一部の成分だけ書き込まれた状態を作らないため）。
    /// </summary>
    private static float[] ParseFloats(string value, int expected, string type)
    {
        string[] parts = (value ?? "").Split(',');
        if (parts.Length != expected)
            throw new UnibridgeError("tools.value_count_mismatch", $"{type} needs {expected} numbers (got \"{value}\")", "type", type, "expected", expected, "value", value);

        var result = new float[expected];
        for (int i = 0; i < expected; i++)
        {
            if (!float.TryParse(
                    parts[i].Trim(),
                    System.Globalization.NumberStyles.Float,
                    System.Globalization.CultureInfo.InvariantCulture,
                    out result[i]))
            {
                throw new UnibridgeError("tools.value_not_number", $"Item {i + 1} of {type} is not a number: \"{parts[i]}\"", "type", type, "index", i + 1, "value", parts[i]);
            }
            if (float.IsNaN(result[i]) || float.IsInfinity(result[i]))
                throw new UnibridgeError("tools.value_not_finite", $"Item {i + 1} of {type} is not a finite number: \"{parts[i]}\"", "type", type, "index", i + 1, "value", parts[i]);
        }
        return result;
    }

    private static int ParseInt(string value, string type)
    {
        if (!int.TryParse(
                (value ?? "").Trim(),
                System.Globalization.NumberStyles.Integer,
                System.Globalization.CultureInfo.InvariantCulture,
                out int result))
        {
            throw new UnibridgeError("tools.value_not_integer", $"{type} is not an integer: \"{value}\"", "type", type, "value", value);
        }
        return result;
    }

    /// <summary>
    /// 編集値をSerializedPropertyへ書き戻す。
    ///
    /// 複合型はカンマ区切りの文字列で受け取る（Quaternionは**オイラー角3成分**、
    /// Enumは enumDisplayNames の添字）。値の形式は PropertyToEditString と対になっている。
    ///
    /// **どの経路も、おかしな値を受け取ったら書かずに例外を投げる。**
    /// 呼び出し側は全件成功してから初めてシーン/Prefabを保存するので、
    /// ここで投げれば部分的な破損は発生しない（EARS T3）。
    /// </summary>
    private static void ApplyEditToProperty(SerializedProperty prop, string type, string value)
    {
        switch (type)
        {
            case "Integer":
                prop.intValue = ParseInt(value, type);
                break;
            case "LayerMask":
                // 生のビットマスク値として扱う（表示側も同じく整数で出している）
                prop.intValue = ParseInt(value, type);
                break;
            case "Boolean":
                prop.boolValue = bool.Parse(value);
                break;
            case "Float":
                prop.floatValue = ParseFloats(value, 1, type)[0];
                break;
            case "String":
                prop.stringValue = value;
                break;
            case "Vector2":
            {
                float[] v = ParseFloats(value, 2, type);
                prop.vector2Value = new Vector2(v[0], v[1]);
                break;
            }
            case "Vector3":
            {
                float[] v = ParseFloats(value, 3, type);
                prop.vector3Value = new Vector3(v[0], v[1], v[2]);
                break;
            }
            case "Vector4":
            {
                float[] v = ParseFloats(value, 4, type);
                prop.vector4Value = new Vector4(v[0], v[1], v[2], v[3]);
                break;
            }
            case "Quaternion":
            {
                float[] v = ParseFloats(value, 3, type);
                var euler = new Vector3(v[0], v[1], v[2]);
                prop.quaternionValue = Quaternion.Euler(euler);
                // 入力されたオイラー角をそのまま隠しフィールドにも残す。
                // これをやらないと、再取得時にeulerAnglesから導出し直されて
                // (0,0,270)が(0,0,-90)相当に化けるなど、往復で値が変わる
                SerializedProperty hint = FindEulerHint(prop);
                if (hint != null) hint.vector3Value = euler;
                break;
            }
            case "Color":
            {
                float[] v = ParseFloats(value, 4, type);
                prop.colorValue = new Color(v[0], v[1], v[2], v[3]);
                break;
            }
            case "Enum":
            {
                int index = ParseInt(value, type);
                if (index < 0 || index >= prop.enumNames.Length)
                    throw new UnibridgeError("tools.enum_index_out_of_range", $"Enum index out of range: {index} ({prop.enumNames.Length} options)", "index", index, "count", prop.enumNames.Length);
                prop.enumValueIndex = index;
                // [Flags]付きの列挙型ではenumValueIndexが添字として振る舞わない。
                // SerializedPropertyから[Flags]かどうかを確実に判定するAPIは無く、
                // Rendererのようなネイティブ実装のコンポーネントはリフレクションでも
                // フィールド型を引けないため、**書いた直後に読み戻して確かめる**。
                // 食い違えばここで落として保存させない（壊れた値を残さない）
                if (prop.enumValueIndex != index)
                    throw new UnibridgeError("tools.enum_write_unverified",
                        $"Could not verify the write to enum {prop.propertyPath} (wrote {index}, read back {prop.enumValueIndex}). [Flags] enums can't be edited here",
                        "path", prop.propertyPath, "written", index, "readBack", prop.enumValueIndex);
                break;
            }
            case "ArrayInsert":
            {
                // 配列・リストに要素を1つ足す（D15）。値は挿入位置で、
                // 空または要素数以上なら末尾に足す
                if (!prop.isArray || prop.propertyType != SerializedPropertyType.Generic)
                    throw new UnibridgeError("tools.not_array", $"{prop.propertyPath} is not an array", "path", prop.propertyPath);

                int size = prop.arraySize;
                int at = string.IsNullOrEmpty(value) ? size : ParseInt(value, "ArrayInsert");
                if (at < 0 || at > size)
                    throw new UnibridgeError("tools.array_insert_out_of_range", $"Insert position out of range: {at} (size {size})", "index", at, "count", size);

                if (at >= size)
                {
                    // 末尾は arraySize を伸ばす。
                    // **既定値の要素が増えるとは限らない。** 空のリストに1件目を足すと
                    // 既定値になるが、要素があるところに足すと **Unityは末尾の値を複製する**
                    // （実測: VisemeBlendShapes に足したら "vrc.v_ou" が3つ増えた）。
                    // Unity本体のInspectorの「+」と同じ挙動なので、これに合わせる
                    prop.arraySize = size + 1;
                }
                else
                {
                    // 途中への挿入は Unity の Inspector の「+」と同じで、
                    // **その位置の要素の複製**が入る（参照も引き継ぐ）。
                    // 空の要素が欲しい場合は末尾に足してから並べ替える
                    prop.InsertArrayElementAtIndex(at);
                }

                if (prop.arraySize != size + 1)
                    throw new UnibridgeError("tools.array_insert_failed", $"Could not add an element (still {size}): {prop.propertyPath}", "path", prop.propertyPath, "count", size);
                break;
            }
            case "ArrayDelete":
            {
                if (!prop.isArray || prop.propertyType != SerializedPropertyType.Generic)
                    throw new UnibridgeError("tools.not_array", $"{prop.propertyPath} is not an array", "path", prop.propertyPath);

                int size = prop.arraySize;
                int at = ParseInt(value, "ArrayDelete");
                if (at < 0 || at >= size)
                    throw new UnibridgeError("tools.array_delete_out_of_range", $"Delete position out of range: {at} (size {size})", "index", at, "count", size);

                prop.DeleteArrayElementAtIndex(at);

                // **Unityの積年の癖**: 要素が参照型で中身がnullでない場合、
                // 1回目の呼び出しは「参照をnullにする」だけで要素が減らない。
                // 減っていなければもう一度呼ぶ（2回とも減らなければ失敗）
                if (prop.arraySize == size) prop.DeleteArrayElementAtIndex(at);
                if (prop.arraySize != size - 1)
                    throw new UnibridgeError("tools.array_delete_failed", $"Could not delete the element (still {size}): {prop.propertyPath}", "path", prop.propertyPath, "count", size);
                break;
            }
            case "ObjectReference":
            {
                UnityEngine.Object target = ResolveReference(value, prop);
                prop.objectReferenceValue = target;
                // Enumと同じく**書いた直後に読み戻して検証する**。
                // 型が合わない参照はUnityが黙ってnullにすることがあり、
                // それを「保存できた」と見せてしまうと参照が消えたことに気付けない
                if (prop.objectReferenceValue != target)
                    {
                    string written = target == null ? "(None)" : target.name;
                    string readBack = prop.objectReferenceValue == null ? "(None)" : prop.objectReferenceValue.name;
                    throw new UnibridgeError("tools.reference_write_unverified",
                        $"Could not verify the write to reference {prop.propertyPath} (wrote {written}, read back {readBack}). The target type may not match",
                        "path", prop.propertyPath, "written", written, "readBack", readBack);
                }
                break;
            }
            default:
                throw new UnibridgeError("tools.unsupported_value_type", $"This type can't be edited: {type}", "type", type);
        }
    }

    /// <summary>
    /// 参照の編集値から実体を引く。**3通りある**（D16）:
    ///
    ///   "(None)"                  … 参照を外す（nullを書く）
    ///   "GlobalObjectId_V1-…"     … シーンの中のオブジェクト
    ///   "GUID:localFileId"        … アセット
    ///
    /// **空文字は受け付けない。** 参照を外すのは `(None)` という明示的な合図でだけ
    /// 行う。空文字を「外す」の意味にすると、値の組み立てを間違えた経路が
    /// 黙って参照を消していく（外したのかバグなのかを後から区別できない）。
    /// </summary>
    private static UnityEngine.Object ResolveReference(string value, SerializedProperty prop)
    {
        if (string.IsNullOrEmpty(value))
            throw new UnibridgeError("tools.reference_empty", $"Empty value for reference {prop.propertyPath} (use \"(None)\" to clear it)", "path", prop.propertyPath);

        if (value == "(None)") return null;

        string kind = RefKindOf(prop);
        bool looksLikeSceneRef = value.StartsWith("GlobalObjectId_V1-", StringComparison.Ordinal);

        // 送られてきた値の種類と、プロパティが受け取れる種類が食い違う場合は
        // 書かずに落とす。Unityは型の合わない参照を**黙ってnullにする**ので、
        // ここを通すと「保存できたのに参照が消えている」になる
        if (looksLikeSceneRef && kind != "scene")
            throw new UnibridgeError("tools.reference_scene_not_allowed", $"{prop.propertyPath} is an asset reference and can't take a scene object", "path", prop.propertyPath);
        if (!looksLikeSceneRef && kind == "scene")
            throw new UnibridgeError("tools.reference_asset_not_allowed", $"{prop.propertyPath} refers to a scene object, but an asset was given: \"{value}\"", "path", prop.propertyPath, "value", value);

        return looksLikeSceneRef ? ResolveSceneRef(value, prop) : ResolveAssetRef(value, prop);
    }

    /// <summary>
    /// `GlobalObjectId` からシーンの中のオブジェクトを引く。
    ///
    /// idが指すのはGameObjectでも、プロパティが欲しいのが `Transform` や
    /// 特定のコンポーネントであることがある（ボーンの指定が典型）。
    /// **画面はGameObjectを選ぶ**ので、ここで必要な型に落とす。
    /// </summary>
    private static UnityEngine.Object ResolveSceneRef(string value, SerializedProperty prop)
    {
        if (!GlobalObjectId.TryParse(value, out GlobalObjectId gid))
            throw new UnibridgeError("tools.reference_id_invalid", $"Invalid GlobalObjectId for the reference: \"{value}\"", "value", value);

        UnityEngine.Object obj = GlobalObjectId.GlobalObjectIdentifierToObjectSlow(gid);
        if (obj == null)
            throw new UnibridgeError("tools.reference_target_not_found", $"Referenced object not found: {value}", "value", value);

        Type wanted = ResolveObjectReferenceType(prop);
        if (wanted == null || wanted.IsInstanceOfType(obj)) return obj;

        var go = obj as GameObject;
        if (go == null && obj is Component c) go = c.gameObject;
        if (go == null)
            throw new UnibridgeError("tools.reference_type_mismatch", $"The referenced object can't be used as {wanted.Name}: {obj.GetType().Name}", "type", wanted.Name, "actual", obj.GetType().Name);

        if (wanted == typeof(GameObject)) return go;

        if (typeof(Component).IsAssignableFrom(wanted))
        {
            Component found = go.GetComponent(wanted);
            if (found == null)
                throw new UnibridgeError("tools.reference_component_missing", $"{go.name} has no {wanted.Name}", "name", go.name, "type", wanted.Name);
            return found;
        }

        throw new UnibridgeError("tools.reference_type_mismatch", $"The referenced object can't be used as {wanted.Name}: {obj.GetType().Name}", "type", wanted.Name, "actual", obj.GetType().Name);
    }

    /// <summary>
    /// `GUID:localFileId` からアセットを引く。
    ///
    /// **GUIDだけでは足りない。** FBX内のメッシュはサブアセットなので、
    /// 同じGUIDの中から localFileId 一致のオブジェクトを選ぶ必要がある（実測済み）。
    ///
    /// 解決できない場合は必ず例外を投げる。呼び出し側は全件成功してから初めて
    /// 保存するので、ここで投げれば参照が外れた状態は保存されない（EARS T3）。
    /// </summary>
    private static UnityEngine.Object ResolveAssetRef(string value, SerializedProperty prop)
    {
        // 空文字と "(None)" は ResolveReference が先に処理している。
        // ここに来た時点で値はアセットの指定であるはず
        if (string.IsNullOrEmpty(value))
            throw new UnibridgeError("tools.reference_empty", $"Empty value for reference {prop.propertyPath} (use \"(None)\" to clear it)", "path", prop.propertyPath);

        // ★アセットのパス（"Assets/…/x.mat"。サブアセットは "Assets/…/x.fbx#名前"）でも受け取る。
        //   Claude が GUID を .meta から手で探していた（2026-11-14）
        if (value.StartsWith("Assets/", StringComparison.Ordinal) || value.StartsWith("Packages/", StringComparison.Ordinal))
            return ResolveAssetRefByPath(value, prop);

        int sep = value.LastIndexOf(':');
        if (sep <= 0)
            throw new UnibridgeError("tools.reference_format_invalid", $"The reference is not in GUID:localFileId form: \"{value}\"", "value", value);

        string guid = value.Substring(0, sep);
        long localId;
        if (!long.TryParse(
                value.Substring(sep + 1),
                System.Globalization.NumberStyles.Integer,
                System.Globalization.CultureInfo.InvariantCulture,
                out localId))
        {
            throw new UnibridgeError("tools.reference_local_id_invalid", $"The localFileId of the reference is not an integer: \"{value}\"", "value", value);
        }

        string path = AssetDatabase.GUIDToAssetPath(guid);
        if (string.IsNullOrEmpty(path))
            throw new UnibridgeError("tools.asset_guid_not_found", $"No asset found for GUID: {guid}", "guid", guid);

        foreach (UnityEngine.Object obj in EnumerateAssetsAtPath(path))
        {
            string objGuid;
            long objLocalId;
            if (!AssetDatabase.TryGetGUIDAndLocalFileIdentifier(obj, out objGuid, out objLocalId)) continue;
            if (objGuid == guid && objLocalId == localId) return obj;
        }

        throw new UnibridgeError("tools.asset_local_id_not_found", $"No object with localFileId {localId} in asset {path}", "path", path, "localId", localId);
    }

    /// <summary>
    /// アセットのパスから、プロパティが受け取れる型のオブジェクトを引く（メイン→サブアセットの順）。
    /// プレハブの GameObject しか無く、欲しいのがコンポーネントなら、その GameObject から引く
    /// </summary>
    private static UnityEngine.Object ResolveAssetRefByPath(string value, SerializedProperty prop)
    {
        string path = value;
        string subName = null;
        // ★「#」はサブアセットの区切りだが、フォルダ名にも使われる（4o4o の「#MAT」）。最初の「#」で切って
        //   「Assets/…/」をパスと読み、複製したマテリアルを当てられなかった（2026-11-18）。
        //   丸ごとアセットならそのまま、違えば最後の「#」で切った前がアセットのときだけサブアセットと読む
        if (string.IsNullOrEmpty(AssetDatabase.AssetPathToGUID(value)) || AssetDatabase.LoadMainAssetAtPath(value) == null)
        {
            int hash = value.LastIndexOf('#');
            if (hash > 0 && value.IndexOf('/', hash) < 0)
            {
                path = value.Substring(0, hash);
                subName = value.Substring(hash + 1);
            }
        }
        if (string.IsNullOrEmpty(AssetDatabase.AssetPathToGUID(path)) || AssetDatabase.LoadMainAssetAtPath(path) == null)
            throw new UnibridgeError("tools.asset_not_found", $"Asset not found: {path}", "path", path);
        Type want = ResolveObjectReferenceType(prop) ?? typeof(UnityEngine.Object);
        foreach (UnityEngine.Object obj in EnumerateAssetsAtPath(path))
        {
            if (subName != null && obj.name != subName) continue;
            if (want.IsInstanceOfType(obj)) return obj;
            if (obj is GameObject go && typeof(Component).IsAssignableFrom(want))
            {
                Component c = go.GetComponent(want);
                if (c != null) return c;
            }
        }
        {
            string where = path + (subName != null ? "#" + subName : "");
            throw new UnibridgeError("tools.asset_type_missing", $"{where} has no {want.Name}", "path", where, "type", want.Name);
        }
    }

    /// <summary>アセットのメインオブジェクトとサブアセットを順に返す</summary>
    private static IEnumerable<UnityEngine.Object> EnumerateAssetsAtPath(string path)
    {
        UnityEngine.Object main = AssetDatabase.LoadMainAssetAtPath(path);
        if (main != null) yield return main;
        foreach (UnityEngine.Object rep in AssetDatabase.LoadAllAssetRepresentationsAtPath(path))
        {
            if (rep != null) yield return rep;
        }
    }

    // -------------------------------------------------------------------------
    // 部品の欄の値を読む（Inspector に出さない欄も。例: VRChat の PipelineManager の blueprintId）
    // 呼び出し: -executeMethod UnibridgeTools.ReadComponentValues -scenePath <シーン>
    //           -targetId <GlobalObjectId> -componentType <型の FullName> -paths a,b
    // 返す: ログ行 "[UnibridgeTools] component-values {json}"
    //       {"found":true,"componentIndex":3,"typeId":"<型, アセンブリ>","values":{"a":"…"}}
    // componentIndex・typeId は apply-edit にそのまま渡せる（書き込みはそちらで履歴に残す）
    // -------------------------------------------------------------------------
    public static void ReadComponentValues()
    {
        try
        {
            TryLoadScene(out string _);
            string targetId = GetArg("-targetId");
            string typeName = GetArg("-componentType");
            string[] paths = (GetArg("-paths") ?? "").Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries);
            if (!GlobalObjectId.TryParse(targetId ?? "", out GlobalObjectId gid) || string.IsNullOrEmpty(typeName))
            {
                Debug.LogError($"[UnibridgeTools] ReadComponentValues: bad arguments ({targetId} / {typeName})");
                Done(1);
                return;
            }
            var go = GlobalObjectId.GlobalObjectIdentifierToObjectSlow(gid) as GameObject;
            if (go == null)
            {
                Debug.LogError($"[UnibridgeTools] ReadComponentValues: GameObject not found: {targetId}");
                Done(1);
                return;
            }
            // apply-edit と同じ絞り込み（null を除く）に揃えないと componentIndex がずれる
            Component[] components = go.GetComponents<Component>().Where(c => c != null).ToArray();
            int index = Array.FindIndex(components, c => c.GetType().FullName == typeName);
            var sb = new StringBuilder();
            if (index < 0)
            {
                sb.Append("{\"found\":false}");
            }
            else
            {
                Component comp = components[index];
                var so = new SerializedObject(comp);
                sb.Append("{\"found\":true,\"componentIndex\":").Append(index)
                  .Append(",\"typeId\":\"").Append(EscapeJson(MakeTypeId(comp.GetType())))
                  .Append("\",\"values\":{");
                bool first = true;
                foreach (string path in paths)
                {
                    SerializedProperty prop = so.FindProperty(path);
                    string value = prop == null ? null
                        : prop.propertyType == SerializedPropertyType.String ? prop.stringValue
                        : prop.propertyType == SerializedPropertyType.Integer ? prop.intValue.ToString()
                        : prop.propertyType == SerializedPropertyType.Boolean ? (prop.boolValue ? "true" : "false")
                        : prop.propertyType == SerializedPropertyType.Float ? prop.floatValue.ToString(System.Globalization.CultureInfo.InvariantCulture)
                        : null;
                    if (!first) sb.Append(',');
                    first = false;
                    sb.Append('"').Append(EscapeJson(path)).Append("\":");
                    sb.Append(value == null ? "null" : "\"" + EscapeJson(value) + "\"");
                }
                sb.Append("}}");
            }
            Debug.Log("[UnibridgeTools] component-values " + sb);
            Done(0);
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] ReadComponentValues failed: {e}");
            Done(1);
        }
    }

    // -------------------------------------------------------------------------
    // アセットのサムネイル（Project のアイコン表示。Unity の Project ウィンドウと同じ AssetPreview）
    // 呼び出し: -executeMethod UnibridgeTools.MakeAssetPreviews -pathsFile <json の配列> -outDir <置き場>
    // 返す: ログ行 "[UnibridgeTools] asset-previews {json}"
    //       {"done":[{"path":"Assets/a.prefab","file":"<guid>.png"}],"pending":["Assets/b.mat"]}
    // ★プレハブ・マテリアルのサムネイルは Unity が描き直しのたびに少しずつ作る。まだのものは pending で
    //   返し、呼ぶ側が少し待って頼み直す。作れないもの（スクリプトなど）は種類のアイコンにする
    // -------------------------------------------------------------------------
    [Serializable]
    private class AssetPreviewDone { public string path = ""; public string file = ""; }

    [Serializable]
    private class AssetPreviewResult
    {
        public AssetPreviewDone[] done = new AssetPreviewDone[0];
        public string[] pending = new string[0];
    }

    [Serializable]
    private class AssetPreviewRequest { public string[] paths = new string[0]; }

    /// <summary>サムネイルを待った回数（作り終わらないものを種類のアイコンに落とすため）</summary>
    private static readonly Dictionary<string, int> previewAttempts = new Dictionary<string, int>();

    public static void MakeAssetPreviews()
    {
        try
        {
            var req = JsonUtility.FromJson<AssetPreviewRequest>("{\"paths\":" + File.ReadAllText(GetArg("-pathsFile")) + "}");
            string outDir = GetArg("-outDir");
            Directory.CreateDirectory(outDir);
            AssetPreview.SetPreviewTextureCacheSize(512);
            var done = new List<AssetPreviewDone>();
            var pending = new List<string>();
            foreach (string path in req.paths ?? new string[0])
            {
                string guid = AssetDatabase.AssetPathToGUID(path);
                if (string.IsNullOrEmpty(guid)) continue;
                string file = guid + ".png";
                string outPath = Path.Combine(outDir, file);
                // 前に作った絵が新しければ使い回す
                if (File.Exists(outPath) && File.GetLastWriteTimeUtc(outPath) >= File.GetLastWriteTimeUtc(path))
                {
                    done.Add(new AssetPreviewDone { path = path, file = file });
                    continue;
                }
                UnityEngine.Object obj = AssetDatabase.LoadMainAssetAtPath(path);
                if (obj == null) continue;
                // 画像はそれ自体を縮めて使う（すぐ作れて、Unity のサムネイルより細かい）
                Texture tex = obj as Texture2D;
                if (tex == null) tex = AssetPreview.GetAssetPreview(obj);
                if (tex == null && AssetPreview.IsLoadingAssetPreview(obj.GetInstanceID()))
                {
                    // ★batch では作り終わらない種類がある（シーン・スクリプトなど。ずっと読み込み中のまま）。
                    //   3回待ってもできなければ種類のアイコンにする
                    previewAttempts.TryGetValue(path, out int tries);
                    previewAttempts[path] = tries + 1;
                    if (tries < 3)
                    {
                        pending.Add(path);
                        continue;
                    }
                }
                if (tex == null) tex = AssetPreview.GetMiniThumbnail(obj);
                if (tex == null) continue;
                byte[] png = ReadableTexturePng(tex);
                if (png == null) continue;
                File.WriteAllBytes(outPath, png);
                done.Add(new AssetPreviewDone { path = path, file = file });
            }
            var result = new AssetPreviewResult { done = done.ToArray(), pending = pending.ToArray() };
            Debug.Log("[UnibridgeTools] asset-previews " + JsonUtility.ToJson(result));
            Done(0);
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] MakeAssetPreviews failed: {e}");
            Done(1);
        }
    }

    /// <summary>読めない（GPU だけにある）テクスチャも PNG にする（Blit して読み出す）</summary>
    private static byte[] ReadableTexturePng(Texture tex)
    {
        int w = Mathf.Clamp(tex.width, 1, 256), h = Mathf.Clamp(tex.height, 1, 256);
        RenderTexture rt = RenderTexture.GetTemporary(w, h, 0, RenderTextureFormat.ARGB32, RenderTextureReadWrite.sRGB);
        RenderTexture prev = RenderTexture.active;
        try
        {
            Graphics.Blit(tex, rt);
            RenderTexture.active = rt;
            var t2 = new Texture2D(w, h, TextureFormat.RGBA32, false);
            t2.ReadPixels(new Rect(0, 0, w, h), 0, 0);
            t2.Apply();
            byte[] png = t2.EncodeToPNG();
            UnityEngine.Object.DestroyImmediate(t2);
            return png;
        }
        catch (Exception e)
        {
            Debug.LogWarning($"[UnibridgeTools] サムネイルを読み出せませんでした: {e.Message}");
            return null;
        }
        finally
        {
            RenderTexture.active = prev;
            RenderTexture.ReleaseTemporary(rt);
        }
    }

    /// <summary>
    /// 編集を順に書く。同じコンポーネントへの続けての書き換えは、1つの SerializedObject で書いて最後に1回だけ確定する。
    /// 1件ごとに確定すると、そのたびに OnValidate が走り、AAO の一覧（PrefabSafeSet）が
    /// 「行を足した直後の空の行」を取り除いて、続けて入れるはずの値の行が消えていた（2026-11-14）
    /// </summary>
    private static void ApplyPropertyEdits(GameObject go, Component[] components, PropertyEdit[] edits)
    {
        SerializedObject pendingSo = null;
        UnityEngine.Object pendingComp = null;
        foreach (PropertyEdit edit in edits)
        {
            // 添字だけでなく**型も照合する**（D24）。食い違えば1つも書かずに落ちる
            UnityEngine.Object comp = ResolveEditTarget(
                go, components, edit.componentIndex, edit.expectedTypeId, edit.path);

            if (TryApplyTagOrLayer(comp, edit.path, edit.value))
            {
                Debug.Log($"[UnibridgeTools] GameObject.{edit.path} を更新: {edit.value}");
                continue;
            }

            if (pendingComp != comp)
            {
                pendingSo?.ApplyModifiedProperties();
                pendingSo = new SerializedObject(comp);
                pendingComp = comp;
            }
            SerializedProperty prop = pendingSo.FindProperty(edit.path);
            if (prop == null)
                throw new UnibridgeError("tools.property_not_found", $"Property not found: {edit.path}", "path", edit.path);

            ApplyEditToProperty(prop, edit.type, edit.value);
            Debug.Log($"[UnibridgeTools] {comp.GetType().Name}.{edit.path} を更新: {edit.value}");
        }
        pendingSo?.ApplyModifiedProperties();
    }

    public static void ApplyGameObjectEdit()
    {
        try
        {
            TryLoadScene(out string loadedScene);

            string targetId = GetArg("-targetId");
            string editsPath = GetArg("-editsPath");
            if (string.IsNullOrEmpty(targetId) || string.IsNullOrEmpty(editsPath))
            {
                Debug.LogError("[UnibridgeTools] -targetId / -editsPath not specified");
                Done(1);
                return;
            }

            if (!GlobalObjectId.TryParse(targetId, out GlobalObjectId gid))
            {
                Debug.LogError($"[UnibridgeTools] {UnibridgeError.Text("tools.global_object_id_invalid", $"Invalid GlobalObjectId: {targetId}", "id", targetId)}");
                Done(1);
                return;
            }

            GameObject go = GlobalObjectId.GlobalObjectIdentifierToObjectSlow(gid) as GameObject;
            if (go == null)
            {
                Debug.LogError($"[UnibridgeTools] {UnibridgeError.Text("tools.gameobject_not_found", $"GameObject not found: {targetId}", "target", targetId)}");
                Done(1);
                return;
            }

            string editsJson = File.ReadAllText(editsPath);
            var request = JsonUtility.FromJson<PropertyEditRequest>(editsJson);
            if (request == null || request.edits == null || request.edits.Length == 0)
            {
                Debug.LogError($"[UnibridgeTools] {UnibridgeError.Text("tools.edits_empty", $"No edits were given")}");
                Done(1);
                return;
            }

            // nullコンポーネント（missing script等）を除いた配列。DumpGameObjectDetailと
            // 同じ絞り込みに揃えないとcomponentIndexがずれる
            Component[] components = go.GetComponents<Component>().Where(c => c != null).ToArray();

            // 録画モード（Animation パネル）: シーンに書かず、クリップのキーにする
            if (!string.IsNullOrEmpty(GetArg("-recordClip")))
            {
                RecordEditsToClip(go, components, request.edits);
                Done(0);
                return;
            }

            // 1件でも失敗したら保存しない（部分的な破損状態を作らないため、
            // すべて適用し終えてから最後にまとめて保存する）
            // ★途中で失敗すると、それまでに書いた分は保存されないもののシーンに残り、次の保存で一緒に
            //   保存されていた。失敗したら、この依頼で書いた分を Undo で戻す（2026-11-15）
            int undoGroup = Undo.GetCurrentGroup();
            try
            {
                ApplyPropertyEdits(go, components, request.edits);
            }
            catch
            {
                Undo.RevertAllDownToGroup(undoGroup);
                throw;
            }

            // 物のあるシーンを保存する（重ねて開いたシーンの物なら、そのシーン）
            SaveEditedScene(go.scene.IsValid() ? go.scene : EditorSceneManager.GetActiveScene());
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] ApplyGameObjectEdit failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    // -------------------------------------------------------------------------
    // Prefabを保存すると `m_Name` のオーバーライドが書き換わることがある
    // （2026-08-06に調べて**直さないと決めた**もの。同じことを繰り返さないための記録）
    //
    // 症状: `Plum_kaihen.prefab` を保存すると、ファイル内の
    //       `propertyPath: m_Name / value: Plum_kaihen Variant` が
    //       `value: Plum_kaihen`（＝ファイル名）に変わる。値を1つも変えない編集でも起きる。
    //
    // 調べたこと: **Unityが実際に使っている名前はもともと `Plum_kaihen` の方**だった。
    //   - `AssetDatabase.LoadAssetAtPath<GameObject>(path).name` → `Plum_kaihen`
    //   - そのPrefabをシーンに追加すると、できるGameObjectの名前も `Plum_kaihen`
    //   ファイルに残っていた `Plum_kaihen Variant` は、Prefabのファイル名が後から
    //   変わったときの**古い値**で、Unityは読み込み時に使っていない
    //   （Prefabアセットのルート名はファイル名に追従する。Prefab Modeでルートの
    //   名前を変えられないのもこのため）。
    //
    // つまり保存で起きているのは**Unityによる正規化**であって、こちらが名前を
    // 変えているのではない。表示にも実体にも影響がなく、出るのは
    // 「そのPrefabを初めてunibridgeで書いたときのgitの差分1行」だけ。
    // 元に戻す処理を入れると、**Unityが使っていない古い値をわざわざ書き戻す**ことになる。
    // -------------------------------------------------------------------------

    // -------------------------------------------------------------------------
    // Prefab内の指定GameObjectのプロパティを編集して保存する（Phase 2 タスク4）
    // 呼び出し: -executeMethod UnibridgeTools.ApplyPrefabGameObjectEdit
    //           -prefabPath Assets/Foo.prefab [-targetPath Armature/Hips]
    //           -editsPath <編集内容JSONのパス>
    // -------------------------------------------------------------------------
    public static void ApplyPrefabGameObjectEdit()
    {
        GameObject root = null;
        try
        {
            string prefabPath = GetArg("-prefabPath");
            string editsPath = GetArg("-editsPath");
            if (string.IsNullOrEmpty(prefabPath) || string.IsNullOrEmpty(editsPath))
            {
                Debug.LogError("[UnibridgeTools] -prefabPath / -editsPath not specified");
                Done(1);
                return;
            }
            string targetPath = GetArg("-targetPath") ?? "";

            string editsJson = File.ReadAllText(editsPath);
            var request = JsonUtility.FromJson<PropertyEditRequest>(editsJson);
            if (request == null || request.edits == null || request.edits.Length == 0)
            {
                Debug.LogError($"[UnibridgeTools] {UnibridgeError.Text("tools.edits_empty", $"No edits were given")}");
                Done(1);
                return;
            }

            root = PrefabUtility.LoadPrefabContents(prefabPath);
            GameObject go = targetPath.Length == 0 ? root : root.transform.Find(targetPath)?.gameObject;
            if (go == null)
            {
                Debug.LogError($"[UnibridgeTools] {UnibridgeError.Text("tools.gameobject_not_found", $"GameObject not found: {targetPath}", "target", targetPath)}");
                Done(1);
                return;
            }

            // nullコンポーネントを除いた配列。ダンプ時と同じ絞り込みに揃える
            Component[] components = go.GetComponents<Component>().Where(c => c != null).ToArray();

            // 1件でも失敗したら保存しない（シーン版と同じ設計。読み込んだ中身は finally で捨てる）
            // ★1件ごとに確定していて、シーン版（2026-11-14）と同じく AAO の一覧の行が消えていた。
            //   シーン版と同じ書き方にそろえる（2026-11-15）
            ApplyPropertyEdits(go, components, request.edits);

            PrefabUtility.SaveAsPrefabAsset(root, prefabPath);
            Debug.Log($"[UnibridgeTools] Prefabを保存しました: {prefabPath}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] ApplyPrefabGameObjectEdit failed: {e}");
            Done(1);
            return;
        }
        finally
        {
            if (root != null) PrefabUtility.UnloadPrefabContents(root);
        }
        Done(0);
    }

    // =========================================================================
    // 構造的な変更（GameObjectの追加）
    //
    // これまでの編集（ApplyGameObjectEdit）は「既に存在する対象」に値を書くだけで、
    // 対象は GlobalObjectId（シーン）かヒエラルキーパス（Prefab）で必ず指せた。
    // 構造的な変更は**これから作るものを操作前には指せない**のが決定的に違う。
    // そこで、**操作の結果として新しいidを返す**（structural-edit.json）。
    //
    // 1リクエスト1操作。複数の構造変更をまとめて受け取らないので、
    // 「1件でも失敗したら全体を保存しない」（Phase 2からの方針）は
    // 「成功して保存」か「何も書かずに失敗」の2択として自明に成り立つ。
    // =========================================================================

    [Serializable]
    private class StructuralEditResult
    {
        public bool ok;
        public string op;
        /// <summary>追加されたGameObjectのid。シーンはGlobalObjectId、Prefabはヒエラルキーパス</summary>
        public string newId;
        public string newName;
        public string parentId;
        /// <summary>追加したPrefabアセットのパス</summary>
        public string addedPrefabPath;
        /// <summary>シーンモードのみ</summary>
        public string scenePath;
        /// <summary>Prefabモードのみ（編集対象のPrefab）</summary>
        public string prefabPath;

        // --- 削除（op = "delete-gameobject"）のみ ---
        /// <summary>削除したGameObjectの名前</summary>
        public string deletedName;
        /// <summary>
        /// 何が起きたのか。**「削除しました」だけでは画面が嘘をつく**ので必ず返す。
        /// plain                  … Prefabインスタンスの一部ではない。実体が消えた
        /// added-override-removed … 自分で追加したもの。追加のオーバーライドごと消えた
        /// removed-override       … Prefab由来。**アセットには残っており**、
        ///                          このシーン／Prefabで出さないというオーバーライドが増えた
        /// </summary>
        public string removalKind;
        /// <summary>removalKind が removed-override のとき、実体が残っているPrefabのパス</summary>
        public string sourcePrefabPath;
        /// <summary>
        /// 削除したGameObjectに親がいたか。**シーンのルート直下ではfalseになり、
        /// このとき parentId は空**（Prefabモードのルート""と紛らわしいので明示的に持つ）。
        /// falseならUIは選択を解除する
        /// </summary>
        public bool hadParent;

        // --- 隠していたものを1件戻す（op = "revert-removed-gameobject"）のみ ---
        /// <summary>戻したGameObjectの名前</summary>
        public string restoredName;
        /// <summary>戻す対象を指していたPrefabアセット側のid（画面から送られてきたもの）</summary>
        public string assetId;
        /// <summary>戻した先のPrefabインスタンスのルート（画面から送られてきたもの）</summary>
        public string instanceId;

        // --- GameObject の操作（op = "gameobject-op"）のみ ---
        /// <summary>作った・複製した・動かした GameObject の id（並びは元の順）</summary>
        public string[] newIds;
        /// <summary>戻すのみ（コンポーネント）。戻した先のGameObjectの名前</summary>
        public string restoredOnName;
        // --- コンポーネントの追加・削除（op = "add-component" / "remove-component"）のみ ---
        /// <summary>対象コンポーネントの型ID（`"Ns.Type, Asm"`）</summary>
        public string componentTypeId;
        /// <summary>画面に出す名前（型の単純名）</summary>
        public string componentLabel;
        /// <summary>
        /// 追加後にInspectorで開く添字。**末尾決め打ちにしない**（D4'）。
        /// `[RequireComponent]` で複数生えることがあり、末尾は無関係なコンポーネントを指す。
        /// 実体を `Array.IndexOf` で探して取る。取れなければ -1
        /// </summary>
        public int newComponentIndex;
        /// <summary>`[RequireComponent]` で一緒に生えたものの名前（頼んでいないので必ず伝える）</summary>
        public string[] alsoAdded;
        /// <summary>
        /// 追加後に `Reset()` を呼べたか。GUIのAdd Componentと揃えるための処理で、
        /// これが false なら**そのコンポーネントの既定値は入っていない**（findings.md F7）
        /// </summary>
        public bool resetInvoked;
        /// <summary>
        /// 削除を断られた理由のコード。空なら成功。日本語はfrontendが当てる（D5'）。
        /// required_by … 他のコンポーネントが依存している（failureBy にその名前）
        /// not-removable … Transform等、そもそも外せないもの
        /// refused     … Unityが理由を出したが、こちらが型に落とせなかった（messageを見る）
        /// </summary>
        public string failureCode;
        /// <summary>failureCode = required_by のとき、依存している側の名前</summary>
        public string[] failureBy;
        /// <summary>Unityが実際に出した文言（型に落とせなかった場合の手がかり）</summary>
        public string failureMessage;

        /// <summary>
        /// 戻ったGameObjectをツリーの中で見つけられたか。
        /// **見つからなくても戻す操作自体は成功している**ので、選択できなかったことを
        /// 画面に出すために別に持つ（newId が空になる）
        /// </summary>
        public bool restoredFound;
    }

    private static void WriteStructuralEditResult(StructuralEditResult result)
    {
        string dir = System.Environment.GetEnvironmentVariable("UNIBRIDGE_SCREENSHOT_DIR")
                     ?? Path.Combine(Path.GetTempPath(), "unibridge", "screenshots");
        Directory.CreateDirectory(dir);
        File.WriteAllText(
            Path.Combine(dir, "structural-edit.json"),
            JsonUtility.ToJson(result, true));
    }

    /// <summary>追加するPrefabアセットを読む。Prefabでなければ例外</summary>
    private static GameObject LoadPrefabAssetToAdd(string assetPath)
    {
        if (string.IsNullOrEmpty(assetPath))
            throw new UnibridgeError("tools.prefab_path_missing", $"No Prefab path to add was given");

        var prefab = AssetDatabase.LoadAssetAtPath<GameObject>(assetPath);
        if (prefab == null)
            throw new UnibridgeError("tools.prefab_to_add_not_found", $"Prefab to add not found: {assetPath}", "path", assetPath);
        if (PrefabUtility.GetPrefabAssetType(prefab) == PrefabAssetType.NotAPrefab)
            throw new UnibridgeError("tools.not_prefab_asset", $"Not a Prefab asset: {assetPath}", "path", assetPath);

        return prefab;
    }

    /// <summary>
    /// Prefabアセットの中に自分自身（またはそれをベースに持つVariant・自分を含む
    /// 入れ子Prefab）を入れようとしていないか調べる。
    ///
    /// これを通すとPrefabが循環参照になる。Unityが何をするかに任せず、
    /// **1バイトも書く前に**理由を付けて止める。依存の再帰的な集合で見るので、
    /// 「Variantのベース」「入れ子の入れ子」も同じ1つの判定で拾える。
    /// </summary>
    private static void EnsureNoPrefabCycle(string editedPrefabPath, string addedPrefabPath)
    {
        if (string.Equals(editedPrefabPath, addedPrefabPath, StringComparison.Ordinal))
            throw new UnibridgeError("tools.prefab_self_reference", $"Can't add the Prefab being edited to itself (circular reference): {addedPrefabPath}", "path", addedPrefabPath);

        string[] deps = AssetDatabase.GetDependencies(addedPrefabPath, true);
        if (deps.Any(d => string.Equals(d, editedPrefabPath, StringComparison.Ordinal)))
        {
            throw new UnibridgeError("tools.prefab_cycle", $"Can't add {addedPrefabPath} because it references the Prefab being edited ({editedPrefabPath}) (circular reference)", "path", addedPrefabPath, "editing", editedPrefabPath);
        }
    }

    /// <summary>
    /// Prefabをインスタンス化して親の配下に置く。
    ///
    /// **名前は必ず兄弟の中で一意にする。** Prefabモードのidはヒエラルキーパス
    /// （名前ベース）なので、同名の兄弟ができると Transform.Find が先頭しか
    /// 返せなくなり、以後その2つを区別して指せなくなる。Unity本体が複製時に
    /// やっているのと同じ処理（GameObjectUtility.EnsureUniqueNameForSibling）。
    /// </summary>
    private static GameObject InstantiatePrefabUnder(GameObject prefabAsset, Transform parent)
    {
        var instance = PrefabUtility.InstantiatePrefab(prefabAsset, parent) as GameObject;
        if (instance == null)
            throw new UnibridgeError("tools.prefab_instantiate_failed", $"Could not instantiate the Prefab");

        GameObjectUtility.EnsureUniqueNameForSibling(instance);
        return instance;
    }

    // -------------------------------------------------------------------------
    // シーン上の指定GameObjectの配下にPrefabを追加する
    // 呼び出し: -executeMethod UnibridgeTools.AddPrefabInstance
    //           [-scenePath Assets/Scene/foo.unity] [-parentId <GlobalObjectId>]
    //           -addPrefabPath Assets/Foo.prefab
    //           （-parentId を省くとシーンのルート）
    // -------------------------------------------------------------------------
    public static void AddPrefabInstance()
    {
        try
        {
            TryLoadScene(out string loadedScene);

            // **-parentId が無ければシーンのルートに置く。** 改変は空のシーンへ
            // アバターのPrefabを置くところから始まるので、「何かの配下」しか
            // 無いと最初の1体が置けない（Prefabモードの "" = ルートと揃えた）
            string parentId = GetArg("-parentId") ?? "";
            string addPrefabPath = GetArg("-addPrefabPath");

            GameObject prefabAsset = LoadPrefabAssetToAdd(addPrefabPath);
            var scene = EditorSceneManager.GetActiveScene();

            GameObject instance;
            if (string.IsNullOrEmpty(parentId))
            {
                instance = PrefabUtility.InstantiatePrefab(prefabAsset, scene) as GameObject;
                if (instance == null)
                    throw new UnibridgeError("tools.prefab_instantiate_failed", $"Could not instantiate the Prefab");
                GameObjectUtility.EnsureUniqueNameForSibling(instance);
            }
            else
            {
                if (!GlobalObjectId.TryParse(parentId, out GlobalObjectId gid))
                    throw new UnibridgeError("tools.global_object_id_invalid", $"Invalid GlobalObjectId: {parentId}", "id", parentId);

                var parent = GlobalObjectId.GlobalObjectIdentifierToObjectSlow(gid) as GameObject;
                if (parent == null)
                    throw new UnibridgeError("tools.parent_not_found", $"Parent GameObject not found: {parentId}", "target", parentId);

                instance = InstantiatePrefabUnder(prefabAsset, parent.transform);
            }
            Undo.RegisterCreatedObjectUndo(instance, "Add Prefab");

            SaveEditedScene(scene);

            // **idを取るのは保存より後**。保存前のGameObjectはまだファイル上の
            // localFileIdを持たないため、先に取るとダンプ側のidと一致しない
            string newId = GlobalObjectId.GetGlobalObjectIdSlow(instance).ToString();

            WriteStructuralEditResult(new StructuralEditResult
            {
                ok = true,
                op = "add-prefab",
                newId = newId,
                newName = instance.name,
                parentId = parentId,
                addedPrefabPath = addPrefabPath,
                scenePath = loadedScene ?? scene.path,
                prefabPath = "",
            });

            Debug.Log($"[UnibridgeTools] {addPrefabPath} を {(instance.transform.parent != null ? instance.transform.parent.name + " の配下" : "シーンのルート")}に追加しました: {instance.name}");
            Debug.Log($"[UnibridgeTools] シーンを保存しました: {scene.path}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] AddPrefabInstance failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    // -------------------------------------------------------------------------
    // Prefabアセット内の指定GameObjectの配下にPrefabを追加する（入れ子Prefabになる）
    // 呼び出し: -executeMethod UnibridgeTools.AddPrefabInstanceToPrefab
    //           -prefabPath Assets/Bar.prefab [-parentPath Armature/Hips]
    //           -addPrefabPath Assets/Foo.prefab
    // -------------------------------------------------------------------------
    public static void AddPrefabInstanceToPrefab()
    {
        GameObject root = null;
        try
        {
            string prefabPath = GetArg("-prefabPath");
            string addPrefabPath = GetArg("-addPrefabPath");
            if (string.IsNullOrEmpty(prefabPath))
            {
                Debug.LogError("[UnibridgeTools] -prefabPath not specified");
                Done(1);
                return;
            }
            // 空文字を引数の値として渡すとWindowsの引数変換で消えるため、
            // frontend/backendはPrefabルート（""）のときフラグごと省略する
            string parentPath = GetArg("-parentPath") ?? "";

            GameObject prefabAsset = LoadPrefabAssetToAdd(addPrefabPath);
            EnsureNoPrefabCycle(prefabPath, addPrefabPath);

            root = PrefabUtility.LoadPrefabContents(prefabPath);
            GameObject parent = parentPath.Length == 0
                ? root
                : root.transform.Find(parentPath)?.gameObject;
            if (parent == null)
                throw new UnibridgeError("tools.parent_not_found", $"Parent GameObject not found: {parentPath}", "target", parentPath);

            GameObject instance = InstantiatePrefabUnder(prefabAsset, parent.transform);

            PrefabUtility.SaveAsPrefabAsset(root, prefabPath);

            // Prefabモードのidはヒエラルキーパス。名前を一意にしてあるので、
            // 次回のダンプが作るパスと必ず一致する
            string newId = parentPath.Length == 0
                ? instance.name
                : parentPath + "/" + instance.name;

            WriteStructuralEditResult(new StructuralEditResult
            {
                ok = true,
                op = "add-prefab",
                newId = newId,
                newName = instance.name,
                parentId = parentPath,
                addedPrefabPath = addPrefabPath,
                scenePath = "",
                prefabPath = prefabPath,
            });

            Debug.Log($"[UnibridgeTools] {addPrefabPath} を {parent.name} の配下に追加しました: {instance.name}");
            Debug.Log($"[UnibridgeTools] Prefabを保存しました: {prefabPath}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] AddPrefabInstanceToPrefab failed: {e}");
            Done(1);
            return;
        }
        finally
        {
            if (root != null) PrefabUtility.UnloadPrefabContents(root);
        }
        Done(0);
    }

    // =========================================================================
    // 構造的な変更（GameObjectの削除）
    //
    // 追加の裏返しではない。追加で問題だったのは「これから作るものを操作前には
    // 指せない」ことだったが、削除は逆に**指せていたものが操作後に消える**。
    // しかも**Undoが無い**（戻す手段はGitパネルだけ）。
    //
    // そして今回の核心は識別子ではなく、**シーンのGameObjectはPrefabインスタンスの
    // 一部である**こと。同じ「削除」でも意味が3通りに分かれるので、
    // 何が起きたのかを removalKind として返す（DescribeRemoval）。
    // =========================================================================

    /// <summary>
    /// 削除しようとしているGameObjectが、消したときに何になるのかを調べる。
    /// **削除する前に呼ぶこと**（消した後では判定材料が無くなる）。
    ///
    /// Prefabインスタンス由来の子を消しても**Prefabアセットからは消えない**。
    /// 増えるのは「このシーン／Prefabでは出さない」というオーバーライドだけで、
    /// 同じPrefabを使う他の場所には影響しない。これを画面に出さないと嘘になる。
    /// </summary>
    private static void DescribeRemoval(GameObject go, out string kind, out string sourcePrefabPath)
    {
        sourcePrefabPath = "";

        // **GameObjectとコンポーネントで `IsPartOfPrefabInstance` の答えが違う**（F15）。
        // GameObjectは足したものでも True を返すのでこの順序で正しいが、
        // コンポーネントは足したものだと False を返す。同じ形で書くと
        // added-override-removed の分岐に永久に到達しない
        // （UnibridgeComponents.cs の DescribeComponentRemoval を参照）
        if (!PrefabUtility.IsPartOfPrefabInstance(go))
        {
            kind = "plain";
            return;
        }

        // **Prefabインスタンスのルート自身を消すのはオーバーライドではない。**
        // インスタンスまるごとがここから消えるだけで、m_RemovedGameObjects は増えない。
        // ここを removed-override と報告すると「アセットには残っており、ここで出さない
        // 指定が増えただけ」という嘘になる（実際には本当に消えている）
        if (PrefabUtility.GetOutermostPrefabInstanceRoot(go) == go)
        {
            kind = "plain";
            return;
        }

        if (PrefabUtility.IsAddedGameObjectOverride(go))
        {
            // このシーン／Prefabで足したもの。消すと追加のオーバーライドごと消える
            kind = "added-override-removed";
            return;
        }

        kind = "removed-override";

        var source = PrefabUtility.GetCorrespondingObjectFromSource(go);
        if (source != null)
            sourcePrefabPath = AssetDatabase.GetAssetPath(source);
    }

    // -------------------------------------------------------------------------
    // シーン上の指定GameObjectを削除する
    // 呼び出し: -executeMethod UnibridgeTools.DeleteGameObject
    //           [-scenePath Assets/Scene/foo.unity] -targetId <GlobalObjectId>
    // -------------------------------------------------------------------------
    public static void DeleteGameObject()
    {
        try
        {
            TryLoadScene(out string loadedScene);

            string targetId = GetArg("-targetId");
            if (string.IsNullOrEmpty(targetId))
            {
                Debug.LogError("[UnibridgeTools] -targetId not specified");
                Done(1);
                return;
            }

            if (!GlobalObjectId.TryParse(targetId, out GlobalObjectId gid))
                throw new UnibridgeError("tools.global_object_id_invalid", $"Invalid GlobalObjectId: {targetId}", "id", targetId);

            var target = GlobalObjectId.GlobalObjectIdentifierToObjectSlow(gid) as GameObject;
            if (target == null)
                throw new UnibridgeError("tools.delete_target_not_found", $"GameObject to delete not found: {targetId}", "target", targetId);

            // ルート直下（親がいない）も削除できる。削除後に選択する先が無いので、
            // UI側は「選択なし」に戻る（hadParent=false で伝える）
            Transform parent = target.transform.parent;

            string deletedName = target.name;
            DescribeRemoval(target, out string kind, out string sourcePrefabPath);

            // Undo に載せて消す（Ctrl+Z で戻せる。Unity の Delete と同じ）
            Undo.DestroyObjectImmediate(target);

            var scene = EditorSceneManager.GetActiveScene();
            SaveEditedScene(scene);

            // 親は削除の影響を受けないが、idは保存後のファイルを基準に取る（追加と同じ規則）
            string parentId = parent == null
                ? ""
                : GlobalObjectId.GetGlobalObjectIdSlow(parent.gameObject).ToString();

            WriteStructuralEditResult(new StructuralEditResult
            {
                ok = true,
                op = "delete-gameobject",
                newId = "",
                newName = "",
                parentId = parentId,
                addedPrefabPath = "",
                scenePath = loadedScene ?? scene.path,
                prefabPath = "",
                deletedName = deletedName,
                removalKind = kind,
                sourcePrefabPath = sourcePrefabPath,
                hadParent = parent != null,
            });

            Debug.Log($"[UnibridgeTools] {deletedName} を削除しました（{kind}）");
            Debug.Log($"[UnibridgeTools] シーンを保存しました: {scene.path}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] DeleteGameObject failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    // -------------------------------------------------------------------------
    // GameObject の操作（Unity のショートカット・Hierarchy の右クリックと同じ）。シーンのみ
    // 呼び出し: -executeMethod UnibridgeTools.GameObjectOp -action <action>
    //           [-targetIds id|id|...] [-parentId id] [-parentMode same|under|root] [-name 名前] [-scenePath ...]
    //   create-empty: 空の GameObject を作る（-parentId の子。無ければシーンのいちばん上）
    //   duplicate:    targetIds を複製する（Unity の Ctrl+D と同じ。元のすぐ後ろに "名前 (1)"）
    //   paste:        targetIds を複製して置く。parentMode=same は元と同じ親、under は -parentId の子、
    //                 root はシーンのいちばん上（Unity の Ctrl+V・Ctrl+Shift+V）
    //   move:         targetIds を -parentId の子へ動かす（無ければいちばん上）。見た目の位置は変えない。
    //                 -siblingOf id -place before|after があれば、その物の前・後ろへ並べる（親はその物の親）
    //   unpack / unpack-completely: targetIds の Prefab のつながりを外す（いちばん外の根に寄せる）
    //   make-prefab / make-variant:  targetIds を -folder（Assets の中）に Prefab として書き出し、シーンの物を
    //                 そのインスタンスにする。make-variant は Prefab の根から Variant を作る
    // 結果は structural-edit.json の newIds（保存してから取る。保存前の id はダンプと合わない）
    // -------------------------------------------------------------------------
    /** いちばん上へ動かすときに置くシーン（目印があればその物のシーン） */
    static UnityEngine.SceneManagement.Scene anchorScene(Transform anchor, UnityEngine.SceneManagement.Scene fallback)
        => anchor != null ? anchor.gameObject.scene : fallback;

    public static void GameObjectOp()
    {
        try
        {
            TryLoadScene(out string loadedScene);
            var scene = EditorSceneManager.GetActiveScene();
            string action = GetArg("-action") ?? "";
            string parentId = GetArg("-parentId") ?? "";
            string parentMode = GetArg("-parentMode") ?? "same";
            string name = GetArg("-name") ?? "";
            GameObject Resolve(string id)
            {
                if (!GlobalObjectId.TryParse(id, out GlobalObjectId gid))
                    throw new UnibridgeError("tools.global_object_id_invalid", $"Invalid GlobalObjectId: {id}", "id", id);
                var go = GlobalObjectId.GlobalObjectIdentifierToObjectSlow(gid) as GameObject;
                if (go == null) throw new UnibridgeError("tools.gameobject_not_found", $"GameObject not found: {id}", "target", id);
                return go;
            }
            GameObject[] targets = (GetArg("-targetIds") ?? "")
                .Split(new[] { '|' }, StringSplitOptions.RemoveEmptyEntries)
                .Select(Resolve).ToArray();
            Transform parent = parentId == "" ? null : Resolve(parentId).transform;

            var made = new List<GameObject>();
            switch (action)
            {
                case "create-empty":
                {
                    var go = new GameObject(name == "" ? "GameObject" : name);
                    if (parent != null) go.transform.SetParent(parent, false);
                    else UnityEngine.SceneManagement.SceneManager.MoveGameObjectToScene(go, scene);
                    GameObjectUtility.EnsureUniqueNameForSibling(go);
                    Undo.RegisterCreatedObjectUndo(go, "Create Empty");
                    made.Add(go);
                    break;
                }
                case "duplicate":
                case "paste":
                {
                    if (targets.Length == 0) throw new UnibridgeError("tools.nothing_to_duplicate", $"Nothing to duplicate");
                    // Unity のエディタの複製と同じ口（Prefab のつながり・名前の付け方も Unity と同じになる）
                    Selection.objects = targets;
                    Unsupported.DuplicateGameObjectsUsingPasteboard();
                    GameObject[] copies = Selection.gameObjects;
                    if (copies.Length == 0) throw new UnibridgeError("tools.duplicate_failed", $"Could not duplicate");
                    if (action == "paste" && parentMode != "same")
                    {
                        Transform to = parentMode == "under" ? parent : null;
                        foreach (GameObject c in copies)
                        {
                            // 元の場所で複製したので "名前 (1)" になっている。別の親へ置くときは元の名前に戻す
                            // （Unity の貼り付けと同じ。置いた先で重なれば下で番号が付く）
                            c.name = System.Text.RegularExpressions.Regex.Replace(c.name, @" \(\d+\)$", "");
                            // 複製は Unity が Undo に載せている。親の付け替えも同じ1手に載せる
                            Undo.SetTransformParent(c.transform, to, "Paste");
                            GameObjectUtility.EnsureUniqueNameForSibling(c);
                        }
                    }
                    made.AddRange(copies);
                    break;
                }
                case "move":
                {
                    if (targets.Length == 0) throw new UnibridgeError("tools.nothing_to_move", $"Nothing to move");
                    // 並べ替え（Hierarchy で行の上・下の端へ落とした）。親はその物の親にする
                    string siblingOf = GetArg("-siblingOf") ?? "";
                    Transform anchor = siblingOf == "" ? null : Resolve(siblingOf).transform;
                    bool after = (GetArg("-place") ?? "after") == "after";
                    if (anchor != null)
                    {
                        if (targets.Any(t => t.transform == anchor)) throw new UnibridgeError("tools.move_next_to_self", $"Can't move {anchor.name} next to itself", "name", anchor.name);
                        parent = anchor.parent;
                        parentId = parent == null ? "" : GlobalObjectId.GetGlobalObjectIdSlow(parent.gameObject).ToString();
                    }
                    foreach (GameObject t in targets)
                    {
                        if (parent != null && (parent == t.transform || parent.IsChildOf(t.transform)))
                            throw new UnibridgeError("tools.move_into_self", $"Can't move {t.name} into itself", "name", t.name);
                        // Prefab インスタンスの中の物は親を変えられない（Unity が断る）。理由はそのまま返す
                        if (t.transform.parent != parent) Undo.SetTransformParent(t.transform, parent, "Move");
                        if (parent == null && t.scene != anchorScene(anchor, scene))
                            UnityEngine.SceneManagement.SceneManager.MoveGameObjectToScene(t, anchorScene(anchor, scene));
                        if (anchor != null)
                        {
                            // 前へ: 目印の物の位置に入れる（目印は1つ後ろへずれる）。後ろへ: 目印のすぐ後ろ。
                            // 続けて置く物は、直前に置いた物の後ろへ（選んでいた順のまま並ぶ）
                            int at = anchor.GetSiblingIndex();
                            int from = t.transform.GetSiblingIndex();
                            int to = after ? (from < at ? at : at + 1) : (from < at ? at - 1 : at);
                            // 並びは親が持つ（いちばん上の物は自分が持つ）。Unity の Undo で戻せるよう控える
                            if (parent != null) Undo.RegisterChildrenOrderUndo(parent, "Move");
                            else Undo.RegisterCompleteObjectUndo(t.transform, "Move");
                            t.transform.SetSiblingIndex(to);
                            anchor = t.transform;
                            after = true;
                        }
                        made.Add(t);
                    }
                    break;
                }
                case "set-active":
                {
                    // まとめて有効・無効（Hierarchy で複数選んだ物の切り替え。1回の仕事・1回の保存で済ませる）
                    if (targets.Length == 0) throw new UnibridgeError("tools.nothing_to_move", $"Nothing to move");
                    bool on = (GetArg("-active") ?? "1") == "1";
                    foreach (GameObject t in targets)
                    {
                        Undo.RecordObject(t, "Set Active");
                        t.SetActive(on);
                        made.Add(t);
                    }
                    Undo.SetCurrentGroupName("Set Active");
                    break;
                }
                case "unpack":
                case "unpack-completely":
                {
                    // Prefab のつながりを外す（Unity の Prefab → Unpack／Unpack Completely）。
                    // いちばん外の Prefab の根でないと Unity が断るので、根に寄せる
                    if (targets.Length == 0) throw new UnibridgeError("tools.nothing_to_unpack", $"Nothing to unpack");
                    var mode = action == "unpack" ? PrefabUnpackMode.OutermostRoot : PrefabUnpackMode.Completely;
                    foreach (GameObject t in targets)
                    {
                        GameObject root = PrefabUtility.GetOutermostPrefabInstanceRoot(t);
                        if (root == null) throw new UnibridgeError("tools.not_prefab", $"{t.name} is not a Prefab", "name", t.name);
                        PrefabUtility.UnpackPrefabInstance(root, mode, InteractionMode.UserAction);
                        if (!made.Contains(root)) made.Add(root);
                    }
                    break;
                }
                case "make-prefab":
                case "make-variant":
                {
                    // Prefab にする（Unity で Hierarchy の物を Project へ落としたのと同じ）。シーンの物は
                    // できた Prefab のインスタンスになる。make-variant は Prefab の根から Variant を作る。
                    // make-prefab は Prefab の根なら一度つながりを外してから、新しい元の Prefab にする
                    if (targets.Length == 0) throw new UnibridgeError("tools.nothing_to_make_prefab", $"Nothing to make into a Prefab");
                    string folderArg = (GetArg("-folder") ?? "").TrimEnd('/');
                    var created = new List<string>();
                    foreach (GameObject t in targets)
                    {
                        // 置き場所を指さなければ、Variant は元の Prefab と同じフォルダ（Unity の Create → Prefab Variant と
                        // 同じ）、元の Prefab は Assets の直下
                        string folder = folderArg;
                        if (folder == "")
                        {
                            string src = action == "make-variant" ? PrefabUtility.GetPrefabAssetPathOfNearestInstanceRoot(t) : "";
                            folder = string.IsNullOrEmpty(src) ? "Assets" : System.IO.Path.GetDirectoryName(src).Replace('\\', '/');
                        }
                        if (folder != "Assets" && !folder.StartsWith("Assets/")) throw new UnibridgeError("tools.folder_outside_assets", $"Can only create in a folder under Assets: {folder}", "path", folder);
                        if (!AssetDatabase.IsValidFolder(folder)) throw new UnibridgeError("tools.folder_not_found", $"Folder not found: {folder}", "path", folder);
                        bool isRoot = PrefabUtility.IsOutermostPrefabInstanceRoot(t);
                        if (action == "make-variant" && !isRoot)
                            throw new UnibridgeError("tools.variant_needs_root", $"Can't create a Variant because {t.name} is not a Prefab root", "name", t.name);
                        if (action == "make-prefab" && PrefabUtility.IsPartOfPrefabInstance(t))
                        {
                            if (!isRoot) throw new UnibridgeError("tools.prefab_inner_object", $"{t.name} is inside a Prefab. Unpack the Prefab root first", "name", t.name);
                            PrefabUtility.UnpackPrefabInstance(t, PrefabUnpackMode.OutermostRoot, InteractionMode.UserAction);
                        }
                        string path = AssetDatabase.GenerateUniqueAssetPath(
                            action == "make-variant" ? $"{folder}/{t.name} Variant.prefab" : $"{folder}/{t.name}.prefab");
                        GameObject asset = PrefabUtility.SaveAsPrefabAssetAndConnect(t, path, InteractionMode.UserAction, out bool ok);
                        if (!ok || asset == null) throw new UnibridgeError("tools.make_prefab_failed", $"Could not make {t.name} into a Prefab: {path}", "name", t.name, "path", path);
                        created.Add(path);
                        made.Add(t);
                    }
                    Debug.Log($"[UnibridgeTools] prefab-created {string.Join("|", created)}");
                    break;
                }
                default:
                    throw new UnibridgeError("tools.unknown_action", $"Unknown action: {action}", "action", action);
            }

            // 選択は持ち越さない（Inspector の窓などがほかの物を見に行かないように。D22）
            Selection.objects = new UnityEngine.Object[0];
            SaveEditedScene(scene);
            string[] ids = made.Select(g => GlobalObjectId.GetGlobalObjectIdSlow(g).ToString()).ToArray();
            WriteStructuralEditResult(new StructuralEditResult
            {
                ok = true,
                op = "gameobject-op",
                newId = ids.FirstOrDefault() ?? "",
                newIds = ids,
                newName = made.FirstOrDefault()?.name ?? "",
                parentId = parentId,
                addedPrefabPath = "",
                scenePath = loadedScene ?? scene.path,
                prefabPath = "",
            });
            Debug.Log($"[UnibridgeTools] gameobject-op {action}: {string.Join(", ", made.Select(g => g.name))}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] GameObjectOp failed: {e.Message}");
            Done(1);
            return;
        }
        Done(0);
    }

    // -------------------------------------------------------------------------
    // Unity の Undo／Redo（Edit メニュー・Ctrl+Z／Ctrl+Y と同じ）。
    // 呼び出し: -executeMethod UnibridgeTools.UndoOp -action undo|redo|state|probe [-resultPath ...]
    //   undo / redo: 1手戻す・やり直して、開いているシーンを保存する（unibridge は1手ごとに保存している）
    //   state:       今の Undo・Redo の先頭の名前を返すだけ（Edit メニューに「Undo ○○」と出す）
    // 結果は "[UnibridgeTools] undo-op {"undo":"...","redo":"...","did":"..."}"
    // -------------------------------------------------------------------------
    public static void UndoOp()
    {
        try
        {
            TryLoadScene(out _);
            string action = GetArg("-action") ?? "state";
            string did = "";
            if (action == "undo")
            {
                int count = UndoRecords().undo.Count;
                UndoStep step = undoSteps.LastOrDefault(st => st.after <= count);
                int target;
                if (step != null)
                {
                    // その依頼を始める前の数まで戻す（上に積まれた選択の記録も一緒に片付く）
                    target = step.before;
                    did = step.name;
                    undoSteps.Remove(step);
                }
                else
                {
                    // 控えの無いもの（Unity の窓での操作など）: 選択の記録を飛ばして、変更を1手戻す
                    var u = UndoRecords().undo;
                    int i = u.Count - 1;
                    while (i >= 0 && IsSelectionRecord(u[i])) i--;
                    target = i;
                    did = i >= 0 ? u[i] : "";
                    if (i < 0) target = count;
                }
                int fromCount = count;
                for (int guard = 0; guard < 200 && UndoRecords().undo.Count > target; guard++) Undo.PerformUndo();
                if (!string.IsNullOrEmpty(did))
                    redoSteps.Add(new UndoStep { before = UndoRecords().undo.Count, after = fromCount, name = did });
            }
            else if (action == "redo")
            {
                UndoStep step = redoSteps.LastOrDefault();
                int startCount = UndoRecords().undo.Count;
                if (step != null && UndoRecords().redo.Count > 0)
                {
                    redoSteps.Remove(step);
                    did = step.name;
                    for (int guard = 0; guard < 200 && UndoRecords().undo.Count < step.after && UndoRecords().redo.Count > 0; guard++)
                        Undo.PerformRedo();
                    undoSteps.Add(new UndoStep { before = startCount, after = UndoRecords().undo.Count, name = did });
                }
                else if (UndoRecords().redo.Count > 0)
                {
                    // 控えの無いもの: 選択の記録を飛ばして、変更を1手やり直す
                    for (int guard = 0; guard < 64; guard++)
                    {
                        var r = UndoRecords().redo;
                        if (r.Count == 0) break;
                        string top = r.Last();
                        Undo.PerformRedo();
                        if (!IsSelectionRecord(top)) { did = top; break; }
                    }
                }
            }
            if ((action == "undo" || action == "redo") && !string.IsNullOrEmpty(did))
            {
                // ★文字の欄が入力中のままだと、戻した値ではなく打った文字を出し続ける（Field of View を
                //   50 にして戻しても 50 のまま見えた）。Unity と同じく、戻したら入力中の状態を外す
                GUIUtility.keyboardControl = 0;
                EditorGUIUtility.editingTextField = false;
                ClearVirtualKeyboardFocus();
                // batch では Undo を通した変更に未保存の印が立たない（MarkChangedScenesDirty の説明）。
                // 戻したら必ず保存する（unibridge の操作は1手ごとに保存しているので、それと揃える）
                var scene = EditorSceneManager.GetActiveScene();
                if (scene.IsValid() && !string.IsNullOrEmpty(scene.path)) SaveEditedScene(scene);
            }
            else if (action == "probe")
            {
                var go = new GameObject("UnibridgeUndoProbe");
                Undo.RegisterCreatedObjectUndo(go, "Undo Probe");
                Undo.IncrementCurrentGroup();
                var (u0, _) = UndoRecords();
                Undo.PerformUndo();
                did = $"records={u0.Count} top={u0.LastOrDefault()} destroyed={(go == null)}";
                if (go != null) UnityEngine.Object.DestroyImmediate(go);
            }
            var (undo, redo) = UndoRecords();
            if (action == "list")
                Debug.Log("[UnibridgeTools] undo-records undo=[" + string.Join(" | ", undo) + "] redo=[" + string.Join(" | ", redo) + "]");
            undo = undo.Where(n => !IsSelectionRecord(n)).ToList();
            redo = redo.Where(n => !IsSelectionRecord(n)).ToList();
            // 名前は控えた操作名を優先（無ければ Unity の記録の名前）
            int nowCount = UndoRecords().undo.Count;
            UndoStep topUndo = undoSteps.LastOrDefault(st => st.after <= nowCount);
            if (topUndo != null) undo.Add(topUndo.name);
            if (redoSteps.Count > 0 && redo.Count > 0) redo.Add(redoSteps.Last().name);
            string json = "{\"undo\":\"" + EscapeJson(undo.LastOrDefault() ?? "") + "\",\"redo\":\"" + EscapeJson(redo.LastOrDefault() ?? "")
                          + "\",\"did\":\"" + EscapeJson(did) + "\"}";
            string resultPath = GetArg("-resultPath");
            if (!string.IsNullOrEmpty(resultPath)) File.WriteAllText(resultPath, json);
            Debug.Log("[UnibridgeTools] undo-op " + json);
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] UndoOp failed: {e.Message}");
            Done(1);
            return;
        }
        Done(0);
    }

    /// <summary>unibridge の依頼1つ分の Undo（記録の数がいくつからいくつになったか・名前）</summary>
    private class UndoStep
    {
        public int before;
        public int after;
        public string name;
        /// <summary>続けて来た依頼を1手にまとめる目印（スライダーを動かしている間の値の送り。-undoMergeKey）</summary>
        public string mergeKey;
    }
    private static readonly List<UndoStep> undoSteps = new List<UndoStep>();
    private static readonly List<UndoStep> redoSteps = new List<UndoStep>();

    /// <summary>依頼の終わりに呼ぶ。選択の変更以外の記録が増えていれば、1手として控える</summary>
    private static void MarkUndoStep(int countBefore, string name, string mergeKey = null)
    {
        var undo = UndoRecords().undo;
        if (undo.Count <= countBefore) return;
        var added = undo.Skip(countBefore).Where(n => !IsSelectionRecord(n)).ToList();
        if (added.Count == 0) return;
        // 前の控えより下まで積み重ねが減っていたら（Unity の外で戻した等）、合わない控えは捨てる
        undoSteps.RemoveAll(st => st.after > countBefore);
        // 同じ目印で続けて来た依頼は、直前の1手を伸ばす（スライダーを引いている間の何十回の送りを Ctrl+Z の1回にする）
        UndoStep last = undoSteps.Count > 0 ? undoSteps[undoSteps.Count - 1] : null;
        if (!string.IsNullOrEmpty(mergeKey) && last != null && last.mergeKey == mergeKey && last.after == countBefore)
        {
            last.after = undo.Count;
            if (!string.IsNullOrEmpty(name)) last.name = name;
            redoSteps.Clear();
            return;
        }
        undoSteps.Add(new UndoStep { before = countBefore, after = undo.Count, name = string.IsNullOrEmpty(name) ? added.Last() : name, mergeKey = mergeKey });
        redoSteps.Clear();
    }

    /// <summary>選択の変更だけの記録か（Unity の名前: "Select ..."・"Clear Selection"・"Selection Change" など）</summary>
    private static bool IsSelectionRecord(string name) =>
        name.StartsWith("Select", StringComparison.Ordinal) || name.Contains("Selection");

    /// <summary>Undo と Redo の積み重ねの名前（古い順。最後が次に戻す・やり直すもの）。Unity の内部の口</summary>
    private static (List<string> undo, List<string> redo) UndoRecords()
    {
        var undo = new List<string>();
        var redo = new List<string>();
        if (!undoGetRecordsLooked)
        {
            undoGetRecordsLooked = true;
            undoGetRecords = typeof(Undo).GetMethod("GetRecords",
                System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic,
                null, new[] { typeof(List<string>), typeof(List<string>) }, null);
        }
        undoGetRecords?.Invoke(null, new object[] { undo, redo });
        return (undo, redo);
    }
    private static System.Reflection.MethodInfo undoGetRecords;
    private static bool undoGetRecordsLooked;

    // -------------------------------------------------------------------------
    // Prefabアセット内の指定GameObjectを削除する
    // 呼び出し: -executeMethod UnibridgeTools.DeleteGameObjectInPrefab
    //           -prefabPath Assets/Bar.prefab -targetPath Armature/Hips/Foo
    // -------------------------------------------------------------------------
    public static void DeleteGameObjectInPrefab()
    {
        GameObject root = null;
        try
        {
            string prefabPath = GetArg("-prefabPath");
            if (string.IsNullOrEmpty(prefabPath))
            {
                Debug.LogError("[UnibridgeTools] -prefabPath not specified");
                Done(1);
                return;
            }

            // 空文字を引数の値として渡すとWindowsの引数変換で消えるため、
            // ルート（""）はフラグごと省略される。削除では**それ自体が拒否理由**
            string targetPath = GetArg("-targetPath") ?? "";
            if (targetPath.Length == 0)
                throw new UnibridgeError("tools.prefab_root_not_deletable", $"Can't delete the Prefab root itself");

            root = PrefabUtility.LoadPrefabContents(prefabPath);

            GameObject target = root.transform.Find(targetPath)?.gameObject;
            if (target == null)
                throw new UnibridgeError("tools.delete_target_not_found", $"GameObject to delete not found: {targetPath}", "target", targetPath);

            string deletedName = target.name;
            DescribeRemoval(target, out string kind, out string sourcePrefabPath);

            UnityEngine.Object.DestroyImmediate(target);

            PrefabUtility.SaveAsPrefabAsset(root, prefabPath);

            // Prefabモードのidはヒエラルキーパス。親は最後の区切りより前（無ければルート）
            int slash = targetPath.LastIndexOf('/');
            string parentPath = slash < 0 ? "" : targetPath.Substring(0, slash);

            WriteStructuralEditResult(new StructuralEditResult
            {
                ok = true,
                op = "delete-gameobject",
                newId = "",
                newName = "",
                parentId = parentPath,
                addedPrefabPath = "",
                scenePath = "",
                prefabPath = prefabPath,
                deletedName = deletedName,
                removalKind = kind,
                sourcePrefabPath = sourcePrefabPath,
                // Prefabモードはルート自身を拒否しているので、親は必ずいる
                hadParent = true,
            });

            Debug.Log($"[UnibridgeTools] {deletedName} を削除しました（{kind}）");
            Debug.Log($"[UnibridgeTools] Prefabを保存しました: {prefabPath}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] DeleteGameObjectInPrefab failed: {e}");
            Done(1);
            return;
        }
        finally
        {
            if (root != null) PrefabUtility.UnloadPrefabContents(root);
        }
        Done(0);
    }

    // =========================================================================
    // 構造的な変更（隠していたGameObjectを1件だけ戻す）
    //
    // 削除の裏返しに見えるが、**戻せるのは `removed-override` として消したものだけ**。
    // 実体が消えた（plain）ものと、追加を取り消した（added-override-removed）ものは
    // ここでは戻せない（履歴からの巻き戻しの領分）。
    //
    // 履歴の巻き戻しが「ファイル1本の時間を戻す」のに対し、こちらは
    // **オーバーライド1件だけを取り消す**ので、後の変更を巻き込まない。
    //
    // 使うAPIは `PrefabUtility.RevertRemovedGameObject`（= 戻す）。
    // **`ApplyRemovedGameObject` は「Prefabアセット側から消す」正反対の操作**なので
    // 呼ばない（2026-08-06、UnityEditor.xml のドキュメントで確認）。
    // =========================================================================

    /// <summary>表示用ではなくツリーのidとして使うパス（ルート自身は""）</summary>
    private static string HierarchyPathFromRoot(Transform root, Transform t)
    {
        if (t == null || t == root) return "";
        var parts = new List<string>();
        for (Transform cur = t; cur != null && cur != root; cur = cur.parent) parts.Add(cur.name);
        parts.Reverse();
        return string.Join("/", parts);
    }

    /// <summary>
    /// 指定のPrefabインスタンスで、`assetId` が指す削除オーバーライドを1件だけ戻す。
    ///
    /// **一覧の添字ではなく、いまの現物と突き合わせてから戻す。** 画面の一覧は
    /// 前回のダンプの内容なので、古い一覧から押されることがある。突き合わせに
    /// 失敗したら**何もせず失敗させる**（別のものが復活する事故を起こさない）。
    /// </summary>
    /// <summary>
    /// 入れ子の内側の根の記録は、外側の Prefab のファイルにあるので、ここからは戻さない（戻そうとすると
    /// 記録は消えずに同じ型のものが足された）。その Prefab を開いて戻すよう伝える
    /// </summary>
    private static void RequireOutermostForRevert(GameObject instanceRoot)
    {
        if (PrefabUtility.IsOutermostPrefabInstanceRoot(instanceRoot)) return;
        UnityEngine.Object inAsset = PrefabUtility.GetCorrespondingObjectFromSource(instanceRoot);
        string holder = inAsset != null ? AssetDatabase.GetAssetPath(inAsset) : "";
        throw new UnibridgeError("tools.removed_in_nested_prefab", $"This was removed inside a Prefab. Open {holder} to restore it", "path", holder);
    }

    private static GameObject RevertRemovedGameObjectOn(
        GameObject instanceRoot, string assetId, out string restoredName)
    {
        if (!PrefabUtility.IsAnyPrefabInstanceRoot(instanceRoot))
            throw new UnibridgeError("tools.not_instance_root_gameobject", $"{instanceRoot.name} is not a Prefab instance root (only Prefab instances have removed GameObjects)", "name", instanceRoot.name);
        RequireOutermostForRevert(instanceRoot);

        GameObject assetGo = null;
        foreach (var removed in PrefabUtility.GetRemovedGameObjects(instanceRoot))
        {
            GameObject asset = removed.assetGameObject;
            if (asset == null) continue;
            if (GlobalObjectId.GetGlobalObjectIdSlow(asset).ToString() == assetId)
            {
                assetGo = asset;
                break;
            }
        }

        if (assetGo == null)
            throw new UnibridgeError("tools.removed_gameobject_not_found", $"The GameObject to restore is not among the removed GameObjects of {instanceRoot.name} (already restored, or the list is out of date): {assetId}", "name", instanceRoot.name, "id", assetId);

        restoredName = assetGo.name;
        PrefabUtility.RevertRemovedGameObject(instanceRoot, assetGo, InteractionMode.AutomatedAction);
        return assetGo;
    }

    /// <summary>
    /// Prefabアセット側の実体に対応するインスタンス側のGameObjectを探す。
    /// 戻した直後にツリーのidを作るために使う（**見つからなくても操作は成功している**）。
    /// </summary>
    private static GameObject FindInstanceOfAsset(GameObject instanceRoot, GameObject assetGo)
    {
        foreach (Transform t in instanceRoot.GetComponentsInChildren<Transform>(true))
        {
            if (PrefabUtility.GetCorrespondingObjectFromSource(t.gameObject) == assetGo)
                return t.gameObject;
        }
        return null;
    }

    // -------------------------------------------------------------------------
    // シーン上のPrefabインスタンスで、隠していたGameObjectを1件戻す
    // 呼び出し: -executeMethod UnibridgeTools.RevertRemovedGameObjectInScene
    //           [-scenePath Assets/Scene/foo.unity] -instanceId <GlobalObjectId>
    //           -assetId <GlobalObjectId>
    // -------------------------------------------------------------------------
    public static void RevertRemovedGameObjectInScene()
    {
        try
        {
            TryLoadScene(out string loadedScene);

            string instanceId = GetArg("-instanceId");
            string assetId = GetArg("-assetId");
            if (string.IsNullOrEmpty(instanceId) || string.IsNullOrEmpty(assetId))
            {
                Debug.LogError("[UnibridgeTools] -instanceId / -assetId not specified");
                Done(1);
                return;
            }

            if (!GlobalObjectId.TryParse(instanceId, out GlobalObjectId gid))
                throw new UnibridgeError("tools.global_object_id_invalid", $"Invalid GlobalObjectId: {instanceId}", "id", instanceId);

            var instanceRoot = GlobalObjectId.GlobalObjectIdentifierToObjectSlow(gid) as GameObject;
            if (instanceRoot == null)
                throw new UnibridgeError("tools.revert_instance_not_found", $"Prefab instance to restore into not found: {instanceId}", "target", instanceId);

            GameObject assetGo = RevertRemovedGameObjectOn(instanceRoot, assetId, out string restoredName);

            var scene = EditorSceneManager.GetActiveScene();
            SaveEditedScene(scene);

            // idは保存の**後**に取る（保存前はファイル上のlocalFileIdを持たない。追加と同じ）
            GameObject restored = FindInstanceOfAsset(instanceRoot, assetGo);
            string newId = restored == null
                ? ""
                : GlobalObjectId.GetGlobalObjectIdSlow(restored).ToString();

            WriteStructuralEditResult(new StructuralEditResult
            {
                ok = true,
                op = "revert-removed-gameobject",
                newId = newId,
                newName = restoredName,
                parentId = "",
                addedPrefabPath = "",
                scenePath = loadedScene ?? scene.path,
                prefabPath = "",
                restoredName = restoredName,
                assetId = assetId,
                instanceId = instanceId,
                sourcePrefabPath = AssetDatabase.GetAssetPath(assetGo) ?? "",
                restoredFound = restored != null,
            });

            Debug.Log($"[UnibridgeTools] {restoredName} を {instanceRoot.name} に戻しました");
            Debug.Log($"[UnibridgeTools] シーンを保存しました: {scene.path}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] RevertRemovedGameObjectInScene failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    // -------------------------------------------------------------------------
    // Prefabアセットの中のPrefabインスタンスで、隠していたGameObjectを1件戻す
    // 呼び出し: -executeMethod UnibridgeTools.RevertRemovedGameObjectInPrefab
    //           -prefabPath Assets/Bar.prefab [-instancePath Armature/Hips]
    //           -assetId <GlobalObjectId>
    // -------------------------------------------------------------------------
    public static void RevertRemovedGameObjectInPrefab()
    {
        GameObject root = null;
        try
        {
            string prefabPath = GetArg("-prefabPath");
            string assetId = GetArg("-assetId");
            if (string.IsNullOrEmpty(prefabPath) || string.IsNullOrEmpty(assetId))
            {
                Debug.LogError("[UnibridgeTools] -prefabPath / -assetId not specified");
                Done(1);
                return;
            }
            // 空文字を引数の値として渡すとWindowsの引数変換で消えるため、
            // ルート自身（""）はフラグごと省略される（他の操作と同じ約束）
            string instancePath = GetArg("-instancePath") ?? "";

            root = PrefabUtility.LoadPrefabContents(prefabPath);

            GameObject instanceRoot = instancePath.Length == 0
                ? root
                : root.transform.Find(instancePath)?.gameObject;
            if (instanceRoot == null)
                throw new UnibridgeError("tools.revert_instance_not_found", $"Prefab instance to restore into not found: {instancePath}", "target", instancePath);

            GameObject assetGo = RevertRemovedGameObjectOn(instanceRoot, assetId, out string restoredName);

            PrefabUtility.SaveAsPrefabAsset(root, prefabPath);

            // Prefabモードのidはヒエラルキーパス。**戻ったものの名前は変えない**
            // （名前を一意化すると名前のオーバーライドが増えてしまう）ので、
            // 同名の兄弟がいる場合はツリー上で指せないことがある。そのときは
            // restoredFound=false と同じ扱いで「選べなかった」と画面に出す
            GameObject restored = FindInstanceOfAsset(instanceRoot, assetGo);
            string newId = restored == null
                ? ""
                : HierarchyPathFromRoot(root.transform, restored.transform);

            WriteStructuralEditResult(new StructuralEditResult
            {
                ok = true,
                op = "revert-removed-gameobject",
                newId = newId,
                newName = restoredName,
                parentId = "",
                addedPrefabPath = "",
                scenePath = "",
                prefabPath = prefabPath,
                restoredName = restoredName,
                assetId = assetId,
                instanceId = instancePath,
                sourcePrefabPath = AssetDatabase.GetAssetPath(assetGo) ?? "",
                restoredFound = restored != null,
            });

            Debug.Log($"[UnibridgeTools] {restoredName} を {instanceRoot.name} に戻しました");
            Debug.Log($"[UnibridgeTools] Prefabを保存しました: {prefabPath}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] RevertRemovedGameObjectInPrefab failed: {e}");
            Done(1);
            return;
        }
        finally
        {
            if (root != null) PrefabUtility.UnloadPrefabContents(root);
        }
        Done(0);
    }

    // =========================================================================
    // 構造的な変更（隠していたコンポーネントを1件だけ戻す）
    //
    // GameObject版との違いは**居場所がツリーに残っている**こと。消えているのは
    // そのGameObjectのInspectorに並ぶはずのコンポーネントだけなので、
    // 戻したあとは**そのGameObjectを選ぶ**（Inspectorに戻ってきたものが出る）。
    //
    // 使うAPIは `PrefabUtility.RevertRemovedComponent`（= 戻す）。
    // **`ApplyRemovedComponent` は「Prefabアセット側から消す」正反対の操作**なので
    // 呼ばない（GameObject版と同じ関係）。
    // =========================================================================

    /// <summary>
    /// 指定のPrefabインスタンスで、`assetId` が指すコンポーネントの削除オーバーライドを
    /// 1件だけ戻す。**一覧の添字ではなく、いまの現物と突き合わせてから戻す**
    /// （古い一覧から押されても別のものが復活しないように）。
    /// </summary>
    /// <param name="restoredTypeName">戻したコンポーネントの型名</param>
    /// <param name="owner">戻した先のGameObject（インスタンス側。ツリーに居る）</param>
    private static void RevertRemovedComponentOn(
        GameObject instanceRoot, string assetId, out string restoredTypeName, out GameObject owner)
    {
        if (!PrefabUtility.IsAnyPrefabInstanceRoot(instanceRoot))
            throw new UnibridgeError("tools.not_instance_root_component", $"{instanceRoot.name} is not a Prefab instance root (only Prefab instances have removed components)", "name", instanceRoot.name);
        RequireOutermostForRevert(instanceRoot);

        Component assetComponent = null;
        owner = null;
        foreach (var removed in PrefabUtility.GetRemovedComponents(instanceRoot))
        {
            Component asset = removed.assetComponent;
            if (asset == null || removed.containingInstanceGameObject == null) continue;
            if (GlobalObjectId.GetGlobalObjectIdSlow(asset).ToString() == assetId)
            {
                assetComponent = asset;
                owner = removed.containingInstanceGameObject;
                break;
            }
        }

        if (assetComponent == null)
            throw new UnibridgeError("tools.removed_component_not_found", $"The component to restore is not among the removed components of {instanceRoot.name} (already restored, or the list is out of date): {assetId}", "name", instanceRoot.name, "id", assetId);

        restoredTypeName = assetComponent.GetType().Name;
        PrefabUtility.RevertRemovedComponent(owner, assetComponent, InteractionMode.AutomatedAction);
    }

    // -------------------------------------------------------------------------
    // シーン上のPrefabインスタンスで、隠していたコンポーネントを1件戻す
    // 呼び出し: -executeMethod UnibridgeTools.RevertRemovedComponentInScene
    //           [-scenePath Assets/Scene/foo.unity] -instanceId <GlobalObjectId>
    //           -assetId <GlobalObjectId>
    // -------------------------------------------------------------------------
    public static void RevertRemovedComponentInScene()
    {
        try
        {
            TryLoadScene(out string loadedScene);

            string instanceId = GetArg("-instanceId");
            string assetId = GetArg("-assetId");
            if (string.IsNullOrEmpty(instanceId) || string.IsNullOrEmpty(assetId))
            {
                Debug.LogError("[UnibridgeTools] -instanceId / -assetId not specified");
                Done(1);
                return;
            }

            if (!GlobalObjectId.TryParse(instanceId, out GlobalObjectId gid))
                throw new UnibridgeError("tools.global_object_id_invalid", $"Invalid GlobalObjectId: {instanceId}", "id", instanceId);

            var instanceRoot = GlobalObjectId.GlobalObjectIdentifierToObjectSlow(gid) as GameObject;
            if (instanceRoot == null)
                throw new UnibridgeError("tools.revert_instance_not_found", $"Prefab instance to restore into not found: {instanceId}", "target", instanceId);

            RevertRemovedComponentOn(instanceRoot, assetId, out string typeName, out GameObject owner);

            var scene = EditorSceneManager.GetActiveScene();
            SaveEditedScene(scene);

            // 戻す先のGameObjectはもともと居るので必ず見つかる。idは保存の後に取る
            string ownerId = GlobalObjectId.GetGlobalObjectIdSlow(owner).ToString();

            WriteStructuralEditResult(new StructuralEditResult
            {
                ok = true,
                op = "revert-removed-component",
                newId = ownerId,
                newName = typeName,
                parentId = "",
                addedPrefabPath = "",
                scenePath = loadedScene ?? scene.path,
                prefabPath = "",
                restoredName = typeName,
                assetId = assetId,
                instanceId = instanceId,
                sourcePrefabPath = "",
                restoredFound = true,
                restoredOnName = owner.name,
            });

            Debug.Log($"[UnibridgeTools] {typeName} を {owner.name} に戻しました");
            Debug.Log($"[UnibridgeTools] シーンを保存しました: {scene.path}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] RevertRemovedComponentInScene failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    // -------------------------------------------------------------------------
    // Prefabアセットの中のPrefabインスタンスで、隠していたコンポーネントを1件戻す
    // 呼び出し: -executeMethod UnibridgeTools.RevertRemovedComponentInPrefab
    //           -prefabPath Assets/Bar.prefab [-instancePath Armature/Hips]
    //           -assetId <GlobalObjectId>
    // -------------------------------------------------------------------------
    public static void RevertRemovedComponentInPrefab()
    {
        GameObject root = null;
        try
        {
            string prefabPath = GetArg("-prefabPath");
            string assetId = GetArg("-assetId");
            if (string.IsNullOrEmpty(prefabPath) || string.IsNullOrEmpty(assetId))
            {
                Debug.LogError("[UnibridgeTools] -prefabPath / -assetId not specified");
                Done(1);
                return;
            }
            string instancePath = GetArg("-instancePath") ?? "";

            root = PrefabUtility.LoadPrefabContents(prefabPath);

            GameObject instanceRoot = instancePath.Length == 0
                ? root
                : root.transform.Find(instancePath)?.gameObject;
            if (instanceRoot == null)
                throw new UnibridgeError("tools.revert_instance_not_found", $"Prefab instance to restore into not found: {instancePath}", "target", instancePath);

            RevertRemovedComponentOn(instanceRoot, assetId, out string typeName, out GameObject owner);

            PrefabUtility.SaveAsPrefabAsset(root, prefabPath);

            WriteStructuralEditResult(new StructuralEditResult
            {
                ok = true,
                op = "revert-removed-component",
                newId = HierarchyPathFromRoot(root.transform, owner.transform),
                newName = typeName,
                parentId = "",
                addedPrefabPath = "",
                scenePath = "",
                prefabPath = prefabPath,
                restoredName = typeName,
                assetId = assetId,
                instanceId = instancePath,
                sourcePrefabPath = "",
                restoredFound = true,
                restoredOnName = owner.name,
            });

            Debug.Log($"[UnibridgeTools] {typeName} を {owner.name} に戻しました");
            Debug.Log($"[UnibridgeTools] Prefabを保存しました: {prefabPath}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] RevertRemovedComponentInPrefab failed: {e}");
            Done(1);
            return;
        }
        finally
        {
            if (root != null) PrefabUtility.UnloadPrefabContents(root);
        }
        Done(0);
    }

    // -------------------------------------------------------------------------
    // 利用可能なシーン一覧を JSON で出力する
    // 呼び出し: -executeMethod UnibridgeTools.ListScenes
    // -------------------------------------------------------------------------
    public static void ListScenes()
    {
        try
        {
            string dir = System.Environment.GetEnvironmentVariable("UNIBRIDGE_SCREENSHOT_DIR")
                         ?? Path.Combine(Path.GetTempPath(), "unibridge", "screenshots");
            Directory.CreateDirectory(dir);

            string[] guids = AssetDatabase.FindAssets("t:Scene", new[] { "Assets" });
            var paths = guids.Select(g => AssetDatabase.GUIDToAssetPath(g)).OrderBy(p => p);
            string json = "[" + string.Join(",", paths.Select(p => $"\"{p.Replace("\\", "/")}\"")) + "]";

            string outPath = Path.Combine(dir, "scenes.json");
            File.WriteAllText(outPath, json);
            Debug.Log($"[UnibridgeTools] Scenes list saved: {outPath}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] ListScenes failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    // -------------------------------------------------------------------------
    // FBX インポート
    // 呼び出し: -executeMethod UnibridgeTools.ImportFbx -fbxPath Assets/Models/foo.fbx
    // -------------------------------------------------------------------------
    public static void ImportFbx()
    {
        string fbxPath = GetArg("-fbxPath");
        if (string.IsNullOrEmpty(fbxPath))
        {
            Debug.LogError("[UnibridgeTools] -fbxPath not specified");
            Done(1);
            return;
        }
        try
        {
            AssetDatabase.ImportAsset(fbxPath, ImportAssetOptions.ForceUpdate);
            AssetDatabase.Refresh();
            Debug.Log($"[UnibridgeTools] FBX imported: {fbxPath}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] ImportFbx failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    // -------------------------------------------------------------------------
    // 外から写したファイル（ファイルパネルからの追加など）を Unity に読み込ませる。
    // 呼び出し: -executeMethod UnibridgeTools.RefreshAssets
    // スクリプトを含まなければ、常駐のまま呼んでもドメインリロードは起きない
    // -------------------------------------------------------------------------
    public static void RefreshAssets()
    {
        try
        {
            int before = auditAssetStamp;
            AssetDatabase.Refresh();
            Debug.Log("[UnibridgeTools] Assets refreshed");
            // 何か取り込んだら: Scene の配信を描き直させ（/status の outsideRefreshes）、環境光と NDMF のプレビューを作り直す
            if (auditAssetStamp != before)
            {
                Interlocked.Increment(ref outsideRefreshes);
                lightingStale = true;
                ScheduleNdmfPreviewReset();
            }
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] RefreshAssets failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    // -------------------------------------------------------------------------
    // Scene ビルド & 保存
    // 呼び出し: -executeMethod UnibridgeTools.BuildScene -scenePath Assets/Scenes/Main.unity
    // -------------------------------------------------------------------------
    public static void BuildScene()
    {
        string scenePath = GetArg("-scenePath");
        if (string.IsNullOrEmpty(scenePath))
        {
            Debug.LogError("[UnibridgeTools] -scenePath not specified");
            Done(1);
            return;
        }
        if (EditorApplication.isPlayingOrWillChangePlaymode)
        {
            Debug.LogError("[UnibridgeTools] BuildScene: Unity is in Play Mode. Scenes cannot be saved until you stop playing");
            Done(1);
            return;
        }
        try
        {
            // ★いつも開き直していて、開いているシーンの未保存の結果（メニューの実行など）を捨ててから
            //   保存していた（2026-11-15）。開いていればそのまま保存し、別のシーンを開くときに
            //   未保存のシーンがあれば断る
            UnityEngine.SceneManagement.Scene scene = default;
            bool open = false;
            for (int i = 0; i < UnityEngine.SceneManagement.SceneManager.sceneCount; i++)
            {
                var sc = UnityEngine.SceneManagement.SceneManager.GetSceneAt(i);
                if (sc.isLoaded && string.Equals(NormalizeAssetPath(sc.path), NormalizeAssetPath(scenePath), StringComparison.OrdinalIgnoreCase))
                {
                    scene = sc;
                    open = true;
                    break;
                }
            }
            if (!open)
            {
                string dirty = CollectDirtyScenePaths();
                if (!string.IsNullOrEmpty(dirty))
                {
                    Debug.LogError($"[UnibridgeTools] BuildScene: opening {scenePath} would discard unsaved changes in {dirty.Replace("\n", ", ")}. Nothing was saved");
                    Done(1);
                    return;
                }
                scene = EditorSceneManager.OpenScene(scenePath);
            }
            EditorSceneManager.SaveScene(scene);
            AssetDatabase.SaveAssets();
            Debug.Log($"[UnibridgeTools] Scene saved: {scenePath}{(open ? " (was already open; not reopened)" : "")}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] BuildScene failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    // -------------------------------------------------------------------------
    // 開いているシーンを、開き直さずにそのまま保存する
    // 呼び出し: -executeMethod UnibridgeTools.SaveOpenScene -scenePath Assets/Scenes/foo.unity
    //
    // メニュー実行（Setup Outfit など）の結果は常駐のメモリにしか無い（F3）。
    // `BuildScene` は OpenScene から始まるので、**保存したい結果を捨ててから保存する**。
    // ここは TryLoadScene（同じパスなら開き直さない）で受け、別のシーンを
    // 指定されたときは保存せずに断る——開き直した空の結果を保存しても意味が無い
    // -------------------------------------------------------------------------
    public static void SaveOpenScene()
    {
        // Unity も Play 中はシーンを保存できない（Play 中の変更は抜けると消える）
        if (EditorApplication.isPlayingOrWillChangePlaymode)
        {
            Debug.LogError("[UnibridgeTools] SaveOpenScene: Unity is in Play Mode. Scenes cannot be saved until you stop playing");
            Done(1);
            return;
        }
        try
        {
            string scenePath = GetArg("-scenePath");
            var before = EditorSceneManager.GetActiveScene();
            if (string.IsNullOrEmpty(scenePath) || before.path != scenePath)
            {
                Debug.LogError($"[UnibridgeTools] SaveOpenScene: {scenePath} is not the scene currently open ({before.path}). Nothing was saved");
                Done(1);
                return;
            }
            bool wasDirty = before.isDirty;
            EditorSceneManager.SaveScene(before);
            AssetDatabase.SaveAssets();
            Debug.Log($"[UnibridgeTools] Scene saved: {scenePath} (had unsaved changes: {wasDirty})");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] SaveOpenScene failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    // -------------------------------------------------------------------------
    // 呼び出し: -executeMethod UnibridgeTools.DuplicateAsset -assetPath Assets/foo/bar.anim
    //
    // アセットを同じ場所に複製する（名前は Unity が重ならないように付ける。"bar 1.anim"）。
    // ファイルをそのまま写すと中の GUID が重なって壊れるので、AssetDatabase.CopyAsset で写す。
    // ツールがファイル保存の画面（ネイティブ）で新しいアセットを作らせる場面の代わりに、
    // 既存のものを複製して割り当てられるようにする
    // -------------------------------------------------------------------------
    public static void DuplicateAsset()
    {
        try
        {
            string src = (GetArg("-assetPath") ?? "").Replace('\\', '/');
            if (!src.StartsWith("Assets/") || src.Contains("..") || src.EndsWith(".meta"))
            {
                Debug.LogError($"[UnibridgeTools] DuplicateAsset: not an asset under Assets/: {src}");
                Done(1);
                return;
            }
            if (AssetDatabase.IsValidFolder(src) || string.IsNullOrEmpty(AssetDatabase.AssetPathToGUID(src)))
            {
                Debug.LogError($"[UnibridgeTools] DuplicateAsset: no such asset (folders are not duplicated): {src}");
                Done(1);
                return;
            }
            string dst = AssetDatabase.GenerateUniqueAssetPath(src);
            if (!AssetDatabase.CopyAsset(src, dst))
            {
                Debug.LogError($"[UnibridgeTools] DuplicateAsset: Unity could not copy {src} to {dst}");
                Done(1);
                return;
            }
            Debug.Log("[UnibridgeTools] duplicated {\"source\":\"" + EscapeJson(src) + "\",\"path\":\"" + EscapeJson(dst) + "\"}");
            Done(0);
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] DuplicateAsset failed: {e}");
            Done(1);
        }
    }

    // -------------------------------------------------------------------------
    // Project パネルのアセット操作（Unity の Project 窓の右クリックと同じ）。
    // 呼び出し: -executeMethod UnibridgeTools.AssetOp -op <op> -path <Assets/...> [-dest <Assets/...>] [-name <名前>] [-kind <種類>]
    //   create-folder: path のフォルダの中に name のフォルダを作る
    //   create:        path のフォルダの中に kind（material / animation-clip / animator-controller / avatar-mask）を name で作る
    //   rename:        path を name に変える（拡張子は変えない）
    //   move:          path を dest のフォルダへ動かす（GUID は変わらないので参照は切れない）
    //   copy:          path を dest のフォルダへ写す（新しい GUID）
    //   delete:        path を OS のゴミ箱へ移す（戻せる）
    // 結果は "[UnibridgeTools] asset-op {"path":"..."}"（できたもの・動かした先。delete は消したもの）
    // -------------------------------------------------------------------------
    public static void AssetOp()
    {
        try
        {
            string op = GetArg("-op") ?? "";
            string path = NormalizeAssetPathArg(GetArg("-path"));
            string dest = NormalizeAssetPathArg(GetArg("-dest"));
            string name = GetArg("-name") ?? "";
            string kind = GetArg("-kind") ?? "";
            if (path == null) throw new UnibridgeError("tools.path_outside_assets", $"-path must be under Assets/");
            if (name.IndexOfAny(new[] { '/', '\\' }) >= 0 || name == "." || name == "..")
                throw new UnibridgeError("tools.name_has_slash", $"Names can't contain /: {name}", "name", name);
            string result;
            switch (op)
            {
                case "create-folder":
                {
                    if (!AssetDatabase.IsValidFolder(path)) throw new UnibridgeError("tools.not_folder", $"Not a folder: {path}", "path", path);
                    string want = AssetDatabase.GenerateUniqueAssetPath(path + "/" + (name == "" ? "New Folder" : name));
                    string guid = AssetDatabase.CreateFolder(path, System.IO.Path.GetFileName(want));
                    if (string.IsNullOrEmpty(guid)) throw new UnibridgeError("tools.create_folder_failed", $"Could not create the folder: {want}", "path", want);
                    result = AssetDatabase.GUIDToAssetPath(guid);
                    break;
                }
                case "create":
                {
                    if (!AssetDatabase.IsValidFolder(path)) throw new UnibridgeError("tools.not_folder", $"Not a folder: {path}", "path", path);
                    UnityEngine.Object asset;
                    string ext;
                    switch (kind)
                    {
                        case "material":
                            asset = new Material(Shader.Find("Standard") ?? Shader.Find("Hidden/InternalErrorShader"));
                            ext = ".mat";
                            break;
                        case "animation-clip":
                            asset = new AnimationClip();
                            ext = ".anim";
                            break;
                        case "avatar-mask":
                            asset = new AvatarMask();
                            ext = ".mask";
                            break;
                        case "animator-controller":
                            asset = null;
                            ext = ".controller";
                            break;
                        case "scriptable":
                        {
                            // 拡張が CreateAssetMenu で登録したもの（VRChat の Expressions Menu など）
                            Type type = Type.GetType(GetArg("-typeName") ?? "");
                            if (type == null || !typeof(ScriptableObject).IsAssignableFrom(type) || type.IsAbstract)
                                throw new UnibridgeError("tools.type_not_creatable", $"This type can't be created: {GetArg("-typeName")}", "type", GetArg("-typeName"));
                            asset = ScriptableObject.CreateInstance(type);
                            ext = ".asset";
                            var menu = (CreateAssetMenuAttribute)Attribute.GetCustomAttribute(type, typeof(CreateAssetMenuAttribute));
                            if (name == "" && menu != null && !string.IsNullOrEmpty(menu.fileName)) name = menu.fileName;
                            if (name == "") name = "New " + ObjectNames.NicifyVariableName(type.Name);
                            break;
                        }
                        default:
                            throw new UnibridgeError("tools.kind_not_creatable", $"This kind of asset can't be created: {kind}", "kind", kind);
                    }
                    string target = AssetDatabase.GenerateUniqueAssetPath(path + "/" + (name == "" ? "New Asset" : name) + ext);
                    if (kind == "animator-controller")
                        UnityEditor.Animations.AnimatorController.CreateAnimatorControllerAtPath(target);
                    else
                        AssetDatabase.CreateAsset(asset, target);
                    result = target;
                    break;
                }
                case "rename":
                {
                    if (name == "") throw new UnibridgeError("tools.new_name_missing", $"No new name was given");
                    string stem = AssetDatabase.IsValidFolder(path) ? name : System.IO.Path.GetFileNameWithoutExtension(name);
                    string err = AssetDatabase.RenameAsset(path, stem);
                    if (!string.IsNullOrEmpty(err)) throw new Exception(err);
                    string dir = System.IO.Path.GetDirectoryName(path).Replace('\\', '/');
                    result = dir + "/" + stem + (AssetDatabase.IsValidFolder(dir + "/" + stem) ? "" : System.IO.Path.GetExtension(path));
                    break;
                }
                case "move":
                case "copy":
                {
                    if (dest == null || !AssetDatabase.IsValidFolder(dest)) throw new UnibridgeError("tools.dest_outside_assets", $"-dest must be a folder under Assets/");
                    if (op == "move" && (dest == path || dest.StartsWith(path + "/")))
                        throw new UnibridgeError("tools.folder_into_self", $"Can't move a folder into itself");
                    string target = AssetDatabase.GenerateUniqueAssetPath(dest + "/" + System.IO.Path.GetFileName(path));
                    if (op == "move")
                    {
                        string err = AssetDatabase.MoveAsset(path, target);
                        if (!string.IsNullOrEmpty(err)) throw new Exception(err);
                    }
                    else if (!AssetDatabase.CopyAsset(path, target))
                    {
                        throw new UnibridgeError("tools.copy_failed", $"Could not copy {path} to {target}", "path", path, "dest", target);
                    }
                    result = target;
                    break;
                }
                case "delete":
                {
                    if (string.IsNullOrEmpty(AssetDatabase.AssetPathToGUID(path))) throw new UnibridgeError("tools.asset_not_found", $"Asset not found: {path}", "path", path);
                    if (!AssetDatabase.MoveAssetToTrash(path)) throw new UnibridgeError("tools.trash_failed", $"Could not move to the trash: {path}", "path", path);
                    result = path;
                    break;
                }
                default:
                    throw new UnibridgeError("tools.unknown_action", $"Unknown action: {op}", "action", op);
            }
            // ★SaveAssets は呼ばない。ほかの未保存のアセット（本人が触っている途中のもの）まで書き出してしまう。
            //   作る・名前を変える・動かす・写す・消すは、どれもその場でファイルに反映される
            string json = "{\"path\":\"" + EscapeJson(result) + "\"}";
            // 結果はファイルにも書く（起動し直す方で動かすと、終わり際のログを取りこぼすことがある）
            string resultPath = GetArg("-resultPath");
            if (!string.IsNullOrEmpty(resultPath)) File.WriteAllText(resultPath, json);
            Debug.Log("[UnibridgeTools] asset-op " + json);
            Done(0);
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] AssetOp failed: {e.Message}");
            Done(1);
        }
    }

    /// <summary>Assets/ の下を指すパスだけ通す（無い・外・".." は null）</summary>
    private static string NormalizeAssetPathArg(string p)
    {
        if (string.IsNullOrEmpty(p)) return null;
        p = p.Replace('\\', '/').TrimEnd('/');
        if (!(p == "Assets" || p.StartsWith("Assets/")) || p.Split('/').Contains("..")) return null;
        return p;
    }

    // -------------------------------------------------------------------------
    // シーンの新規作成
    // 呼び出し: -executeMethod UnibridgeTools.CreateScene -scenePath Assets/Scenes/Main.unity
    //
    // Unity Hubのテンプレートを通らずに作ったプロジェクト（`-createProject`）には
    // シーンが1つも無い。そのままだとHierarchyもプレビューもアップロードも
    // 使えないので、ここから作れるようにする。
    // -------------------------------------------------------------------------
    public static void CreateScene()
    {
        string scenePath = GetArg("-scenePath");
        if (string.IsNullOrEmpty(scenePath))
        {
            Debug.LogError("[UnibridgeTools] -scenePath not specified");
            Done(1);
            return;
        }

        // **すでにあるものは絶対に潰さない。** これは「作る」操作であって
        // 「置き換える」操作ではない。上書きを許すと、名前を打ち間違えただけで
        // 作業中のシーンが白紙に戻る（戻す手段はGitパネルしかない）
        if (File.Exists(scenePath))
        {
            Debug.LogError($"[UnibridgeTools] scene already exists: {scenePath}");
            Done(1);
            return;
        }

        // **開いているシーンに未保存の変更があるなら何もしない。**
        // NewScene(..., Single) は今開いているシーンを閉じるので、
        // ここで進むと保存していない編集を黙って捨てることになる。
        // 常駐Unityは画面から見えないぶん、こちらが気をつけるしかない
        var current = EditorSceneManager.GetActiveScene();
        if (current.isDirty)
        {
            Debug.LogError(
                $"[UnibridgeTools] the open scene has unsaved changes: {current.path}");
            Done(1);
            return;
        }

        try
        {
            string dir = Path.GetDirectoryName(scenePath);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);

            // DefaultGameObjects = Main Camera と Directional Light が入った、
            // Unityで「新しいシーン」を作った時と同じ中身
            var scene = EditorSceneManager.NewScene(
                NewSceneSetup.DefaultGameObjects, NewSceneMode.Single);

            if (!EditorSceneManager.SaveScene(scene, scenePath))
            {
                Debug.LogError($"[UnibridgeTools] SaveScene failed: {scenePath}");
                Done(1);
                return;
            }
            AssetDatabase.Refresh();
            Debug.Log($"[UnibridgeTools] Scene created: {scenePath}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] CreateScene failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    // -------------------------------------------------------------------------
    // unitypackage インポート
    // 呼び出し: -executeMethod UnibridgeTools.ImportPackage -packagePath /path/to/foo.unitypackage
    //
    // ★**`AssetDatabase.ImportPackage` はその場では取り込まない。** batchmode でも
    //   次のエディタ更新に予約するだけで戻ってくる。以前はここで `Done(0)` を呼び、
    //   `-quit` も付いていたので、**1件も取り込まないまま「成功」で終わっていた**
    //   （ログに "Package imported" が出て、Assets は空のまま。2026-10-05に実測）。
    //
    // ★★しかも**完了の通知（`importPackageCompleted` 等）は batchmode では1つも来ない。**
    //   取り込みは終わっている（Refresh 62秒・ファイルも揃った）のに、通知を待った
    //   Unityは居座り続けた（同日に実測）。
    //
    //   なので完了は**自分で確かめる。** unitypackage は tar.gz で、
    //   1件ごとのディレクトリ名がそのアセットの GUID になっている。
    //   その GUID がすべて AssetDatabase に載り、取り込み中でもなくなったら完了。
    //   パスではなく GUID で見るのは、同じ GUID のアセットが既に別の場所にあると
    //   Unityはそちらへ取り込むため（パスで見ると永遠に揃わない）。
    //
    //   backend は `-quit` を付けずに起動する（`selfExits`）。ドメインリロードを
    //   挟んでも続けられるよう、待っている状態は SessionState に置く。
    // -------------------------------------------------------------------------
    private const string ImportPendingKey = "Unibridge.ImportPackage.Pending";
    private const string ImportGuidsKey = "Unibridge.ImportPackage.Guids";
    /// <summary>包みの中の置き場所（"guid\tpath" を改行でつなぐ）。GUID が見つからないときに場所で確かめる</summary>
    private const string ImportPathsKey = "Unibridge.ImportPackage.Paths";

    public static void ImportPackage()
    {
        string packagePath = GetArg("-packagePath");
        if (string.IsNullOrEmpty(packagePath))
        {
            Debug.LogError("[UnibridgeTools] -packagePath not specified");
            EditorApplication.Exit(1);
            return;
        }

        List<string> guids;
        Dictionary<string, string> pathsByGuid;
        try
        {
            pathsByGuid = ReadUnityPackageItems(packagePath);
            guids = pathsByGuid.Keys.ToList();
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] ImportPackage: cannot read package: {e.Message}");
            EditorApplication.Exit(1);
            return;
        }
        if (guids.Count == 0)
        {
            Debug.LogError($"[UnibridgeTools] ImportPackage: the package contains no assets: {packagePath}");
            EditorApplication.Exit(1);
            return;
        }

        SessionState.SetString(ImportPendingKey, packagePath);
        SessionState.SetString(ImportGuidsKey, string.Join(",", guids));
        SessionState.SetString(ImportPathsKey, string.Join("\n", pathsByGuid.Select(kv => kv.Key + "\t" + kv.Value)));
        importChecks = 0;

        try
        {
            AssetDatabase.ImportPackage(packagePath, interactive: false);
            Debug.Log($"[UnibridgeTools] Importing {guids.Count} items: {packagePath}");
        }
        catch (Exception e)
        {
            SessionState.EraseString(ImportPendingKey);
            Debug.LogError($"[UnibridgeTools] ImportPackage failed: {e}");
            EditorApplication.Exit(1);
            return;
        }
        EditorApplication.update += WaitForImportedGuids;
    }

    /// <summary>ドメインリロードを挟んだら待ち直す</summary>
    [InitializeOnLoadMethod]
    private static void ResumeWaitingForImport()
    {
        if (string.IsNullOrEmpty(SessionState.GetString(ImportPendingKey, ""))) return;
        EditorApplication.update += WaitForImportedGuids;
    }

    private static int importIdleFrames;
    /// <summary>そろっていないのを見た回数（1回目は読み直しをかける）</summary>
    private static int importChecks;
    /// <summary>読み直したあと、そろうのを待つ回数（1回は手が空いてから30フレーム）</summary>
    private const int ImportSettleChecks = 6;

    private static void WaitForImportedGuids()
    {
        if (EditorApplication.isUpdating || EditorApplication.isCompiling)
        {
            importIdleFrames = 0;
            return;
        }
        // 1フレームだけ空いた瞬間を完了と取り違えない
        if (++importIdleFrames < 30) return;
        importIdleFrames = 0;

        string packagePath = SessionState.GetString(ImportPendingKey, "");
        string[] guids = SessionState.GetString(ImportGuidsKey, "")
            .Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries);
        int present = guids.Count(g => !string.IsNullOrEmpty(AssetDatabase.GUIDToAssetPath(g)));
        if (present < guids.Length)
        {
            // ★そろわないまま待ち続けない（2026-11-01、取り込みが30分の時間切れで失敗した）。
            //   中身がもうプロジェクトにあると Unity は何も取り込み直さず、Unity がまだ知らない
            //   ファイル（前の Unity が途中で止まって登録しきれなかったもの）は GUID で引けない。
            //   1回目は読み直しをかけ、しばらく待ってもそろわなければ、包みの中の置き場所に
            //   ファイルがあるかで確かめる。あれば済んだとみなし、無いものがあれば名前を出して終える
            importChecks++;
            if (importChecks == 1)
            {
                Debug.Log($"[UnibridgeTools] {guids.Length - present} items are not known to Unity yet; refreshing the asset database");
                AssetDatabase.Refresh(ImportAssetOptions.ForceSynchronousImport);
                return;
            }
            if (importChecks <= ImportSettleChecks) return;

            var pathsByGuid = SessionState.GetString(ImportPathsKey, "")
                .Split('\n')
                .Select(line => line.Split('\t'))
                .Where(parts => parts.Length == 2)
                .ToDictionary(parts => parts[0], parts => parts[1]);
            var missing = guids
                .Where(g => string.IsNullOrEmpty(AssetDatabase.GUIDToAssetPath(g)))
                .Select(g => pathsByGuid.TryGetValue(g, out var p) ? p : g)
                .Where(p => !(File.Exists(p) || Directory.Exists(p)))
                .ToList();
            EditorApplication.update -= WaitForImportedGuids;
            SessionState.EraseString(ImportPendingKey);
            if (missing.Count == 0)
            {
                Debug.Log($"[UnibridgeTools] Package imported ({guids.Length} items; {guids.Length - present} were already in the project at the same path): {packagePath}");
                EditorApplication.Exit(0);
            }
            else
            {
                Debug.LogError($"[UnibridgeTools] ImportPackage: {missing.Count} items did not arrive in the project: {string.Join(", ", missing.Take(10))}{(missing.Count > 10 ? ", ..." : "")}");
                EditorApplication.Exit(1);
            }
            return;
        }

        EditorApplication.update -= WaitForImportedGuids;
        SessionState.EraseString(ImportPendingKey);
        Debug.Log($"[UnibridgeTools] Package imported ({present} items): {packagePath}");
        EditorApplication.Exit(0);
    }

    /// <summary>
    /// unitypackage（tar.gz）に入っているアセットの GUID を並べる。
    /// 1件は `&lt;guid&gt;/asset`・`&lt;guid&gt;/asset.meta`・`&lt;guid&gt;/pathname` の組で、
    /// `pathname` を持つディレクトリ名を GUID として拾う
    /// </summary>
    private static Dictionary<string, string> ReadUnityPackageItems(string packagePath)
    {
        // GUID → 包みの中の置き場所（`pathname` の1行目）
        var items = new Dictionary<string, string>();
        using (var file = File.OpenRead(packagePath))
        using (var gz = new System.IO.Compression.GZipStream(file, System.IO.Compression.CompressionMode.Decompress))
        {
            var header = new byte[512];
            while (true)
            {
                if (ReadFully(gz, header) < 512) break;
                if (header.All(b => b == 0)) break;
                string name = Encoding.ASCII.GetString(header, 0, 100).TrimEnd('\0');
                string sizeText = Encoding.ASCII.GetString(header, 124, 12).Trim('\0', ' ');
                long size = string.IsNullOrEmpty(sizeText) ? 0 : Convert.ToInt64(sizeText, 8);
                // "./<guid>/pathname" と "<guid>/pathname" の両方がある
                string trimmed = name.StartsWith("./") ? name.Substring(2) : name;
                int slash = trimmed.IndexOf('/');
                long skip = (size + 511) / 512 * 512;
                if (slash == 32 && trimmed.Substring(slash + 1) == "pathname" && size < 64 * 1024)
                {
                    // 置き場所は短い文字列。読んだ分を読み飛ばしから引く
                    var body = new byte[skip];
                    int got = ReadFully(gz, body);
                    skip -= got;
                    string path = Encoding.UTF8.GetString(body, 0, (int)Math.Min(size, got)).Split('\n')[0].Trim();
                    items[trimmed.Substring(0, slash)] = path;
                }
                // 中身を読み飛ばす（512バイト単位）
                var buf = new byte[81920];
                while (skip > 0)
                {
                    int n = gz.Read(buf, 0, (int)Math.Min(buf.Length, skip));
                    if (n <= 0) break;
                    skip -= n;
                }
            }
        }
        return items;
    }

    private static int ReadFully(Stream s, byte[] buf)
    {
        int total = 0;
        while (total < buf.Length)
        {
            int n = s.Read(buf, total, buf.Length - total);
            if (n <= 0) break;
            total += n;
        }
        return total;
    }

    // =========================================================================
    // 常駐（デーモン）モード
    //
    // Unityの起動と終了に約25秒かかり、そのうち実処理は0.000秒だった
    // （dev/done/phase3-unity-latency-spike/ の実測）。-quit を付けずに
    // 起動しっぱなしにして指示だけを投げることで、この25秒を毎回払わずに済む。
    //
    // 起動: Unity -batchmode -projectPath P
    //         -executeMethod UnibridgeTools.StartDaemon -daemonPort N
    //       （-quit を付けないこと）
    //
    // 【重要】HttpListener は使えない。UnityのMonoでは例外を出さず Start() が
    // 成功するのに実際にはソケットが開かない（/proc/net/tcp にも ss にも
    // エントリが出ず、接続が拒否される）。TcpListener で最小限のHTTPを
    // 自前で喋る。調査で実証済みの制約なので、安易に戻さないこと。
    // =========================================================================

    /// <summary>リクエスト1件あたりの上限。backend側にも別途タイムアウトがある</summary>
    private const int DaemonRequestTimeoutMs = 600000;

    /// <summary>1リクエストで返すログ行数の上限（暴走防止）</summary>
    private const int DaemonMaxLogLines = 200;

    /// <summary>
    /// HTTPのヘッダ・ボディの読み書きに掛ける上限（F1）。
    /// Unityの処理時間ではなくソケットの沈黙に対する上限なので短くてよい。
    /// backendは同じ相手に対して ping を3秒で切るので、それより短くする
    /// </summary>
    private const int DaemonSocketTimeoutMs = 2000;

    /// <summary>
    /// 待ち受けポートの保存先。SessionStateはドメインリロードをまたいで
    /// 生き残るので、リロード後に待ち受けを立て直せる
    /// </summary>
    private const string DaemonSessionKeyPort = "Unibridge.DaemonPort";

    [Serializable]
    private class DaemonRequest
    {
        /// <summary>"DumpHierarchy" または "UnibridgeTools.DumpHierarchy"</summary>
        public string method;
        /// <summary>コマンドラインと同じ形式（["-scenePath", "Assets/x.unity"]）</summary>
        public string[] args;
    }

    [Serializable]
    private class DaemonResponse
    {
        public bool ok;
        public int exitCode;
        public int elapsedMs;
        /// <summary>処理中に出たUnibridgeのログ・警告・エラー</summary>
        public string[] logs;
    }

    /// <summary>受信スレッドからメインスレッドへ渡す1件分の処理</summary>
    private class DaemonWorkItem
    {
        public DaemonRequest request;
        public DaemonResponse response;
        public readonly ManualResetEventSlim done = new ManualResetEventSlim(false);
        /// <summary>メインスレッドが取り出したか（daemonQueue の lock の中で読み書きする）</summary>
        public bool started;
    }

    private static TcpListener daemonListener;
    private static Thread daemonAcceptThread;
    private static volatile bool daemonStopping;
    private static volatile bool daemonShutdownRequested;
    private static readonly Queue<DaemonWorkItem> daemonQueue = new Queue<DaemonWorkItem>();
    private static readonly List<string> daemonCapturedLogs = new List<string>();

    // /status 用。今メインスレッドで動いているメソッドを外から見えるようにする（D19）
    private static volatile string daemonCurrentMethod;
    private static long daemonCurrentStartedAtTicks;

    /// <summary>
    /// Play Mode かどうか。**受信スレッドから Unity API は呼べない**ので、
    /// メインスレッドのポンプが毎tick写しておく（D22）
    /// </summary>
    private static volatile bool daemonPlayModeFlag;

    /// <summary>
    /// Play の細かい状態（"edit" / "entering" / "playing" / "exiting"）と一時停止。画面の Play・Pause の
    /// ボタンの見た目に使う。daemonPlayModeFlag と同じくポンプが写す
    /// </summary>
    private static volatile string daemonPlayState = "edit";
    // プロジェクトの今のビルド対象（EditorUserBuildSettings はメインスレッドで読む）。画面の Upload パネルに出す
    private static volatile string daemonActiveBuildTarget = "";
    private static volatile bool daemonPausedFlag;

    /// <summary>
    /// **メインスレッドが最後に動いた時刻**（`EditorApplication.update` の毎tick）。
    ///
    /// `/ping` と `/status` は受信スレッドが直接答えるので（D19）、
    /// **メインスレッドが完全に止まっていても ok を返し続ける**。
    /// GUIモードの `DisplayDialog` は `EditorApplication.update` ごと止めるため（F22-9）、
    /// 「生きているか」を ping で判定すると必ず取り逃がす。
    ///
    /// 逆に、ドメインリロード中は待ち受け自体が畳まれて ping が接続拒否になるが、
    /// これは異常ではない。**落ちた ping は殺す理由にならず、返る ping は生存の証明にならない。**
    /// だから死活の判定材料はこの1つに寄せる。
    /// </summary>
    private static long daemonLastTickTicks;

    /// <summary>
    /// モーダル脱出の要求（`/escape-modal`）。受信スレッドが立て、メインスレッドに
    /// **常設した**フックが消化する。
    ///
    /// ★載せ先は `EditorApplication.update` では**ない**（F28-1）。
    /// `EditorWindow.MakeModal` の入れ子ループが回すのは
    /// `RetainedMode.UpdateSchedulers()`＝**UIElementsのスケジューラ**だけで、
    /// `Internal_CallUpdateFunctions`（＝`EditorApplication.update`）は回らない。
    /// しかも常駐はその `Internal_CallUpdateFunctions` の中からリクエストを実行するので、
    /// update に載せたフックはモーダル中に**1回も呼ばれない**（実測: 28秒間0回）。
    ///
    /// F22-9が「update が41回回った」と測れたのは `-executeMethod` から
    /// `ShowModal` を呼んだからで、**production の呼ばれ方とは違っていた**。
    ///
    /// 「**先に**仕掛けておく」条件だけは変わらない。開いてからでは間に合わない。
    /// </summary>
    private static volatile bool daemonEscapeRequested;
    private static volatile string daemonEscapeResult;
    private static readonly ManualResetEventSlim daemonEscapeDone = new ManualResetEventSlim(false);

    /// <summary>
    /// 脱出フックを載せている `VisualElement`（どれかの `EditorWindow` の `rootVisualElement`）。
    /// **どの窓でもよい。** `UpdateSchedulers` は全パネルのスケジュールを進めるので、
    /// 載せ先とモーダルが別の窓でも動く。閉じられたら（`panel == null`）張り直す
    /// </summary>
    private static VisualElement daemonEscapeHost;
    private static IVisualElementScheduledItem daemonEscapeSchedule;

    /// <summary>脱出フックの実行間隔（ミリ秒）</summary>
    private const int DaemonEscapePollMs = 200;

    /// <summary>
    /// **手が空いていたときに開いていた**ウィンドウのinstanceID。
    /// 脱出はこの差分だけを閉じる＝「詰まっている最中に増えた窓」だけを閉じる。
    ///
    /// モーダルかどうかを内部API（`ContainerWindow.m_ShowMode` 等）で判定しないのは、
    /// 反射がUnityのバージョン更新で黙って壊れるため（F22-11と同じ理由）。
    /// 差分で見れば型名も内部APIも要らず、どのツールが何を出しても同じ扱いになる
    /// </summary>
    private static readonly HashSet<int> daemonIdleWindowIds = new HashSet<int>();
    private static long daemonIdleSnapshotTicks;

    /// <summary>アイドル時のウィンドウ一覧を取り直す間隔。全走査は安くないので間引く</summary>
    private const int DaemonIdleSnapshotIntervalMs = 2000;

    /// <summary>`/escape-modal` が常設フックの実行を待つ上限</summary>
    private const int DaemonEscapeWaitMs = 5000;

    /// <summary>
    /// ポンプが再入したかどうか。`ShowModal` の入れ子ループから
    /// `PumpDaemonQueue` がもう一度呼ばれるため（GUIモードでのみ起きる）
    /// </summary>
    private static bool daemonPumpBusy;

    /// <summary>
    /// 未保存の変更を抱えているシーンの名前（無ければ null）。
    /// **受信スレッドから Unity API は呼べない**のでポンプが写す（`daemonPlayModeFlag` と同じ）。
    ///
    /// 常駐は9経路で勝手に落ちる（ファイル書き換え・git pull・VPM・アイドル…）。
    /// 落とす前に「何を捨てるのか」を言えるようにしておく。
    /// **ただし `isDirty` は False でも未保存の変更は在りうる**（NDMFのbake後がそれ。
    /// このファイル冒頭のコメント参照）。だから名前が出ないことを「安全」の根拠にしない
    /// </summary>
    private static volatile string daemonDirtyScenesFlag;
    /// <summary>未保存のシーンのパス（改行区切り）。ファイルに保存されていないシーンは入らない</summary>
    private static volatile string daemonDirtyScenePathsFlag;
    private static long daemonDirtyScanTicks;

    /// <summary>未保存シーンの走査間隔。毎tick文字列を作らないための間引き</summary>
    private const int DaemonDirtyScanIntervalMs = 2000;

    /// <summary>
    /// 常駐の入口。-executeMethod で呼ばれる（-quit は付けない）。
    /// </summary>
    public static void StartDaemon()
    {
        int port;
        if (!int.TryParse(GetArg("-daemonPort"), out port) || port <= 0)
        {
            Debug.LogError("[UnibridgeDaemon] -daemonPort not specified");
            EditorApplication.Exit(1);
            return;
        }
        StartListening(port);
    }

    /// <summary>常駐の間だけ「既定の Inspector を IMGUI で描く」にしたか（終わるときに戻す）</summary>
    private const string ImguiDefaultInspectorKey = "Unibridge.ImguiDefaultInspector";

    /// <summary>
    /// ★独自の Inspector を持たないコンポーネント（Graphic Raycaster・Canvas Group など）は、Unity 2022 では
    ///   UI Toolkit の既定の Inspector で描かれ、その欄（PropertyField）は画面の更新の回で値に結び付けてから
    ///   作られる。画面の無い常駐では作られず、見出しだけで中身が空だった。常駐の間だけ、Unity の設定
    ///   「既定の Inspector を IMGUI で描く」をオンにする（中身は同じ欄。本物の Unity でも選べる設定）。
    ///   ProjectSettings に残さないよう、終わるとき（と次に起きたとき）に元に戻す
    /// </summary>
    /// <summary>EditorSettings.inspectorUseIMGUIDefaultInspector（2022.3 では公開されていないので引く）</summary>
    private static System.Reflection.PropertyInfo ImguiDefaultInspectorProperty() =>
        typeof(EditorSettings).GetProperty("inspectorUseIMGUIDefaultInspector",
            System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic);

    private static void UseImguiDefaultInspector()
    {
        try
        {
            var prop = ImguiDefaultInspectorProperty();
            if (prop == null || !prop.CanWrite) return;
            if (prop.GetValue(null) is bool on && on) return;
            prop.SetValue(null, true);
            ClearEditorSettingsDirty();
            SessionState.SetBool(ImguiDefaultInspectorKey, true);
            EditorApplication.quitting -= RestoreDefaultInspectorSetting;
            EditorApplication.quitting += RestoreDefaultInspectorSetting;
        }
        catch (Exception e)
        {
            Debug.LogWarning($"[UnibridgeDaemon] 既定の Inspector を IMGUI にできませんでした: {e.Message}");
        }
    }

    private static void RestoreDefaultInspectorSetting()
    {
        if (!SessionState.GetBool(ImguiDefaultInspectorKey, false)) return;
        try { ImguiDefaultInspectorProperty()?.SetValue(null, false); } catch { }
        ClearEditorSettingsDirty();
        SessionState.EraseBool(ImguiDefaultInspectorKey);
    }

    /// <summary>
    /// ★EditorSettings に付いた「変わった」の印を消す。設定を変えると印が付き、Unity は終わるときに
    ///   EditorSettings.asset を書き直した（値は戻しても、新しい版の形で全部書き直して大きな差分が出た）
    /// </summary>
    private static void ClearEditorSettingsDirty()
    {
        try
        {
            UnityEngine.Object o = Unsupported.GetSerializedAssetInterfaceSingleton("EditorSettings");
            if (o != null) EditorUtility.ClearDirty(o);
        }
        catch (Exception e)
        {
            Debug.LogWarning($"[UnibridgeDaemon] EditorSettings の印を消せませんでした: {e.Message}");
        }
    }

    /// <summary>
    /// ドメインリロード（スクリプト再コンパイル等）で待ち受けとメインスレッドの
    /// ポンプは失われるが、プロセス自体は生き残る。放置すると2GBを抱えたまま
    /// 一切応答しないゾンビになるため、SessionStateに残したポートで復帰する。
    /// 復帰に失敗した場合はプロセスを終了させる（無反応で残るよりましで、
    /// backend側が起動し直せる）。
    /// </summary>
    [InitializeOnLoadMethod]
    private static void ReviveDaemonAfterDomainReload()
    {
        int port = SessionState.GetInt(DaemonSessionKeyPort, 0);
        if (port <= 0) return;
        Debug.Log($"[UnibridgeDaemon] ドメインリロードを検知したため待ち受けを再開します (port={port})");
        StartListening(port);
    }

    private static void StartListening(int port)
    {
        UseImguiDefaultInspector();
        if (daemonListener != null) return;

        // batch では、ツールが窓を開こうとすると常駐ごと落ちる。先に仮の窓の仕組みを差し込む
        // （ドメインリロードで差し込みは消えるので、待ち受けをやり直すここで毎回）
        if (Application.isBatchMode)
        {
            string virtualErr = EnsureVirtualWindows();
            if (virtualErr != null)
                Debug.LogWarning($"[UnibridgeDaemon] 仮の窓を使えません（ツールの窓は GUI モードでだけ扱えます）: {virtualErr}");
            // 保存した時点を「変更なし」の基準にする（直後の見直しで印を立て直さない）
            EditorSceneManager.sceneSaved -= ResetSceneChangeSignature;
            EditorSceneManager.sceneSaved += ResetSceneChangeSignature;
        }
        else
        {
            // GUI では確認ダイアログだけを横取りして画面で答える（本物のダイアログは画面から答えられない）
            string dialogErr = EnsureGuiDialogPatched();
            if (dialogErr != null)
                Debug.LogWarning($"[UnibridgeDaemon] 確認ダイアログを画面に出せません（Unity 側に出ます）: {dialogErr}");
        }
        // 誰がシーンに未保存の印を付けたかを残す（ツールが勝手に付けることがある）
        EditorSceneManager.sceneDirtied -= LogSceneDirtied;
        EditorSceneManager.sceneDirtied += LogSceneDirtied;

        try
        {
            daemonListener = new TcpListener(IPAddress.Loopback, port);
            daemonListener.Start();
        }
        catch (Exception e)
        {
            daemonListener = null;
            Debug.LogError($"[UnibridgeDaemon] Failed to start listening (port={port}): {e}");
            SessionState.SetInt(DaemonSessionKeyPort, 0);
            EditorApplication.Exit(1);
            return;
        }

        daemonStopping = false;
        daemonShutdownRequested = false;
        SessionState.SetInt(DaemonSessionKeyPort, port);

        // ドメインリロードの直前に待ち受けを畳んでポートを解放する。
        // 畳まないとリロード後の再バインドが「使用中」で失敗する
        AssemblyReloadEvents.beforeAssemblyReload -= StopListening;
        AssemblyReloadEvents.beforeAssemblyReload += StopListening;

        // バッチモードでも EditorApplication.update は回る（調査で12000ティック確認済み）。
        // Unity APIはメインスレッド前提なので、受信スレッドからここへ処理を渡す
        // **モーダル脱出のフックはポンプより先に、必ずここで張る。**
        // ブロックしてから仕掛けることはできない（F22-9）。だから常駐が立ち上がる
        // 時点で常設し、以後外さない。
        //
        // update 側は「手が空いているときの窓一覧を控える」ためのもので、
        // **モーダル中に動くのはUIElementsのスケジューラに載せたほうだけ**（F28-1）。
        // 載せ先の窓はここではまだ無いかもしれないので、update から張り直す
        EditorApplication.update -= PumpModalEscape;
        EditorApplication.update += PumpModalEscape;

        EditorApplication.update -= PumpDaemonQueue;
        EditorApplication.update += PumpDaemonQueue;

        // 外のファイルの見張りは backend（Node の fs.watch）が持つ（Unity の中の見張りは知らせが 17〜25 秒遅れた）。
        // 読み込みは RefreshAssets で、何か取り込めば画面を描き直させる
        // 環境光を起動の時点で作り始める（最初の1枚の色味が違わないように）
        try { DynamicGI.UpdateEnvironment(); } catch (Exception) { }

        daemonAcceptThread = new Thread(DaemonAcceptLoop)
        {
            IsBackground = true,
            Name = "UnibridgeDaemon",
        };
        daemonAcceptThread.Start();

        Debug.Log($"[UnibridgeDaemon] READY port={port}");
    }

    // 外で書き換えたファイルの読み込みの印（backend の見張り → RefreshAssets で何か取り込んだら増やす。
    // /status の outsideRefreshes。増えたら backend が Scene の配信を描き直す）
    private static long lastRequestEndedTicks;
    private static int outsideRefreshes;

    private static void StopListening()
    {
        daemonStopping = true;
        try { if (daemonListener != null) daemonListener.Stop(); } catch { }
        daemonListener = null;
    }

    /// <summary>
    /// 待ち受けループ。**接続の処理はここでやらない**（findings.md F1）。
    ///
    /// 以前はこのループの中で HandleDaemonClient を直に呼んでいた。そのため、
    /// 接続だけして何も送ってこないクライアントが1本いるだけで、1バイトずつの
    /// ヘッダ読みが永久にブロックし、待ち受けごと止まった。止まると backend の
    /// 3秒 ping が外れ、**処理中の Unity が SIGKILL される**。
    ///
    /// 対策は2つ重ねてある:
    ///   1. 接続ごとにスレッドを分け、1本が詰まっても accept は回り続ける
    ///   2. ソケットに受信・送信のタイムアウトを設定し、詰まった1本も必ず死ぬ
    ///
    /// 実際のUnityの処理はメインスレッドのポンプが1件ずつ捌くので、
    /// 並行に受けても作業が重なることはない。
    /// </summary>
    private static void DaemonAcceptLoop()
    {
        while (!daemonStopping)
        {
            TcpClient client;
            try
            {
                client = daemonListener.AcceptTcpClient();
            }
            catch
            {
                // Stop() による正常な打ち切り。ループを抜ける
                break;
            }

            var worker = new Thread(() => HandleDaemonClientSafe(client))
            {
                IsBackground = true,
                Name = "UnibridgeDaemonClient",
            };
            worker.Start();
        }
    }

    /// <summary>
    /// 手組みのJSONに文字列を埋めるための最小限のエスケープ。
    /// method はリクエストのボディ由来＝外から来た文字列なので、
    /// ディスパッチ表に無い名前でもJSONを壊さないようにする
    /// </summary>
    private static string EscapeJson(string value)
    {
        if (string.IsNullOrEmpty(value)) return "";
        var sb = new StringBuilder(value.Length + 8);
        foreach (char c in value)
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
        return sb.ToString();
    }

    private static void HandleDaemonClientSafe(TcpClient client)
    {
        try
        {
            HandleDaemonClient(client);
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeDaemon] Request handling failed: {e}");
        }
        finally
        {
            try { client.Close(); } catch { }
        }
    }

    private static void HandleDaemonClient(TcpClient client)
    {
        client.NoDelay = true;

        // 黙り込んだ接続を必ず殺す（F1）。ヘッダとボディの読み書きにだけ効き、
        // Unity側の処理時間には掛からない（処理待ちは done.Wait 側で数える）
        client.ReceiveTimeout = DaemonSocketTimeoutMs;
        client.SendTimeout = DaemonSocketTimeoutMs;

        NetworkStream stream = client.GetStream();

        // リクエスト行とヘッダを \r\n\r\n まで読む（ヘッダはASCIIなので1バイトずつで足りる）
        var header = new StringBuilder();
        var one = new byte[1];
        while (!(header.Length >= 4
                 && header[header.Length - 4] == '\r' && header[header.Length - 3] == '\n'
                 && header[header.Length - 2] == '\r' && header[header.Length - 1] == '\n'))
        {
            int n = stream.Read(one, 0, 1);
            if (n <= 0) return; // 切断された
            header.Append((char)one[0]);
            if (header.Length > 16384) throw new UnibridgeError("tools.http_header_too_large", $"HTTP header is too large");
        }

        string[] lines = header.ToString().Split(new[] { "\r\n" }, StringSplitOptions.None);
        string[] requestLine = lines.Length > 0 ? lines[0].Split(' ') : new string[0];
        string path = requestLine.Length > 1 ? requestLine[1] : "/";
        int query = path.IndexOf('?');
        if (query >= 0) path = path.Substring(0, query);

        int contentLength = 0;
        foreach (string line in lines)
        {
            if (line.StartsWith("Content-Length:", StringComparison.OrdinalIgnoreCase))
                int.TryParse(line.Substring("Content-Length:".Length).Trim(), out contentLength);
        }

        string body = "";
        if (contentLength > 0)
        {
            var buf = new byte[contentLength];
            int read = 0;
            while (read < contentLength)
            {
                int n = stream.Read(buf, read, contentLength - read);
                if (n <= 0) break;
                read += n;
            }
            body = Encoding.UTF8.GetString(buf, 0, read);
        }

        switch (path)
        {
            case "/ping":
                // 自分のプロセスIDを返す。Linuxでは xvfb-run 経由で起動され、
                // さらにUnityが自前でsetsid()するため、backendがspawnで得たpidからは
                // Unity本体を辿れない（プロセスグループごとkillしても届かない）。
                // 強制終了と死活監視の対象を確実にするために本人に名乗らせる
                WriteHttpJson(stream, $"{{\"ok\":true,\"pid\":{System.Diagnostics.Process.GetCurrentProcess().Id}}}");
                return;

            case "/status":
                // メインスレッドを一切経由しない（D19）。
                // 「Unityは生きているが長い処理の最中である」ことを、
                // 処理そのものを待たずに答えられる必要がある。
                // これが無いと backend は「無反応」と「時間の掛かる作業中」を
                // 区別できず、動いている Unity を殺してしまう
                {
                    string running = daemonCurrentMethod;
                    long startedTicks = Interlocked.Read(ref daemonCurrentStartedAtTicks);
                    int elapsedMs = running == null || startedTicks == 0
                        ? 0
                        : (int)((DateTime.UtcNow.Ticks - startedTicks) / TimeSpan.TicksPerMillisecond);
                    int queued;
                    lock (daemonQueue) queued = daemonQueue.Count;

                    string methodJson = running == null ? "null" : "\"" + EscapeJson(running) + "\"";
                    WriteHttpJson(stream,
                        "{\"ok\":true"
                        + ",\"pid\":" + System.Diagnostics.Process.GetCurrentProcess().Id
                        + ",\"busy\":" + (running != null ? "true" : "false")
                        + ",\"method\":" + methodJson
                        + ",\"elapsedMs\":" + elapsedMs
                        + ",\"queued\":" + queued
                        // Play Mode に入ったままだと、以降の編集系メソッドが
                        // 「実行はできるが保存されない」形で無意味になる（D22）。
                        // 外から見えないと原因不明の不具合になるので必ず出す
                        + ",\"playMode\":" + (daemonPlayModeFlag ? "true" : "false")
                        + ",\"playState\":\"" + daemonPlayState + "\""
                        + ",\"paused\":" + (daemonPausedFlag ? "true" : "false")
                        + ",\"activeBuildTarget\":\"" + EscapeJson(daemonActiveBuildTarget) + "\""
                        // NDMF（Modular Avatar など）のプレビューが組み上がっているか（none / ready / building）。
                        // backend は撮る前にこれが building でなくなるのを待つ
                        + ",\"ndmfPreview\":\"" + ndmfPreviewState + "\""
                        // モーダルの入れ子ループの中に居るか。居れば窓の一覧・撮影・入力だけは
                        // 通る（`PumpModalPassthrough`）。backend はこれを見て直列化を飛ばす
                        + ",\"inModal\":" + (DaemonInModal() ? "true" : "false")
                        // 横取りした DisplayDialog が開いていれば、その題・文・ボタン（無ければ null）
                        + ",\"dialog\":" + (UnibridgeDialogWindow.currentJson ?? "null")
                        // **死活判定はこれで行う（pingでもbusyでもなく）。**
                        // メインスレッドが最後に回ってから何ミリ秒経ったか。
                        // 0 はまだ1度も回っていない（起動直後）を表す
                        + ",\"lastTickAgoMs\":" + LastTickAgoMs()
                        // 外で変わったファイルを読み込んだ回数（増えたら backend が Scene の配信を描き直す）
                        + ",\"outsideRefreshes\":" + Interlocked.CompareExchange(ref outsideRefreshes, 0, 0)
                        // 常駐を落とす前に「何を捨てるか」を言うための材料（L3 / 7.2.3）。
                        // **False を「安全」の根拠にしてはいけない**（NDMFのbake後は
                        // 変更がシーンに出ていても isDirty が False のまま）
                        + ",\"dirtyScenes\":" + (daemonDirtyScenesFlag == null
                            ? "null"
                            : "\"" + EscapeJson(daemonDirtyScenesFlag) + "\"")
                        // 改行区切り。モードを切り替える前に画面から保存するため
                        + ",\"dirtyScenePaths\":" + (daemonDirtyScenePathsFlag == null
                            ? "null"
                            : "\"" + EscapeJson(daemonDirtyScenePathsFlag) + "\"")
                        + "}");
                }
                return;

            case "/answer-dialog":
                // 画面のダイアログで押されたボタン。**メインスレッドを待たない**（/escape-modal と同じ理由）。
                // 番号を置くだけで、入れ子ループの中の常設フック（PumpModalEscape）が拾って閉じる
                {
                    var m = System.Text.RegularExpressions.Regex.Match(body ?? "", "\"index\"\\s*:\\s*(\\d+)");
                    bool open = UnibridgeDialogWindow.currentJson != null;
                    if (m.Success && open) UnibridgeDialogWindow.RequestAnswer(int.Parse(m.Groups[1].Value));
                    WriteHttpJson(stream, "{\"ok\":" + (m.Success && open ? "true" : "false") + "}");
                }
                return;

            case "/escape-modal":
                // **メインスレッドを待たない経路**（`/ping` `/status` と同じ理由＝D19）。
                // 詰まっているのはメインスレッドそのものなので、キューに積んだら永久に返らない。
                // フラグだけ立てて、常設フックが消化するのを待つ
                {
                    daemonEscapeDone.Reset();
                    daemonEscapeResult = null;
                    daemonEscapeRequested = true;
                    if (daemonEscapeDone.Wait(DaemonEscapeWaitMs) && daemonEscapeResult != null)
                    {
                        WriteHttpJson(stream, daemonEscapeResult);
                    }
                    else
                    {
                        daemonEscapeRequested = false;
                        // **待ちぼうけ自体が答えになる。** フックが動かない＝
                        // `EditorApplication.update` が回っていない＝`DisplayDialog` の類で、
                        // Unityの中からは絶対に復旧できない（F22-9）。backendは強制終了へ進む
                        WriteHttpJson(stream,
                            "{\"ok\":false,\"closed\":0,\"reason\":\"main-thread-not-ticking\"}");
                    }
                }
                return;

            case "/shutdown":
                WriteHttpJson(stream, "{\"ok\":true}");
                // レスポンスを確実に送り切ってから終了フラグを立てる。
                // 実際の Exit はメインスレッド（ポンプ）で行う
                try { client.Close(); } catch { }
                daemonShutdownRequested = true;
                return;

            case "/run":
                WriteHttpJson(stream, JsonUtility.ToJson(RunOnMainThread(body)));
                return;

            case "/preview-stream":
                // Scene・Game の配信用につなぎっぱなしにする（UnibridgeFrameStream.cs）
                HandleFrameStream(client, stream);
                return;

            default:
                WriteHttpJson(stream, "{\"ok\":false,\"error\":\"unknown path\"}", "404 Not Found");
                return;
        }
    }

    /// <summary>リクエストをメインスレッドのキューに積み、完了を待つ</summary>
    private static DaemonResponse RunOnMainThread(string body)
    {
        DaemonRequest request;
        try
        {
            request = JsonUtility.FromJson<DaemonRequest>(body);
        }
        catch (Exception e)
        {
            return new DaemonResponse
            {
                ok = false,
                exitCode = 1,
                logs = new[] { $"[UnibridgeDaemon] {UnibridgeError.Text("tools.daemon_request_invalid", $"Could not parse the request JSON: {e.Message}", "detail", e.Message)}" },
            };
        }

        if (request == null || string.IsNullOrEmpty(request.method))
        {
            return new DaemonResponse
            {
                ok = false,
                exitCode = 1,
                logs = new[] { $"[UnibridgeDaemon] {UnibridgeError.Text("tools.daemon_method_missing", $"No method was given")}" },
            };
        }

        var item = new DaemonWorkItem { request = request };
        lock (daemonQueue) daemonQueue.Enqueue(item);

        if (!item.done.Wait(DaemonRequestTimeoutMs))
        {
            // ★時間切れの要求が列に残り、backend が諦めたあとで走っていた（2026-11-15）。
            //   まだ始まっていなければ列から抜く（始まっていれば止められないので、そのまま終わらせる）
            lock (daemonQueue)
            {
                if (!item.started)
                {
                    DaemonWorkItem[] rest = daemonQueue.ToArray();
                    daemonQueue.Clear();
                    foreach (DaemonWorkItem w in rest)
                        if (w != item) daemonQueue.Enqueue(w);
                }
            }
            return new DaemonResponse
            {
                ok = false,
                exitCode = 1,
                elapsedMs = DaemonRequestTimeoutMs,
                logs = new[] { $"[UnibridgeDaemon] {UnibridgeError.Text("tools.daemon_timeout", $"{request.method} timed out ({DaemonRequestTimeoutMs} ms)", "method", request.method, "ms", DaemonRequestTimeoutMs)}" },
            };
        }

        return item.response;
    }

    /// <summary>
    /// メインスレッドが最後に回ってからの経過ミリ秒。まだ1度も回っていなければ -1。
    /// **受信スレッドから呼ばれる**ので Unity API は触らない
    /// </summary>
    private static long LastTickAgoMs()
    {
        long ticks = Interlocked.Read(ref daemonLastTickTicks);
        if (ticks == 0) return -1;
        return (DateTime.UtcNow.Ticks - ticks) / TimeSpan.TicksPerMillisecond;
    }

    /// <summary>
    /// 脱出フックをUIElementsのスケジューラへ載せ直す（F28-2）。
    ///
    /// **モーダル中に動く経路はこれだけ。** `EditorApplication.update` は
    /// 入れ子ループから再入しないので、update に載せたものは呼ばれない。
    /// 載せ先はどの `EditorWindow` でもよく（`UpdateSchedulers` は全パネルを進める）、
    /// その窓が閉じられたら次の窓へ張り直す。
    ///
    /// batchモードには窓が無いので何も起きない。それでよい
    /// （batchの `DisplayDialog` は即座に否定側を返すので固まらない＝F13）
    /// </summary>
    private static void EnsureModalEscapeSchedule()
    {
        if (daemonEscapeHost != null && daemonEscapeHost.panel != null && daemonEscapeSchedule != null)
        {
            return;
        }

        daemonEscapeHost = null;
        daemonEscapeSchedule = null;

        foreach (var w in Resources.FindObjectsOfTypeAll<EditorWindow>())
        {
            if (w == null) continue;
            VisualElement root;
            try
            {
                root = w.rootVisualElement;
            }
            catch
            {
                continue;
            }
            if (root == null || root.panel == null) continue;

            daemonEscapeHost = root;
            daemonEscapeSchedule = root.schedule.Execute(PumpModalEscape).Every(DaemonEscapePollMs);
            Debug.Log("[UnibridgeDaemon] モーダル脱出フックを " + w.GetType().Name
                      + " のスケジューラに載せました");
            return;
        }
    }

    /// <summary>
    /// 未保存の変更を抱えているシーンの名前をまとめる。無ければ null。
    /// メインスレッドからのみ呼ぶ
    /// </summary>
    /// <summary>シーンごとの「変更の合計」の前回値（シーンの handle → 値）</summary>
    private static readonly Dictionary<int, long> sceneChangeSignatures = new Dictionary<int, long>();

    /// <summary>
    /// ★batch では Undo が働かず、Undo を通した変更（Inspector の編集、ツールの
    ///   `Undo.RecordObject` や `SerializedObject.ApplyModifiedProperties`）でもシーンに
    ///   未保存の印が立たない（実測: isDirty は False のまま。立つのは SetDirty だけ）。
    ///   印が無いと、常駐を止めたときに変更が黙って消える（Inspector で変えた名前が、モードの
    ///   切り替えで消えた）。その口はエンジン本体にあって差し込めない。
    ///   代わりにオブジェクトごとの変更回数（`EditorUtility.GetDirtyCount`。値が変わったときだけ
    ///   増える）の合計と数を見て、前回から変わっていれば印を立てる
    /// </summary>
    private static void MarkChangedScenesDirty()
    {
        if (EditorApplication.isPlayingOrWillChangePlaymode) return;
        var seen = new HashSet<int>();
        int count = UnityEngine.SceneManagement.SceneManager.sceneCount;
        for (int i = 0; i < count; i++)
        {
            var sc = UnityEngine.SceneManagement.SceneManager.GetSceneAt(i);
            // Assets の下のシーンだけを見る。名前の無いシーンは保存できず、NDMF のプレビューの
            // シーン（Packages/nadena.dev.ndmf/Runtime/___NDMF Preview___.unity）に印を付けると、
            // 止める前の保存でパッケージのファイルを書き換えかねなかった
            if (!sc.IsValid() || !sc.isLoaded || !IsProjectScene(sc)) continue;
            seen.Add(sc.handle);
            long sig = SceneChangeSignature(sc);
            bool known = sceneChangeSignatures.TryGetValue(sc.handle, out long before);
            // ★変わっていなくても毎回（2秒おき）物ごとの回数を数え直し、シーンを2回たどっていた。
            //   合計（sig）が変わったときだけ数える（2026-11-15）
            Dictionary<int, int> nowCounts = !known || before != sig ? SceneChangeCounts(sc) : null;
            if (known && before != sig && !sc.isDirty)
            {
                string real = RealSceneChanges(sc, out string countOnly, nowCounts);
                if (real != null)
                {
                    EditorSceneManager.MarkSceneDirty(sc);
                    Debug.Log($"[UnibridgeDaemon] {sc.name} が書き換わったので、未保存の印を立てました: {real}");
                }
                else if (countOnly != null && sceneCountOnlyLogged.Add(sc.handle))
                {
                    Debug.Log($"[UnibridgeDaemon] {sc.name} は変更回数だけが増え、中身は保存した時と同じなので印を立てません: {countOnly}");
                }
            }
            // 初めて見たシーン（開いた直後）は、今の中身を「保存した時」とみなす。
            // 未保存の印が付いたまま初めて見た（ドメインリロードの後など）ときは、控えを保存した時として使わない
            if (!known)
            {
                RememberSceneContents(sc);
                if (sc.isDirty) sceneSnapshotIsSaved.Remove(sc.handle); else sceneSnapshotIsSaved.Add(sc.handle);
            }
            sceneChangeSignatures[sc.handle] = sig;
            if (nowCounts != null) sceneChangeCounts[sc.handle] = nowCounts;
        }
        foreach (int h in sceneChangeSignatures.Keys.Where(h => !seen.Contains(h)).ToList())
        {
            sceneChangeSignatures.Remove(h);
            sceneContentHashes.Remove(h);
            sceneSnapshotIsSaved.Remove(h);
            sceneContentCounts.Remove(h);
            sceneChangeCounts.Remove(h);
        }
    }

    /// <summary>
    /// ★実例: VRChat SDK の VRC Avatar Descriptor の Inspector は、初めて描いたときに
    ///   「Humanoid に変わった」と判断して SetDirty する（VRCAvatarDescriptorEditor3.cs）。
    ///   本物の Unity でも同じく「*」が付く。こちらの見直しの誤りと区別できるよう名指しで残す
    /// </summary>
    /// <summary>このプロジェクトのシーンか（Assets の下に保存されている）</summary>
    private static bool IsProjectScene(UnityEngine.SceneManagement.Scene scene) =>
        !string.IsNullOrEmpty(scene.path) && scene.path.StartsWith("Assets/");

    private static System.Reflection.MethodInfo refreshInspectors;

    /// <summary>開いている Inspector の編集画面を作り直す（InspectorWindow.RefreshInspectors。公開されていないので名前で引く）</summary>
    private static void RefreshAllInspectors()
    {
        try
        {
            if (refreshInspectors == null)
            {
                Type inspector = typeof(EditorWindow).Assembly.GetType("UnityEditor.InspectorWindow");
                refreshInspectors = inspector?.GetMethod("RefreshInspectors",
                    System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Public);
            }
            if (refreshInspectors != null) refreshInspectors.Invoke(null, null);
            else ActiveEditorTracker.sharedTracker.ForceRebuild();
        }
        catch (Exception e)
        {
            Debug.LogWarning($"[UnibridgeDaemon] Inspector を作り直せませんでした: {e.Message}");
        }
    }

    private static void LogSceneDirtied(UnityEngine.SceneManagement.Scene scene)
    {
        if (!IsProjectScene(scene)) return;
        // 呼び出し元の上の方だけ（Unity 自身の枠は飛ばす）
        string[] frames = StackTraceUtility.ExtractStackTrace().Split('\n');
        string caller = string.Join(" <- ", frames
            .Where(f => f.Length > 0 && !f.StartsWith("UnityEditor.SceneManagement") && !f.StartsWith("UnityEngine.StackTraceUtility") && !f.Contains("LogSceneDirtied"))
            .Take(3));
        Debug.Log($"[UnibridgeDaemon] 未保存の印が付きました: {scene.name} <- {caller}");
        // ★Inspector を描いただけで印を付けるエディターがある（VRChat SDK の Avatar Descriptor は、
        //   初めて描いたときに中身を変えずに SetDirty する）。根を選ぶだけで「Salt*」が付き、
        //   保存すると触っていない変更を書いたように見えた（2026-11-17、tofu の salt-avatar）。
        //   Inspector を描く途中で付いた印だけ、描き終わってから中身を保存した時と比べ、同じなら外す
        if (Application.isBatchMode && frames.Any(f => f.Contains("OnInspectorGUI") || f.Contains("InspectorElement")))
        {
            int handle = scene.handle;
            string who = caller;
            EditorApplication.delayCall += () => ClearDirtyIfUnchanged(handle, who);
        }
    }

    /// <summary>中身を控えた時にシーンが保存した状態だったもの（控えを「保存した時」として使ってよいもの）</summary>
    private static readonly HashSet<int> sceneSnapshotIsSaved = new HashSet<int>();

    /// <summary>
    /// シーンの中身が、保存した時の控えと全部同じか。控えが無い・保存した状態で取っていないときは false。
    /// 変更回数が控えた時と同じ物は読み直さない
    /// </summary>
    private static bool SceneMatchesSaved(UnityEngine.SceneManagement.Scene scene, out string differs)
    {
        differs = null;
        if (!sceneSnapshotIsSaved.Contains(scene.handle)
            || !sceneContentHashes.TryGetValue(scene.handle, out var saved)
            || !sceneContentCounts.TryGetValue(scene.handle, out var savedCounts))
        {
            differs = "保存した時の控えが無い";
            return false;
        }
        var seen = new HashSet<int>();
        foreach (GameObject root in scene.GetRootGameObjects())
        {
            foreach (Transform t in root.GetComponentsInChildren<Transform>(true))
            {
                GameObject go = t.gameObject;
                if ((go.hideFlags & HideFlags.DontSaveInEditor) != 0) continue;
                var objs = new List<UnityEngine.Object> { go };
                foreach (Component c in go.GetComponents<Component>()) if (c != null) objs.Add(c);
                foreach (var o in objs)
                {
                    int id = o.GetInstanceID();
                    seen.Add(id);
                    string label = o is Component comp ? $"{comp.gameObject.name}/{comp.GetType().Name}" : $"{o.name}/GameObject";
                    if (!saved.TryGetValue(id, out int h)) { differs = label + "(増えた)"; return false; }
                    if (savedCounts.TryGetValue(id, out int n) && n == EditorUtility.GetDirtyCount(o)) continue;
                    if (ContentHash(o) != h) { differs = label; return false; }
                }
            }
        }
        if (saved.Keys.Any(k => !seen.Contains(k))) { differs = "消えた物がある"; return false; }
        return true;
    }

    private static System.Reflection.MethodInfo clearSceneDirtiness;

    /// <summary>
    /// Inspector を描く途中で付いた印を、中身が保存した時と同じなら外す。
    /// 外す口（EditorSceneManager.ClearSceneDirtiness）は internal なので、無い版では何もしない
    /// （印が残るだけで、中身は失わない）
    /// </summary>
    private static void ClearDirtyIfUnchanged(int handle, string who)
    {
        try
        {
            UnityEngine.SceneManagement.Scene scene = default;
            int count = UnityEngine.SceneManagement.SceneManager.sceneCount;
            for (int i = 0; i < count; i++)
            {
                var sc = UnityEngine.SceneManagement.SceneManager.GetSceneAt(i);
                if (sc.handle == handle) { scene = sc; break; }
            }
            if (!scene.IsValid() || !scene.isLoaded || !scene.isDirty) return;
            if (!SceneMatchesSaved(scene, out string differs))
            {
                Debug.Log($"[UnibridgeDaemon] {scene.name} の印は残します（保存した時と違う: {differs}）");
                return;
            }
            if (clearSceneDirtiness == null)
                clearSceneDirtiness = typeof(EditorSceneManager).GetMethod("ClearSceneDirtiness",
                    System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Public,
                    null, new[] { typeof(UnityEngine.SceneManagement.Scene) }, null);
            if (clearSceneDirtiness == null)
            {
                Debug.Log($"[UnibridgeDaemon] {scene.name} は中身が保存した時と同じですが、この Unity では印を外せません");
                return;
            }
            clearSceneDirtiness.Invoke(null, new object[] { scene });
            if (scene.isDirty) return;
            sceneChangeCounts[handle] = SceneChangeCounts(scene);
            sceneChangeSignatures[handle] = SceneChangeSignature(scene);
            daemonDirtyScenesFlag = CollectDirtyScenes();
            daemonDirtyScenePathsFlag = CollectDirtyScenePaths();
            Debug.Log($"[UnibridgeDaemon] {scene.name} は Inspector を描いただけで印が付き、中身は保存した時と同じなので印を外しました <- {who}");
        }
        catch (Exception e)
        {
            Debug.LogWarning($"[UnibridgeDaemon] 未保存の印を見直せませんでした: {e.Message}");
        }
    }

    /// <summary>シーンごとの、物ごとの変更回数（何が変わったかをログに名指しするため）</summary>
    private static readonly Dictionary<int, Dictionary<int, int>> sceneChangeCounts = new Dictionary<int, Dictionary<int, int>>();

    private static Dictionary<int, int> SceneChangeCounts(UnityEngine.SceneManagement.Scene scene)
    {
        var counts = new Dictionary<int, int>();
        foreach (GameObject root in scene.GetRootGameObjects())
        {
            foreach (Transform t in root.GetComponentsInChildren<Transform>(true))
            {
                GameObject go = t.gameObject;
                if ((go.hideFlags & HideFlags.DontSaveInEditor) != 0) continue;
                counts[go.GetInstanceID()] = EditorUtility.GetDirtyCount(go);
                foreach (Component c in go.GetComponents<Component>())
                    if (c != null) counts[c.GetInstanceID()] = EditorUtility.GetDirtyCount(c);
            }
        }
        return counts;
    }

    /// <summary>前回から変更回数が増えた物（最大10件）を「GameObject名/型」で並べる</summary>
    private static string DescribeSceneChanges(UnityEngine.SceneManagement.Scene scene)
    {
        if (!sceneChangeCounts.TryGetValue(scene.handle, out var before)) return "(前回の控えなし)";
        var now = SceneChangeCounts(scene);
        var changed = new List<string>();
        foreach (var kv in now)
        {
            if (before.TryGetValue(kv.Key, out int b) && b == kv.Value) continue;
            var obj = EditorUtility.InstanceIDToObject(kv.Key);
            string label = obj is Component comp ? $"{comp.gameObject.name}/{comp.GetType().Name}"
                         : obj != null ? $"{obj.name}/GameObject" : kv.Key.ToString();
            changed.Add(before.ContainsKey(kv.Key) ? label : label + "(増えた)");
            if (changed.Count >= 10) break;
        }
        int removed = before.Keys.Count(k => !now.ContainsKey(k));
        if (removed > 0) changed.Add($"消えた {removed} 件");
        return changed.Count == 0 ? "(物ごとの差は無し)" : string.Join(", ", changed);
    }

    /// <summary>
    /// シーンごとの「保存した時の中身」（物の instanceID → 直列化した中身の hash）。
    ///
    /// ★変更回数（GetDirtyCount）は、中身が変わらなくても増えることがある。ParentConstraint・
    ///   RotationConstraint は保存の直後に増え、何も変えていないのに「*」が付いた（本人の指摘。
    ///   loli-gleipnir のスカートと襟の Constraint）。回数が増えた物だけ中身を読み、保存した時と
    ///   比べて違うときだけ印を立てる
    /// </summary>
    private static readonly Dictionary<int, Dictionary<int, int>> sceneContentHashes = new Dictionary<int, Dictionary<int, int>>();

    /// <summary>「回数だけ増えた」を記録に出したシーン（保存するまで1回だけ出す）</summary>
    private static readonly HashSet<int> sceneCountOnlyLogged = new HashSet<int>();

    private static int ContentHash(UnityEngine.Object o)
    {
        try { return EditorJsonUtility.ToJson(o).GetHashCode(); }
        catch { return 0; }
    }

    /// <summary>中身を控えた時の、物ごとの変更回数（RememberSceneContents で、変わっていない物の hash を使い回すため）</summary>
    private static readonly Dictionary<int, Dictionary<int, int>> sceneContentCounts = new Dictionary<int, Dictionary<int, int>>();

    private static void RememberSceneContents(UnityEngine.SceneManagement.Scene scene)
    {
        var started = DateTime.UtcNow;
        // ★保存のたびに全部の物を直列化していた（2026-11-15）。前に控えた時から変更回数が同じ物は、
        //   前の hash を使い回す
        sceneContentHashes.TryGetValue(scene.handle, out var oldHashes);
        sceneContentCounts.TryGetValue(scene.handle, out var oldCounts);
        var hashes = new Dictionary<int, int>();
        var counts = new Dictionary<int, int>();
        int hashed = 0;
        void Add(UnityEngine.Object o)
        {
            int id = o.GetInstanceID();
            int n = EditorUtility.GetDirtyCount(o);
            counts[id] = n;
            if (oldHashes != null && oldCounts != null && oldCounts.TryGetValue(id, out int was) && was == n
                && oldHashes.TryGetValue(id, out int h))
            {
                hashes[id] = h;
                return;
            }
            hashes[id] = ContentHash(o);
            hashed++;
        }
        foreach (GameObject root in scene.GetRootGameObjects())
        {
            foreach (Transform t in root.GetComponentsInChildren<Transform>(true))
            {
                GameObject go = t.gameObject;
                if ((go.hideFlags & HideFlags.DontSaveInEditor) != 0) continue;
                Add(go);
                foreach (Component c in go.GetComponents<Component>())
                    if (c != null) Add(c);
            }
        }
        sceneContentHashes[scene.handle] = hashes;
        sceneContentCounts[scene.handle] = counts;
        sceneCountOnlyLogged.Remove(scene.handle);
        Debug.Log($"[UnibridgeDaemon] {scene.name} の中身を控えました（{hashes.Count} 件、うち読み直し {hashed} 件、{(int)(DateTime.UtcNow - started).TotalMilliseconds}ms）");
    }

    /// <summary>
    /// 前回の見直しから変更回数が増えた物のうち、中身が保存した時と違うもの（最大10件）。無ければ null。
    /// 回数だけ増えて中身が同じだった物は countOnly に並べる
    /// </summary>
    private static string RealSceneChanges(UnityEngine.SceneManagement.Scene scene, out string countOnly, Dictionary<int, int> now = null)
    {
        countOnly = null;
        if (!sceneChangeCounts.TryGetValue(scene.handle, out var before)
            || !sceneContentHashes.TryGetValue(scene.handle, out var saved))
            return DescribeSceneChanges(scene);
        if (now == null) now = SceneChangeCounts(scene);
        var real = new List<string>();
        var same = new List<string>();
        foreach (var kv in now)
        {
            if (before.TryGetValue(kv.Key, out int b) && b == kv.Value) continue;
            var obj = EditorUtility.InstanceIDToObject(kv.Key);
            string label = obj is Component comp ? $"{comp.gameObject.name}/{comp.GetType().Name}"
                         : obj != null ? $"{obj.name}/GameObject" : kv.Key.ToString();
            if (!saved.TryGetValue(kv.Key, out int h)) real.Add(label + "(増えた)");
            // ★Constraint が計算で動かした骨は書き換えに数えない（Unity 本体もそこで「*」を付けない）。
            //   互いに相手の揺れものの骨を見合う輪の Constraint（chiffon の nurse-parka のスカートの根）は、
            //   計算が走るたびに少しずつ動き、撮っただけで未保存の印が付いた（2026-11-12、2026-11-18 に直した）
            else if (obj is Transform driven && DrivenByActiveConstraint(driven)) { if (same.Count < 10) same.Add(label + "(Constraint)"); }
            else if (obj == null || ContentHash(obj) != h) real.Add(label);
            else if (same.Count < 10) same.Add(label);
            if (real.Count >= 10) break;
        }
        int removed = saved.Keys.Count(k => !now.ContainsKey(k));
        if (removed > 0) real.Add($"消えた {removed} 件");
        if (same.Count > 0) countOnly = string.Join(", ", same);
        return real.Count == 0 ? null : string.Join(", ", real);
    }

    /// <summary>
    /// この Transform を、有効な Constraint（Unity の IConstraint・VRChat の VRC*Constraint）が動かしているか。
    /// 型を名前と有効の印（constraintActive / IsActive）で見る（VRChat SDK の無いプロジェクトでもコンパイルが通るように）
    /// </summary>
    private static bool DrivenByActiveConstraint(Transform t)
    {
        foreach (Component c in t.GetComponents<Component>())
        {
            if (c == null || c is Transform) continue;
            if (c is Behaviour b && !b.enabled) continue;
            if (c is UnityEngine.Animations.IConstraint uc) { if (uc.constraintActive) return true; continue; }
            Type type = c.GetType();
            if (!type.Name.EndsWith("Constraint")) continue;
            const System.Reflection.BindingFlags any = System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic;
            object active = type.GetProperty("IsActive", any)?.GetValue(c) ?? type.GetField("IsActive", any)?.GetValue(c);
            if (active is bool on && on) return true;
        }
        return false;
    }

    private static void ResetSceneChangeSignature(UnityEngine.SceneManagement.Scene scene)
    {
        try { RememberSceneContents(scene); sceneSnapshotIsSaved.Add(scene.handle); } catch { sceneSnapshotIsSaved.Remove(scene.handle); }
        try { sceneChangeCounts[scene.handle] = SceneChangeCounts(scene); } catch { }
        try { sceneChangeSignatures[scene.handle] = SceneChangeSignature(scene); }
        catch { /* 保存そのものは止めない */ }
        // ★外から見える未保存の一覧も、その場で直す。2秒おきの見直しを待つと、保存した直後の
        //   問い合わせに古い「未保存」が返り、画面の「*」が一度消えてまた付いた
        try
        {
            daemonDirtyScenesFlag = CollectDirtyScenes();
            daemonDirtyScenePathsFlag = CollectDirtyScenePaths();
        }
        catch { }
    }

    private static long SceneChangeSignature(UnityEngine.SceneManagement.Scene scene)
    {
        long sig = 0;
        foreach (GameObject root in scene.GetRootGameObjects())
        {
            foreach (Transform t in root.GetComponentsInChildren<Transform>(true))
            {
                GameObject go = t.gameObject;
                // 保存されない一時のもの（プレビュー用など）は数えない
                if ((go.hideFlags & HideFlags.DontSaveInEditor) != 0) continue;
                // 数も足す（消した・増やしたを拾う。変更回数は消すと一緒に消える）
                sig += 1_000_003L + EditorUtility.GetDirtyCount(go);
                foreach (Component c in go.GetComponents<Component>())
                    if (c != null) sig += 1009L + EditorUtility.GetDirtyCount(c);
            }
        }
        return sig;
    }

    /// <summary>
    /// 未保存のシーンのパス。モードを切り替える前に画面から保存するため（常駐を止めると
    /// メモリ上の変更は消える）。パスの無い（一度も保存していない）シーンは入らない
    /// </summary>
    private static string CollectDirtyScenePaths()
    {
        var paths = new List<string>();
        int count = UnityEngine.SceneManagement.SceneManager.sceneCount;
        for (int i = 0; i < count; i++)
        {
            var sc = UnityEngine.SceneManagement.SceneManager.GetSceneAt(i);
            // パッケージの中のシーン（プレビュー用など）は保存の対象にしない
            if (!sc.IsValid() || !sc.isDirty || !IsProjectScene(sc)) continue;
            paths.Add(sc.path);
        }
        return paths.Count == 0 ? null : string.Join("\n", paths.ToArray());
    }

    private static string CollectDirtyScenes()
    {
        var names = new List<string>();
        int count = UnityEngine.SceneManagement.SceneManager.sceneCount;
        for (int i = 0; i < count; i++)
        {
            var sc = UnityEngine.SceneManagement.SceneManager.GetSceneAt(i);
            // 起動直後の名前の無いシーンや、パッケージの中のプレビュー用シーンは数えない
            // （保存できない・しないシーンを「未保存」と言っていた）
            if (!sc.IsValid() || !sc.isDirty || !IsProjectScene(sc)) continue;
            names.Add(sc.name);
        }
        return names.Count == 0 ? null : string.Join(", ", names.ToArray());
    }

    /// <summary>
    /// **常設のモーダル脱出フック。** `StartListening` で `EditorApplication.update` に
    /// 張り、以後外さない。
    ///
    /// 普段は「手が空いているときのウィンドウ一覧」を控えているだけで、
    /// `/escape-modal` が来たときに**その後で増えた窓だけ**を閉じる。
    /// `ShowModal` の入れ子ループからも呼ばれるので、そこから `Close()` して脱出できる。
    /// `DisplayDialog` はループごと止めるためここは呼ばれない＝脱出できない（F22-9）。
    /// </summary>
    private static void PumpModalEscape()
    {
        // 画面のダイアログで押されたボタンを、開いている仮のダイアログに入れる
        UnibridgeDialogWindow.ApplyPendingAnswer();

        if (daemonEscapeRequested)
        {
            daemonEscapeRequested = false;
            daemonEscapeResult = CloseWindowsOpenedSinceIdle();
            daemonEscapeDone.Set();
            return;
        }

        // ★ここに来た時にポンプが処理の途中なら、**入れ子のイベントループの中**に居る。
        //   ポンプは update の中から処理本体を同期で呼ぶので、普段その間は
        //   スケジューラも回らない。回っているのは `ShowModal` の入れ子ループ（F28-1）。
        //   その間だけ、窓を見て押すための要求を通す（`PumpModalPassthrough`）
        if (daemonPumpBusy && CurrentRequestElapsedMs() >= ModalPassthroughMinElapsedMs)
        {
            Interlocked.Exchange(ref daemonModalSeenTicks, DateTime.UtcNow.Ticks);
            PumpModalPassthrough();
            return;
        }

        // 手が空いている間だけ基準を取り直す。
        // **詰まっている最中に取り直してはいけない**（モーダルを基準に入れてしまう）
        if (daemonCurrentMethod != null) return;
        lock (daemonQueue)
        {
            if (daemonQueue.Count > 0) return;
        }

        long now = DateTime.UtcNow.Ticks;
        if (daemonIdleSnapshotTicks != 0
            && (now - daemonIdleSnapshotTicks) / TimeSpan.TicksPerMillisecond < DaemonIdleSnapshotIntervalMs)
        {
            return;
        }
        daemonIdleSnapshotTicks = now;

        // 載せ先の窓が無くなっていたら張り直す。**全窓の走査は安くない**ので、
        // 基準の取り直しと同じ間引きの中でやる
        EnsureModalEscapeSchedule();

        daemonIdleWindowIds.Clear();
        foreach (var w in Resources.FindObjectsOfTypeAll<EditorWindow>())
        {
            if (w != null) daemonIdleWindowIds.Add(w.GetInstanceID());
        }
    }

    /// <summary>
    /// 「手が空いていたときには無かった」ウィンドウだけを閉じる。
    /// 返り値はそのまま `/escape-modal` の応答になるJSON
    /// </summary>
    private static string CloseWindowsOpenedSinceIdle()
    {
        var closed = new List<string>();
        var failed = new List<string>();

        foreach (var w in Resources.FindObjectsOfTypeAll<EditorWindow>())
        {
            if (w == null) continue;
            if (daemonIdleWindowIds.Contains(w.GetInstanceID())) continue;

            string name = w.GetType().Name;
            try
            {
                w.Close();
                closed.Add(name);
            }
            catch (Exception e)
            {
                failed.Add(name + ": " + e.Message);
            }
        }

        // 増えた窓が無いのにモーダルで止まっている＝**先に浮かせておいた窓**がダイアログに
        // 使われた（F23-3 の手。ツールは GetWindow で既存の窓を拾う）。その窓は手が空いて
        // いた時から在るので、上の差分では閉じられない。前面の窓が**こちらが作ったもの**
        // （instanceID が負＝CreateInstance 由来。F32-9）なら、それを閉じる。
        // 人のレイアウトに元から在る窓（正のid）には触らない
        if (closed.Count == 0 && daemonPumpBusy)
        {
            EditorWindow focused = EditorWindow.focusedWindow;
            if (focused != null && focused.GetInstanceID() < 0)
            {
                string name = focused.GetType().Name;
                try
                {
                    focused.Close();
                    closed.Add(name);
                }
                catch (Exception e)
                {
                    failed.Add(name + ": " + e.Message);
                }
            }
        }

        Debug.Log("[UnibridgeDaemon] モーダル脱出: " + closed.Count + "件閉じた"
                  + (closed.Count > 0 ? "（" + string.Join(", ", closed.ToArray()) + "）" : "")
                  + (failed.Count > 0 ? " / 閉じられなかったもの: " + string.Join(", ", failed.ToArray()) : ""));

        var sb = new StringBuilder();
        sb.Append("{\"ok\":true,\"closed\":").Append(closed.Count).Append(",\"windows\":[");
        for (int i = 0; i < closed.Count; i++)
        {
            if (i > 0) sb.Append(",");
            sb.Append("\"").Append(EscapeJson(closed[i])).Append("\"");
        }
        sb.Append("],\"failed\":[");
        for (int i = 0; i < failed.Count; i++)
        {
            if (i > 0) sb.Append(",");
            sb.Append("\"").Append(EscapeJson(failed[i])).Append("\"");
        }
        sb.Append("]}");
        return sb.ToString();
    }

    // -------------------------------------------------------------------------
    // モーダル中の通り道
    //
    // ツールの確認ダイアログ（`ShowModal` 系）が開くと、それを開いた要求は
    // Unityの中で止まり、後続は全部その後ろに積まれる（再入ガード。F28-3）。
    // このままでは**ダイアログを撮ることも押すこともできず**、出口は脱出
    // （＝閉じる＝キャンセル）だけだった。確認ダイアログで「OK」を押さないと
    // 進めないツール（FaceEmo の Apply 等）は、画面からは最後まで行けなかった。
    //
    // そこで、モーダルの入れ子ループの間だけ、**窓の一覧・撮影・入力**に限って
    // 入れ子で実行する。他の要求（編集・保存・メニュー実行）は今までどおり待たせる。
    // ダイアログのボタンを押すと窓が閉じ、入れ子ループが抜けて、止まっていた
    // 元の要求が続きから走る。
    // -------------------------------------------------------------------------

    /// <summary>モーダルの入れ子ループの間だけ通すメソッド（窓を見て押すためのもの）</summary>
    private static readonly HashSet<string> ModalPassthroughMethods = new HashSet<string>
    {
        "ListEditorWindows",
        "CaptureEditorWindow",
        "SendEditorWindowInput",
        // ダイアログをパネルの幅に合わせるため（合わせないと右端の「OK」が切れた）
        "ResizeEditorWindow",
    };

    /// <summary>`UnibridgeTools.` の有無を問わずに照合する（`ResolveDaemonMethod` と同じ規則）</summary>
    private static bool IsModalPassthrough(string method)
    {
        const string prefix = "UnibridgeTools.";
        string key = method != null && method.StartsWith(prefix) ? method.Substring(prefix.Length) : method;
        return key != null && ModalPassthroughMethods.Contains(key);
    }

    /// <summary>
    /// 処理を始めてすぐの tick は数えない。描き直しの中からスケジューラが
    /// 1回だけ回ることがあっても、それをモーダルと取り違えないため
    /// </summary>
    private const int ModalPassthroughMinElapsedMs = 300;

    /// <summary>入れ子ループを最後に見た時刻。`/status` の `inModal` になる</summary>
    private static long daemonModalSeenTicks;

    private static int CurrentRequestElapsedMs()
    {
        long started = Interlocked.Read(ref daemonCurrentStartedAtTicks);
        return started == 0 ? 0 : (int)((DateTime.UtcNow.Ticks - started) / TimeSpan.TicksPerMillisecond);
    }

    /// <summary>入れ子ループの中に居るか（受信スレッドから読む）</summary>
    private static bool DaemonInModal()
    {
        if (daemonCurrentMethod == null) return false;
        long seen = Interlocked.Read(ref daemonModalSeenTicks);
        return seen != 0 && (DateTime.UtcNow.Ticks - seen) / TimeSpan.TicksPerMillisecond < 1500;
    }

    private static void PumpModalPassthrough()
    {
        // ダイアログの入れ子のループが回っていることも鼓動として打つ。打たないと、答えを待っているだけで
        // backend の見張りが「固まった」と判断する（ループごと止まったときだけ見張りが働くように）
        Interlocked.Exchange(ref daemonLastTickTicks, DateTime.UtcNow.Ticks);
        DaemonWorkItem item = null;
        lock (daemonQueue)
        {
            if (daemonQueue.Count == 0) return;
            DaemonWorkItem[] all = daemonQueue.ToArray();
            int pick = Array.FindIndex(all, w => IsModalPassthrough(w.request.method));
            if (pick < 0) return;
            item = all[pick];
            item.started = true;
            // 取り出したもの以外は**順番を保って**積み直す
            daemonQueue.Clear();
            for (int i = 0; i < all.Length; i++)
                if (i != pick) daemonQueue.Enqueue(all[i]);
        }

        // 止まっている元の要求の状態を控え、終わったら戻す。
        // ExecuteDaemonRequest は requestArgs / daemonExitCode / daemonCurrentMethod /
        // ログの収集を自分のものに差し替え、finally で空にするため
        string[] savedArgs = requestArgs;
        int savedExit = daemonExitCode;
        string savedMethod = daemonCurrentMethod;
        long savedStarted = Interlocked.Read(ref daemonCurrentStartedAtTicks);
        var savedLogs = new List<string>(daemonCapturedLogs);
        try
        {
            item.response = ExecuteDaemonRequest(item.request);
        }
        finally
        {
            requestArgs = savedArgs;
            daemonExitCode = savedExit;
            daemonCurrentMethod = savedMethod;
            Interlocked.Exchange(ref daemonCurrentStartedAtTicks, savedStarted);
            daemonCapturedLogs.Clear();
            daemonCapturedLogs.AddRange(savedLogs);
            Application.logMessageReceived -= CaptureDaemonLog;
            Application.logMessageReceived += CaptureDaemonLog;
        }
        item.done.Set();
    }

    /// <summary>メインスレッド側のポンプ。EditorApplication.update から呼ばれる</summary>
    private static void PumpDaemonQueue()
    {
        // **いちばん最初に打つ。** 早期returnより前でなければ「回っている」の証拠にならない
        Interlocked.Exchange(ref daemonLastTickTicks, DateTime.UtcNow.Ticks);

        if (daemonShutdownRequested)
        {
            Debug.Log("[UnibridgeDaemon] シャットダウンします");
            SessionState.SetInt(DaemonSessionKeyPort, 0);
            StopListening();
            EditorApplication.Exit(0);
            return;
        }

        // Play Mode の状態を受信スレッドから見える場所へ写す（D22）
        daemonPlayModeFlag = EditorApplication.isPlaying || EditorApplication.isPlayingOrWillChangePlaymode;
        daemonPlayState = EditorApplication.isPlaying
            ? (EditorApplication.isPlayingOrWillChangePlaymode ? "playing" : "exiting")
            : (EditorApplication.isPlayingOrWillChangePlaymode ? "entering" : "edit");
        daemonPausedFlag = EditorApplication.isPaused;
        daemonActiveBuildTarget = EditorUserBuildSettings.activeBuildTarget.ToString();
        UpdateNdmfPreviewState();

        // 未保存のシーンも同じく写す（間引き付き）
        long nowTicks = DateTime.UtcNow.Ticks;
        if ((nowTicks - daemonDirtyScanTicks) / TimeSpan.TicksPerMillisecond >= DaemonDirtyScanIntervalMs)
        {
            daemonDirtyScanTicks = nowTicks;
            if (Application.isBatchMode) MarkChangedScenesDirty();
            daemonDirtyScenesFlag = CollectDirtyScenes();
            daemonDirtyScenePathsFlag = CollectDirtyScenePaths();
        }

        // **入れ子で2本目を走らせない。**
        // `ShowModal` は入れ子のイベントループを回すので、リクエストの実行中に
        // このポンプが再入する（GUIモードでのみ起きる）。素通しすると、後から来た
        // リクエストが `requestArgs` / `daemonExitCode` / `daemonCurrentMethod` を
        // 上書きし、直列（concurrency 1）という前提そのものが崩れる。
        // 詰まっている間、後続は積まれたまま待つ＝それが正しい
        if (daemonPumpBusy) return;

        // 配信の1枚（つなぎっぱなしの線で頼まれた分）。列の1件とは別に、毎 tick 描く
        daemonPumpBusy = true;
        try
        {
            PumpFrameStreams();
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeDaemon] Stream frame render failed: {e}");
        }
        finally
        {
            daemonPumpBusy = false;
        }

        DaemonWorkItem item = null;
        lock (daemonQueue)
        {
            if (daemonQueue.Count > 0)
            {
                item = daemonQueue.Dequeue();
                item.started = true;
            }
        }
        if (item == null) return;

        daemonPumpBusy = true;
        try
        {
            item.response = ExecuteDaemonRequest(item.request);
        }
        finally
        {
            daemonPumpBusy = false;
        }
        item.done.Set();
    }

    // -------------------------------------------------------------------------
    // NDMF（Modular Avatar など）のプレビューを、書き換えのあとに作り直す。
    //
    // ★unibridge の道具で値・マテリアル・GameObject の表示を変えても、NDMF のプレビュー（シーンで実際に
    //   描かれている仮の物）が古いまま残ることがあった。髪のマテリアルを替えても色が変わらず、Claude が
    //   「Force Reset Preview」を3回呼んで確かめ直していた（2026-11-13、tofu の salt-avatar）。
    //   古い絵を見て体の調整を判断し、外していた。そこで、シーンを書き換えた依頼のあとに同じメニューを呼ぶ。
    //   続けて書き換えるときは、最後の書き換えから少し待って1回だけ作り直す
    // -------------------------------------------------------------------------

    private const string NdmfResetMenu = "Tools/NDM Framework/Debug Tools/Force Reset Preview";
    private static double ndmfResetDue = -1;
    private static bool ndmfResetHooked;
    /** NDMF が無いプロジェクト（メニューが無い）では一度で諦める */
    private static bool ndmfResetMissing;

    private static void ScheduleNdmfPreviewReset()
    {
        if (ndmfResetMissing) return;
        ndmfResetDue = EditorApplication.timeSinceStartup + 0.15;
        if (ndmfResetHooked) return;
        ndmfResetHooked = true;
        EditorApplication.update += NdmfResetTick;
    }

    private static void NdmfResetTick()
    {
        if (ndmfResetDue < 0 || EditorApplication.timeSinceStartup < ndmfResetDue) return;
        // 依頼の最中は待つ（続けて来た依頼のあとでまとめて1回）
        if (daemonCurrentMethod != null) return;
        ndmfResetDue = -1;
        try
        {
            if (!EditorApplication.ExecuteMenuItem(NdmfResetMenu)) ndmfResetMissing = true;
        }
        catch (Exception e)
        {
            Debug.LogWarning($"[UnibridgeDaemon] NDMF のプレビューを作り直せませんでした: {e.Message}");
        }
    }

    // -------------------------------------------------------------------------
    // NDMF のプレビューが組み上がったかを、受信スレッドから見える場所へ写す（/status の ndmfPreview）。
    //
    // ★書き換えの直後に撮ると、作り直しの途中の絵（MA の効き目が抜けた素の姿）になった。作り直しは
    //   メインスレッドが空いている間に EditorApplication.update とカメラの描画（Camera.onPreCull）の上で
    //   進むので、撮る依頼の中では待てない。backend が依頼の外で /status を見て待つ。
    //   NDMF の中（NDMFPreview._globalPreviewSession → PreviewSession._proxySession → ProxySession の
    //   _active・_next）は公開されていないので、名前で引く。引けない版では none（待たない）
    //   次の組み立て（_next）はカメラが描くときにしか始まらず、画面の無い常駐ではそれまで止まるので、
    //   組み立て待ちの間は見えない 1x1 のカメラで描いて進める
    // -------------------------------------------------------------------------

    private static volatile string ndmfPreviewState = "none";
    private static bool ndmfReflectTried;
    private static System.Reflection.FieldInfo ndmfGlobalSession, ndmfProxySessionField, ndmfActiveField, ndmfNextField;
    private static double ndmfPumpAt;
    private static Camera ndmfPumpCamera;
    private static RenderTexture ndmfPumpRt;

    private static void UpdateNdmfPreviewState()
    {
        try
        {
            if (!ndmfReflectTried)
            {
                ndmfReflectTried = true;
                var previewType = AppDomain.CurrentDomain.GetAssemblies()
                    .Select(a => a.GetType("nadena.dev.ndmf.preview.NDMFPreview", false))
                    .FirstOrDefault(t => t != null);
                ndmfGlobalSession = previewType?.GetField("_globalPreviewSession", System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.NonPublic);
                ndmfProxySessionField = ndmfGlobalSession?.FieldType.GetField("_proxySession", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);
                var proxyType = ndmfProxySessionField?.FieldType;
                ndmfActiveField = proxyType?.GetField("_active", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);
                ndmfNextField = proxyType?.GetField("_next", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);
            }
            if (ndmfActiveField == null || ndmfNextField == null)
            {
                ndmfPreviewState = "none";
                return;
            }
            var session = ndmfGlobalSession.GetValue(null);
            var proxy = session == null ? null : ndmfProxySessionField.GetValue(session);
            // プレビューを切っている・まだ作られていない（描くものが無い）
            if (proxy == null || EditorApplication.isPlayingOrWillChangePlaymode)
            {
                ndmfPreviewState = "none";
                return;
            }
            object active = ndmfActiveField.GetValue(proxy), next = ndmfNextField.GetValue(proxy);
            bool ready;
            if (next != null) ready = PipelineFlag(next, "IsReady") || PipelineFlag(next, "IsFailed");
            else ready = active != null && (PipelineFlag(active, "IsReady") || PipelineFlag(active, "IsFailed")) && !PipelineFlag(active, "IsInvalidated");
            // 書き換えのあとの作り直しをまだ頼んでいない間も、組み上がっていない扱い
            if (ndmfResetDue >= 0) ready = false;
            ndmfPreviewState = ready ? "ready" : "building";
            // 次の組み立てが始まっていない（_next が無い）・組み上がったのに差し替えられていない間は、描いて進める
            if (!ready || (next != null && PipelineFlag(next, "IsReady")))
            {
                if (ndmfResetDue < 0 && (next == null || PipelineFlag(next, "IsReady")) && EditorApplication.timeSinceStartup >= ndmfPumpAt)
                {
                    ndmfPumpAt = EditorApplication.timeSinceStartup + 0.1;
                    PumpNdmfCamera();
                }
            }
        }
        catch (Exception)
        {
            ndmfPreviewState = "none";
        }
    }

    private static bool PipelineFlag(object pipeline, string name)
    {
        var p = pipeline.GetType().GetProperty(name, System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic);
        return p != null && p.GetValue(pipeline) is bool b && b;
    }

    /** 見えない 1x1 のカメラで1回描く（NDMF の Camera.onPreCull を回す。親の無いカメラが対象になる） */
    private static void PumpNdmfCamera()
    {
        if (ndmfPumpCamera == null)
        {
            var go = new GameObject("UnibridgeNdmfPump") { hideFlags = HideFlags.HideAndDontSave };
            ndmfPumpCamera = go.AddComponent<Camera>();
            ndmfPumpCamera.enabled = false;
            ndmfPumpCamera.cullingMask = 0;
            ndmfPumpCamera.clearFlags = CameraClearFlags.Nothing;
        }
        if (ndmfPumpRt == null)
        {
            ndmfPumpRt = new RenderTexture(1, 1, 0) { hideFlags = HideFlags.HideAndDontSave };
        }
        ndmfPumpCamera.targetTexture = ndmfPumpRt;
        ndmfPumpCamera.Render();
        ndmfPumpCamera.targetTexture = null;
    }

    // 撮る直前に作り直しを済ませる口（FlushNdmfPreviewReset）は消した（使われておらず、依頼の最中は
    // NdmfResetTick が待つので何もしなかった）。作り直しそのものも、NDMF は仮の物を EditorApplication.update
    // の上で何フレームかかけて組むので、撮る直前に呼ぶと仮の物が消えた（NDMF の処理が入っていない）絵になる

    private static DaemonResponse ExecuteDaemonRequest(DaemonRequest request)
    {
        var sw = System.Diagnostics.Stopwatch.StartNew();

        daemonCapturedLogs.Clear();
        Application.logMessageReceived += CaptureDaemonLog;

        // /status から見える形にする（D19）
        daemonCurrentMethod = request.method;
        Interlocked.Exchange(ref daemonCurrentStartedAtTicks, DateTime.UtcNow.Ticks);

        // ここから GetArg / Done が常駐モードとして振る舞う
        requestArgs = request.args ?? new string[0];
        daemonExitCode = 0;

        try
        {
            Action method = ResolveDaemonMethod(request.method);
            if (method == null)
            {
                Debug.LogError($"[UnibridgeDaemon] {UnibridgeError.Text("tools.daemon_method_unsupported", $"This method can't run in the resident Unity: {request.method}", "method", request.method)}");
                daemonExitCode = 1;
            }
            else if (request.method.EndsWith("UndoOp"))
            {
                // Undo・Redo そのものは区切らない（区切ると Redo の積み重ねが壊れた）
                method();
                ScheduleNdmfPreviewReset();
            }
            else
            {
                // ★1つの依頼を Ctrl+Z の1手にする。Unity の区切りは、複製の中などで勝手に進み、名前も
                //   付け直されるので頼れない。依頼の前後で Undo の記録の数を控え、戻すときはその数まで戻す
                string undoName = GetArg("-undoName");
                string undoMergeKey = GetArg("-undoMergeKey");
                Undo.IncrementCurrentGroup();
                int countBefore = UndoRecords().undo.Count;
                try { method(); }
                finally
                {
                    // ★依頼の中で保存したシーンに、Undo の区切りを付けた時点で Unity が未保存の印を付け直す
                    //   （区切りで記録をまとめると、その物のシーンに印が付く）。保存したのに「*」が残っていた
                    //   （2026-11-18、ub-world-test で set_property の直後）。区切りの前は印の無かったシーンに
                    //   付いた印は、中身を保存した時と比べ、同じなら外す（違えば残す）
                    var cleanBefore = new List<int>();
                    for (int si = 0; si < UnityEngine.SceneManagement.SceneManager.sceneCount; si++)
                    {
                        var sc = UnityEngine.SceneManagement.SceneManager.GetSceneAt(si);
                        if (sc.isLoaded && !sc.isDirty && IsProjectScene(sc)) cleanBefore.Add(sc.handle);
                    }
                    Undo.IncrementCurrentGroup();
                    foreach (int handle in cleanBefore) ClearDirtyIfUnchanged(handle, "Undo の区切り");
                    MarkUndoStep(countBefore, undoName, undoMergeKey);
                    // シーンを書き換えた依頼（Undo の記録が増えた）のあとは、NDMF のプレビューを作り直す。
                    // ★選択を変えただけの記録（メニュー一覧・窓の対象の切り替え）でも作り直していた（2026-11-15）
                    var undoAfter = UndoRecords().undo;
                    if (undoAfter.Count < countBefore || undoAfter.Skip(countBefore).Any(n => !IsSelectionRecord(n)))
                    {
                        ScheduleNdmfPreviewReset();
                        // ★開いている Inspector の編集画面を作り直す（今の値を読み直させる）。Claude が値を書いたあと、前から開いて
                        //   いた Inspector の編集画面が古い値を持ったままで、本人がそこで別の欄を触って保存すると古い値に戻った
                        //   （2026-11-19、salt-avatar。Remove Avatar Dynamics がオンに戻り、PhysBone が全部外れる設定になった）
                        if (request.method.IndexOf("EditorWindow", StringComparison.Ordinal) < 0) RefreshAllInspectors();
                    }
                }
            }
        }
        catch (Exception e)
        {
            // 各メソッドは自前でcatchするが、想定外の例外で常駐ごと落ちないようにする
            Debug.LogError($"[UnibridgeDaemon] {request.method} failed: {e}");
            daemonExitCode = 1;
        }
        finally
        {
            requestArgs = null;
            Application.logMessageReceived -= CaptureDaemonLog;
            daemonCurrentMethod = null;
            Interlocked.Exchange(ref lastRequestEndedTicks, DateTime.UtcNow.Ticks);
            Interlocked.Exchange(ref daemonCurrentStartedAtTicks, 0);
        }

        sw.Stop();
        return new DaemonResponse
        {
            ok = daemonExitCode == 0,
            exitCode = daemonExitCode,
            elapsedMs = (int)sw.ElapsedMilliseconds,
            logs = daemonCapturedLogs.ToArray(),
        };
    }

    /// <summary>
    /// 処理中のログを集めてレスポンスに載せる。
    /// 従来は失敗の原因がUnityのログファイルにしか無く、backendが後からログを
    /// 漁っていた（dev/done/phase2-unity-error-surfacing/）。常駐方式では
    /// その場で返せる。
    /// </summary>
    private static void CaptureDaemonLog(string condition, string stackTrace, LogType type)
    {
        // 通常ログはUnibridge由来のものだけ。警告・エラーは出所を問わず拾う
        bool ours = type == LogType.Log;
        if (ours && !condition.StartsWith("[Unibridge")) return;
        // ★上限はほかの物の警告・エラーにだけ掛ける。Unibridge の行（撮った窓の情報など、backend が
        //   結果として読むもの）は必ず載せる。ツールの描画が警告を200行出すと、最後に出る結果の行が
        //   切られ、Inspector が空のまま・◉ も押せなくなっていた
        if (!ours && daemonCapturedLogs.Count >= DaemonMaxLogLines) return;
        if (daemonCapturedLogs.Count >= DaemonMaxLogLines * 5) return;

        daemonCapturedLogs.Add(type == LogType.Log ? condition : $"[{type}] {condition}");
    }

    /// <summary>
    /// 常駐で受け付けるメソッド。
    ///
    /// ImportFbx / ImportPackage は意図的に含めていない。AssetDatabase.Refresh()が
    /// ドメインリロードを起こし、待ち受けと処理中のリクエストが飛ぶため、
    /// backend側で従来のspawn方式に回している。
    /// </summary>
    /// <summary>
    /// Unity の上部の Play・Pause・Step と同じ（-playAction play / stop / pause / resume / step）。
    /// 切り替えは次のフレームで起きるので「要求を出した」までしか保証しない。抜けたかは /status の playMode で確かめる。
    /// メニューが Play に入ったときの脱出口もこれ（stop）。前は ExitPlayMode があったが、backend が呼ばなくなったので消した（2026-11-15）。
    /// Play 中の変更は抜けると消えるが、止めない（試す・Play 中にしかできない確かめのため）
    /// </summary>
    private static void PlayControl()
    {
        string action = GetArg("-playAction") ?? "";
        switch (action)
        {
            case "play":
                EditorApplication.isPaused = false;
                EditorApplication.isPlaying = true;
                break;
            case "stop":
                EditorApplication.isPlaying = false;
                EditorApplication.isPaused = false;
                break;
            case "pause":
                EditorApplication.isPaused = true;
                break;
            case "resume":
                EditorApplication.isPaused = false;
                break;
            case "step":
                // 止まっていなければ止めてから1フレーム進める（Unity の Step ボタンと同じ）
                if (!EditorApplication.isPlaying) break;
                EditorApplication.isPaused = true;
                EditorApplication.Step();
                break;
            default:
                Debug.LogError($"[UnibridgeTools] PlayControl: unknown action {action}");
                Done(1);
                return;
        }
        Debug.Log($"[UnibridgeTools] play-control {action}");
        Done(0);
    }

    /// <summary>
    /// 上書き先のアバターの今の情報を VRChat に問い合わせ始める（-blueprintId・-out）。結果は -out に書かれる
    /// （UnibridgeUpload.StartFetchRemoteAvatar）。始められなければ失敗で返す
    /// </summary>
    public static void FetchRemoteAvatar()
    {
        if (!UnibridgeUpload.StartFetchRemoteAvatar(GetArg("-blueprintId"), GetArg("-out")))
        {
            Debug.LogError("[UnibridgeTools] FetchRemoteAvatar: could not start (no VRChat SDK, or missing -blueprintId / -out)");
            Done(1);
            return;
        }
        Done(0);
    }

    /// <summary>
    /// アップロードの下調べを常駐で始める（-scenePath・-targetId・-targetPath・-buildTarget・-out）。
    /// 結果は -out に書かれる（UnibridgeUpload.StartPrepareInDaemon）。始められなければ失敗で返す
    /// </summary>
    public static void PrepareUploadInDaemon()
    {
        if (!UnibridgeUpload.StartPrepareInDaemon(GetArg("-scenePath"), GetArg("-targetId"), GetArg("-targetPath"), GetArg("-uploadBuildTarget"), GetArg("-out")))
        {
            Debug.LogError("[UnibridgeTools] PrepareUploadInDaemon: could not start (no VRChat SDK, or missing -out)");
            Done(1);
            return;
        }
        Done(0);
    }

    private static Action ResolveDaemonMethod(string name)
    {
        const string prefix = "UnibridgeTools.";
        string key = name.StartsWith(prefix) ? name.Substring(prefix.Length) : name;

        switch (key)
        {
            case "PlayControl":                  return PlayControl;
            case "CaptureScreenshot":            return CaptureScreenshot;
            case "RenderPreviewFrame":           return RenderPreviewFrame;
            case "RenderClipPreviews":           return RenderClipPreviews;
            case "RenderTexturePreviews":        return RenderTexturePreviews;
            case "FetchRemoteAvatar":            return FetchRemoteAvatar;
            case "PrepareUploadInDaemon":        return PrepareUploadInDaemon;
            case "MeasureClipping":              return MeasureClipping;
            case "MeasureFit":                   return MeasureFit;
            case "AuditAvatar":                  return AuditAvatar;
            case "ReadBindingValues":            return ReadBindingValues;
            case "SetBindingValues":             return SetBindingValues;
            case "PickPreviewObject":            return PickPreviewObject;
            case "GetSceneVisibility":           return GetSceneVisibility;
            case "GetSceneHandles":              return GetSceneHandles;
            case "NearestVertex":                return NearestVertex;
            case "SetClipScrub":                 return SetClipScrub;
            case "ListCreatableAssets":          return ListCreatableAssets;
            case "FindSceneReferences":          return FindSceneReferences;
            case "ListDependencies":             return ListDependencies;
            case "SceneOp":                      return SceneOp;
            case "BakeOp":                       return BakeOp;
            case "GameInput":                    return GameInput;
            case "ReadUnityConsole":             return ReadUnityConsole;
            case "EditAnimationClip":            return EditAnimationClip;
            case "EditAnimatorController":       return EditAnimatorController;
            case "ClearUnityConsole":            return ClearUnityConsole;
            case "SetSceneVisibility":           return SetSceneVisibility;
            case "RenderObjectPreview":          return RenderObjectPreview;
            case "DumpHierarchy":                return DumpHierarchy;
            case "DumpAnimatorController":       return DumpAnimatorController;
            case "DumpAnimationClip":            return DumpAnimationClip;
            case "DumpTimeline":                 return DumpTimeline;
            case "DumpPrefabHierarchy":          return DumpPrefabHierarchy;
            case "DumpGameObjectDetail":         return DumpGameObjectDetail;
            case "DumpPrefabGameObjectDetail":   return DumpPrefabGameObjectDetail;
            case "ApplyGameObjectEdit":          return ApplyGameObjectEdit;
            case "ApplyPrefabGameObjectEdit":    return ApplyPrefabGameObjectEdit;
            case "AddPrefabInstance":            return AddPrefabInstance;
            case "AddPrefabInstanceToPrefab":    return AddPrefabInstanceToPrefab;
            case "DeleteGameObject":            return DeleteGameObject;
            case "GameObjectOp":                return GameObjectOp;
            case "UndoOp":                      return UndoOp;
            case "DeleteGameObjectInPrefab":    return DeleteGameObjectInPrefab;
            case "RevertRemovedGameObjectInScene":  return RevertRemovedGameObjectInScene;
            case "RevertRemovedGameObjectInPrefab": return RevertRemovedGameObjectInPrefab;
            case "RevertRemovedComponentInScene":   return RevertRemovedComponentInScene;
            case "RevertRemovedComponentInPrefab":  return RevertRemovedComponentInPrefab;
            case "ListComponentTypes":           return ListComponentTypes;
            case "AddComponentToGameObject":     return AddComponentToGameObject;
            case "RemoveComponentFromGameObject": return RemoveComponentFromGameObject;
            case "ListMenuItems":                return ListMenuItems;
            // 外から写したファイルを読み込ませる。スクリプトを含むときは backend が起動し直す方で呼ぶ
            case "RefreshAssets":                return RefreshAssets;
            case "AssetOp":                      return AssetOp;
            case "RunMenuItem":                  return RunMenuItem;
            // L3: EditorWindow を開く・撮る・押す（GUIモードの常駐でのみ意味がある。
            // batchmodeでは各メソッドが自分で断る）
            case "ListEditorWindowTypes":        return ListEditorWindowTypes;
            case "OpenEditorWindow":             return OpenEditorWindow;
            case "DetachInspectorPreview":       return DetachInspectorPreview;
            case "ListEditorWindows":            return ListEditorWindows;
            case "CaptureEditorWindow":          return CaptureEditorWindow;
            case "CloseEditorWindow":            return CloseEditorWindow;
            case "ResizeEditorWindow":           return ResizeEditorWindow;
            case "ReadComponentValues":          return ReadComponentValues;
            case "MakeAssetPreviews":            return MakeAssetPreviews;
            case "SetEditorWindowTarget":        return SetEditorWindowTarget;
            case "SendEditorWindowInput":        return SendEditorWindowInput;
            case "ListScenes":                   return ListScenes;
            case "BuildScene":                   return BuildScene;
            case "CreateScene":                  return CreateScene;
            case "DuplicateAsset":               return DuplicateAsset;
            case "SaveOpenScene":                return SaveOpenScene;
            default:                             return null;
        }
    }

    private static void WriteHttpJson(NetworkStream stream, string json, string status = "200 OK")
    {
        // Content-Length は文字数ではなくUTF-8のバイト数。
        // ログに日本語が載るため、ここを間違えるとレスポンスが途中で切れる
        byte[] payload = Encoding.UTF8.GetBytes(json);
        byte[] head = Encoding.ASCII.GetBytes(
            $"HTTP/1.1 {status}\r\n" +
            "Content-Type: application/json; charset=utf-8\r\n" +
            $"Content-Length: {payload.Length}\r\n" +
            // keep-aliveの状態機械を持たない。1接続1リクエストで閉じる
            "Connection: close\r\n\r\n");

        stream.Write(head, 0, head.Length);
        stream.Write(payload, 0, payload.Length);
        stream.Flush();
    }
}
