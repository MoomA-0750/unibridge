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
            PreviewPose pose = ClipPreviewPose(avatar, GetArg("-framing") ?? "face");

            var items = new List<string>();
            string[] wanted = File.ReadAllLines(clipsFile).Select(l => l.Trim()).Where(l => l.Length > 0).ToArray();
            for (int i = 0; i < wanted.Length; i++)
            {
                string name = wanted[i];
                // 「当てない」状態も撮れる（比べる元）
                bool none = name == "(none)";
                string found = "";
                AnimationClip clip = none ? null : FindClip(name, out found);
                if (!none && clip == null)
                {
                    items.Add($"{{\"clip\":\"{EscapeJson(name)}\",\"ok\":false,\"error\":\"{EscapeJson(found)}\"}}");
                    continue;
                }
                string outPath = $"{outPrefix}-{i}.jpg";
                var restore = new List<Action>();
                int skipped = 0;
                try
                {
                    var touched = new HashSet<SkinnedMeshRenderer>();
                    if (!none) skipped = ApplyClipValues(avatar, clip, Mathf.Min(time, clip.length), restore, touched);
                    // 値のカードで動かしている途中の値（まだ書いていない）を、クリップの上から当てる
                    if (overrides != null)
                    {
                        foreach (BindingItem o in overrides.items)
                            ApplyOneValue(avatar, o.path, ResolveBindingType(o.type, o.property), o.property, o.value, restore, touched);
                    }
                    foreach (var smr in touched) BakeForPreview(smr, restore);
                    WritePreviewImage(RenderPreviewTexture(pose, width, height), outPath, quality);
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
                items.Add($"{{\"clip\":\"{EscapeJson(name)}\",\"asset\":\"{EscapeJson(clipPath)}\",\"path\":\"{EscapeJson(outPath)}\",\"ok\":true,\"skippedCurves\":{skipped}}}");
            }

            Debug.Log("[UnibridgeClips] result {"
                + $"\"pose\":{PoseJson(pose)},"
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
    /// クリップの曲線を time の値で当てる。戻す手順を restore に積む。当てられなかった曲線の数を返す。
    /// Undo・SerializedObject を通さずに当てる（シーンを未保存にしない）
    /// </summary>
    private static int ApplyClipValues(GameObject root, AnimationClip clip, float time, List<Action> restore, HashSet<SkinnedMeshRenderer> touched)
    {
        int skipped = 0;
        foreach (EditorCurveBinding b in AnimationUtility.GetCurveBindings(clip))
        {
            AnimationCurve curve = AnimationUtility.GetEditorCurve(clip, b);
            if (curve == null) continue;
            if (!ApplyOneValue(root, b.path, b.type, b.propertyName, curve.Evaluate(time), restore, touched)) skipped++;
        }
        // マテリアルの差し替えなど（物を指す曲線）は当てない
        skipped += AnimationUtility.GetObjectReferenceCurveBindings(clip).Length;
        return skipped;
    }

    /// <summary>
    /// 値を1つ当てる（戻す手順を restore に積む）。当てられない種類・見つからない物は false。
    /// クリップの曲線と、値のカードで動かしている途中の値（-overridesFile）の両方がここを通る
    /// </summary>
    private static bool ApplyOneValue(GameObject root, string path, Type type, string prop, float v, List<Action> restore, HashSet<SkinnedMeshRenderer> touched)
    {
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
    private static void BakeForPreview(SkinnedMeshRenderer smr, List<Action> restore)
    {
        if (smr == null || !smr.enabled || !smr.gameObject.activeInHierarchy) return;
        var baked = new Mesh();
        smr.BakeMesh(baked, true);
        var go = new GameObject("_UnibridgeClipBake") { hideFlags = HideFlags.HideAndDontSave, layer = smr.gameObject.layer };
        go.transform.SetPositionAndRotation(smr.transform.position, smr.transform.rotation);
        go.AddComponent<MeshFilter>().sharedMesh = baked;
        var mr = go.AddComponent<MeshRenderer>();
        mr.sharedMaterials = smr.sharedMaterials;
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

        if (framing != "body" && head != null)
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
        pose.pitch = ParseFloatArg("-pitch", framing != "body" && head != null ? 0f : 8f);
        float zoom = ParseFloatArg("-zoom", 1f);
        if (zoom > 0.01f) pose.distance /= zoom;
        return pose;
    }
}
