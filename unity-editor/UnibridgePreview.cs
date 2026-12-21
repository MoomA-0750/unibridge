// =============================================================================
// UnibridgePreview.cs
// 選んだ物のプレビューを、頼まれた大きさ・角度で描いて返す（画面の「Preview」パネル）。
//
// UnibridgeTools の一部（partial）。Inspector の下のプレビュー欄を撮るのではなく、自分で描く。
// 撮る形では、欄の大きさが窓に引きずられて縦長になる・画像にする枚数の上限で絵が付かない・
// 後から届く絵（AssetPreview）や時間で動く絵が撮れない、が残るため（2026-11-01）。
//
//   - Material: 球に塗って描く（Unity の Material の Inspector と同じ）
//   - Mesh: 既定の材質で形を描く
//   - GameObject（Prefab・シーンの物）: 子の Renderer を全部、今の姿で描く（SkinnedMesh は今の形を焼いて描く）
//   - Texture・Sprite: 縦横比を保ってそのまま返す（透明を残すので PNG）
//   - それ以外: Unity の Editor が描ける静止画（RenderStaticPreview）があればそれ
//
// 呼び出し: -executeMethod UnibridgeTools.RenderObjectPreview -out <path>
//           (-assetPath Assets/... | -targetId <GlobalObjectId>) [-width 512] [-height 512] [-yaw 30] [-pitch 15]
//           [-distance 1]（寄り。1 で形に合わせた距離、小さいほど寄る）[-rev N]（画面が中身の変化を数えた番号）
// 配信（UnibridgeFrameStream.cs の `-objectPreview 1`）も同じ材料で描く。回すたびに作り直すと重いので、
// 描く場（PreviewRenderUtility）と焼いた形は使い回し、シーン・アセットが変わったら捨てる（2026-11-19）
// 結果: `[UnibridgePreview] object {"kind":..., "format":"jpg"|"png", "width":..., "height":...}` の1行
//       （描けない物は kind が "none" で、絵は書かない）
//
// 配置先: Assets/Editor/UnibridgePreview.cs
// =============================================================================

using System;
using System.Collections.Generic;
using System.IO;
using UnityEngine;
using UnityEditor;

public static partial class UnibridgeTools
{
    private static Mesh previewSphereMesh;
    private static Material previewFallbackMaterial;

    public static void RenderObjectPreview()
    {
        try
        {
            string outPath = GetArg("-out");
            if (string.IsNullOrEmpty(outPath)) throw new UnibridgeError("preview.out_required", "-out is required");
            // ★画素の細かい画面（Retina・スマホ）で広いパネルだと 1024 で荒かった（2026-11-18、本人の頼み）
            int width = Mathf.Clamp(ParseIntArg("-width", 512), 32, 2048);
            int height = Mathf.Clamp(ParseIntArg("-height", 512), 32, 2048);
            float yaw = ParseFloatArg("-yaw", 30f);
            float pitch = Mathf.Clamp(ParseFloatArg("-pitch", 15f), -89f, 89f);
            float zoom = ClampPreviewZoom(ParseFloatArg("-distance", 1f));

            string assetPath = GetArg("-assetPath");
            // シーンの物は、そのシーンを開いてから探す（Unity を起こし直した直後はシーンが開いていない）
            if (string.IsNullOrEmpty(assetPath)) TryLoadScene(out string _, true);
            UnityEngine.Object target = ResolvePreviewTarget(assetPath, GetArg("-targetId"));

            Texture2D tex = RenderObjectPreviewTexture(target, assetPath, width, height, yaw, pitch, zoom, out string kind);
            if (tex == null)
            {
                Debug.Log("[UnibridgePreview] object {\"kind\":\"none\",\"name\":\"" + EscapeJson(target.name) + "\"}");
                Done(0);
                return;
            }
            try
            {
                bool png = kind == "texture";
                byte[] bytes = png ? tex.EncodeToPNG() : tex.EncodeToJPG(90);
                string tmp = outPath + ".tmp";
                Directory.CreateDirectory(Path.GetDirectoryName(outPath));
                File.WriteAllBytes(tmp, bytes);
                if (File.Exists(outPath)) File.Delete(outPath);
                File.Move(tmp, outPath);
                Debug.Log("[UnibridgePreview] object {\"kind\":\"" + kind + "\",\"format\":\"" + (png ? "png" : "jpg")
                          + "\",\"width\":" + tex.width + ",\"height\":" + tex.height
                          + ",\"name\":\"" + EscapeJson(target.name) + "\"}");
            }
            finally
            {
                UnityEngine.Object.DestroyImmediate(tex);
            }
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] RenderObjectPreview failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    private static UnityEngine.Object ResolvePreviewTarget(string assetPath, string targetId)
    {
        if (!string.IsNullOrEmpty(assetPath))
        {
            UnityEngine.Object asset = AssetDatabase.LoadMainAssetAtPath(assetPath);
            if (asset == null) throw new UnibridgeError("preview.asset_not_found", $"Asset not found: {assetPath}", "path", assetPath);
            return asset;
        }
        if (string.IsNullOrEmpty(targetId)) throw new UnibridgeError("preview.target_required", "-assetPath or -targetId is required");
        if (!GlobalObjectId.TryParse(targetId, out GlobalObjectId gid))
            throw new UnibridgeError("preview.invalid_id", $"Invalid GlobalObjectId: {targetId}", "id", targetId);
        UnityEngine.Object obj = GlobalObjectId.GlobalObjectIdentifierToObjectSlow(gid);
        if (obj == null) throw new UnibridgeError("preview.target_not_found", $"Target not found: {targetId}", "id", targetId);
        return obj;
    }

    private static Texture2D RenderObjectPreviewTexture(
        UnityEngine.Object target, string assetPath, int width, int height, float yaw, float pitch, float zoom, out string kind)
    {
        if (target is Sprite sprite && sprite.texture != null)
        {
            kind = "texture";
            return RenderTextureFit(sprite.texture, width, height);
        }
        if (target is Texture2D || target is RenderTexture)
        {
            kind = "texture";
            return RenderTextureFit((Texture)target, width, height);
        }
        ObjectPreviewScene scene = GetObjectPreviewScene(target, assetPath, GetArg("-rev"));
        if (scene != null)
        {
            kind = scene.kind;
            if (scene.items.Count == 0) { kind = "none"; return null; }
            return RenderPreviewMeshes(scene.items, scene.bounds, width, height, yaw, pitch, zoom);
        }

        // それ以外は、Unity の Editor が描ける静止画があればそれを使う（アニメーション・音などは描けないことが多い）
        kind = "static";
        if (string.IsNullOrEmpty(assetPath)) assetPath = AssetDatabase.GetAssetPath(target);
        Editor editor = Editor.CreateEditor(target);
        try
        {
            if (editor == null || !editor.HasPreviewGUI()) { kind = "none"; return null; }
            Texture2D still = editor.RenderStaticPreview(assetPath, null, width, height);
            if (still == null) kind = "none";
            return still;
        }
        finally
        {
            if (editor != null) UnityEngine.Object.DestroyImmediate(editor);
        }
    }

    private struct PreviewMeshItem
    {
        public Mesh mesh;
        public Matrix4x4 matrix;
        public Material[] materials;
    }

    /// <summary>子の Renderer を、今の姿で描く材料にする（SkinnedMesh はブレンドシェイプ・骨の今の形を焼く）</summary>
    private static List<PreviewMeshItem> CollectPreviewMeshes(GameObject root, List<Mesh> baked, out Bounds bounds)
    {
        var items = new List<PreviewMeshItem>();
        bounds = new Bounds();
        bool any = false;
        foreach (Renderer r in root.GetComponentsInChildren<Renderer>(false))
        {
            if (!r.enabled) continue;
            Mesh mesh = null;
            Matrix4x4 matrix;
            if (r is SkinnedMeshRenderer smr)
            {
                if (smr.sharedMesh == null) continue;
                mesh = new Mesh { hideFlags = HideFlags.HideAndDontSave };
                smr.BakeMesh(mesh, false);
                baked.Add(mesh);
                matrix = Matrix4x4.TRS(smr.transform.position, smr.transform.rotation, Vector3.one);
            }
            else if (r is MeshRenderer)
            {
                MeshFilter mf = r.GetComponent<MeshFilter>();
                if (mf == null || mf.sharedMesh == null) continue;
                mesh = mf.sharedMesh;
                matrix = r.transform.localToWorldMatrix;
            }
            else continue;

            items.Add(new PreviewMeshItem { mesh = mesh, matrix = matrix, materials = r.sharedMaterials });
            // Prefab のアセットでは Renderer.bounds が当てにならないので、形の箱を自分で写す
            Bounds b = TransformBounds(mesh.bounds, matrix);
            if (!any) { bounds = b; any = true; }
            else bounds.Encapsulate(b);
        }
        return items;
    }

    private static Bounds TransformBounds(Bounds local, Matrix4x4 m)
    {
        Vector3 c = local.center, e = local.extents;
        var b = new Bounds(m.MultiplyPoint3x4(c), Vector3.zero);
        for (int i = 0; i < 8; i++)
        {
            var corner = new Vector3(
                (i & 1) == 0 ? -e.x : e.x,
                (i & 2) == 0 ? -e.y : e.y,
                (i & 4) == 0 ? -e.z : e.z);
            b.Encapsulate(m.MultiplyPoint3x4(c + corner));
        }
        return b;
    }

    private static float ClampPreviewZoom(float z) => Mathf.Clamp(float.IsNaN(z) || z <= 0f ? 1f : z, 0.05f, 10f);

    // --- 描く材料の使い回し -------------------------------------------------------
    // ★回すたびに PreviewRenderUtility（中に専用のシーンを作る）を作って捨て、アバターの SkinnedMesh を
    //   全部焼き直していた。検証用アバタープロジェクト で1枚 100〜200ms かかり、Preview を回すと 6〜9 枚／秒しか出なかった
    //   （2026-11-19、本人の「もっさりしている」）。描く場は1つを使い回し、焼いた形は対象と画面の番号（-rev）
    //   ごとに取っておく。シーン・アセットが変わった（ObjectChangeEvents・Undo）ら捨てて焼き直す

    private class ObjectPreviewScene
    {
        public string key;
        public string kind;
        public List<PreviewMeshItem> items = new List<PreviewMeshItem>();
        public readonly List<Mesh> baked = new List<Mesh>();
        public Bounds bounds;
    }

    private static ObjectPreviewScene objectPreviewScene;
    private static PreviewRenderUtility objectPreviewPru;
    private static RenderTexture objectPreviewTarget;

    [InitializeOnLoadMethod]
    private static void HookObjectPreviewCache()
    {
        ObjectChangeEvents.changesPublished += OnObjectPreviewChanges;
        Undo.undoRedoPerformed += DropObjectPreviewScene;
        AssemblyReloadEvents.beforeAssemblyReload += ReleaseObjectPreview;
        EditorApplication.quitting += ReleaseObjectPreview;
    }

    private static void OnObjectPreviewChanges(ref ObjectChangeEventStream stream) => DropObjectPreviewScene();

    private static void DropObjectPreviewScene()
    {
        if (objectPreviewScene == null) return;
        foreach (Mesh m in objectPreviewScene.baked) if (m != null) UnityEngine.Object.DestroyImmediate(m);
        objectPreviewScene = null;
    }

    private static void ReleaseObjectPreview()
    {
        DropObjectPreviewScene();
        if (objectPreviewPru != null)
        {
            objectPreviewPru.Cleanup();
            objectPreviewPru = null;
        }
        if (objectPreviewTarget != null)
        {
            objectPreviewTarget.Release();
            UnityEngine.Object.DestroyImmediate(objectPreviewTarget);
            objectPreviewTarget = null;
        }
    }

    private static PreviewRenderUtility SharedObjectPreviewPru()
    {
        if (objectPreviewPru == null) objectPreviewPru = new PreviewRenderUtility();
        return objectPreviewPru;
    }

    /// <summary>形のある物（Material・Mesh・GameObject）の描く材料。形の無い物は null</summary>
    private static ObjectPreviewScene GetObjectPreviewScene(UnityEngine.Object target, string assetPath, string rev)
    {
        if (!(target is Material) && !(target is Mesh) && !(target is GameObject)) return null;
        string key = (string.IsNullOrEmpty(assetPath) ? target.GetInstanceID().ToString() : assetPath) + "|" + (rev ?? "");
        // ★Material は球と材質の参照だけなので、材質の値が変わってもそのまま描き直せる。取っておくのは形の方
        if (objectPreviewScene != null && objectPreviewScene.key == key) return objectPreviewScene;
        DropObjectPreviewScene();
        var scene = new ObjectPreviewScene { key = key };
        if (target is Material material)
        {
            scene.kind = "material";
            if (previewSphereMesh == null) previewSphereMesh = Resources.GetBuiltinResource<Mesh>("New-Sphere.fbx");
            scene.items.Add(new PreviewMeshItem { mesh = previewSphereMesh, matrix = Matrix4x4.identity, materials = new[] { material } });
            scene.bounds = previewSphereMesh.bounds;
        }
        else if (target is Mesh mesh)
        {
            scene.kind = "mesh";
            scene.items.Add(new PreviewMeshItem { mesh = mesh, matrix = Matrix4x4.identity, materials = new Material[0] });
            scene.bounds = mesh.bounds;
        }
        else
        {
            scene.kind = "object";
            scene.items = CollectPreviewMeshes((GameObject)target, scene.baked, out scene.bounds);
        }
        objectPreviewScene = scene;
        return scene;
    }

    private static void SetupPreviewCamera(PreviewRenderUtility pru, Bounds bounds, int width, int height, float yaw, float pitch, float zoom)
    {
        Camera cam = pru.camera;
        // 縦長の枠では横の画角で収まりを決める（縦の画角だけで決めると左右が切れる）
        float aspect = (float)width / height;
        float vfov = 30f;
        float hfov = 2f * Mathf.Atan(Mathf.Tan(vfov * 0.5f * Mathf.Deg2Rad) * aspect) * Mathf.Rad2Deg;
        float fov = Mathf.Min(vfov, hfov);
        float radius = Mathf.Max(bounds.extents.magnitude, 0.0001f);
        Quaternion rot = Quaternion.Euler(pitch, yaw, 0f);
        // ★形の箱の8隅が枠に収まる距離にする。外接球で決めていたので、腕を広げたアバターを縦長の枠で見ると
        //   上下にも左右にも大きく余り、とても小さく映った（2026-11-19、画面の点検）
        float tanV = Mathf.Tan(vfov * 0.5f * Mathf.Deg2Rad);
        float tanH = tanV * aspect;
        Quaternion inv = Quaternion.Inverse(rot);
        float fit = 0f;
        for (int i = 0; i < 8; i++)
        {
            Vector3 corner = bounds.extents;
            corner.x *= (i & 1) == 0 ? -1f : 1f;
            corner.y *= (i & 2) == 0 ? -1f : 1f;
            corner.z *= (i & 4) == 0 ? -1f : 1f;
            Vector3 c = inv * corner; // カメラから見た向き（z は奥）
            fit = Mathf.Max(fit, Mathf.Abs(c.x) / tanH - c.z, Mathf.Abs(c.y) / tanV - c.z);
        }
        if (fit <= 0f) fit = radius / Mathf.Sin(fov * 0.5f * Mathf.Deg2Rad);
        float dist = fit * 1.08f * zoom;
        cam.fieldOfView = vfov;
        cam.transform.rotation = rot;
        cam.transform.position = bounds.center + rot * new Vector3(0f, 0f, -dist);
        // 寄ると形の内側に入る。手前の面は距離に比べて小さく取る
        cam.nearClipPlane = Mathf.Max(0.0001f, Mathf.Max(dist * 0.01f, dist - radius * 1.5f));
        cam.farClipPlane = dist + radius * 1.5f;
        cam.clearFlags = CameraClearFlags.SolidColor;
        cam.backgroundColor = new Color(0.19f, 0.19f, 0.19f, 1f);

        pru.lights[0].intensity = 1.1f;
        pru.lights[0].transform.rotation = rot * Quaternion.Euler(40f, 40f, 0f);
        pru.lights[1].intensity = 0.6f;
        pru.lights[1].transform.rotation = rot * Quaternion.Euler(340f, 218f, 177f);
        pru.ambientColor = new Color(0.25f, 0.25f, 0.25f, 0f);
    }

    private static void DrawPreviewItems(PreviewRenderUtility pru, List<PreviewMeshItem> items)
    {
        if (previewFallbackMaterial == null)
            previewFallbackMaterial = new Material(Shader.Find("Standard")) { hideFlags = HideFlags.HideAndDontSave };
        foreach (PreviewMeshItem item in items)
        {
            if (item.mesh == null) continue;
            for (int sub = 0; sub < item.mesh.subMeshCount; sub++)
            {
                Material mat = item.materials.Length > 0 ? item.materials[Mathf.Min(sub, item.materials.Length - 1)] : null;
                pru.DrawMesh(item.mesh, item.matrix, mat != null ? mat : previewFallbackMaterial, sub);
            }
        }
    }

    private static Texture2D RenderPreviewMeshes(List<PreviewMeshItem> items, Bounds bounds, int width, int height, float yaw, float pitch, float zoom)
    {
        PreviewRenderUtility pru = SharedObjectPreviewPru();
        SetupPreviewCamera(pru, bounds, width, height, yaw, pitch, zoom);
        pru.BeginStaticPreview(new Rect(0, 0, width, height));
        DrawPreviewItems(pru, items);
        pru.Render(false, false);
        return pru.EndStaticPreview();
    }

    /// <summary>
    /// 配信の1枚（UnibridgeFrameStream.cs の `-objectPreview 1`）。描いた RenderTexture を返し、読むのは配信の側
    /// （GPU で NV12 にして AsyncGPUReadback）。描けない物は null と理由
    /// </summary>
    private static RenderTexture RenderObjectPreviewForStream(int width, int height, out string error)
    {
        error = null;
        string assetPath = GetArg("-assetPath");
        UnityEngine.Object target;
        try
        {
            target = ResolvePreviewTarget(assetPath, GetArg("-targetId"));
        }
        catch (Exception e)
        {
            error = e.Message;
            return null;
        }
        ObjectPreviewScene scene = GetObjectPreviewScene(target, assetPath, GetArg("-rev"));
        if (scene == null || scene.items.Count == 0)
        {
            error = "not-rotatable";
            return null;
        }
        float yaw = ParseFloatArg("-yaw", 30f);
        float pitch = Mathf.Clamp(ParseFloatArg("-pitch", 15f), -89f, 89f);
        float zoom = ClampPreviewZoom(ParseFloatArg("-distance", 1f));
        if (objectPreviewTarget == null || objectPreviewTarget.width != width || objectPreviewTarget.height != height)
        {
            if (objectPreviewTarget != null) { objectPreviewTarget.Release(); UnityEngine.Object.DestroyImmediate(objectPreviewTarget); }
            objectPreviewTarget = new RenderTexture(width, height, 24, RenderTextureFormat.ARGB32, RenderTextureReadWrite.sRGB)
            {
                hideFlags = HideFlags.HideAndDontSave,
            };
            objectPreviewTarget.Create();
        }
        PreviewRenderUtility pru = SharedObjectPreviewPru();
        SetupPreviewCamera(pru, scene.bounds, width, height, yaw, pitch, zoom);
        // 照明と描き先の控え・戻しは PRU に任せ、描き先だけを自分の RenderTexture にする。
        // ★EndStaticPreview は描いた絵をその場で CPU へ読む（ReadPixels で GPU を待つ）ので使わない。EndPreview は読まずに戻すだけ
        pru.BeginStaticPreview(new Rect(0, 0, width, height));
        // ★描き先は PRU の中の RenderTexture に戻しておく。PRU は大きさが変わったときしか描き先を付け直さないので、
        //   差し替えたままにすると、次の細かい1枚（EndStaticPreview）が空の灰色になった（2026-11-19）
        RenderTexture own = pru.camera.targetTexture;
        pru.camera.targetTexture = objectPreviewTarget;
        try
        {
            DrawPreviewItems(pru, scene.items);
            pru.Render(false, false);
        }
        finally
        {
            pru.camera.targetTexture = own;
            pru.EndPreview();
        }
        return objectPreviewTarget;
    }

    /// <summary>テクスチャを縦横比を保ったまま枠に収まる大きさで写す</summary>
    private static Texture2D RenderTextureFit(Texture tex, int width, int height)
    {
        float scale = Mathf.Min((float)width / Mathf.Max(1, tex.width), (float)height / Mathf.Max(1, tex.height));
        int w = Mathf.Max(1, Mathf.RoundToInt(tex.width * scale));
        int h = Mathf.Max(1, Mathf.RoundToInt(tex.height * scale));
        RenderTexture rt = RenderTexture.GetTemporary(w, h, 0, RenderTextureFormat.ARGB32, RenderTextureReadWrite.sRGB);
        RenderTexture prev = RenderTexture.active;
        try
        {
            Graphics.Blit(tex, rt);
            RenderTexture.active = rt;
            var outTex = new Texture2D(w, h, TextureFormat.RGBA32, false);
            outTex.ReadPixels(new Rect(0, 0, w, h), 0, 0);
            outTex.Apply();
            return outTex;
        }
        finally
        {
            RenderTexture.active = prev;
            RenderTexture.ReleaseTemporary(rt);
        }
    }
}
