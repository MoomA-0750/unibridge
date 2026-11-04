using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEditor.Animations;
using UnityEngine;

// ---------------------------------------------------------------------------
// Animator（.controller）の編集（画面の Animator パネル）。Unity の Animator の窓での操作と同じ。
//
// 呼び出し: EditAnimatorController -controllerPath Assets/….controller -opsFile <json>
// ステート・ステートマシンは DumpAnimatorController が返した id（GetInstanceID）で指す。常駐が起き直すと
// id が変わるので、そのときは「見つかりません」で断る（画面は読み直す）。
//
// 操作（op）:
//   add-param {paramName, paramType: Float|Int|Bool|Trigger}  remove-param {paramName}
//   set-param-default {paramName, value}
//   add-state {machineId, name, x, y}        delete-state {machineId, stateId}
//   rename-state {stateId, name}             set-motion {stateId, motionPath（空は None）}
//   set-speed {stateId, value}               set-write-defaults {stateId, flag}
//   set-default-state {machineId, stateId}   move-state {machineId, stateId, x, y}
//   add-transition {fromKind: state|any|entry, fromId（state はステート、any・entry はステートマシン）,
//                   toKind: state|exit, toId}
//   delete-transition {fromKind, fromId, index}
//   set-transition {fromKind, fromId, index, hasExitTime, exitTime, duration, conditions[]}
// 結果: [UnibridgeAnimatorEdit] {"ok":true,"changed":N}
// ---------------------------------------------------------------------------
public static partial class UnibridgeTools
{
    [Serializable]
    private class AnimatorEditCondition
    {
        public string parameter = "";
        public string mode = "";
        public float threshold;
    }

    [Serializable]
    private class AnimatorEditOp
    {
        public string op = "";
        public string paramName = "";
        public string paramType = "";
        public float value;
        public bool flag;
        public string machineId = "";
        public string stateId = "";
        public string name = "";
        public float x;
        public float y;
        public string motionPath = "";
        public string fromKind = "";
        public string fromId = "";
        public int index = -1;
        public string toKind = "";
        public string toId = "";
        public bool hasExitTime;
        public float exitTime;
        public float duration;
        public AnimatorEditCondition[] conditions = new AnimatorEditCondition[0];
    }

    [Serializable]
    private class AnimatorEditOps
    {
        public AnimatorEditOp[] ops = new AnimatorEditOp[0];
    }

    private static T AnimObject<T>(string id, string what) where T : UnityEngine.Object
    {
        if (!int.TryParse(id, out int iid)) throw new Exception($"{what} の id が読めません: {id}");
        if (EditorUtility.InstanceIDToObject(iid) is T o) return o;
        throw new Exception($"{what} が見つかりません（読み直してください）: {id}");
    }

    public static void EditAnimatorController()
    {
        try
        {
            string controllerPath = GetArg("-controllerPath") ?? "";
            if (!controllerPath.StartsWith("Assets/") || !controllerPath.EndsWith(".controller"))
                throw new Exception($"Assets の中の .controller を指してください: {controllerPath}");
            var controller = AssetDatabase.LoadAssetAtPath<AnimatorController>(controllerPath);
            if (controller == null) throw new Exception($"コントローラーがありません: {controllerPath}");
            var ops = JsonUtility.FromJson<AnimatorEditOps>(File.ReadAllText(GetArg("-opsFile") ?? ""));
            if (ops?.ops == null || ops.ops.Length == 0) throw new Exception("操作がありません");

            // ステート・ステートマシンはコントローラーの中の別のアセット（サブアセット）。Undo はまとめて控える
            var subs = AssetDatabase.LoadAllAssetsAtPath(controllerPath).Where(o => o != null).ToArray();
            Undo.RegisterCompleteObjectUndo(subs, "Edit Animator");
            int changed = 0;

            AnimatorStateTransition[] TransitionsOf(AnimatorEditOp o, out Action<AnimatorStateTransition> remove)
            {
                if (o.fromKind == "state")
                {
                    var s = AnimObject<AnimatorState>(o.fromId, "ステート");
                    remove = t => s.RemoveTransition(t);
                    return s.transitions;
                }
                if (o.fromKind == "any")
                {
                    var m = AnimObject<AnimatorStateMachine>(o.fromId, "ステートマシン");
                    remove = t => m.RemoveAnyStateTransition(t);
                    return m.anyStateTransitions;
                }
                throw new Exception($"遷移の元が分かりません: {o.fromKind}");
            }

            foreach (AnimatorEditOp o in ops.ops)
            {
                switch (o.op)
                {
                    case "add-param":
                    {
                        if (string.IsNullOrWhiteSpace(o.paramName)) throw new Exception("パラメーターの名前がありません");
                        if (controller.parameters.Any(p => p.name == o.paramName)) throw new Exception($"同じ名前のパラメーターがあります: {o.paramName}");
                        if (!Enum.TryParse(o.paramType, out AnimatorControllerParameterType type)) throw new Exception($"型が分かりません: {o.paramType}");
                        controller.AddParameter(o.paramName, type);
                        break;
                    }
                    case "remove-param":
                    {
                        int i = Array.FindIndex(controller.parameters, p => p.name == o.paramName);
                        if (i < 0) throw new Exception($"パラメーターがありません: {o.paramName}");
                        controller.RemoveParameter(i);
                        break;
                    }
                    case "set-param-default":
                    {
                        var ps = controller.parameters;
                        int i = Array.FindIndex(ps, p => p.name == o.paramName);
                        if (i < 0) throw new Exception($"パラメーターがありません: {o.paramName}");
                        ps[i].defaultFloat = o.value;
                        ps[i].defaultInt = Mathf.RoundToInt(o.value);
                        ps[i].defaultBool = o.value != 0f;
                        controller.parameters = ps;
                        break;
                    }
                    case "add-state":
                    {
                        var m = AnimObject<AnimatorStateMachine>(o.machineId, "ステートマシン");
                        string name = string.IsNullOrWhiteSpace(o.name) ? "New State" : o.name;
                        m.AddState(m.MakeUniqueStateName(name), new Vector3(o.x, o.y, 0));
                        break;
                    }
                    case "delete-state":
                    {
                        var m = AnimObject<AnimatorStateMachine>(o.machineId, "ステートマシン");
                        var s = AnimObject<AnimatorState>(o.stateId, "ステート");
                        m.RemoveState(s);
                        break;
                    }
                    case "rename-state":
                    {
                        var s = AnimObject<AnimatorState>(o.stateId, "ステート");
                        if (string.IsNullOrWhiteSpace(o.name)) throw new Exception("名前がありません");
                        s.name = o.name;
                        break;
                    }
                    case "set-motion":
                    {
                        var s = AnimObject<AnimatorState>(o.stateId, "ステート");
                        if (string.IsNullOrEmpty(o.motionPath)) s.motion = null;
                        else
                        {
                            var motion = AssetDatabase.LoadAssetAtPath<Motion>(o.motionPath);
                            if (motion == null) throw new Exception($"モーションがありません: {o.motionPath}");
                            s.motion = motion;
                        }
                        break;
                    }
                    case "set-speed":
                        AnimObject<AnimatorState>(o.stateId, "ステート").speed = o.value;
                        break;
                    case "set-write-defaults":
                        AnimObject<AnimatorState>(o.stateId, "ステート").writeDefaultValues = o.flag;
                        break;
                    case "set-default-state":
                    {
                        var m = AnimObject<AnimatorStateMachine>(o.machineId, "ステートマシン");
                        m.defaultState = AnimObject<AnimatorState>(o.stateId, "ステート");
                        break;
                    }
                    case "move-state":
                    {
                        var m = AnimObject<AnimatorStateMachine>(o.machineId, "ステートマシン");
                        var children = m.states;
                        int i = Array.FindIndex(children, c => c.state != null && c.state.GetInstanceID().ToString() == o.stateId);
                        if (i < 0) throw new Exception($"ステートがこのステートマシンにありません: {o.stateId}");
                        children[i].position = new Vector3(o.x, o.y, 0);
                        m.states = children;
                        break;
                    }
                    case "add-transition":
                    {
                        AnimatorStateTransition made;
                        if (o.fromKind == "entry")
                        {
                            // Entry からは既定のステートにする（Unity の Entry の遷移は条件付きのものが稀）
                            var m = AnimObject<AnimatorStateMachine>(o.fromId, "ステートマシン");
                            m.defaultState = AnimObject<AnimatorState>(o.toId, "ステート");
                            break;
                        }
                        if (o.fromKind == "state")
                        {
                            var s = AnimObject<AnimatorState>(o.fromId, "ステート");
                            made = o.toKind == "exit" ? s.AddExitTransition() : s.AddTransition(AnimObject<AnimatorState>(o.toId, "ステート"));
                        }
                        else if (o.fromKind == "any")
                        {
                            var m = AnimObject<AnimatorStateMachine>(o.fromId, "ステートマシン");
                            if (o.toKind == "exit") throw new Exception("Any State から Exit へは遷移できません");
                            made = m.AddAnyStateTransition(AnimObject<AnimatorState>(o.toId, "ステート"));
                        }
                        else throw new Exception($"遷移の元が分かりません: {o.fromKind}");
                        // Unity の窓で作ったときの既定（Exit Time あり・0.75、0.25 秒で移る）
                        made.hasExitTime = true;
                        made.exitTime = 0.75f;
                        made.duration = 0.25f;
                        break;
                    }
                    case "delete-transition":
                    {
                        AnimatorStateTransition[] list = TransitionsOf(o, out var remove);
                        if (o.index < 0 || o.index >= list.Length) throw new Exception("遷移が見つかりません（読み直してください）");
                        remove(list[o.index]);
                        break;
                    }
                    case "set-transition":
                    {
                        AnimatorStateTransition[] list = TransitionsOf(o, out var _);
                        if (o.index < 0 || o.index >= list.Length) throw new Exception("遷移が見つかりません（読み直してください）");
                        AnimatorStateTransition t = list[o.index];
                        t.hasExitTime = o.hasExitTime;
                        t.exitTime = o.exitTime;
                        t.duration = o.duration;
                        var conds = new List<AnimatorCondition>();
                        foreach (AnimatorEditCondition c in o.conditions ?? new AnimatorEditCondition[0])
                        {
                            if (string.IsNullOrEmpty(c.parameter)) continue;
                            if (!Enum.TryParse(c.mode, out AnimatorConditionMode mode)) throw new Exception($"条件が分かりません: {c.mode}");
                            conds.Add(new AnimatorCondition { parameter = c.parameter, mode = mode, threshold = c.threshold });
                        }
                        t.conditions = conds.ToArray();
                        break;
                    }
                    default:
                        throw new Exception($"知らない操作です: {o.op}");
                }
                changed++;
            }
            EditorUtility.SetDirty(controller);
            foreach (var o in AssetDatabase.LoadAllAssetsAtPath(controllerPath)) if (o != null) EditorUtility.SetDirty(o);
            AssetDatabase.SaveAssets();
            Debug.Log($"[UnibridgeAnimatorEdit] {{\"ok\":true,\"changed\":{changed}}}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] EditAnimatorController failed: {e.Message}");
            Done(1);
            return;
        }
        Done(0);
    }
}
