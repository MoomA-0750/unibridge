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

    public static void SetClipScrub()
    {
        try
        {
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
            if (clip == null) throw new Exception($"クリップが見つかりません: {clipPath}");
            GameObject root = ObjectOfId(GetArg("-rootId"));
            if (root == null) throw new Exception("当てる先の物が見つかりません");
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
            ApplyClipValues(scrubRoot, scrubClip, scrubTime, restore, touched);
            foreach (var smr in touched) BakeForPreview(smr, restore);
        }
        catch (Exception e)
        {
            Debug.LogWarning($"[UnibridgeTools] scrub: {e.Message}");
        }
        return restore;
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
        if (clip == null) throw new Exception($"録画するクリップが見つかりません: {clipPath}");
        GameObject root = ObjectOfId(GetArg("-recordRoot"));
        if (root == null) throw new Exception("録画の根の物が見つかりません");
        if (go != root && !go.transform.IsChildOf(root.transform))
            throw new Exception($"{go.name} はクリップを当てている {root.name} の外にあるので、録画できません");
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
                    throw new Exception($"{p}（{edit.type}）はアニメーションに録画できません");
            }
        }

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
