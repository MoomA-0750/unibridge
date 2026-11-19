using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using UnityEngine;
using UnityEditor;

// ---------------------------------------------------------------------------
// アニメーション（表情など）を当てて撮る。Claude パネルの preview_clips から呼ぶ。
//
// 呼び出し: RenderClipPreviews -out <出力の頭> -clipsFile <1行に1つ、.anim のパスか名前>
//           [-avatarId <GlobalObjectId>] [-framing face|body] [-yaw .. -pitch .. -zoom ..]
//           [-time <秒>] [-width 384 -height 384 -quality 85] [-scenePath ..]
//           [-overridesFile <{"items":[{"path","type","property","value"}]}>]  クリップの上から当てる値
//
// ★シーンは変えない。クリップの曲線を読んで値を直接当て、撮ったら当てる前の値に戻す
//   （戻さないまま次を当てると、前の表情のブレンドシェイプが残って混ざる）。
// ★AnimationMode.SampleAnimationClip は使わない。Humanoid の Animator に当てると、表情のクリップ
//   （筋肉の曲線が無い）でも体の姿勢を既定に戻し、アバターが地面まで沈んで写らなかった。
//   当てるのは表情・切り替えに要るもの（ブレンドシェイプ・オン/オフ・有効/無効・位置と大きさ）だけで、
//   Humanoid の筋肉（手の形）などは当てずに数だけ返す。
// ★以前は Claude が「表情を当てるスクリプト」を書いて Unity を起動し直し、メニューから当てて
//   1枚ずつ撮り、写りを見て視点を探し直していた（17 枚・起動し直し 4 回）。これ1回で済ませる。
//
// 結果は1行で返す: [UnibridgeClips] result {"pose":{..},"avatar":"..","items":[{"clip":"..","path":"..","ok":true}]}
// ---------------------------------------------------------------------------
public static partial class UnibridgeTools
{
    public static void RenderClipPreviews()
    {
        try
        {
            string outPrefix = GetArg("-out");
            string clipsFile = GetArg("-clipsFile");
            if (string.IsNullOrEmpty(outPrefix) || string.IsNullOrEmpty(clipsFile) || !File.Exists(clipsFile))
            {
                Debug.LogError("[UnibridgeClips] error -out and -clipsFile are required");
                Done(1);
                return;
            }
            int width = Mathf.Clamp(ParseIntArg("-width", 384), 64, 1280);
            int height = Mathf.Clamp(ParseIntArg("-height", 384), 64, 1280);
            int quality = Mathf.Clamp(ParseIntArg("-quality", 85), 1, 100);
            float time = Mathf.Max(0f, ParseFloatArg("-time", 0f));

            TryLoadScene(out string _);

            GameObject avatar = ResolveClipAvatar(out string avatarError);
            if (avatar == null)
            {
                Debug.LogError($"[UnibridgeClips] error {avatarError}");
                Done(1);
                return;
            }

            // 上乗せする値（値のカードのスライダーを動かしている間。書かずに当てて撮る）
            BindingList overrides = null;
            string overridesFile = GetArg("-overridesFile");
            if (!string.IsNullOrEmpty(overridesFile) && File.Exists(overridesFile))
                overrides = JsonUtility.FromJson<BindingList>(File.ReadAllText(overridesFile));

            EnsurePreviewCamera().aspect = (float)width / height;
            string framing = GetArg("-framing") ?? "face";
            PreviewPose pose;
            // 値のカード: カードの値が変える場所（シェイプキーが動かす頂点・表示を切り替える物）に寄る
            string focusFile = GetArg("-focusFile");
            if (framing == "focus" && !string.IsNullOrEmpty(focusFile) && File.Exists(focusFile)
                && TryFocusPose(avatar, JsonUtility.FromJson<BindingList>(File.ReadAllText(focusFile)), out PreviewPose focused))
                pose = focused;
            else
                pose = ClipPreviewPose(avatar, framing == "body" ? "body" : "face");

            var items = new List<string>();
            List<Renderer> sceneRenderers = null;
            string[] wanted = File.ReadAllLines(clipsFile).Select(l => l.Trim()).Where(l => l.Length > 0).ToArray();
            // コマ撮り: 1つのクリップを何時点かで撮る（-times 0,0.5,1 は秒）。-sheet 1 なら全部を1枚に並べる
            float[] times = (GetArg("-times") ?? "").Split(',').Select(x => x.Trim()).Where(x => x.Length > 0)
                .Select(x => float.TryParse(x, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out float f) ? Mathf.Max(0f, f) : -1f)
                .Where(f => f >= 0f).Take(12).ToArray();
            if (times.Length == 0) times = new[] { time };
            bool sheet = GetArg("-sheet") == "1";
            var cells = new List<(string label, Color32[] pixels)>();
            for (int i = 0; i < wanted.Length; i++)
            {
                string name = wanted[i];
                // 「当てない」状態も撮れる（比べる元）
                bool none = name == "(none)";
                string found = "";
                // ★時点ごとに探し直していた（名前で探すとプロジェクト全体を引く）。クリップごとに1回にする（2026-11-15）
                AnimationClip clip = none ? null : FindClip(name, out found);
                ClipCurves clipCurves = clip != null ? ReadClipCurves(clip) : null;
                for (int ti = 0; ti < times.Length; ti++)
                {
                    float at = times[ti];
                    if (!none && clip == null)
                    {
                        items.Add($"{{\"clip\":\"{EscapeJson(name)}\",\"ok\":false,\"error\":\"{EscapeJson(found)}\"}}");
                        continue;
                    }
                    string outPath = times.Length > 1 ? $"{outPrefix}-{i}-{ti}.jpg" : $"{outPrefix}-{i}.jpg";
                    string label = times.Length > 1 ? $"{name}@{at.ToString("0.##", System.Globalization.CultureInfo.InvariantCulture)}s" : name;
                    var restore = new List<Action>();
                    int skipped = 0;
                    try
                    {
                        var touched = new HashSet<SkinnedMeshRenderer>();
                        if (!none) skipped = ApplyClipCurves(avatar, clipCurves, Mathf.Min(at, clip.length), restore, touched);
                        // 値のカードで動かしている途中の値（まだ書いていない）を、クリップの上から当てる
                        if (overrides != null)
                        {
                            foreach (BindingItem o in overrides.items)
                                ApplyOneValue(avatar, o.path, ResolveBindingType(o.type, o.property), o.property, o.value, restore, touched);
                        }
                        // ★NDMF（Modular Avatar の Scale Adjuster・おちびちゃん化など）のプレビュー中は、画面に出ているのは
                        //   元のメッシュではなく仮の物（影の骨で縮めた姿）。元のメッシュを焼いて置くと、元の大きさの頭の
                        //   位置に顔だけが浮いて写り、元を止めたので NDMF も実際の顔を描かず、カードの写真が本物と違う
                        //   表情・髪の無い顔になった（2026-11-19、本人の指摘。salt-avatar の Salt_Chibi）。仮の物を焼く
                        if (sceneRenderers == null)
                        {
                            sceneRenderers = CollectSceneRenderers();
                            // 仮の物が見つかったか（見つからないと、元のメッシュを焼く）
                            int proxies = Resources.FindObjectsOfTypeAll<SkinnedMeshRenderer>().Count(r => r.name.StartsWith("Proxy renderer for ", StringComparison.Ordinal));
                            Debug.Log($"[UnibridgeClips] proxies inScene={sceneRenderers.Count(IsPreviewProxy)} all={proxies} touched={string.Join(",", touched.Select(t => t.name + ":" + (PreviewProxyFor(t, sceneRenderers) != null) + " bounds=" + t.bounds.center.ToString("F3") + " root=" + (t.rootBone != null ? t.rootBone.position.ToString("F3") + "/" + t.rootBone.lossyScale.ToString("F3") : "-") + " self=" + t.transform.position.ToString("F3") + "/" + t.transform.lossyScale.ToString("F3")))} head={avatar.GetComponent<Animator>()?.GetBoneTransform(HumanBodyBones.Head)?.position.ToString("F3")}");
                        }
                        foreach (var smr in touched) BakeForPreview(smr, restore, PreviewProxyFor(smr, sceneRenderers));
                        Texture2D tex = RenderPreviewTexture(pose, width, height);
                        if (sheet) cells.Add((label, tex.GetPixels32()));
                        else WritePreviewImage(tex, outPath, quality);
                    }
                    finally
                    {
                        // 当てる前の値に戻す（後ろから。シーンには残らない）
                        for (int r = restore.Count - 1; r >= 0; r--)
                        {
                            try { restore[r](); } catch (Exception) { /* 消えた物は戻さなくてよい */ }
                        }
                    }
                    string clipPath = none ? "" : AssetDatabase.GetAssetPath(clip);
                    items.Add($"{{\"clip\":\"{EscapeJson(label)}\",\"asset\":\"{EscapeJson(clipPath)}\",\"path\":\"{EscapeJson(sheet ? "" : outPath)}\",\"ok\":true,\"skippedCurves\":{skipped}}}");
                }
            }

            string sheetPath = "";
            if (sheet && cells.Count > 0)
            {
                sheetPath = $"{outPrefix}-sheet.jpg";
                WriteContactSheet(cells.Select(c => c.pixels).ToList(), width, height, sheetPath, quality);
            }
            Debug.Log("[UnibridgeClips] result {"
                + $"\"pose\":{PoseJson(pose)},"
                + $"\"sheet\":\"{EscapeJson(sheetPath)}\","
                + $"\"cells\":[{string.Join(",", cells.Select(c => $"\"{EscapeJson(c.label)}\""))}],"
                + $"\"avatar\":\"{EscapeJson(avatar.name)}\","
                + $"\"items\":[{string.Join(",", items)}]"
                + "}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeClips] error {e.Message}");
            Debug.LogError($"[UnibridgeTools] RenderClipPreviews failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    /// <summary>
    /// 何枚かの絵を1枚に並べる（左上から右へ、最大 4 列）。★表情・動き・姿勢を Claude に見せるとき、
    /// 1枚ずつ渡すと枚数ぶん会話が重くなる（ほかの AI 改変ツールもコンタクトシートにしている）
    /// </summary>
    private static void WriteContactSheet(List<Color32[]> cells, int w, int h, string outPath, int quality)
    {
        int cols = Mathf.Min(4, cells.Count);
        int rows = (cells.Count + cols - 1) / cols;
        var sheet = new Texture2D(cols * w, rows * h, TextureFormat.RGB24, false);
        var bg = new Color32[cols * w * rows * h];
        for (int i = 0; i < bg.Length; i++) bg[i] = new Color32(40, 40, 40, 255);
        sheet.SetPixels32(bg);
        for (int i = 0; i < cells.Count; i++)
        {
            int cx = i % cols;
            int cy = rows - 1 - i / cols; // テクスチャは下から上
            sheet.SetPixels32(cx * w, cy * h, w, h, cells[i]);
        }
        sheet.Apply();
        WritePreviewImage(sheet, outPath, quality);
        UnityEngine.Object.DestroyImmediate(sheet);
    }

    /// <summary>
    /// クリップの曲線を time の値で当てる。戻す手順を restore に積む。当てられなかった曲線の数を返す。
    /// Undo・SerializedObject を通さずに当てる（シーンを未保存にしない）
    /// </summary>
    private static int ApplyClipValues(GameObject root, AnimationClip clip, float time, List<Action> restore, HashSet<SkinnedMeshRenderer> touched) =>
        ApplyClipCurves(root, ReadClipCurves(clip), time, restore, touched);

    /// <summary>クリップの曲線（数の曲線）と、当てない曲線（物を指す曲線）の数</summary>
    private sealed class ClipCurves
    {
        public readonly List<(EditorCurveBinding binding, AnimationCurve curve)> curves = new List<(EditorCurveBinding, AnimationCurve)>();
        public int objectReferenceCount;
    }

    private static ClipCurves ReadClipCurves(AnimationClip clip)
    {
        var c = new ClipCurves();
        foreach (EditorCurveBinding b in AnimationUtility.GetCurveBindings(clip))
        {
            AnimationCurve curve = AnimationUtility.GetEditorCurve(clip, b);
            if (curve != null) c.curves.Add((b, curve));
        }
        c.objectReferenceCount = AnimationUtility.GetObjectReferenceCurveBindings(clip).Length;
        return c;
    }

    private static int ApplyClipCurves(GameObject root, ClipCurves c, float time, List<Action> restore, HashSet<SkinnedMeshRenderer> touched)
    {
        int skipped = 0;
        foreach (var (b, curve) in c.curves)
        {
            if (!ApplyOneValue(root, b.path, b.type, b.propertyName, curve.Evaluate(time), restore, touched)) skipped++;
        }
        // マテリアルの差し替えなど（物を指す曲線）は当てない
        skipped += c.objectReferenceCount;
        return skipped;
    }

    /// <summary>
    /// 値を1つ当てる（戻す手順を restore に積む）。当てられない種類・見つからない物は false。
    /// クリップの曲線と、値のカードで動かしている途中の値（-overridesFile）の両方がここを通る
    /// </summary>
    private static bool ApplyOneValue(GameObject root, string path, Type type, string prop, float v, List<Action> restore, HashSet<SkinnedMeshRenderer> touched)
    {
        // マテリアルの値（色の調整のカード）: path はマテリアルのアセットの道筋。描いたら戻す
        if (type == typeof(Material))
        {
            var mat = AssetDatabase.LoadAssetAtPath<Material>(NormalizeAssetPath(path));
            if (mat == null || !TryReadMaterialValue(mat, prop, out float before, out string _)) return false;
            restore.Add(() => TryWriteMaterialValue(mat, prop, before, out string _));
            return TryWriteMaterialValue(mat, prop, v, out string _);
        }
        if (type == null) return false;
        Transform t = string.IsNullOrEmpty(path) ? root.transform : root.transform.Find(path);
        if (t == null) return false;

        if (type == typeof(SkinnedMeshRenderer) && prop.StartsWith("blendShape."))
        {
            var smr = t.GetComponent<SkinnedMeshRenderer>();
            int index = smr != null && smr.sharedMesh != null ? smr.sharedMesh.GetBlendShapeIndex(prop.Substring("blendShape.".Length)) : -1;
            if (index < 0) return false;
            float before = smr.GetBlendShapeWeight(index);
            restore.Add(() => smr.SetBlendShapeWeight(index, before));
            smr.SetBlendShapeWeight(index, v);
            touched.Add(smr);
            return true;
        }
        if (type == typeof(GameObject) && prop == "m_IsActive")
        {
            GameObject go = t.gameObject;
            bool before = go.activeSelf;
            restore.Add(() => go.SetActive(before));
            go.SetActive(v > 0.5f);
            return true;
        }
        if (prop == "m_Enabled" && typeof(Behaviour).IsAssignableFrom(type) && t.GetComponent(type) is Behaviour beh)
        {
            bool before = beh.enabled;
            restore.Add(() => beh.enabled = before);
            beh.enabled = v > 0.5f;
            return true;
        }
        if (prop == "m_Enabled" && typeof(Renderer).IsAssignableFrom(type) && t.GetComponent(type) is Renderer ren)
        {
            bool before = ren.enabled;
            restore.Add(() => ren.enabled = before);
            ren.enabled = v > 0.5f;
            return true;
        }
        if (type == typeof(Transform) && (prop.StartsWith("m_LocalPosition.") || prop.StartsWith("m_LocalScale.")))
        {
            Transform tr = t;
            bool pos = prop.StartsWith("m_LocalPosition.");
            int axis = "xyz".IndexOf(prop[prop.Length - 1]);
            if (axis < 0) return false;
            Vector3 before = pos ? tr.localPosition : tr.localScale;
            restore.Add(() => { if (pos) tr.localPosition = before; else tr.localScale = before; });
            Vector3 now = before;
            now[axis] = v;
            if (pos) tr.localPosition = now; else tr.localScale = now;
            return true;
        }
        return false;
    }

    /// <summary>
    /// ブレンドシェイプを変えたメッシュを、今の形に焼いた仮の物に置き換える（撮ったら戻す）。
    /// ★スクリプトから1枚だけ描く（cam.Render）ときは Unity のフレームが進まず、スキニングがやり直されない。
    ///   ブレンドシェイプの値を変えても、絵は前の形のままだった（6 つの表情が同じ顔に写った）
    /// </summary>
    /// <param name="proxy">NDMF のプレビューの仮の物（あれば）。形はこちらを焼き、元のシェイプキーの値を名前で写す。
    /// 元を止めると NDMF は仮の物も描かないので、どちらも焼いた物だけが写る</param>
    private static void BakeForPreview(SkinnedMeshRenderer smr, List<Action> restore, SkinnedMeshRenderer proxy = null)
    {
        if (smr == null || !smr.enabled || !smr.gameObject.activeInHierarchy) return;
        SkinnedMeshRenderer source = smr;
        if (proxy != null && proxy.sharedMesh != null && proxy.gameObject.activeInHierarchy)
        {
            CopyBlendShapesByName(smr, proxy, restore);
            source = proxy;
        }
        var baked = new Mesh();
        source.BakeMesh(baked, true);
        var go = new GameObject("_UnibridgeClipBake") { hideFlags = HideFlags.HideAndDontSave, layer = source.gameObject.layer };
        go.transform.SetPositionAndRotation(source.transform.position, source.transform.rotation);
        go.AddComponent<MeshFilter>().sharedMesh = baked;
        var mr = go.AddComponent<MeshRenderer>();
        mr.sharedMaterials = source.sharedMaterials;
        mr.shadowCastingMode = smr.shadowCastingMode;
        mr.receiveShadows = smr.receiveShadows;
        mr.probeAnchor = smr.probeAnchor;
        smr.enabled = false;
        restore.Add(() =>
        {
            smr.enabled = true;
            UnityEngine.Object.DestroyImmediate(go);
            UnityEngine.Object.DestroyImmediate(baked);
        });
    }

    /// <summary>元のメッシュの仮の物（NDMF のプレビュー中だけ。無ければ null）</summary>
    private static SkinnedMeshRenderer PreviewProxyFor(SkinnedMeshRenderer smr, List<Renderer> renderers)
    {
        if (smr == null) return null;
        foreach (Renderer r in renderers)
            if (IsPreviewProxy(r) && r is SkinnedMeshRenderer p && PreviewProxyOriginal(r, renderers) == smr) return p;
        return null;
    }

    /// <summary>シェイプキーの値を名前で写す（仮の物のメッシュは、元と並びや数が違うことがある）。戻す手順を積む</summary>
    private static void CopyBlendShapesByName(SkinnedMeshRenderer from, SkinnedMeshRenderer to, List<Action> restore)
    {
        Mesh fm = from.sharedMesh, tm = to.sharedMesh;
        if (fm == null || tm == null) return;
        for (int i = 0; i < tm.blendShapeCount; i++)
        {
            int j = fm.GetBlendShapeIndex(tm.GetBlendShapeName(i));
            if (j < 0) continue;
            float before = to.GetBlendShapeWeight(i);
            float now = from.GetBlendShapeWeight(j);
            if (Mathf.Approximately(before, now)) continue;
            int at = i;
            to.SetBlendShapeWeight(at, now);
            restore.Add(() => { if (to != null) to.SetBlendShapeWeight(at, before); });
        }
    }

    /// <summary>
    /// 当てる先（アニメーションのパスの起点）。指定が無ければ、シーンの Animator のうち Humanoid のもの
    /// （アバター）が1つならそれ
    /// </summary>
    private static GameObject ResolveClipAvatar(out string error)
    {
        error = "";
        string id = GetArg("-avatarId");
        if (!string.IsNullOrEmpty(id))
        {
            if (GlobalObjectId.TryParse(id, out GlobalObjectId gid)
                && GlobalObjectId.GlobalObjectIdentifierToObjectSlow(gid) is GameObject go)
                return go;
            error = "the avatar was not found in the scene";
            return null;
        }
        var avatars = UnityEngine.Object.FindObjectsOfType<Animator>(true)
            .Where(a => a.gameObject.scene.IsValid() && a.avatar != null && a.avatar.isHuman)
            .Select(a => a.gameObject)
            .Distinct()
            .ToList();
        if (avatars.Count == 1) return avatars[0];
        error = avatars.Count == 0
            ? "no humanoid avatar (Animator with a humanoid Avatar) in the scene; pass the avatar path"
            : $"several avatars in the scene ({string.Join(", ", avatars.Select(a => a.name))}); pass the avatar path";
        return null;
    }

    /// <summary>
    /// 構図（-framing）で撮るアバター。寄せる物（-focusId）があれば、それを含む Humanoid のアバター。
    /// 無ければシーンの Humanoid のアバター（1つのとき）
    /// </summary>
    private static GameObject FramingAvatar(GameObject focus)
    {
        if (focus != null)
        {
            for (Transform t = focus.transform; t != null; t = t.parent)
            {
                var a = t.GetComponent<Animator>();
                if (a != null && a.avatar != null && a.avatar.isHuman) return t.gameObject;
            }
            var child = focus.GetComponentsInChildren<Animator>(true).FirstOrDefault(a => a.avatar != null && a.avatar.isHuman);
            if (child != null) return child.gameObject;
        }
        return ResolveClipAvatar(out string _);
    }

    /// <summary>構図の名前（目元 eyes・顔 face・上半身 upper・全身 body）の視点</summary>
    private static bool TryFramingPose(GameObject focus, string framing, out PreviewPose pose)
    {
        pose = default;
        if (framing != "eyes" && framing != "face" && framing != "upper" && framing != "body") return false;
        GameObject avatar = FramingAvatar(focus);
        if (avatar == null) return false;
        pose = ClipPreviewPose(avatar, framing);
        return true;
    }

    /// <summary>.anim のパス（Assets/…）か、名前（拡張子なし。同じ名前が複数あれば断る）</summary>
    private static AnimationClip FindClip(string nameOrPath, out string error)
    {
        error = "";
        if (nameOrPath.StartsWith("Assets/") || nameOrPath.StartsWith("Packages/"))
        {
            var c = AssetDatabase.LoadAssetAtPath<AnimationClip>(nameOrPath);
            if (c == null) error = "no AnimationClip at this path";
            return c;
        }
        string bare = Path.GetFileNameWithoutExtension(nameOrPath);
        var hits = AssetDatabase.FindAssets($"t:AnimationClip {bare}")
            .Select(AssetDatabase.GUIDToAssetPath)
            .Where(p => Path.GetFileNameWithoutExtension(p) == bare)
            .Distinct()
            .ToList();
        if (hits.Count == 1) return AssetDatabase.LoadAssetAtPath<AnimationClip>(hits[0]);
        error = hits.Count == 0
            ? "no AnimationClip with this name"
            : $"several clips with this name: {string.Join(", ", hits.Take(5))}; pass the path";
        return null;
    }

    // -------------------------------------------------------------------------
    // 値のカードの写す場所。
    //
    // ★カードの写真は顔に固定で、体のシェイプキー（足・脚を隠すもの）や靴の表示のつまみを出しても、
    //   動かした結果が写らなかった（2026-11-13、本人の指摘）。カードの値ごとに変わる場所を集め、
    //   それが収まるように寄る:
    //   - シェイプキー: そのシェイプキーで動く頂点（今の姿勢で焼いた形の上の位置）
    //   - それ以外（表示・有効・マテリアルなど）: その物と子の Renderer の範囲
    //   背中側（尻尾など）なら後ろから写す。
    //   同じ値の並びでは同じ構図を使い回す（つまみを動かしている間に構図が動かないように）
    // -------------------------------------------------------------------------

    private static readonly Dictionary<string, (PreviewPose pose, double at)> focusPoseCache = new Dictionary<string, (PreviewPose, double)>();

    private static bool TryFocusPose(GameObject avatar, BindingList list, out PreviewPose pose)
    {
        pose = default;
        if (list?.items == null || list.items.Length == 0) return false;
        string key = avatar.GetInstanceID() + "|" + string.Join(";", list.items.Select(i => $"{i.path}|{i.type}|{i.property}"))
            + $"|{GetArg("-yaw")}|{GetArg("-pitch")}|{GetArg("-zoom")}|{GetArg("-yawFrom")}";
        if (focusPoseCache.TryGetValue(key, out var hit) && EditorApplication.timeSinceStartup - hit.at < 120)
        {
            pose = hit.pose;
            return true;
        }

        bool any = false;
        var bounds = new Bounds();
        void Add(Vector3 p)
        {
            if (!any) { bounds = new Bounds(p, Vector3.zero); any = true; }
            else bounds.Encapsulate(p);
        }
        void AddBounds(Bounds b)
        {
            if (b.size.sqrMagnitude < 1e-10f) return;
            Add(b.min);
            Add(b.max);
        }

        var baked = new Dictionary<SkinnedMeshRenderer, Mesh>();
        // ★NDMF のプレビュー中は、画面に出ている姿（仮の物）の頂点で寄る。元のメッシュの頂点では、おちびちゃん化
        //   などで縮めた姿とずれ、何も無い所（元の大きさの頭の位置）に寄った（2026-11-19）
        List<Renderer> sceneRenderers = CollectSceneRenderers();
        SkinnedMeshRenderer Shown(SkinnedMeshRenderer s) => PreviewProxyFor(s, sceneRenderers) is SkinnedMeshRenderer p && p.sharedMesh != null ? p : s;
        try
        {
            foreach (BindingItem it in list.items)
            {
                // マテリアル: それを使っている物の形の範囲
                if (it.type == "Material")
                {
                    var mat = AssetDatabase.LoadAssetAtPath<Material>(NormalizeAssetPath(it.path));
                    if (mat == null) continue;
                    foreach (Renderer r in avatar.GetComponentsInChildren<Renderer>(false))
                    {
                        if (!r.sharedMaterials.Contains(mat)) continue;
                        if (r is SkinnedMeshRenderer smo && smo.sharedMesh != null && Shown(smo) is SkinnedMeshRenderer sm)
                        {
                            if (!baked.TryGetValue(sm, out Mesh bm3)) { bm3 = new Mesh(); sm.BakeMesh(bm3, true); baked[sm] = bm3; }
                            Matrix4x4 m3 = Matrix4x4.TRS(sm.transform.position, sm.transform.rotation, Vector3.one);
                            foreach (Vector3 v in bm3.vertices) Add(m3.MultiplyPoint3x4(v));
                        }
                        else AddBounds(r.bounds);
                    }
                    continue;
                }
                Transform t = string.IsNullOrEmpty(it.path) ? avatar.transform : avatar.transform.Find(it.path);
                if (t == null) continue;
                var smr = t.GetComponent<SkinnedMeshRenderer>();
                if (smr != null && smr.sharedMesh != null && it.property != null && it.property.StartsWith("blendShape."))
                {
                    smr = Shown(smr);
                    Mesh mesh = smr.sharedMesh;
                    int index = mesh.GetBlendShapeIndex(it.property.Substring("blendShape.".Length));
                    if (index < 0) continue;
                    if (!baked.TryGetValue(smr, out Mesh bm))
                    {
                        bm = new Mesh();
                        smr.BakeMesh(bm, true);
                        baked[smr] = bm;
                    }
                    var deltas = new Vector3[mesh.vertexCount];
                    mesh.GetBlendShapeFrameVertices(index, mesh.GetBlendShapeFrameCount(index) - 1, deltas, null, null);
                    Vector3[] verts = bm.vertices;
                    // BakeMesh(useScale) の頂点は、Renderer の位置と向きだけを掛ければ世界の位置になる
                    Matrix4x4 m = Matrix4x4.TRS(smr.transform.position, smr.transform.rotation, Vector3.one);
                    for (int v = 0; v < deltas.Length && v < verts.Length; v++)
                        if (deltas[v].sqrMagnitude > 1e-10f) Add(m.MultiplyPoint3x4(verts[v]));
                    continue;
                }
                // 表示・有効・マテリアルなど: その物と子の Renderer（隠れている物も、形の範囲で）
                foreach (Renderer r in t.GetComponentsInChildren<Renderer>(true))
                {
                    // ★スキンのメッシュの範囲（bounds・localBounds）は、作り手がアバター全体の大きさにしていることが
                    //   多く、髪や尻尾でも全身が写った（2026-11-13、tofu の salt-avatar）。今の姿勢の形の頂点で取る
                    if (r is SkinnedMeshRenderer s2o && s2o.sharedMesh != null && Shown(s2o) is SkinnedMeshRenderer s2)
                    {
                        if (!baked.TryGetValue(s2, out Mesh bm2))
                        {
                            bm2 = new Mesh();
                            s2.BakeMesh(bm2, true);
                            baked[s2] = bm2;
                        }
                        Matrix4x4 m2 = Matrix4x4.TRS(s2.transform.position, s2.transform.rotation, Vector3.one);
                        foreach (Vector3 v in bm2.vertices) Add(m2.MultiplyPoint3x4(v));
                        continue;
                    }
                    if (r.enabled && r.gameObject.activeInHierarchy && r.bounds.size.sqrMagnitude > 1e-10f) { AddBounds(r.bounds); continue; }
                    if (r.TryGetComponent(out MeshFilter mf) && mf.sharedMesh != null)
                    {
                        foreach (Vector3 c in Corners(mf.sharedMesh.bounds)) Add(r.transform.TransformPoint(c));
                    }
                }
                if (t.GetComponentsInChildren<Renderer>(true).Length == 0) Add(t.position);
            }
        }
        finally
        {
            foreach (Mesh bm in baked.Values) UnityEngine.Object.DestroyImmediate(bm);
        }
        if (!any) return false;

        Animator anim = avatar.GetComponent<Animator>();
        Transform hips = anim != null && anim.isHuman ? anim.GetBoneTransform(HumanBodyBones.Hips) : null;
        Transform head = anim != null && anim.isHuman ? anim.GetBoneTransform(HumanBodyBones.Head) : null;
        float torso = hips != null && head != null ? Mathf.Max(0.1f, Vector3.Distance(head.position, hips.position)) : 0.5f;

        Vector3 forward = avatar.transform.forward;
        forward.y = 0f;
        if (forward.sqrMagnitude < 1e-6f) forward = Vector3.forward;
        forward.Normalize();
        // 背中側にある物（尻尾・背中のリボン）は後ろから写す
        Vector3 bodyCenter = hips != null ? hips.position : avatar.transform.position;
        Vector3 flat = bounds.center - bodyCenter;
        flat.y = 0f;
        // 髪のように少し後ろ寄りの物は前から（尻尾は腰から 0.2m ほど後ろ。胴の長さの 1/4 より後ろなら後ろから）
        bool fromBack = Vector3.Dot(flat, forward) < -0.25f * torso;
        Vector3 view = fromBack ? -forward : forward;

        // 収まる距離。小さすぎる範囲（目の色だけなど）は顔くらいまでにする
        Camera cam = EnsurePreviewCamera();
        float radius = Mathf.Max(bounds.extents.magnitude, 0.18f * torso);
        float halfFov = Mathf.Deg2Rad * Mathf.Max(5f, Mathf.Min(cam.fieldOfView, Camera.VerticalToHorizontalFieldOfView(cam.fieldOfView, cam.aspect)) * 0.5f);
        float distance = radius / Mathf.Sin(halfFov) * 1.05f;

        pose = new PreviewPose { target = bounds.center, distance = distance };
        // -yawFrom front: 向きをアバターの正面から数える（値のカードの「正面・後ろ」のボタン）。
        //   省けば寄る向き（背中側の物なら後ろ）から数える
        Vector3 yawBase = GetArg("-yawFrom") == "front" ? forward : view;
        pose.yaw = Mathf.Atan2(-yawBase.x, -yawBase.z) * Mathf.Rad2Deg + ParseFloatArg("-yaw", 0f);
        pose.pitch = ParseFloatArg("-pitch", 5f);
        float zoom = ParseFloatArg("-zoom", 1f);
        if (zoom > 0.01f) pose.distance /= zoom;
        focusPoseCache[key] = (pose, EditorApplication.timeSinceStartup);
        if (focusPoseCache.Count > 64) focusPoseCache.Clear();
        return true;
    }

    private static IEnumerable<Vector3> Corners(Bounds b)
    {
        for (int i = 0; i < 8; i++)
            yield return new Vector3((i & 1) == 0 ? b.min.x : b.max.x, (i & 2) == 0 ? b.min.y : b.max.y, (i & 4) == 0 ? b.min.z : b.max.z);
    }

    /// <summary>
    /// 顔（Humanoid の Head）か全身を、アバターの正面から写す視点。-yaw / -pitch は正面からのずれ、
    /// -zoom は寄り（2 で倍寄る）。Humanoid でなければ全身の自動の構図
    /// </summary>
    private static PreviewPose ClipPreviewPose(GameObject avatar, string framing)
    {
        Animator anim = avatar.GetComponent<Animator>();
        Transform head = anim != null && anim.isHuman ? anim.GetBoneTransform(HumanBodyBones.Head) : null;
        Transform hips = anim != null && anim.isHuman ? anim.GetBoneTransform(HumanBodyBones.Hips) : null;

        PreviewPose pose;
        Vector3 forward = avatar.transform.forward;
        forward.y = 0f;
        if (forward.sqrMagnitude < 1e-6f) forward = Vector3.forward;
        forward.Normalize();

        if (framing == "eyes" && head != null)
        {
            // 目元: 顔の真ん中より少し上に、顔よりずっと寄る
            float torso = hips != null ? Mathf.Max(0.1f, Vector3.Distance(head.position, hips.position)) : 0.5f;
            pose = new PreviewPose
            {
                target = head.position + Vector3.up * (0.13f * torso),
                distance = 0.52f * torso,
            };
        }
        else if (framing == "upper" && head != null)
        {
            // 上半身: 頭から腰までが入る
            float torso = hips != null ? Mathf.Max(0.1f, Vector3.Distance(head.position, hips.position)) : 0.5f;
            Vector3 low = hips != null ? hips.position : head.position - Vector3.up * torso;
            pose = new PreviewPose
            {
                target = Vector3.Lerp(low, head.position, 0.6f) + Vector3.up * (0.1f * torso),
                distance = 2.1f * torso,
            };
        }
        else if (framing != "body" && head != null)
        {
            // 頭の骨は首の付け根にあるので、顔の真ん中は少し上。大きさはアバターの背丈に合わせる
            float torso = hips != null ? Mathf.Max(0.1f, Vector3.Distance(head.position, hips.position)) : 0.5f;
            pose = new PreviewPose
            {
                target = head.position + Vector3.up * (0.16f * torso),
                distance = 0.8f * torso,
            };
        }
        else
        {
            pose = AutoPose(EnsurePreviewCamera(), avatar);
        }

        // カメラをアバターの正面に置く（ApplyPose は target - rot*forward*distance に置く）
        Vector3 toCamera = forward;
        float frontYaw = Mathf.Atan2(-toCamera.x, -toCamera.z) * Mathf.Rad2Deg;
        pose.yaw = frontYaw + ParseFloatArg("-yaw", 0f);
        pose.pitch = ParseFloatArg("-pitch", framing != "body" && head != null ? (framing == "upper" ? 4f : 0f) : 8f);
        float zoom = ParseFloatArg("-zoom", 1f);
        if (zoom > 0.01f) pose.distance /= zoom;
        return pose;
    }
}
