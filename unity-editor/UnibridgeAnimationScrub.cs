using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.RegularExpressions;
using UnityEngine;
using UnityEditor;

// ---------------------------------------------------------------------------
// Animation パネルの「時間をなぞって Scene に映す」と「録画モード」。
//
// 時間のプレビュー（Unity の Animation の窓の Preview と同じ）:
//   SetClipScrub -clipPath <.anim> -rootId <根の物> -time <秒>   … 以後の Scene の絵に、その時刻の値を当てる
//   SetClipScrub -clear 1                                         … やめる
//   ★値は描く間だけ当てて、描いたら戻す（UnibridgeClipPreview と同じ当て方）。当てたままにすると、
//     未保存の印が立ち、保存するとシーンに表情が残ってしまう。
//
// 録画（Unity の Animation の窓の赤い丸と同じ）:
//   ApplyGameObjectEdit に -recordClip -recordRoot -recordTime があれば、値をシーンに書かずに、
//   その時刻のキーとしてクリップに打つ。数・真偽・ベクトル・色・回転（localEulerAnglesRaw）・
//   ブレンドシェイプ（blendShape.名前）を打てる。物を入れる欄などは打てないので断る。
// ---------------------------------------------------------------------------
public static partial class UnibridgeTools
{
    private static GameObject scrubRoot;
    private static AnimationClip scrubClip;
    private static float scrubTime;

    // ★なぞっている間、描くたびにクリップの曲線を読み直し、メッシュを焼き直していた（2026-11-15）。
    //   曲線はクリップ（と変更回数）ごとに控え、焼いたメッシュは当てたあとの形が同じなら使い回す
    private static ClipCurves scrubCurves;
    private static AnimationClip scrubCurvesClip;
    private static int scrubCurvesVersion = -1;
    private static readonly Dictionary<SkinnedMeshRenderer, (int key, Mesh mesh)> scrubBakes =
        new Dictionary<SkinnedMeshRenderer, (int key, Mesh mesh)>();

    private static void ForgetScrubCache()
    {
        scrubCurves = null;
        scrubCurvesClip = null;
        scrubCurvesVersion = -1;
        foreach (var kv in scrubBakes)
            if (kv.Value.mesh != null) UnityEngine.Object.DestroyImmediate(kv.Value.mesh);
        scrubBakes.Clear();
    }

    public static void SetClipScrub()
    {
        try
        {
            // 頼まれるたびに控えを捨てる（ファイルから読み直されたクリップは変更回数が変わらないことがある）
            ForgetScrubCache();
            if (GetArg("-clear") == "1")
            {
                scrubRoot = null;
                scrubClip = null;
                Debug.Log("[UnibridgeScrub] {\"active\":false}");
                Done(0);
                return;
            }
            TryLoadScene(out string _);
            string clipPath = NormalizeAssetPath(GetArg("-clipPath") ?? "");
            var clip = AssetDatabase.LoadAssetAtPath<AnimationClip>(clipPath);
            if (clip == null) throw new UnibridgeError("animation.clip_not_found", $"Animation Clip not found: {clipPath}", "path", clipPath);
            GameObject root = ObjectOfId(GetArg("-rootId"));
            if (root == null) throw new UnibridgeError("animation.scrub_root_not_found", "The object to preview the clip on was not found");
            scrubRoot = root;
            scrubClip = clip;
            scrubTime = Mathf.Clamp(ParseFloatArg("-time", 0f), 0f, Mathf.Max(0f, clip.length));
            Debug.Log("[UnibridgeScrub] {\"active\":true,\"time\":" + scrubTime.ToString(CultureInfo.InvariantCulture) + "}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] SetClipScrub failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    /// <summary>描く前に、時間のプレビューの値を当てる。戻す手順を返す（当てていなければ null）</summary>
    private static List<Action> BeginScrubForRender()
    {
        if (scrubRoot == null || scrubClip == null) return null;
        var restore = new List<Action>();
        try
        {
            var touched = new HashSet<SkinnedMeshRenderer>();
            int version = EditorUtility.GetDirtyCount(scrubClip);
            if (scrubCurves == null || scrubCurvesClip != scrubClip || scrubCurvesVersion != version)
            {
                scrubCurves = ReadClipCurves(scrubClip);
                scrubCurvesClip = scrubClip;
                scrubCurvesVersion = version;
            }
            ApplyClipCurves(scrubRoot, scrubCurves, scrubTime, restore, touched);
            foreach (var smr in touched) BakeForScrub(smr, restore);
        }
        catch (Exception e)
        {
            Debug.LogWarning($"[UnibridgeTools] scrub: {e.Message}");
        }
        return restore;
    }

    /// <summary>
    /// BakeForPreview と同じ置き換え。焼いたメッシュは、形を決めるもの（シェイプキーの値・骨と自分の位置・メッシュ）が
    /// 前と同じなら焼き直さずに使い回す
    /// </summary>
    private static void BakeForScrub(SkinnedMeshRenderer smr, List<Action> restore)
    {
        if (smr == null || !smr.enabled || !smr.gameObject.activeInHierarchy) return;
        int key = ScrubShapeKey(smr);
        if (!scrubBakes.TryGetValue(smr, out var cached) || cached.mesh == null || cached.key != key)
        {
            if (cached.mesh != null) UnityEngine.Object.DestroyImmediate(cached.mesh);
            var mesh = new Mesh { hideFlags = HideFlags.HideAndDontSave };
            smr.BakeMesh(mesh, false);
            cached = (key, mesh);
            scrubBakes[smr] = cached;
        }
        Mesh baked = cached.mesh;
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
        });
    }

    private static int ScrubShapeKey(SkinnedMeshRenderer smr)
    {
        unchecked
        {
            int h = smr.sharedMesh != null ? smr.sharedMesh.GetInstanceID() : 0;
            int n = smr.sharedMesh != null ? smr.sharedMesh.blendShapeCount : 0;
            for (int i = 0; i < n; i++) h = h * 31 + smr.GetBlendShapeWeight(i).GetHashCode();
            h = h * 31 + smr.transform.localToWorldMatrix.GetHashCode();
            foreach (Transform b in smr.bones)
                h = h * 31 + (b != null ? b.localToWorldMatrix.GetHashCode() : 0);
            return h;
        }
    }

    private static void EndScrubForRender(List<Action> restore)
    {
        if (restore == null) return;
        for (int r = restore.Count - 1; r >= 0; r--)
        {
            try { restore[r](); } catch (Exception) { /* 消えた物は戻さなくてよい */ }
        }
    }

    private static readonly Regex BlendShapeData = new Regex(@"^m_BlendShapeWeights\.Array\.data\[(\d+)\]$");

    /// <summary>録画モード: 編集をシーンに書かず、クリップのキーにする。打ったキーの数を返す</summary>
    private static int RecordEditsToClip(GameObject go, Component[] components, PropertyEdit[] edits)
    {
        string clipPath = NormalizeAssetPath(GetArg("-recordClip") ?? "");
        var clip = AssetDatabase.LoadAssetAtPath<AnimationClip>(clipPath);
        if (clip == null) throw new UnibridgeError("animation.record_clip_not_found", $"Animation Clip to record into not found: {clipPath}", "path", clipPath);
        GameObject root = ObjectOfId(GetArg("-recordRoot"));
        if (root == null) throw new UnibridgeError("animation.record_root_not_found", "Root object for recording not found");
        if (go != root && !go.transform.IsChildOf(root.transform))
            throw new UnibridgeError("animation.record_outside_root", $"Can't record {go.name} because it is outside {root.name}, which the clip is applied to", "name", go.name, "root", root.name);
        float fps = clip.frameRate > 0 ? clip.frameRate : 60f;
        float time = Mathf.Max(0f, Mathf.Round(ParseFloatArg("-recordTime", 0f) * fps) / fps);
        string path = AnimationUtility.CalculateTransformPath(go.transform, root.transform);

        // 打つ曲線（型・プロパティ・値）に直す
        var keys = new List<(Type type, string property, float value)>();
        foreach (PropertyEdit edit in edits)
        {
            UnityEngine.Object comp = ResolveEditTarget(go, components, edit.componentIndex, edit.expectedTypeId, edit.path);
            Type type = comp.GetType();
            string p = edit.path;
            Match bs = BlendShapeData.Match(p);
            if (bs.Success && comp is SkinnedMeshRenderer smr && smr.sharedMesh != null)
            {
                int i = int.Parse(bs.Groups[1].Value, CultureInfo.InvariantCulture);
                keys.Add((type, "blendShape." + smr.sharedMesh.GetBlendShapeName(i), ParseFloats(edit.value, 1, "Float")[0]));
                continue;
            }
            switch (edit.type)
            {
                case "Float":
                    keys.Add((type, p, ParseFloats(edit.value, 1, edit.type)[0]));
                    break;
                case "Integer":
                case "Enum":
                    keys.Add((type, p, ParseInt(edit.value, edit.type)));
                    break;
                case "Boolean":
                    keys.Add((type, p, bool.Parse(edit.value) ? 1f : 0f));
                    break;
                case "Vector2":
                case "Vector3":
                case "Vector4":
                {
                    int n = edit.type == "Vector2" ? 2 : edit.type == "Vector3" ? 3 : 4;
                    float[] v = ParseFloats(edit.value, n, edit.type);
                    string[] names = { "x", "y", "z", "w" };
                    for (int k = 0; k < n; k++) keys.Add((type, $"{p}.{names[k]}", v[k]));
                    break;
                }
                case "Color":
                {
                    float[] v = ParseFloats(edit.value, 4, edit.type);
                    string[] names = { "r", "g", "b", "a" };
                    for (int k = 0; k < 4; k++) keys.Add((type, $"{p}.{names[k]}", v[k]));
                    break;
                }
                case "Quaternion":
                {
                    // Transform の回転は、Unity の Animation の窓と同じくオイラー角の曲線で打つ
                    float[] v = ParseFloats(edit.value, 3, edit.type);
                    string baseName = comp is Transform && p == "m_LocalRotation" ? "localEulerAnglesRaw" : p;
                    string[] names = { "x", "y", "z" };
                    for (int k = 0; k < 3; k++) keys.Add((type, $"{baseName}.{names[k]}", v[k]));
                    break;
                }
                default:
                    throw new UnibridgeError("animation.record_unsupported", $"{p} ({edit.type}) can't be recorded into an animation", "property", p, "type", edit.type);
            }
        }

        ForgetScrubCache();
        Undo.RecordObject(clip, "Record animation");
        foreach (var (type, property, value) in keys)
        {
            var binding = EditorCurveBinding.FloatCurve(path, type, property);
            AnimationCurve curve = AnimationUtility.GetEditorCurve(clip, binding) ?? new AnimationCurve();
            int at = -1;
            for (int i = 0; i < curve.length; i++)
                if (Mathf.Abs(curve.keys[i].time - time) < 0.5f / fps) { at = i; break; }
            if (at >= 0)
            {
                Keyframe k = curve.keys[at];
                k.value = value;
                curve.MoveKey(at, k);
            }
            else curve.AddKey(new Keyframe(time, value));
            for (int i = 0; i < curve.length; i++)
            {
                AnimationUtility.SetKeyLeftTangentMode(curve, i, AnimationUtility.TangentMode.ClampedAuto);
                AnimationUtility.SetKeyRightTangentMode(curve, i, AnimationUtility.TangentMode.ClampedAuto);
            }
            AnimationUtility.SetEditorCurve(clip, binding, curve);
        }
        EditorUtility.SetDirty(clip);
        AssetDatabase.SaveAssetIfDirty(clip);
        Debug.Log($"[UnibridgeTools] 録画: {clipPath} の {time:0.###} 秒に {keys.Count} 件のキーを打ちました（{path}）");
        return keys.Count;
    }
}
