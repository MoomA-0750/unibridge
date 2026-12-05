using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEngine;

// ---------------------------------------------------------------------------
// Animation（.anim）の編集（画面の Animation パネル）。Unity の Animation の窓でキーを打つのと同じ。
//
// 呼び出し: EditAnimationClip -clipPath Assets/….anim -opsFile <json>
// opsFile: {"ops":[{"op":"set-key|delete-key|move-key|delete-curve|set-loop","path":"Body","type":"SkinnedMeshRenderer",
//                   "property":"blendShape.x","time":0.5,"newTime":1,"value":100,"loop":true}]}
//   set-key:      その時刻のキーの値を変える（無ければ足す。曲線が無ければ作る）。接線は Unity の既定（Clamped Auto）
//   delete-key:   その時刻のキーを消す（曲線のキーが無くなれば曲線ごと消す）
//   move-key:     time のキーを newTime へ動かす（行き先にキーがあれば置き換える）
//   delete-curve: その行（曲線）を消す
//   set-loop:     Loop Time を変える
// 時刻はフレームに丸める（Unity の窓と同じく、キーはフレームの上に乗る）。Undo に1回分として積む
// 結果は1行: [UnibridgeAnimEdit] {"ok":true,"changed":N}
// ---------------------------------------------------------------------------
public static partial class UnibridgeTools
{
    [Serializable]
    private class AnimEditOp
    {
        public string op = "";
        public string path = "";
        public string type = "";
        public string property = "";
        public float time;
        public float newTime;
        public float value;
        public bool loop;
    }

    [Serializable]
    private class AnimEditOps
    {
        public AnimEditOp[] ops = new AnimEditOp[0];
    }

    public static void EditAnimationClip()
    {
        try
        {
            string clipPath = GetArg("-clipPath") ?? "";
            if (!clipPath.StartsWith("Assets/") || !clipPath.EndsWith(".anim"))
                throw new UnibridgeError("animation.clip_path_invalid", $"Specify an .anim file inside Assets: {clipPath}", "path", clipPath);
            AnimationClip clip = AssetDatabase.LoadAssetAtPath<AnimationClip>(clipPath);
            if (clip == null) throw new UnibridgeError("animation.clip_not_found", $"Animation Clip not found: {clipPath}", "path", clipPath);
            var ops = JsonUtility.FromJson<AnimEditOps>(File.ReadAllText(GetArg("-opsFile") ?? ""));
            if (ops?.ops == null || ops.ops.Length == 0) throw new UnibridgeError("animation.no_ops", "No operations to apply");

            Undo.RegisterCompleteObjectUndo(clip, "Edit Animation");
            float fps = clip.frameRate > 0 ? clip.frameRate : 60f;
            float Snap(float t) => Mathf.Max(0f, Mathf.Round(t * fps) / fps);
            int changed = 0;
            EditorCurveBinding[] existing = AnimationUtility.GetCurveBindings(clip);

            EditorCurveBinding BindingOf(AnimEditOp o)
            {
                // 今ある曲線から、道筋・型の名前・プロパティで引く（型は名前で渡ってくる）
                foreach (EditorCurveBinding b in existing)
                    if (b.path == o.path && b.propertyName == o.property && (o.type == "" || (b.type != null && b.type.Name == o.type)))
                        return b;
                Type type = ResolveBindingType(o.type, o.property);
                if (type == null) throw new UnibridgeError("animation.type_unknown", $"Unknown component type: {o.type}", "type", o.type);
                return EditorCurveBinding.FloatCurve(o.path, type, o.property);
            }

            int IndexAt(AnimationCurve c, float t)
            {
                for (int i = 0; i < c.length; i++)
                    if (Mathf.Abs(c.keys[i].time - t) < 0.5f / fps) return i;
                return -1;
            }

            void SetAutoTangents(AnimationCurve c)
            {
                for (int i = 0; i < c.length; i++)
                {
                    AnimationUtility.SetKeyLeftTangentMode(c, i, AnimationUtility.TangentMode.ClampedAuto);
                    AnimationUtility.SetKeyRightTangentMode(c, i, AnimationUtility.TangentMode.ClampedAuto);
                }
            }

            foreach (AnimEditOp o in ops.ops)
            {
                if (o.op == "set-loop")
                {
                    AnimationClipSettings st = AnimationUtility.GetAnimationClipSettings(clip);
                    st.loopTime = o.loop;
                    AnimationUtility.SetAnimationClipSettings(clip, st);
                    changed++;
                    continue;
                }
                EditorCurveBinding binding = BindingOf(o);
                AnimationCurve curve = AnimationUtility.GetEditorCurve(clip, binding) ?? new AnimationCurve();
                switch (o.op)
                {
                    case "set-key":
                    {
                        float t = Snap(o.time);
                        int at = IndexAt(curve, t);
                        if (at >= 0)
                        {
                            Keyframe k = curve.keys[at];
                            k.value = o.value;
                            curve.MoveKey(at, k);
                        }
                        else curve.AddKey(new Keyframe(t, o.value));
                        SetAutoTangents(curve);
                        AnimationUtility.SetEditorCurve(clip, binding, curve);
                        break;
                    }
                    case "delete-key":
                    {
                        int at = IndexAt(curve, Snap(o.time));
                        if (at < 0) throw new UnibridgeError("animation.key_not_found", $"No key on {o.property} at {o.time} s", "property", o.property, "time", o.time);
                        curve.RemoveKey(at);
                        SetAutoTangents(curve);
                        AnimationUtility.SetEditorCurve(clip, binding, curve.length > 0 ? curve : null);
                        break;
                    }
                    case "move-key":
                    {
                        int at = IndexAt(curve, Snap(o.time));
                        if (at < 0) throw new UnibridgeError("animation.key_not_found", $"No key on {o.property} at {o.time} s", "property", o.property, "time", o.time);
                        float to = Snap(o.newTime);
                        Keyframe k = curve.keys[at];
                        curve.RemoveKey(at);
                        int there = IndexAt(curve, to);
                        if (there >= 0) curve.RemoveKey(there);
                        k.time = to;
                        curve.AddKey(k);
                        SetAutoTangents(curve);
                        AnimationUtility.SetEditorCurve(clip, binding, curve);
                        break;
                    }
                    case "delete-curve":
                        AnimationUtility.SetEditorCurve(clip, binding, null);
                        break;
                    default:
                        throw new UnibridgeError("animation.unknown_op", $"Unknown operation: {o.op}", "op", o.op);
                }
                existing = AnimationUtility.GetCurveBindings(clip);
                changed++;
            }
            EditorUtility.SetDirty(clip);
            AssetDatabase.SaveAssetIfDirty(clip);
            Debug.Log($"[UnibridgeAnimEdit] {{\"ok\":true,\"changed\":{changed}}}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] EditAnimationClip failed: {e.Message}");
            Done(1);
            return;
        }
        Done(0);
    }
}
