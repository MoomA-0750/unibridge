// =============================================================================
// UnibridgeTools.cs
// Unity Editor側のバッチメソッド群。
// バックエンドから -executeMethod で呼び出される。
//
// 配置先: Assets/Editor/UnibridgeTools.cs
// =============================================================================

using System;
using System.IO;
using System.Linq;
using UnityEngine;
using UnityEditor;
using UnityEditor.SceneManagement;

public static class UnibridgeTools
{
    // -------------------------------------------------------------------------
    // 共通: コマンドライン引数を取得するユーティリティ
    // -------------------------------------------------------------------------
    private static string GetArg(string name)
    {
        string[] args = System.Environment.GetCommandLineArgs();
        for (int i = 0; i < args.Length - 1; i++)
        {
            if (args[i] == name) return args[i + 1];
        }
        return null;
    }

    // -------------------------------------------------------------------------
    // シーンをロードするユーティリティ
    // 優先順位:
    //   1. コマンドライン引数 -scenePath
    //   2. 環境変数 UNIBRIDGE_SCENE_PATH
    //   3. Assets 以下の最初の .unity ファイル（自動検出）
    // -------------------------------------------------------------------------
    private static bool TryLoadScene(out string loadedPath)
    {
        loadedPath = null;

        // 1. コマンドライン引数
        string scenePath = GetArg("-scenePath");

        // 2. 環境変数
        if (string.IsNullOrEmpty(scenePath))
            scenePath = System.Environment.GetEnvironmentVariable("UNIBRIDGE_SCENE_PATH");

        // 3. 自動検出
        if (string.IsNullOrEmpty(scenePath))
        {
            string[] guids = AssetDatabase.FindAssets("t:Scene", new[] { "Assets" });
            if (guids.Length == 0)
            {
                Debug.LogWarning("[UnibridgeTools] シーンが見つかりませんでした。空のシーンでキャプチャします。");
                return false;
            }
            // Assets/scene/ 直下のものを優先
            var sorted = guids
                .Select(g => AssetDatabase.GUIDToAssetPath(g))
                .OrderBy(p => p.Contains("/scene/") ? 0 : 1)
                .ThenBy(p => p);
            scenePath = sorted.First();
        }

        Debug.Log($"[UnibridgeTools] シーンを開きます: {scenePath}");
        var scene = EditorSceneManager.OpenScene(scenePath, OpenSceneMode.Single);
        if (!scene.IsValid())
        {
            Debug.LogError($"[UnibridgeTools] シーンのオープンに失敗: {scenePath}");
            return false;
        }

        loadedPath = scenePath;
        return true;
    }

    // -------------------------------------------------------------------------
    // スクリーンショット取得
    // 呼び出し: -executeMethod UnibridgeTools.CaptureScreenshot [-scenePath Assets/scene/foo.unity]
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

            // カメラを取得（シーン内の MainCamera を優先）
            Camera cam = Camera.main;
            bool tempCamera = false;
            if (cam == null)
            {
                // シーン内の全カメラから最初のものを使う
                Camera[] allCams = UnityEngine.Object.FindObjectsOfType<Camera>();
                if (allCams.Length > 0)
                {
                    cam = allCams[0];
                    Debug.Log($"[UnibridgeTools] Camera.main が見つからず、{cam.name} を使用します");
                }
                else
                {
                    // カメラが一切ない場合は仮カメラ（スカイボックスで描画）
                    GameObject go = new GameObject("_UnibridgeCamera");
                    cam = go.AddComponent<Camera>();
                    cam.clearFlags = CameraClearFlags.Skybox;
                    cam.transform.position = new Vector3(0, 1.5f, -3f);
                    cam.transform.rotation = Quaternion.Euler(10f, 0f, 0f);
                    tempCamera = true;
                    Debug.LogWarning("[UnibridgeTools] カメラが見つかりません。仮カメラを使用します");
                }
            }

            int width  = 1280;
            int height = 720;

            RenderTexture rt = new RenderTexture(width, height, 24, RenderTextureFormat.ARGB32);
            cam.targetTexture = rt;
            cam.Render();

            RenderTexture.active = rt;
            Texture2D tex = new Texture2D(width, height, TextureFormat.RGB24, false);
            tex.ReadPixels(new Rect(0, 0, width, height), 0, 0);
            tex.Apply();

            cam.targetTexture = null;
            RenderTexture.active = null;

            // 仮カメラを削除
            if (tempCamera)
                UnityEngine.Object.DestroyImmediate(cam.gameObject);

            byte[] png = tex.EncodeToPNG();
            File.WriteAllBytes(outPath, png);

            Debug.Log($"[UnibridgeTools] Screenshot saved: {outPath}");
            if (loadedScene != null)
                Debug.Log($"[UnibridgeTools] Scene: {loadedScene}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] CaptureScreenshot failed: {e}");
            EditorApplication.Exit(1);
            return;
        }

        EditorApplication.Exit(0);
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
            EditorApplication.Exit(1);
            return;
        }
        EditorApplication.Exit(0);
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
            EditorApplication.Exit(1);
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
            EditorApplication.Exit(1);
            return;
        }
        EditorApplication.Exit(0);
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
            EditorApplication.Exit(1);
            return;
        }
        try
        {
            var scene = EditorSceneManager.OpenScene(scenePath);
            EditorSceneManager.SaveScene(scene);
            AssetDatabase.SaveAssets();
            Debug.Log($"[UnibridgeTools] Scene saved: {scenePath}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] BuildScene failed: {e}");
            EditorApplication.Exit(1);
            return;
        }
        EditorApplication.Exit(0);
    }

    // -------------------------------------------------------------------------
    // unitypackage インポート
    // 呼び出し: -executeMethod UnibridgeTools.ImportPackage -packagePath /path/to/foo.unitypackage
    // -------------------------------------------------------------------------
    public static void ImportPackage()
    {
        string packagePath = GetArg("-packagePath");
        if (string.IsNullOrEmpty(packagePath))
        {
            Debug.LogError("[UnibridgeTools] -packagePath not specified");
            EditorApplication.Exit(1);
            return;
        }
        try
        {
            AssetDatabase.ImportPackage(packagePath, interactive: false);
            AssetDatabase.Refresh();
            Debug.Log($"[UnibridgeTools] Package imported: {packagePath}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] ImportPackage failed: {e}");
            EditorApplication.Exit(1);
            return;
        }
        EditorApplication.Exit(0);
    }
}
