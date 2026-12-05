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
//   レイヤー: add-layer {name}  remove-layer {index}  rename-layer {index, name}
//             set-layer {index, value（重み）, paramType（Override|Additive）, motionPath（AvatarMask。空は無し）, flag（IK Pass）}
//             move-layer {index, toIndex}
//   ブレンドツリー: add-blendtree-state {machineId, name, x, y, paramType（BlendTreeType）, paramName}
//             set-blendtree {treeId, paramType, paramName, paramName2}
//             add-blend-child {treeId, motionPath（空は空の欄）, value（閾値）, x, y}  add-blend-child-tree {treeId}
//             remove-blend-child {treeId, index}
//             set-blend-child {treeId, index, motionPath, value（閾値）, x, y, timeScale, paramName（Direct の重み）}
//   Behaviour（stateId か machineId）: add-behaviour {typeName}  remove-behaviour {index}
//             set-behaviour {index, path, propType, editValue}（欄は Inspector と同じ書き方。配列は ArrayInsert／ArrayDelete）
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
        public int toIndex = -1;
        public string treeId = "";
        public string paramName2 = "";
        public float timeScale = 1f;
        public string typeName = "";
        public string path = "";
        public string propType = "";
        public string editValue = "";
    }

    [Serializable]
    private class AnimatorEditOps
    {
        public AnimatorEditOp[] ops = new AnimatorEditOp[0];
    }

    // kind は code の一部（"state"・"state_machine"・"blend_tree"）。英語の名前は Unity の表記
    private static T AnimObject<T>(string id, string kind) where T : UnityEngine.Object
    {
        string label = kind == "state" ? "State" : kind == "state_machine" ? "State Machine" : kind == "blend_tree" ? "Blend Tree" : kind;
        if (!int.TryParse(id, out int iid)) throw new UnibridgeError($"animator.{kind}_id_invalid", $"Invalid {label} ID: {id}", "id", id);
        if (EditorUtility.InstanceIDToObject(iid) is T o) return o;
        throw new UnibridgeError($"animator.{kind}_not_found", $"{label} not found. Reload and try again: {id}", "id", id);
    }

    public static void EditAnimatorController()
    {
        try
        {
            string controllerPath = GetArg("-controllerPath") ?? "";
            if (!controllerPath.StartsWith("Assets/") || !controllerPath.EndsWith(".controller"))
                throw new UnibridgeError("animator.controller_path_invalid", $"Specify a .controller file inside Assets: {controllerPath}", "path", controllerPath);
            var controller = AssetDatabase.LoadAssetAtPath<AnimatorController>(controllerPath);
            if (controller == null) throw new UnibridgeError("animator.controller_not_found", $"Animator Controller not found: {controllerPath}", "path", controllerPath);
            var ops = JsonUtility.FromJson<AnimatorEditOps>(File.ReadAllText(GetArg("-opsFile") ?? ""));
            if (ops?.ops == null || ops.ops.Length == 0) throw new UnibridgeError("animator.no_ops", "No operations to apply");

            // ステート・ステートマシンはコントローラーの中の別のアセット（サブアセット）。Undo はまとめて控える
            var subs = AssetDatabase.LoadAllAssetsAtPath(controllerPath).Where(o => o != null).ToArray();
            // ★途中の操作で失敗すると、それまでの操作は保存されないもののメモリに残り、次の保存で一緒に
            //   書かれていた。失敗したら、ここから下で控えた分を Undo で戻す（2026-11-15）
            int undoGroup = Undo.GetCurrentGroup();
            Undo.RegisterCompleteObjectUndo(subs, "Edit Animator");
            int changed = 0;

            AnimatorStateTransition[] TransitionsOf(AnimatorEditOp o, out Action<AnimatorStateTransition> remove)
            {
                if (o.fromKind == "state")
                {
                    var s = AnimObject<AnimatorState>(o.fromId, "state");
                    remove = t => s.RemoveTransition(t);
                    return s.transitions;
                }
                if (o.fromKind == "any")
                {
                    var m = AnimObject<AnimatorStateMachine>(o.fromId, "state_machine");
                    remove = t => m.RemoveAnyStateTransition(t);
                    return m.anyStateTransitions;
                }
                throw new UnibridgeError("animator.transition_source_unknown", $"Unknown transition source: {o.fromKind}", "kind", o.fromKind);
            }

            try
            {
                foreach (AnimatorEditOp o in ops.ops)
                {
                    switch (o.op)
                    {
                        case "add-param":
                        {
                            if (string.IsNullOrWhiteSpace(o.paramName)) throw new UnibridgeError("animator.parameter_name_missing", "Enter a parameter name");
                            if (controller.parameters.Any(p => p.name == o.paramName)) throw new UnibridgeError("animator.parameter_exists", $"A parameter with this name already exists: {o.paramName}", "name", o.paramName);
                            if (!Enum.TryParse(o.paramType, out AnimatorControllerParameterType type)) throw new UnibridgeError("animator.parameter_type_unknown", $"Unknown parameter type: {o.paramType}", "type", o.paramType);
                            controller.AddParameter(o.paramName, type);
                            break;
                        }
                        case "remove-param":
                        {
                            int i = Array.FindIndex(controller.parameters, p => p.name == o.paramName);
                            if (i < 0) throw new UnibridgeError("animator.parameter_not_found", $"Parameter not found: {o.paramName}", "name", o.paramName);
                            controller.RemoveParameter(i);
                            break;
                        }
                        case "set-param-default":
                        {
                            var ps = controller.parameters;
                            int i = Array.FindIndex(ps, p => p.name == o.paramName);
                            if (i < 0) throw new UnibridgeError("animator.parameter_not_found", $"Parameter not found: {o.paramName}", "name", o.paramName);
                            ps[i].defaultFloat = o.value;
                            ps[i].defaultInt = Mathf.RoundToInt(o.value);
                            ps[i].defaultBool = o.value != 0f;
                            controller.parameters = ps;
                            break;
                        }
                        case "add-state":
                        {
                            var m = AnimObject<AnimatorStateMachine>(o.machineId, "state_machine");
                            string name = string.IsNullOrWhiteSpace(o.name) ? "New State" : o.name;
                            m.AddState(m.MakeUniqueStateName(name), new Vector3(o.x, o.y, 0));
                            break;
                        }
                        case "delete-state":
                        {
                            var m = AnimObject<AnimatorStateMachine>(o.machineId, "state_machine");
                            var s = AnimObject<AnimatorState>(o.stateId, "state");
                            m.RemoveState(s);
                            break;
                        }
                        case "rename-state":
                        {
                            var s = AnimObject<AnimatorState>(o.stateId, "state");
                            if (string.IsNullOrWhiteSpace(o.name)) throw new UnibridgeError("animator.name_missing", "Enter a name");
                            s.name = o.name;
                            break;
                        }
                        case "set-motion":
                        {
                            var s = AnimObject<AnimatorState>(o.stateId, "state");
                            if (string.IsNullOrEmpty(o.motionPath)) s.motion = null;
                            else
                            {
                                var motion = AssetDatabase.LoadAssetAtPath<Motion>(o.motionPath);
                                if (motion == null) throw new UnibridgeError("animator.motion_not_found", $"Motion not found: {o.motionPath}", "path", o.motionPath);
                                s.motion = motion;
                            }
                            break;
                        }
                        case "set-speed":
                            AnimObject<AnimatorState>(o.stateId, "state").speed = o.value;
                            break;
                        case "set-write-defaults":
                            AnimObject<AnimatorState>(o.stateId, "state").writeDefaultValues = o.flag;
                            break;
                        case "set-default-state":
                        {
                            var m = AnimObject<AnimatorStateMachine>(o.machineId, "state_machine");
                            m.defaultState = AnimObject<AnimatorState>(o.stateId, "state");
                            break;
                        }
                        case "move-state":
                        {
                            var m = AnimObject<AnimatorStateMachine>(o.machineId, "state_machine");
                            var children = m.states;
                            int i = Array.FindIndex(children, c => c.state != null && c.state.GetInstanceID().ToString() == o.stateId);
                            if (i < 0) throw new UnibridgeError("animator.state_not_in_machine", $"The State is not in this State Machine: {o.stateId}", "id", o.stateId);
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
                                var m = AnimObject<AnimatorStateMachine>(o.fromId, "state_machine");
                                m.defaultState = AnimObject<AnimatorState>(o.toId, "state");
                                break;
                            }
                            if (o.fromKind == "state")
                            {
                                var s = AnimObject<AnimatorState>(o.fromId, "state");
                                made = o.toKind == "exit" ? s.AddExitTransition() : s.AddTransition(AnimObject<AnimatorState>(o.toId, "state"));
                            }
                            else if (o.fromKind == "any")
                            {
                                var m = AnimObject<AnimatorStateMachine>(o.fromId, "state_machine");
                                if (o.toKind == "exit") throw new UnibridgeError("animator.any_state_to_exit", "Can't make a transition from Any State to Exit");
                                made = m.AddAnyStateTransition(AnimObject<AnimatorState>(o.toId, "state"));
                            }
                            else throw new UnibridgeError("animator.transition_source_unknown", $"Unknown transition source: {o.fromKind}", "kind", o.fromKind);
                            // Unity の窓で作ったときの既定（Exit Time あり・0.75、0.25 秒で移る）
                            made.hasExitTime = true;
                            made.exitTime = 0.75f;
                            made.duration = 0.25f;
                            break;
                        }
                        case "delete-transition":
                        {
                            AnimatorStateTransition[] list = TransitionsOf(o, out var remove);
                            if (o.index < 0 || o.index >= list.Length) throw new UnibridgeError("animator.transition_not_found", "Transition not found. Reload and try again");
                            remove(list[o.index]);
                            break;
                        }
                        case "set-transition":
                        {
                            AnimatorStateTransition[] list = TransitionsOf(o, out var _);
                            if (o.index < 0 || o.index >= list.Length) throw new UnibridgeError("animator.transition_not_found", "Transition not found. Reload and try again");
                            AnimatorStateTransition t = list[o.index];
                            t.hasExitTime = o.hasExitTime;
                            t.exitTime = o.exitTime;
                            t.duration = o.duration;
                            var conds = new List<AnimatorCondition>();
                            foreach (AnimatorEditCondition c in o.conditions ?? new AnimatorEditCondition[0])
                            {
                                if (string.IsNullOrEmpty(c.parameter)) continue;
                                if (!Enum.TryParse(c.mode, out AnimatorConditionMode mode)) throw new UnibridgeError("animator.condition_mode_unknown", $"Unknown condition mode: {c.mode}", "mode", c.mode);
                                conds.Add(new AnimatorCondition { parameter = c.parameter, mode = mode, threshold = c.threshold });
                            }
                            t.conditions = conds.ToArray();
                            break;
                        }
                        // ---- レイヤー ----
                        case "add-layer":
                        {
                            string name = string.IsNullOrWhiteSpace(o.name) ? "New Layer" : o.name;
                            controller.AddLayer(controller.MakeUniqueLayerName(name));
                            // 足したレイヤーの重みは Unity の窓と同じく 1（AddLayer の既定は 0）
                            var ls = controller.layers;
                            ls[ls.Length - 1].defaultWeight = 1f;
                            controller.layers = ls;
                            break;
                        }
                        case "remove-layer":
                        {
                            if (o.index < 0 || o.index >= controller.layers.Length) throw new UnibridgeError("animator.layer_not_found", "Layer not found. Reload and try again");
                            controller.RemoveLayer(o.index);
                            break;
                        }
                        case "rename-layer":
                        {
                            var ls = controller.layers;
                            if (o.index < 0 || o.index >= ls.Length) throw new UnibridgeError("animator.layer_not_found", "Layer not found. Reload and try again");
                            if (string.IsNullOrWhiteSpace(o.name)) throw new UnibridgeError("animator.name_missing", "Enter a name");
                            ls[o.index].name = controller.MakeUniqueLayerName(o.name);
                            controller.layers = ls;
                            break;
                        }
                        case "set-layer":
                        {
                            var ls = controller.layers;
                            if (o.index < 0 || o.index >= ls.Length) throw new UnibridgeError("animator.layer_not_found", "Layer not found. Reload and try again");
                            ls[o.index].defaultWeight = Mathf.Clamp01(o.value);
                            if (!string.IsNullOrEmpty(o.paramType))
                            {
                                if (!Enum.TryParse(o.paramType, out AnimatorLayerBlendingMode mode)) throw new UnibridgeError("animator.layer_blending_unknown", $"Unknown layer blending mode: {o.paramType}", "mode", o.paramType);
                                ls[o.index].blendingMode = mode;
                            }
                            if (string.IsNullOrEmpty(o.motionPath)) ls[o.index].avatarMask = null;
                            else
                            {
                                var mask = AssetDatabase.LoadAssetAtPath<AvatarMask>(o.motionPath);
                                if (mask == null) throw new UnibridgeError("animator.avatar_mask_not_found", $"Avatar Mask not found: {o.motionPath}", "path", o.motionPath);
                                ls[o.index].avatarMask = mask;
                            }
                            ls[o.index].iKPass = o.flag;
                            controller.layers = ls;
                            break;
                        }
                        case "move-layer":
                        {
                            var ls = controller.layers.ToList();
                            if (o.index < 0 || o.index >= ls.Count || o.toIndex < 0 || o.toIndex >= ls.Count) throw new UnibridgeError("animator.layer_not_found", "Layer not found. Reload and try again");
                            var l = ls[o.index];
                            ls.RemoveAt(o.index);
                            ls.Insert(o.toIndex, l);
                            controller.layers = ls.ToArray();
                            break;
                        }
                        // ---- ブレンドツリー ----
                        case "add-blendtree-state":
                        {
                            var m = AnimObject<AnimatorStateMachine>(o.machineId, "state_machine");
                            string name = string.IsNullOrWhiteSpace(o.name) ? "Blend Tree" : o.name;
                            AnimatorState st = m.AddState(m.MakeUniqueStateName(name), new Vector3(o.x, o.y, 0));
                            var tree = new BlendTree { name = "Blend Tree", hideFlags = HideFlags.HideInHierarchy };
                            if (!string.IsNullOrEmpty(o.paramType) && Enum.TryParse(o.paramType, out BlendTreeType bt)) tree.blendType = bt;
                            tree.blendParameter = !string.IsNullOrEmpty(o.paramName) ? o.paramName : controller.parameters.FirstOrDefault(p => p.type == AnimatorControllerParameterType.Float)?.name ?? "Blend";
                            AssetDatabase.AddObjectToAsset(tree, controller);
                            Undo.RegisterCreatedObjectUndo(tree, "Edit Animator");
                            st.motion = tree;
                            break;
                        }
                        case "set-blendtree":
                        {
                            var tree = AnimObject<BlendTree>(o.treeId, "blend_tree");
                            if (!string.IsNullOrEmpty(o.paramType))
                            {
                                if (!Enum.TryParse(o.paramType, out BlendTreeType bt)) throw new UnibridgeError("animator.blend_type_unknown", $"Unknown Blend Type: {o.paramType}", "type", o.paramType);
                                tree.blendType = bt;
                            }
                            if (!string.IsNullOrEmpty(o.paramName)) tree.blendParameter = o.paramName;
                            if (!string.IsNullOrEmpty(o.paramName2)) tree.blendParameterY = o.paramName2;
                            break;
                        }
                        case "add-blend-child":
                        {
                            var tree = AnimObject<BlendTree>(o.treeId, "blend_tree");
                            Motion motion = null;
                            if (!string.IsNullOrEmpty(o.motionPath))
                            {
                                motion = AssetDatabase.LoadAssetAtPath<Motion>(o.motionPath);
                                if (motion == null) throw new UnibridgeError("animator.motion_not_found", $"Motion not found: {o.motionPath}", "path", o.motionPath);
                            }
                            if (tree.blendType == BlendTreeType.Simple1D) tree.AddChild(motion, o.value);
                            else if (tree.blendType == BlendTreeType.Direct) tree.AddChild(motion);
                            else tree.AddChild(motion, new Vector2(o.x, o.y));
                            break;
                        }
                        case "add-blend-child-tree":
                        {
                            var tree = AnimObject<BlendTree>(o.treeId, "blend_tree");
                            BlendTree child = tree.CreateBlendTreeChild(tree.blendType == BlendTreeType.Simple1D ? o.value : 0f);
                            child.hideFlags = HideFlags.HideInHierarchy;
                            if (AssetDatabase.GetAssetPath(child) == "")
                            {
                                AssetDatabase.AddObjectToAsset(child, controller);
                                Undo.RegisterCreatedObjectUndo(child, "Edit Animator");
                            }
                            break;
                        }
                        case "remove-blend-child":
                        {
                            var tree = AnimObject<BlendTree>(o.treeId, "blend_tree");
                            if (o.index < 0 || o.index >= tree.children.Length) throw new UnibridgeError("animator.blend_tree_child_not_found", "Blend Tree motion not found. Reload and try again");
                            tree.RemoveChild(o.index);
                            break;
                        }
                        case "set-blend-child":
                        {
                            var tree = AnimObject<BlendTree>(o.treeId, "blend_tree");
                            var cs = tree.children;
                            if (o.index < 0 || o.index >= cs.Length) throw new UnibridgeError("animator.blend_tree_child_not_found", "Blend Tree motion not found. Reload and try again");
                            if (!(cs[o.index].motion is BlendTree))
                            {
                                if (string.IsNullOrEmpty(o.motionPath)) cs[o.index].motion = null;
                                else
                                {
                                    var motion = AssetDatabase.LoadAssetAtPath<Motion>(o.motionPath);
                                    if (motion == null) throw new UnibridgeError("animator.motion_not_found", $"Motion not found: {o.motionPath}", "path", o.motionPath);
                                    cs[o.index].motion = motion;
                                }
                            }
                            // 閾値を手で決めたので、Unity の「自動で決める」を外す（外さないと書いても並べ直される）
                            if (tree.blendType == BlendTreeType.Simple1D && !Mathf.Approximately(cs[o.index].threshold, o.value)) tree.useAutomaticThresholds = false;
                            cs[o.index].threshold = o.value;
                            cs[o.index].position = new Vector2(o.x, o.y);
                            cs[o.index].timeScale = o.timeScale;
                            if (!string.IsNullOrEmpty(o.paramName)) cs[o.index].directBlendParameter = o.paramName;
                            tree.children = cs;
                            break;
                        }
                        // ---- Behaviour ----
                        case "add-behaviour":
                        {
                            Type type = Type.GetType(o.typeName) ?? TypeCache.GetTypesDerivedFrom<StateMachineBehaviour>().FirstOrDefault(t => t.FullName == o.typeName || t.Name == o.typeName);
                            if (type == null || !typeof(StateMachineBehaviour).IsAssignableFrom(type)) throw new UnibridgeError("animator.behaviour_type_unknown", $"Unknown Behaviour type: {o.typeName}", "type", o.typeName);
                            if (!string.IsNullOrEmpty(o.stateId)) AnimObject<AnimatorState>(o.stateId, "state").AddStateMachineBehaviour(type);
                            else AnimObject<AnimatorStateMachine>(o.machineId, "state_machine").AddStateMachineBehaviour(type);
                            break;
                        }
                        case "remove-behaviour":
                        case "set-behaviour":
                        {
                            StateMachineBehaviour[] list;
                            Action<StateMachineBehaviour[]> assign;
                            if (!string.IsNullOrEmpty(o.stateId))
                            {
                                var st = AnimObject<AnimatorState>(o.stateId, "state");
                                list = st.behaviours;
                                assign = v => st.behaviours = v;
                            }
                            else
                            {
                                var m = AnimObject<AnimatorStateMachine>(o.machineId, "state_machine");
                                list = m.behaviours;
                                assign = v => m.behaviours = v;
                            }
                            var live = list.Where(b => b != null).ToArray();
                            if (o.index < 0 || o.index >= live.Length) throw new UnibridgeError("animator.behaviour_not_found", "Behaviour not found. Reload and try again");
                            StateMachineBehaviour target = live[o.index];
                            if (o.op == "remove-behaviour")
                            {
                                assign(list.Where(b => b != target).ToArray());
                                UnityEngine.Object.DestroyImmediate(target, true);
                            }
                            else
                            {
                                var so = new SerializedObject(target);
                                SerializedProperty prop = so.FindProperty(o.path);
                                if (prop == null) throw new UnibridgeError("animator.property_not_found", $"Property not found: {o.path}", "path", o.path);
                                ApplyEditToProperty(prop, o.propType, o.editValue);
                                so.ApplyModifiedProperties();
                            }
                            break;
                        }
                        default:
                            throw new UnibridgeError("animator.unknown_op", $"Unknown operation: {o.op}", "op", o.op);
                    }
                    changed++;
                }
            }
            catch
            {
                Undo.RevertAllDownToGroup(undoGroup);
                throw;
            }
            EditorUtility.SetDirty(controller);
            foreach (var o in AssetDatabase.LoadAllAssetsAtPath(controllerPath)) if (o != null) EditorUtility.SetDirty(o);
            // ★プロジェクトの全部を保存していた（AssetDatabase.SaveAssets）。このコントローラーのファイルだけにする（2026-11-15）
            AssetDatabase.SaveAssetIfDirty(controller);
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
