using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Text;
using UnityEngine;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine.SceneManagement;
#if VRC_SDK_VRCSDK3 && !UDON
using UnityEditor.Animations;
using VRC.SDK3.Avatars.Components;
using VRC.SDK3.Avatars.ScriptableObjects;
#endif

// =============================================================================
// 焼いた（NDMF で処理した）アバターで点検する（Claude の audit_avatar）。シーンは変えない。
//
// ★着せ替えでよくある「メニューはあるのに押しても効かない」「パラメータが 256 bit を超える」
//   「アニメーションの動かす先が無い」は、Modular Avatar などを焼いた後でないと分からない。
//   焼く前のシーンを読んでも、MA がビルドで足すメニュー・パラメータ・アニメーターは見えない
//   （felixchaos の改変スキル・TunaSync の Unity MCP も、焼いたものを正として点検する）。
//
// 焼く時間を減らす工夫（本人の方針: 精度を落とさず、焼く数を減らしたい。2026-11-13）:
//   - NDMF の Optimizing（AAO のテクスチャ・メッシュの最適化など、重い所）の手前の Transforming で止める。
//     メニュー・パラメータ・アニメーターは Transforming までで出来上がっている
//   - 前に焼いて点検してから、シーンもアセットも変わっていなければ、前の結果を返す
//   アップロードのときは VRChat SDK のビルドが焼いた物をそのまま点検する（UnibridgeAuditBuildHook。別に焼かない）
//
// 写しは一時的なシーンに作る（元のシーンを未保存にしない）。NDMF の一時アセットは最後に消す。
//
// 呼び出し: -executeMethod UnibridgeTools.AuditAvatar [-avatarId ..] [-fresh 1]
// 結果は1行で: [UnibridgeAudit] result {...}
// =============================================================================
public static partial class UnibridgeTools
{
    // --- 前の結果を使い回すための印 --------------------------------------------------
    private static int auditAssetStamp;
    private static int auditSceneSavedStamp;
    private static readonly Dictionary<int, (int assets, int saved, string json)> auditCache = new Dictionary<int, (int, int, string)>();

    [InitializeOnLoadMethod]
    private static void HookAuditStamps()
    {
        EditorSceneManager.sceneSaved += _ => auditSceneSavedStamp++;
    }

    private class AuditAssetWatcher : AssetPostprocessor
    {
        private static void OnPostprocessAllAssets(string[] imported, string[] deleted, string[] moved, string[] movedFrom)
        {
            // NDMF の一時アセット（点検のために焼いた物）は数えない
            bool Ours(string p) => p.StartsWith("Packages/nadena.dev.ndmf/__Generated", StringComparison.Ordinal);
            if (imported.Concat(deleted).Concat(moved).Any(p => !Ours(p))) auditAssetStamp++;
        }
    }

    public static void AuditAvatar()
    {
#if VRC_SDK_VRCSDK3 && !UDON
        Scene temp = default;
        Scene previousActive = SceneManager.GetActiveScene();
        GameObject clone = null;
        // ★控えた結果を返すときも、焼いたあとの片付け（NDMF の一時アセットを消す）を毎回していた。
        //   焼いたときだけ片付ける（2026-11-15）
        bool baked = false;
        try
        {
            TryLoadScene(out string _);
            GameObject avatar = ResolveAuditAvatar(out string err);
            if (avatar == null) { Debug.LogError($"[UnibridgeAudit] error {err}"); Done(1); return; }
            bool fresh = GetArg("-fresh") == "1";
            int key = avatar.GetInstanceID();
            bool dirty = avatar.scene.isDirty;
            if (!fresh && !dirty && auditCache.TryGetValue(key, out var hit) && hit.assets == auditAssetStamp && hit.saved == auditSceneSavedStamp)
            {
                Debug.Log("[UnibridgeAudit] result " + hit.json.Substring(0, hit.json.Length - 1) + ",\"cached\":true}");
                Done(0);
                return;
            }

            var sw = System.Diagnostics.Stopwatch.StartNew();
            baked = true;
            // 写しは一時的なシーンに作る（元のシーンに足すと、消しても未保存の印が残る）
            temp = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Additive);
            SceneManager.SetActiveScene(temp);
            clone = UnityEngine.Object.Instantiate(avatar);
            clone.name = avatar.name;
            clone.transform.position += Vector3.right * 50f;
            string phase = ProcessForAudit(clone);
            long bakeMs = sw.ElapsedMilliseconds;

            string issues = AuditProcessed(clone, out string facts);
            string json = "{"
                + $"\"avatar\":\"{EscapeJson(avatar.name)}\","
                + $"\"bakedUntil\":\"{EscapeJson(phase)}\","
                + $"\"bakeMs\":{bakeMs},"
                + facts
                + $"\"issues\":[{issues}]"
                + "}";
            if (!dirty) auditCache[key] = (auditAssetStamp, auditSceneSavedStamp, json);
            Debug.Log("[UnibridgeAudit] result " + json);
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeAudit] error {e.Message}");
            Debug.LogError($"[UnibridgeTools] AuditAvatar failed: {e}");
            Done(1);
            return;
        }
        finally
        {
            if (clone != null) UnityEngine.Object.DestroyImmediate(clone);
            if (previousActive.IsValid()) SceneManager.SetActiveScene(previousActive);
            if (temp.IsValid()) EditorSceneManager.CloseScene(temp, true);
            if (baked) CleanNdmfTemporaryAssets();
        }
        Done(0);
#else
        Debug.LogError("[UnibridgeAudit] error the VRChat Avatars SDK is not in this project");
        Done(1);
#endif
    }

    private static GameObject ResolveAuditAvatar(out string error)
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
        return ResolveClipAvatar(out error);
    }

    /// <summary>NDMF で Transforming まで焼く（古い NDMF で途中止めが無ければ最後まで）。焼いた段を返す</summary>
    private static string ProcessForAudit(GameObject root)
    {
        Type processor = FindType("nadena.dev.ndmf.AvatarProcessor");
        Type phaseType = FindType("nadena.dev.ndmf.BuildPhase");
        if (processor == null) return "none (NDMF is not in this project; checked the scene as it is)";
        if (phaseType != null)
        {
            MethodInfo partial = processor.GetMethod("ProcessAvatar", BindingFlags.Static | BindingFlags.NonPublic | BindingFlags.Public,
                null, new[] { typeof(GameObject), phaseType }, null);
            object transforming = phaseType.GetField("Transforming", BindingFlags.Static | BindingFlags.Public)?.GetValue(null);
            if (partial != null && transforming != null)
            {
                partial.Invoke(null, new[] { root, transforming });
                return "Transforming";
            }
        }
        MethodInfo full = processor.GetMethod("ProcessAvatar", BindingFlags.Static | BindingFlags.Public, null, new[] { typeof(GameObject) }, null);
        if (full == null) return "none (could not call NDMF)";
        full.Invoke(null, new object[] { root });
        return "all";
    }

    private static void CleanNdmfTemporaryAssets()
    {
        try
        {
            FindType("nadena.dev.ndmf.AvatarProcessor")?.GetMethod("CleanTemporaryAssets", BindingFlags.Static | BindingFlags.Public)?.Invoke(null, null);
        }
        catch (Exception e)
        {
            Debug.LogWarning($"[UnibridgeAudit] could not clean NDMF temporary assets: {e.Message}");
        }
    }

    private static Type FindType(string fullName)
    {
        foreach (Assembly a in AppDomain.CurrentDomain.GetAssemblies())
        {
            Type t = a.GetType(fullName, false);
            if (t != null) return t;
        }
        return null;
    }

#if VRC_SDK_VRCSDK3 && !UDON
    internal static string AuditProcessedForBuild(GameObject av, out string facts) => AuditProcessed(av, out facts);

    /// <summary>焼いたアバターを点検する。issues は JSON の配列の中身、facts は数の欄（末尾にカンマ）</summary>
    internal static string AuditProcessed(GameObject av, out string facts)
    {
        var issues = new List<string>();
        void Issue(string kind, string severity, string message) =>
            issues.Add($"{{\"kind\":\"{kind}\",\"severity\":\"{severity}\",\"message\":\"{EscapeJson(message)}\"}}");

        var desc = av.GetComponent<VRCAvatarDescriptor>();
        if (desc == null)
        {
            facts = "";
            Issue("descriptor", "error", "no VRC Avatar Descriptor on the avatar");
            return string.Join(",", issues);
        }

        // --- パラメータ ---------------------------------------------------------------
        VRCExpressionParameters prms = desc.customExpressions ? desc.expressionParameters : null;
        int cost = prms != null ? prms.CalcTotalCost() : 0;
        if (cost > VRCExpressionParameters.MAX_PARAMETER_COST)
            Issue("parameters", "error", $"synced parameters use {cost} bits, over the {VRCExpressionParameters.MAX_PARAMETER_COST}-bit limit");
        var paramNames = new HashSet<string>((prms?.parameters ?? new VRCExpressionParameters.Parameter[0]).Where(p => p != null && !string.IsNullOrEmpty(p.name)).Select(p => p.name));

        // --- アニメーター ---------------------------------------------------------------
        var controllers = desc.baseAnimationLayers.Concat(desc.specialAnimationLayers)
            .Where(l => !l.isDefault && l.animatorController != null)
            .Select(l => (l.type, controller: l.animatorController as AnimatorController))
            .Where(x => x.controller != null).ToList();
        var animatorParams = new HashSet<string>(controllers.SelectMany(c => c.controller.parameters.Select(p => p.name)));

        // --- メニュー ---------------------------------------------------------------
        int menuControls = 0;
        var seenMenus = new HashSet<VRCExpressionsMenu>();
        void WalkMenu(VRCExpressionsMenu menu, string where)
        {
            if (menu == null || !seenMenus.Add(menu)) return;
            if (menu.controls.Count > VRCExpressionsMenu.MAX_CONTROLS)
                Issue("menu", "error", $"menu \"{where}\" has {menu.controls.Count} items (max {VRCExpressionsMenu.MAX_CONTROLS})");
            foreach (var c in menu.controls)
            {
                menuControls++;
                string label = $"{where}/{c.name}";
                var names = new List<string>();
                if (c.parameter != null && !string.IsNullOrEmpty(c.parameter.name)) names.Add(c.parameter.name);
                if (c.subParameters != null) names.AddRange(c.subParameters.Where(p => p != null && !string.IsNullOrEmpty(p.name)).Select(p => p.name));
                foreach (string n in names)
                {
                    if (!paramNames.Contains(n))
                        Issue("menu", "error", $"menu item \"{label}\" uses parameter \"{n}\", which is not in the expression parameters (the item does nothing)");
                    else if (!animatorParams.Contains(n))
                        Issue("menu", "warning", $"menu item \"{label}\" uses parameter \"{n}\", which no animator reads (the item may do nothing)");
                }
                if (c.type == VRCExpressionsMenu.Control.ControlType.SubMenu)
                {
                    if (c.subMenu == null) Issue("menu", "error", $"submenu \"{label}\" has no menu");
                    else WalkMenu(c.subMenu, label);
                }
            }
        }
        if (desc.customExpressions) WalkMenu(desc.expressionsMenu, "");

        // --- アニメーションの動かす先 ---------------------------------------------------------
        int clips = 0, missing = 0;
        var missingByClip = new Dictionary<string, List<string>>();
        foreach (var (type, controller) in controllers)
        {
            foreach (AnimationClip clip in controller.animationClips.Distinct())
            {
                if (clip == null) continue;
                clips++;
                // VRChat の既定のアニメーション（proxy_*）は別の骨の名前で作られていて、どのアバターでも
                // 「動かす先が無い」と出る。点検しない
                if (clip.name.StartsWith("proxy_", StringComparison.Ordinal)) continue;
                var paths = AnimationUtility.GetCurveBindings(clip).Concat(AnimationUtility.GetObjectReferenceCurveBindings(clip))
                    .Where(b => !string.IsNullOrEmpty(b.path)).Select(b => b.path).Distinct();
                foreach (string p in paths)
                {
                    if (av.transform.Find(p) != null) continue;
                    // VRChat・Modular Avatar が中で使う物（焼いた後に作られる・消える）
                    if (p.StartsWith("__vrc_internal", StringComparison.Ordinal) || p.StartsWith("__MA/", StringComparison.Ordinal)) continue;
                    missing++;
                    string k = $"{type}: {clip.name}";
                    if (!missingByClip.TryGetValue(k, out var l)) missingByClip[k] = l = new List<string>();
                    if (l.Count < 3) l.Add(p);
                }
            }
        }
        foreach (var kv in missingByClip.Take(20))
            Issue("animation", "warning", $"{kv.Key} animates objects that do not exist: {string.Join(", ", kv.Value)}");

        // --- PhysBone ---------------------------------------------------------------
        var physBoneType = FindType("VRC.SDK3.Dynamics.PhysBone.Components.VRCPhysBone");
        int physBones = 0;
        if (physBoneType != null)
        {
            var pbs = av.GetComponentsInChildren(physBoneType, true);
            physBones = pbs.Length;
            var byRoot = new Dictionary<Transform, int>();
            PropertyInfo rootProp = physBoneType.GetProperty("rootTransform") ;
            FieldInfo rootField = physBoneType.GetField("rootTransform");
            foreach (Component pb in pbs)
            {
                Transform root = (rootField?.GetValue(pb) ?? rootProp?.GetValue(pb)) as Transform;
                if (root == null) root = pb.transform;
                byRoot.TryGetValue(root, out int n);
                byRoot[root] = n + 1;
            }
            foreach (var kv in byRoot.Where(k => k.Value > 1).Take(10))
                Issue("physbone", "warning", $"{kv.Value} PhysBones move the same bone \"{AnimationUtility.CalculateTransformPath(kv.Key, av.transform)}\" (they fight each other)");
        }

        facts = $"\"parameterBits\":{cost},\"parameterLimit\":{VRCExpressionParameters.MAX_PARAMETER_COST},"
            + $"\"menuItems\":{menuControls},\"animators\":{controllers.Count},\"clips\":{clips},\"missingBindings\":{missing},\"physBones\":{physBones},";
        return string.Join(",", issues);
    }
#endif
}

#if VRC_SDK_VRCSDK3 && !UDON
/// <summary>
/// アップロードのビルドで焼いたアバターを、そのまま点検してログに出す（別に焼かない）。
/// NDMF・Modular Avatar などの処理がすべて終わった後に動くよう、順番を最後のほうにする。
/// backend がアップロードのログから拾って結果に添える（readUploadResult）
/// </summary>
public class UnibridgeAuditBuildHook : VRC.SDKBase.Editor.BuildPipeline.IVRCSDKPreprocessAvatarCallback
{
    public int callbackOrder => int.MaxValue - 1000;

    public bool OnPreprocessAvatar(GameObject avatarGameObject)
    {
        try
        {
            string issues = UnibridgeTools.AuditProcessedForBuild(avatarGameObject, out string facts);
            Debug.Log("[UnibridgeAudit] build result {" + facts + $"\"issues\":[{issues}]}}");
        }
        catch (Exception e)
        {
            Debug.LogWarning($"[UnibridgeAudit] build audit failed: {e.Message}");
        }
        return true; // 点検はビルドを止めない
    }
}
#endif
