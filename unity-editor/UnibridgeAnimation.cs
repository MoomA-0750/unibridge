using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using UnityEngine;
using UnityEditor;
using UnityEditor.Animations;

// ---------------------------------------------------------------------------
// Animator・Animation・Timeline のパネル用に、中身を JSON で書き出す。
//
// Unity の Animator の窓をそのまま映すと、ステートの図（GraphGUI が GL で描く）は
// 画面なしの Unity では部品として取れず、空になった（2026-11-03、手元の 検証用アバタープロジェクト）。
// しかも VRChat のアバターは Animator コンポーネントではなく Avatar Descriptor の
// FX などにコントローラーを持たせるので、Unity の窓は選んでも空になる。
// ここでは中身（レイヤー・ステートの位置・遷移・パラメーター、クリップのキー、
// トラック）を読んで返し、画面側で図として描く。
//
//   DumpAnimatorController  -targetId <GameObject> | -assetPath <.controller>  [-controller <path>] -out <json>
//   DumpAnimationClip       -assetPath <.anim>  -out <json>
//   DumpTimeline            -targetId <GameObject> | -assetPath <.playable> -out <json>
// ---------------------------------------------------------------------------
public static partial class UnibridgeTools
{
    // ---- 書き出す形 -------------------------------------------------------

    [Serializable] private class AnimSource { public string label; public string assetPath; public string name; }

    [Serializable] private class AnimParam
    {
        public string name; public string type;
        public float defaultFloat; public int defaultInt; public bool defaultBool;
    }

    [Serializable] private class AnimCondition { public string parameter; public string mode; public float threshold; }

    [Serializable] private class AnimTransition
    {
        /// <summary>"state" / "machine" / "exit"</summary>
        public string toKind; public string toId; public string toName;
        public AnimCondition[] conditions;
        public bool hasExitTime; public float exitTime; public float duration; public bool fixedDuration;
        public bool mute; public bool solo;
    }

    [Serializable] private class AnimState
    {
        public string id; public string name; public float x; public float y;
        public string motion; public string motionKind; public string motionPath;
        public float speed; public string speedParameter; public string tag;
        public bool writeDefaults; public bool isDefault;
        public string[] behaviours;
        /// <summary>Behaviour の中身（型と欄。画面で直す）</summary>
        public AnimBehaviour[] behaviourDetails;
        /// <summary>モーションがブレンドツリーなら、その id（blendTrees の中を引く）</summary>
        public string blendTreeId;
        public AnimTransition[] transitions;
    }

    [Serializable] private class AnimBehaviour { public string typeName; public string fullTypeName; public PropertyEntry[] properties; }

    [Serializable] private class AnimBlendChild
    {
        public string motion; public string motionKind; public string motionPath; public string treeId;
        public float threshold; public float x; public float y; public float timeScale; public string directParameter;
    }

    [Serializable] private class AnimBlendTree
    {
        public string id; public string name; public string blendType;
        public string blendParameter; public string blendParameterY;
        public AnimBlendChild[] children;
    }

    [Serializable] private class AnimBehaviourType { public string name; public string fullName; }

    [Serializable] private class AnimChildMachine { public string id; public string name; public float x; public float y; }

    [Serializable] private class AnimMachine
    {
        public string id; public string name; public string parentId;
        public float entryX, entryY, anyX, anyY, exitX, exitY, parentX, parentY;
        public string defaultStateId;
        public AnimState[] states;
        public AnimChildMachine[] machines;
        public AnimTransition[] anyTransitions;
        public AnimTransition[] entryTransitions;
        /// <summary>この中の子ステートマシンから出る遷移（StateMachineTransition）。from は子の id</summary>
        public AnimMachineTransition[] machineTransitions;
        public string[] behaviours;
        public AnimBehaviour[] behaviourDetails;
    }

    [Serializable] private class AnimMachineTransition { public string fromId; public AnimTransition transition; }

    [Serializable] private class AnimLayer
    {
        public string name; public float defaultWeight; public string blendingMode;
        public int syncedLayerIndex; public bool ikPass; public string avatarMask; public string avatarMaskPath;
        public string rootMachineId;
        public AnimMachine[] machines;
    }

    [Serializable] private class AnimClipRef { public string name; public string assetPath; public float length; }

    [Serializable] private class AnimatorDumpResult
    {
        public bool ok; public string error;
        public string targetName;
        public AnimSource[] sources;
        public int sourceIndex = -1;
        public string controllerName; public string controllerPath;
        public AnimParam[] parameters;
        public AnimLayer[] layers;
        public AnimClipRef[] clips;
        public AnimBlendTree[] blendTrees;
        public AnimBehaviourType[] behaviourTypes;
    }

    // ---- Animator ---------------------------------------------------------

    /// <summary>選んだ物から見えるコントローラー（Animator と VRChat の Avatar Descriptor のレイヤー）</summary>
    private static List<AnimSource> CollectAnimatorSources(GameObject go)
    {
        var list = new List<AnimSource>();
        if (go == null) return list;
        var animator = go.GetComponent<Animator>();
        if (animator != null && animator.runtimeAnimatorController != null)
        {
            RuntimeAnimatorController rac = animator.runtimeAnimatorController;
            if (rac is AnimatorOverrideController aoc && aoc.runtimeAnimatorController != null)
                rac = aoc.runtimeAnimatorController;
            list.Add(new AnimSource { label = "Animator", name = rac.name, assetPath = AssetDatabase.GetAssetPath(rac) });
        }
        // VRChat の Avatar Descriptor（SDK に依存しないよう、型名と欄の名前で読む）
        foreach (Component c in go.GetComponents<Component>())
        {
            if (c == null || c.GetType().Name != "VRCAvatarDescriptor") continue;
            foreach (string field in new[] { "baseAnimationLayers", "specialAnimationLayers" })
            {
                FieldInfo f = c.GetType().GetField(field, BindingFlags.Public | BindingFlags.Instance);
                if (!(f?.GetValue(c) is IEnumerable layers)) continue;
                foreach (object layer in layers)
                {
                    if (layer == null) continue;
                    Type lt = layer.GetType();
                    var ctrl = lt.GetField("animatorController")?.GetValue(layer) as RuntimeAnimatorController;
                    object type = lt.GetField("type")?.GetValue(layer);
                    if (ctrl == null) continue;
                    list.Add(new AnimSource
                    {
                        label = type != null ? type.ToString() : field,
                        name = ctrl.name,
                        assetPath = AssetDatabase.GetAssetPath(ctrl),
                    });
                }
            }
        }
        return list;
    }

    private static GameObject AnimTargetObject()
    {
        string targetId = GetArg("-targetId");
        if (string.IsNullOrEmpty(targetId)) return null;
        if (!GlobalObjectId.TryParse(targetId, out GlobalObjectId gid)) return null;
        return GlobalObjectId.GlobalObjectIdentifierToObjectSlow(gid) as GameObject;
    }

    private static string AnimId(UnityEngine.Object o) => o == null ? "" : o.GetInstanceID().ToString();

    public static void DumpAnimatorController()
    {
        var result = new AnimatorDumpResult();
        string outPath = GetArg("-out");
        try
        {
            TryLoadScene(out string _);
            AnimatorController controller = null;
            string assetPath = GetArg("-assetPath");
            string pick = GetArg("-controller");
            var sources = new List<AnimSource>();
            if (!string.IsNullOrEmpty(assetPath))
            {
                controller = AssetDatabase.LoadAssetAtPath<AnimatorController>(assetPath);
                if (controller != null)
                    sources.Add(new AnimSource { label = "Controller", name = controller.name, assetPath = assetPath });
            }
            else
            {
                GameObject go = AnimTargetObject();
                result.targetName = go != null ? go.name : "";
                sources = CollectAnimatorSources(go);
                int index = 0;
                if (!string.IsNullOrEmpty(pick))
                {
                    int found = sources.FindIndex(s => s.assetPath == pick);
                    if (found >= 0) index = found;
                }
                if (sources.Count > 0)
                {
                    result.sourceIndex = index;
                    controller = AssetDatabase.LoadAssetAtPath<AnimatorController>(sources[index].assetPath);
                }
            }
            result.sources = sources.ToArray();
            if (controller != null)
            {
                if (result.sourceIndex < 0) result.sourceIndex = 0;
                FillController(result, controller);
            }
            result.ok = true;
        }
        catch (Exception e)
        {
            result.ok = false;
            result.error = e.Message;
            Debug.LogError($"[UnibridgeAnimation] DumpAnimatorController failed: {e}");
        }
        WriteAnimJson(outPath, JsonUtility.ToJson(result));
        Done(result.ok ? 0 : 1);
    }

    private static void FillController(AnimatorDumpResult result, AnimatorController controller)
    {
        result.controllerName = controller.name;
        result.controllerPath = AssetDatabase.GetAssetPath(controller);
        result.parameters = controller.parameters.Select(p => new AnimParam
        {
            name = p.name,
            type = p.type.ToString(),
            defaultFloat = p.defaultFloat,
            defaultInt = p.defaultInt,
            defaultBool = p.defaultBool,
        }).ToArray();
        result.layers = controller.layers.Select(l =>
        {
            var machines = new List<AnimMachine>();
            if (l.stateMachine != null) CollectMachines(l.stateMachine, null, machines);
            return new AnimLayer
            {
                name = l.name,
                defaultWeight = l.defaultWeight,
                blendingMode = l.blendingMode.ToString(),
                syncedLayerIndex = l.syncedLayerIndex,
                ikPass = l.iKPass,
                avatarMask = l.avatarMask != null ? l.avatarMask.name : "",
                avatarMaskPath = l.avatarMask != null ? AssetDatabase.GetAssetPath(l.avatarMask) : "",
                rootMachineId = AnimId(l.stateMachine),
                machines = machines.ToArray(),
            };
        }).ToArray();
        // ブレンドツリー（ステートのモーションと、その中に入れ子になったもの）
        var trees = new List<AnimBlendTree>();
        var seenTrees = new HashSet<int>();
        void CollectTree(BlendTree bt)
        {
            if (bt == null || !seenTrees.Add(bt.GetInstanceID())) return;
            trees.Add(new AnimBlendTree
            {
                id = AnimId(bt),
                name = bt.name,
                blendType = bt.blendType.ToString(),
                blendParameter = bt.blendParameter,
                blendParameterY = bt.blendParameterY,
                children = bt.children.Select(c => new AnimBlendChild
                {
                    motion = c.motion != null ? c.motion.name : "",
                    motionKind = c.motion == null ? "" : c.motion is BlendTree ? "BlendTree" : "AnimationClip",
                    motionPath = c.motion != null && !(c.motion is BlendTree) ? AssetDatabase.GetAssetPath(c.motion) : "",
                    treeId = c.motion is BlendTree ? AnimId(c.motion) : "",
                    threshold = c.threshold,
                    x = c.position.x,
                    y = c.position.y,
                    timeScale = c.timeScale,
                    directParameter = c.directBlendParameter,
                }).ToArray(),
            });
            foreach (ChildMotion c in bt.children) if (c.motion is BlendTree child) CollectTree(child);
        }
        foreach (AnimatorControllerLayer l in controller.layers)
            if (l.stateMachine != null) foreach (AnimatorState st in AllStates(l.stateMachine)) if (st.motion is BlendTree bt) CollectTree(bt);
        result.blendTrees = trees.ToArray();
        // 足せる Behaviour（VRChat の Avatar Parameter Driver など、プロジェクトにある StateMachineBehaviour）
        result.behaviourTypes = TypeCache.GetTypesDerivedFrom<StateMachineBehaviour>()
            .Where(t => !t.IsAbstract && !t.IsGenericType && t.IsPublic)
            .Select(t => new AnimBehaviourType { name = t.Name, fullName = t.AssemblyQualifiedName })
            .OrderBy(t => t.name, StringComparer.OrdinalIgnoreCase)
            .ToArray();
        result.clips = controller.animationClips
            .Where(c => c != null)
            .GroupBy(c => c.GetInstanceID())
            .Select(g => g.First())
            .Select(c => new AnimClipRef { name = c.name, assetPath = AssetDatabase.GetAssetPath(c), length = c.length })
            .OrderBy(c => c.name, StringComparer.OrdinalIgnoreCase)
            .ToArray();
    }

    /// <summary>ステートマシンの中のステートをすべて（子のステートマシンの中も）</summary>
    private static IEnumerable<AnimatorState> AllStates(AnimatorStateMachine sm)
    {
        foreach (ChildAnimatorState cs in sm.states) if (cs.state != null) yield return cs.state;
        foreach (ChildAnimatorStateMachine c in sm.stateMachines)
            if (c.stateMachine != null) foreach (AnimatorState s in AllStates(c.stateMachine)) yield return s;
    }

    /// <summary>Behaviour の型と欄（Inspector の欄と同じ形。画面で直す）</summary>
    private static AnimBehaviour[] DumpBehaviours(StateMachineBehaviour[] list)
    {
        return (list ?? new StateMachineBehaviour[0]).Where(b => b != null).Select(b => new AnimBehaviour
        {
            typeName = b.GetType().Name,
            fullTypeName = b.GetType().FullName,
            properties = DumpObjectProperties(b),
        }).ToArray();
    }

    /// <summary>コンポーネントでない物（Behaviour など）の欄。配列の中身も出す</summary>
    private static PropertyEntry[] DumpObjectProperties(UnityEngine.Object o)
    {
        var so = new SerializedObject(o);
        var list = new List<PropertyEntry>();
        SerializedProperty it = so.GetIterator();
        bool enterChildren = true;
        while (it.NextVisible(enterChildren))
        {
            enterChildren = false;
            if (it.name == "m_Script") continue;
            bool editable = IsEditableProperty(it);
            var entry = new PropertyEntry
            {
                name = it.displayName,
                value = PropertyToDisplayString(it),
                path = it.propertyPath,
                type = it.propertyType.ToString(),
                editable = editable,
                editValue = PropertyToEditString(it),
                options = EnumOptions(it),
                objectType = editable ? ObjectTypeName(it) : "",
                refKind = RefKindOf(it),
                isArray = it.propertyType == SerializedPropertyType.Generic && it.isArray,
                depth = 0,
                arrayOwnerPath = "",
            };
            list.Add(entry);
            if (it.propertyType == SerializedPropertyType.Generic && it.isArray)
                ExpandArrayElements(it.Copy(), list, null, entry);
        }
        return list.ToArray();
    }

    private static void CollectMachines(AnimatorStateMachine sm, AnimatorStateMachine parent, List<AnimMachine> into)
    {
        var m = new AnimMachine
        {
            id = AnimId(sm),
            name = sm.name,
            parentId = AnimId(parent),
            entryX = sm.entryPosition.x, entryY = sm.entryPosition.y,
            anyX = sm.anyStatePosition.x, anyY = sm.anyStatePosition.y,
            exitX = sm.exitPosition.x, exitY = sm.exitPosition.y,
            parentX = sm.parentStateMachinePosition.x, parentY = sm.parentStateMachinePosition.y,
            defaultStateId = AnimId(sm.defaultState),
            behaviours = (sm.behaviours ?? new StateMachineBehaviour[0]).Where(b => b != null).Select(b => b.GetType().Name).ToArray(),
            behaviourDetails = DumpBehaviours(sm.behaviours),
        };
        m.states = sm.states.Select(cs =>
        {
            AnimatorState s = cs.state;
            Motion motion = s.motion;
            return new AnimState
            {
                id = AnimId(s),
                name = s.name,
                x = cs.position.x,
                y = cs.position.y,
                motion = motion != null ? motion.name : "",
                motionKind = motion == null ? "" : motion is BlendTree ? "BlendTree" : "AnimationClip",
                motionPath = motion != null ? AssetDatabase.GetAssetPath(motion) : "",
                speed = s.speed,
                speedParameter = s.speedParameterActive ? s.speedParameter : "",
                tag = s.tag,
                writeDefaults = s.writeDefaultValues,
                isDefault = sm.defaultState == s,
                behaviours = (s.behaviours ?? new StateMachineBehaviour[0]).Where(b => b != null).Select(b => b.GetType().Name).ToArray(),
                behaviourDetails = DumpBehaviours(s.behaviours),
                blendTreeId = motion is BlendTree ? AnimId(motion) : "",
                transitions = s.transitions.Select(t => DumpTransition(t)).ToArray(),
            };
        }).ToArray();
        m.machines = sm.stateMachines.Select(c => new AnimChildMachine
        {
            id = AnimId(c.stateMachine),
            name = c.stateMachine != null ? c.stateMachine.name : "",
            x = c.position.x,
            y = c.position.y,
        }).ToArray();
        m.anyTransitions = sm.anyStateTransitions.Select(t => DumpTransition(t)).ToArray();
        m.entryTransitions = sm.entryTransitions.Select(t => DumpTransition(t)).ToArray();
        var machineTransitions = new List<AnimMachineTransition>();
        foreach (ChildAnimatorStateMachine c in sm.stateMachines)
        {
            if (c.stateMachine == null) continue;
            foreach (AnimatorTransition t in sm.GetStateMachineTransitions(c.stateMachine))
                machineTransitions.Add(new AnimMachineTransition { fromId = AnimId(c.stateMachine), transition = DumpTransition(t) });
        }
        m.machineTransitions = machineTransitions.ToArray();
        into.Add(m);
        foreach (ChildAnimatorStateMachine c in sm.stateMachines)
            if (c.stateMachine != null) CollectMachines(c.stateMachine, sm, into);
    }

    private static AnimTransition DumpTransition(AnimatorTransitionBase t)
    {
        var r = new AnimTransition
        {
            conditions = (t.conditions ?? new AnimatorCondition[0]).Select(c => new AnimCondition
            {
                parameter = c.parameter,
                mode = c.mode.ToString(),
                threshold = c.threshold,
            }).ToArray(),
            mute = t.mute,
            solo = t.solo,
        };
        if (t.destinationState != null)
        {
            r.toKind = "state"; r.toId = AnimId(t.destinationState); r.toName = t.destinationState.name;
        }
        else if (t.destinationStateMachine != null)
        {
            r.toKind = "machine"; r.toId = AnimId(t.destinationStateMachine); r.toName = t.destinationStateMachine.name;
        }
        else if (t.isExit)
        {
            r.toKind = "exit"; r.toId = ""; r.toName = "Exit";
        }
        else
        {
            r.toKind = ""; r.toId = ""; r.toName = "";
        }
        if (t is AnimatorStateTransition st)
        {
            r.hasExitTime = st.hasExitTime;
            r.exitTime = st.exitTime;
            r.duration = st.duration;
            r.fixedDuration = st.hasFixedDuration;
        }
        return r;
    }

    // ---- Animation（クリップ） -------------------------------------------

    [Serializable] private class AnimCurve
    {
        public string path; public string type; public string property; public bool isObject;
        public float[] times; public float[] values; public string[] objects;
    }

    [Serializable] private class AnimClipResult
    {
        public bool ok; public string error;
        public string name; public string assetPath;
        public float length; public float frameRate; public bool loop; public bool legacy;
        public bool truncated;
        public AnimCurve[] curves;
        public float[] events;
    }

    /// <summary>1本の曲線から返すキーの上限（巨大なクリップで JSON が膨らまないように）</summary>
    private const int AnimMaxKeysPerCurve = 2000;
    private const int AnimMaxCurves = 2000;

    public static void DumpAnimationClip()
    {
        var result = new AnimClipResult();
        string outPath = GetArg("-out");
        try
        {
            string assetPath = GetArg("-assetPath");
            AnimationClip clip = AssetDatabase.LoadAssetAtPath<AnimationClip>(assetPath);
            if (clip == null) throw new Exception($"Animation clip not found: {assetPath}");
            result.name = clip.name;
            result.assetPath = assetPath;
            result.length = clip.length;
            result.frameRate = clip.frameRate;
            result.loop = AnimationUtility.GetAnimationClipSettings(clip).loopTime;
            result.legacy = clip.legacy;
            var curves = new List<AnimCurve>();
            foreach (EditorCurveBinding b in AnimationUtility.GetCurveBindings(clip))
            {
                if (curves.Count >= AnimMaxCurves) { result.truncated = true; break; }
                AnimationCurve curve = AnimationUtility.GetEditorCurve(clip, b);
                if (curve == null) continue;
                Keyframe[] keys = curve.keys;
                if (keys.Length > AnimMaxKeysPerCurve) { result.truncated = true; keys = keys.Take(AnimMaxKeysPerCurve).ToArray(); }
                curves.Add(new AnimCurve
                {
                    path = b.path,
                    type = b.type != null ? b.type.Name : "",
                    property = b.propertyName,
                    isObject = false,
                    times = keys.Select(k => k.time).ToArray(),
                    values = keys.Select(k => k.value).ToArray(),
                    objects = new string[0],
                });
            }
            foreach (EditorCurveBinding b in AnimationUtility.GetObjectReferenceCurveBindings(clip))
            {
                if (curves.Count >= AnimMaxCurves) { result.truncated = true; break; }
                ObjectReferenceKeyframe[] keys = AnimationUtility.GetObjectReferenceCurve(clip, b) ?? new ObjectReferenceKeyframe[0];
                curves.Add(new AnimCurve
                {
                    path = b.path,
                    type = b.type != null ? b.type.Name : "",
                    property = b.propertyName,
                    isObject = true,
                    times = keys.Select(k => k.time).ToArray(),
                    values = new float[0],
                    objects = keys.Select(k => k.value != null ? k.value.name : "").ToArray(),
                });
            }
            result.curves = curves.ToArray();
            result.events = AnimationUtility.GetAnimationEvents(clip).Select(e => e.time).ToArray();
            result.ok = true;
        }
        catch (Exception e)
        {
            result.ok = false;
            result.error = e.Message;
            Debug.LogError($"[UnibridgeAnimation] DumpAnimationClip failed: {e}");
        }
        WriteAnimJson(outPath, JsonUtility.ToJson(result));
        Done(result.ok ? 0 : 1);
    }

    // ---- Timeline ---------------------------------------------------------

    [Serializable] private class TimelineClipDump { public string name; public double start; public double duration; public string assetType; }

    [Serializable] private class TimelineTrackDump
    {
        public string name; public string type; public bool muted; public bool locked; public int depth;
        public string binding;
        public TimelineClipDump[] clips;
    }

    [Serializable] private class TimelineDumpResult
    {
        public bool ok; public string error;
        public string targetName; public string assetName; public string assetPath;
        public bool hasDirector;
        public double duration; public double frameRate; public double time;
        public TimelineTrackDump[] tracks;
    }

    public static void DumpTimeline()
    {
        var result = new TimelineDumpResult();
        string outPath = GetArg("-out");
        try
        {
            TryLoadScene(out string _);
            ScriptableObject timeline = null;
            UnityEngine.Playables.PlayableDirector director = null;
            string assetPath = GetArg("-assetPath");
            if (!string.IsNullOrEmpty(assetPath))
            {
                timeline = AssetDatabase.LoadMainAssetAtPath(assetPath) as ScriptableObject;
            }
            else
            {
                GameObject go = AnimTargetObject();
                result.targetName = go != null ? go.name : "";
                director = go != null ? go.GetComponent<UnityEngine.Playables.PlayableDirector>() : null;
                result.hasDirector = director != null;
                if (director != null)
                {
                    timeline = director.playableAsset as ScriptableObject;
                    result.time = director.time;
                }
            }
            if (timeline != null && timeline.GetType().Name == "TimelineAsset")
            {
                result.assetName = timeline.name;
                result.assetPath = AssetDatabase.GetAssetPath(timeline);
                Type tt = timeline.GetType();
                result.duration = Convert.ToDouble(tt.GetProperty("duration")?.GetValue(timeline) ?? 0.0);
                object editorSettings = tt.GetProperty("editorSettings")?.GetValue(timeline);
                object fps = editorSettings?.GetType().GetProperty("frameRate")?.GetValue(editorSettings)
                             ?? editorSettings?.GetType().GetProperty("fps")?.GetValue(editorSettings);
                result.frameRate = fps != null ? Convert.ToDouble(fps) : 60.0;
                var tracks = new List<TimelineTrackDump>();
                MethodInfo getRoot = tt.GetMethod("GetRootTracks", Type.EmptyTypes);
                if (getRoot?.Invoke(timeline, null) is IEnumerable roots)
                    foreach (object t in roots) CollectTimelineTrack(t, 0, director, tracks);
                result.tracks = tracks.ToArray();
            }
            else
            {
                result.tracks = new TimelineTrackDump[0];
            }
            result.ok = true;
        }
        catch (Exception e)
        {
            result.ok = false;
            result.error = e.Message;
            Debug.LogError($"[UnibridgeAnimation] DumpTimeline failed: {e}");
        }
        WriteAnimJson(outPath, JsonUtility.ToJson(result));
        Done(result.ok ? 0 : 1);
    }

    private static void CollectTimelineTrack(object track, int depth, UnityEngine.Playables.PlayableDirector director,
                                             List<TimelineTrackDump> into)
    {
        if (!(track is UnityEngine.Object to)) return;
        Type t = track.GetType();
        var dump = new TimelineTrackDump
        {
            name = to.name,
            type = t.Name,
            muted = (bool)(t.GetProperty("muted")?.GetValue(track) ?? false),
            locked = (bool)(t.GetProperty("locked")?.GetValue(track) ?? false),
            depth = depth,
            binding = "",
        };
        if (director != null)
        {
            UnityEngine.Object bound = director.GetGenericBinding(to);
            dump.binding = bound != null ? bound.name : "";
        }
        var clips = new List<TimelineClipDump>();
        if (t.GetMethod("GetClips", Type.EmptyTypes)?.Invoke(track, null) is IEnumerable cs)
        {
            foreach (object c in cs)
            {
                Type ct = c.GetType();
                object asset = ct.GetProperty("asset")?.GetValue(c);
                clips.Add(new TimelineClipDump
                {
                    name = ct.GetProperty("displayName")?.GetValue(c) as string ?? "",
                    start = Convert.ToDouble(ct.GetProperty("start")?.GetValue(c) ?? 0.0),
                    duration = Convert.ToDouble(ct.GetProperty("duration")?.GetValue(c) ?? 0.0),
                    assetType = asset != null ? asset.GetType().Name : "",
                });
            }
        }
        dump.clips = clips.ToArray();
        into.Add(dump);
        if (t.GetMethod("GetChildTracks", Type.EmptyTypes)?.Invoke(track, null) is IEnumerable children)
            foreach (object child in children) CollectTimelineTrack(child, depth + 1, director, into);
    }

    private static void WriteAnimJson(string outPath, string json)
    {
        if (string.IsNullOrEmpty(outPath)) return;
        Directory.CreateDirectory(Path.GetDirectoryName(outPath));
        string tmp = outPath + ".tmp";
        File.WriteAllText(tmp, json);
        if (File.Exists(outPath)) File.Delete(outPath);
        File.Move(tmp, outPath);
    }
}
