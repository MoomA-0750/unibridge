// =============================================================================
// UnibridgeTools.cs
// Unity Editor側のバッチメソッド群。
// バックエンドから -executeMethod で呼び出される。
//
// 配置先: Assets/Editor/UnibridgeTools.cs
// =============================================================================

using System;
using System.Collections.Generic;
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
            // Assets/scene/ 直下のものを優先（大文字小文字を区別しない。
            // 実プロジェクトでは "Assets/Scene/" のように大文字始まりのことが多く、
            // Containsの大文字小文字区別により優先ソートが機能しないバグがあった）
            var sorted = guids
                .Select(g => AssetDatabase.GUIDToAssetPath(g))
                .OrderBy(p => p.IndexOf("/scene/", StringComparison.OrdinalIgnoreCase) >= 0 ? 0 : 1)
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
    // カメラをシーン内のRendererの合成バウンディングボックスに収まるよう自動調整する。
    // Phase 0の実測でアバターがフレームの約2%しか写っていなかった問題への対応。
    // VRCSDKの型に直接依存すると、SDK未導入プロジェクトでのコンパイルが壊れるため、
    // 「シーン内の全Renderer」から汎用的にバウンディングボックスを求める方式にした。
    // -------------------------------------------------------------------------
    private static void FrameCameraOnContent(Camera cam)
    {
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
            return;
        }

        Bounds bounds = renderers[0].bounds;
        for (int i = 1; i < renderers.Length; i++)
            bounds.Encapsulate(renderers[i].bounds);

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
        float distance = Mathf.Max(distanceForHeight, distanceForWidth) * 1.15f;

        // やや正面・やや高い位置から見下ろす角度（VRChatアバターの立ち姿を
        // 想定した構図。真正面だと単調になるため少し見下ろす）
        Vector3 direction = new Vector3(0f, 0.15f, -1f).normalized;
        cam.transform.position = bounds.center - direction * distance;
        cam.transform.LookAt(bounds.center);

        Debug.Log($"[UnibridgeTools] カメラを自動フレーミングしました（center={bounds.center}, halfHeight={halfHeight:F2}, halfWidth={halfWidth:F2}, distance={distance:F2}）");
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

            // カメラをアバター（シーン内Rendererの合成bounds）に合わせて自動調整する
            FrameCameraOnContent(cam);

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
        string hierarchyPath = null)
    {
        Transform t = go.transform;
        outNodes.Add(new GameObjectNode
        {
            id = hierarchyPath ?? GlobalObjectId.GetGlobalObjectIdSlow(go).ToString(),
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
            FlattenNode(child.gameObject, myIndex, outNodes, childPath);
        }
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
            foreach (GameObject go in scene.GetRootGameObjects())
            {
                FlattenNode(go, -1, nodes);
            }

            var dump = new HierarchyDump
            {
                scenePath = loadedScene ?? scene.path,
                prefabPath = "",
                nodes = nodes.ToArray(),
            };

            string json = JsonUtility.ToJson(dump, true);
            string outPath = Path.Combine(dir, "hierarchy.json");
            File.WriteAllText(outPath, json);
            Debug.Log($"[UnibridgeTools] Hierarchy dumped: {outPath}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] DumpHierarchy failed: {e}");
            EditorApplication.Exit(1);
            return;
        }
        EditorApplication.Exit(0);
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
                EditorApplication.Exit(1);
                return;
            }

            root = PrefabUtility.LoadPrefabContents(prefabPath);

            var nodes = new List<GameObjectNode>();
            FlattenNode(root, -1, nodes, "");

            var dump = new HierarchyDump
            {
                scenePath = "",
                prefabPath = prefabPath,
                nodes = nodes.ToArray(),
            };

            string json = JsonUtility.ToJson(dump, true);
            string outPath = Path.Combine(dir, "hierarchy.json");
            File.WriteAllText(outPath, json);
            Debug.Log($"[UnibridgeTools] Prefab hierarchy dumped: {prefabPath}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] DumpPrefabHierarchy failed: {e}");
            EditorApplication.Exit(1);
            return;
        }
        finally
        {
            if (root != null) PrefabUtility.UnloadPrefabContents(root);
        }
        EditorApplication.Exit(0);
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
        public string value;
        // SerializedProperty.propertyPath。編集時に対象を再特定するための技術的な識別子
        public string path;
        // SerializedPropertyType名。編集時にどう値を書き戻すか判断するために使う
        public string type;
        // 単純型（Integer/Boolean/Float/String）のみtrue。Phase 2タスク3では
        // Vector3等の複合型・ObjectReference・Enumは編集対象外にしている
        public bool editable;
        // 配列要素の場合、その配列プロパティのpath。トップレベルのプロパティでは空文字。
        // frontendはこれを見て折りたたみのグループを作る。
        // （見た目の字下げを name に埋め込むのではなく、階層はデータ構造で表す）
        public string arrayOwnerPath;
    }

    [Serializable]
    private class ComponentDetail
    {
        public string type;
        public PropertyEntry[] properties;
    }

    [Serializable]
    private class GameObjectDetail
    {
        public string id;
        public string name;
        public ComponentDetail[] components;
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
                Vector3 v = prop.quaternionValue.eulerAngles;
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
                return prop.isArray ? $"[{prop.arraySize} 件]" : "(...)";
            default:
                return prop.propertyType.ToString();
        }
    }

    // 配列要素の表示上限。
    // frontendが折りたたんで表示するようになったため、既定値による省略はやめて
    // 全要素を出す方針にした（BlendShapeが756件あっても畳んでおけば邪魔にならず、
    // 「日本語名のBlendShapeがあるか見たい」といった用途に応えられる）。
    // これは暴走防止の保険で、超えた場合は未表示件数を明示する
    private const int ArrayExpandCap = 2000;

    /// <summary>
    /// 配列要素が「既定値のまま」かどうか。要素数の多い配列
    /// （BlendShapeWeightは756件など）から、実際に触られたものだけを拾うのに使う。
    /// 判定できない型は「既定値ではない」扱いにして必ず出す（取りこぼさない側に倒す）。
    /// </summary>
    private static bool IsDefaultValue(SerializedProperty p)
    {
        switch (p.propertyType)
        {
            case SerializedPropertyType.Float: return Mathf.Approximately(p.floatValue, 0f);
            case SerializedPropertyType.Integer: return p.intValue == 0;
            case SerializedPropertyType.Boolean: return !p.boolValue;
            case SerializedPropertyType.String: return string.IsNullOrEmpty(p.stringValue);
            case SerializedPropertyType.ObjectReference: return p.objectReferenceValue == null;
            default: return false;
        }
    }

    private static bool IsEditableType(SerializedPropertyType t)
    {
        return t == SerializedPropertyType.Integer
            || t == SerializedPropertyType.Boolean
            || t == SerializedPropertyType.Float
            || t == SerializedPropertyType.String;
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

    /// <summary>
    /// 配列プロパティの全要素を list に展開する。
    ///
    /// frontendが折りたたんで表示するため、要素数が多くても全部出す。
    /// 代わりに親行(parentEntry)へ「うち何件が既定値以外か」を書き戻し、
    /// 畳んだままでも「実際に設定されている要素がいくつあるか」が分かるようにする。
    /// </summary>
    private static void ExpandArrayElements(
        SerializedProperty arrayProp,
        List<PropertyEntry> list,
        string[] elementLabels,
        PropertyEntry parentEntry)
    {
        int size = arrayProp.arraySize;
        int shown = 0;
        int nonDefault = 0;
        int notReached = 0;

        for (int i = 0; i < size; i++)
        {
            if (shown >= ArrayExpandCap) { notReached = size - i; break; }

            SerializedProperty el = arrayProp.GetArrayElementAtIndex(i);
            if (!IsDefaultValue(el)) nonDefault++;

            // ラベルが引けない要素（メッシュ差し替えで件数が食い違う場合など）は
            // 添字だけにフォールバックする
            string label = (elementLabels != null && i < elementLabels.Length)
                ? elementLabels[i]
                : null;

            list.Add(new PropertyEntry
            {
                name = string.IsNullOrEmpty(label) ? $"[{i}]" : $"[{i}] {label}",
                value = PropertyToDisplayString(el),
                path = el.propertyPath,
                type = el.propertyType.ToString(),
                editable = IsEditableType(el.propertyType),
                arrayOwnerPath = arrayProp.propertyPath,
            });
            shown++;
        }

        // 親行の値を「件数＋既定値以外の件数」に差し替える。
        // 打ち切りが起きた場合は未表示件数を必ず明示する（静かに切り捨てない）
        parentEntry.value = notReached > 0
            ? $"[{size} 件／うち{nonDefault}件が既定値以外／{notReached}件は表示上限({ArrayExpandCap})のため未表示]"
            : $"[{size} 件／うち{nonDefault}件が既定値以外]";
    }

    /// <summary>
    /// コンポーネントの直下の可視プロパティを列挙する。
    /// NextVisible(false)で兄弟だけを辿るので、ネストした構造体の中までは再帰しないが、
    /// **配列だけは中身を展開する**（マテリアルやBlendShapeWeightが要素数だけしか
    /// 見えず、Prefab Variantの差分がUIから分からなかったため。
    /// dev/done/phase2-prefab-variant-verify/ 参照）。
    /// </summary>
    private static PropertyEntry[] DumpComponentProperties(Component comp)
    {
        var so = new SerializedObject(comp);
        var list = new List<PropertyEntry>();
        SerializedProperty it = so.GetIterator();
        bool enterChildren = true;
        while (it.NextVisible(enterChildren))
        {
            enterChildren = false;
            if (it.name == "m_Script") continue; // スクリプト参照は内部情報なので除外
            var entry = new PropertyEntry
            {
                name = it.displayName,
                value = PropertyToDisplayString(it),
                path = it.propertyPath,
                type = it.propertyType.ToString(),
                editable = IsEditableType(it.propertyType),
                arrayOwnerPath = "",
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
        }
        return list.ToArray();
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
                EditorApplication.Exit(1);
                return;
            }

            if (!GlobalObjectId.TryParse(targetId, out GlobalObjectId gid))
            {
                Debug.LogError($"[UnibridgeTools] GlobalObjectIdのパースに失敗: {targetId}");
                EditorApplication.Exit(1);
                return;
            }

            UnityEngine.Object obj = GlobalObjectId.GlobalObjectIdentifierToObjectSlow(gid);
            GameObject go = obj as GameObject;
            if (go == null)
            {
                Debug.LogError($"[UnibridgeTools] 指定されたGameObjectが見つかりません: {targetId}");
                EditorApplication.Exit(1);
                return;
            }

            var detail = new GameObjectDetail
            {
                id = targetId,
                name = go.name,
                components = go.GetComponents<Component>()
                    .Where(c => c != null)
                    .Select(c => new ComponentDetail
                    {
                        type = c.GetType().Name,
                        properties = DumpComponentProperties(c),
                    })
                    .ToArray(),
            };

            string json = JsonUtility.ToJson(detail, true);
            string outPath = Path.Combine(dir, "inspector.json");
            File.WriteAllText(outPath, json);
            Debug.Log($"[UnibridgeTools] Inspector detail dumped: {outPath}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] DumpGameObjectDetail failed: {e}");
            EditorApplication.Exit(1);
            return;
        }
        EditorApplication.Exit(0);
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
                EditorApplication.Exit(1);
                return;
            }
            string targetPath = GetArg("-targetPath") ?? "";

            root = PrefabUtility.LoadPrefabContents(prefabPath);
            GameObject go = targetPath.Length == 0 ? root : root.transform.Find(targetPath)?.gameObject;
            if (go == null)
            {
                Debug.LogError($"[UnibridgeTools] 指定されたGameObjectが見つかりません: {targetPath}");
                EditorApplication.Exit(1);
                return;
            }

            var detail = new GameObjectDetail
            {
                id = targetPath,
                name = go.name,
                components = go.GetComponents<Component>()
                    .Where(c => c != null)
                    .Select(c => new ComponentDetail
                    {
                        type = c.GetType().Name,
                        properties = DumpComponentProperties(c),
                    })
                    .ToArray(),
            };

            string json = JsonUtility.ToJson(detail, true);
            string outPath = Path.Combine(dir, "inspector.json");
            File.WriteAllText(outPath, json);
            Debug.Log($"[UnibridgeTools] Prefab GameObject detail dumped: {targetPath}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] DumpPrefabGameObjectDetail failed: {e}");
            EditorApplication.Exit(1);
            return;
        }
        finally
        {
            if (root != null) PrefabUtility.UnloadPrefabContents(root);
        }
        EditorApplication.Exit(0);
    }

    // -------------------------------------------------------------------------
    // 指定したGameObjectのプロパティを編集して保存する（Phase 2 タスク3）
    // 呼び出し: -executeMethod UnibridgeTools.ApplyGameObjectEdit
    //           -targetId <GlobalObjectId文字列> -editsPath <編集内容JSONのパス>
    //           [-scenePath Assets/scene/foo.unity]
    //
    // 対応する型はInteger/Boolean/Float/Stringのみ（Vector3等の複合型・
    // ObjectReference・Enumはスコープ外。構造的な変更(GameObject/コンポーネントの
    // 追加削除)もスコープ外）。
    // -------------------------------------------------------------------------

    [Serializable]
    private class PropertyEdit
    {
        public int componentIndex;
        public string path;
        public string type;
        public string value;
    }

    [Serializable]
    private class PropertyEditRequest
    {
        public PropertyEdit[] edits;
    }

    private static void ApplyEditToProperty(SerializedProperty prop, string type, string value)
    {
        switch (type)
        {
            case "Integer":
                prop.intValue = int.Parse(value, System.Globalization.CultureInfo.InvariantCulture);
                break;
            case "Boolean":
                prop.boolValue = bool.Parse(value);
                break;
            case "Float":
                prop.floatValue = float.Parse(value, System.Globalization.CultureInfo.InvariantCulture);
                break;
            case "String":
                prop.stringValue = value;
                break;
            default:
                throw new Exception($"編集に対応していない型です: {type}");
        }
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
                EditorApplication.Exit(1);
                return;
            }

            if (!GlobalObjectId.TryParse(targetId, out GlobalObjectId gid))
            {
                Debug.LogError($"[UnibridgeTools] GlobalObjectIdのパースに失敗: {targetId}");
                EditorApplication.Exit(1);
                return;
            }

            GameObject go = GlobalObjectId.GlobalObjectIdentifierToObjectSlow(gid) as GameObject;
            if (go == null)
            {
                Debug.LogError($"[UnibridgeTools] 指定されたGameObjectが見つかりません: {targetId}");
                EditorApplication.Exit(1);
                return;
            }

            string editsJson = File.ReadAllText(editsPath);
            var request = JsonUtility.FromJson<PropertyEditRequest>(editsJson);
            if (request == null || request.edits == null || request.edits.Length == 0)
            {
                Debug.LogError("[UnibridgeTools] 編集内容が空です");
                EditorApplication.Exit(1);
                return;
            }

            // nullコンポーネント（missing script等）を除いた配列。DumpGameObjectDetailと
            // 同じ絞り込みに揃えないとcomponentIndexがずれる
            Component[] components = go.GetComponents<Component>().Where(c => c != null).ToArray();

            // 1件でも失敗したら保存しない（部分的な破損状態を作らないため、
            // すべて適用し終えてから最後にまとめて保存する）
            foreach (PropertyEdit edit in request.edits)
            {
                if (edit.componentIndex < 0 || edit.componentIndex >= components.Length)
                    throw new Exception($"componentIndexが不正です: {edit.componentIndex}");

                var so = new SerializedObject(components[edit.componentIndex]);
                SerializedProperty prop = so.FindProperty(edit.path);
                if (prop == null)
                    throw new Exception($"プロパティが見つかりません: {edit.path}");

                ApplyEditToProperty(prop, edit.type, edit.value);
                so.ApplyModifiedProperties();
                Debug.Log($"[UnibridgeTools] {components[edit.componentIndex].GetType().Name}.{edit.path} を更新: {edit.value}");
            }

            var scene = EditorSceneManager.GetActiveScene();
            EditorSceneManager.MarkSceneDirty(scene);
            EditorSceneManager.SaveScene(scene);
            Debug.Log($"[UnibridgeTools] シーンを保存しました: {scene.path}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] ApplyGameObjectEdit failed: {e}");
            EditorApplication.Exit(1);
            return;
        }
        EditorApplication.Exit(0);
    }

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
                EditorApplication.Exit(1);
                return;
            }
            string targetPath = GetArg("-targetPath") ?? "";

            string editsJson = File.ReadAllText(editsPath);
            var request = JsonUtility.FromJson<PropertyEditRequest>(editsJson);
            if (request == null || request.edits == null || request.edits.Length == 0)
            {
                Debug.LogError("[UnibridgeTools] 編集内容が空です");
                EditorApplication.Exit(1);
                return;
            }

            root = PrefabUtility.LoadPrefabContents(prefabPath);
            GameObject go = targetPath.Length == 0 ? root : root.transform.Find(targetPath)?.gameObject;
            if (go == null)
            {
                Debug.LogError($"[UnibridgeTools] 指定されたGameObjectが見つかりません: {targetPath}");
                EditorApplication.Exit(1);
                return;
            }

            // nullコンポーネントを除いた配列。ダンプ時と同じ絞り込みに揃える
            Component[] components = go.GetComponents<Component>().Where(c => c != null).ToArray();

            // 1件でも失敗したら保存しない（シーン版と同じ設計）
            foreach (PropertyEdit edit in request.edits)
            {
                if (edit.componentIndex < 0 || edit.componentIndex >= components.Length)
                    throw new Exception($"componentIndexが不正です: {edit.componentIndex}");

                var so = new SerializedObject(components[edit.componentIndex]);
                SerializedProperty prop = so.FindProperty(edit.path);
                if (prop == null)
                    throw new Exception($"プロパティが見つかりません: {edit.path}");

                ApplyEditToProperty(prop, edit.type, edit.value);
                so.ApplyModifiedProperties();
                Debug.Log($"[UnibridgeTools] {components[edit.componentIndex].GetType().Name}.{edit.path} を更新: {edit.value}");
            }

            PrefabUtility.SaveAsPrefabAsset(root, prefabPath);
            Debug.Log($"[UnibridgeTools] Prefabを保存しました: {prefabPath}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] ApplyPrefabGameObjectEdit failed: {e}");
            EditorApplication.Exit(1);
            return;
        }
        finally
        {
            if (root != null) PrefabUtility.UnloadPrefabContents(root);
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
