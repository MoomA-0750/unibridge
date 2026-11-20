using System;
using System.Collections.Generic;
using System.Linq;
using UnityEditor;
using UnityEngine;

// =============================================================================
// 描く間だけ Modular Avatar の Shape Changer（Set）を当てる
//
// ★裏で動く Unity では NDMF のプレビュー（仮の Renderer）が無いことが多く、Shape Changer の縮めが撮った絵にも
//   Scene の配信にも入らなかった。Claude は「上腕を縮めたときと外したときで、肩の絵がまったく同じ」と言い、
//   目で確かめられないまま作業していた（2026-11-20 の試験）。描く間だけ、仮の Renderer の無いメッシュに
//   Shape Changer の値を入れ、描いたら戻す（シーンには残らない）。
//   - 当てるのは、出ている（activeInHierarchy）物に付いた、有効な Shape Changer の Set だけ。Delete（頂点を消す）は
//     まねられないので当てない
//   - 仮の Renderer がある物は NDMF が描くので触らない
//   - 配信は毎フレーム描くので、当てる値の一覧は 1 秒ごとに作り直す
// =============================================================================
public static partial class UnibridgeTools
{
    private sealed class ShapeChangerSet
    {
        public SkinnedMeshRenderer target;
        public int index;
        public float value;
    }

    private static List<ShapeChangerSet> shapeChangerCache;
    private static double shapeChangerCacheAt = -10;

    private static List<ShapeChangerSet> CollectShapeChangerSets()
    {
        double now = EditorApplication.timeSinceStartup;
        if (shapeChangerCache != null && now - shapeChangerCacheAt < 1.0) return shapeChangerCache;
        shapeChangerCacheAt = now;
        var list = new List<ShapeChangerSet>();
        List<Renderer> renderers = null;
        for (int s = 0; s < UnityEngine.SceneManagement.SceneManager.sceneCount; s++)
        {
            UnityEngine.SceneManagement.Scene scene = UnityEngine.SceneManagement.SceneManager.GetSceneAt(s);
            if (!scene.isLoaded) continue;
            foreach (GameObject root in scene.GetRootGameObjects())
            {
                foreach (MonoBehaviour mb in root.GetComponentsInChildren<MonoBehaviour>(false))
                {
                    if (mb == null || !mb.enabled || mb.GetType().Name != "ModularAvatarShapeChanger") continue;
                    Transform avatarRoot = AvatarRootOf(mb.transform) ?? root.transform;
                    var so = new SerializedObject(mb);
                    SerializedProperty shapes = so.FindProperty("m_shapes");
                    if (shapes == null || !shapes.isArray) continue;
                    for (int i = 0; i < shapes.arraySize; i++)
                    {
                        SerializedProperty el = shapes.GetArrayElementAtIndex(i);
                        if ((el.FindPropertyRelative("ChangeType")?.intValue ?? 0) != 1) continue; // Set だけ
                        string refPath = el.FindPropertyRelative("Object.referencePath")?.stringValue ?? "";
                        Transform t = string.IsNullOrEmpty(refPath) ? null : avatarRoot.Find(refPath);
                        var smr = t != null ? t.GetComponent<SkinnedMeshRenderer>() : null;
                        if (smr == null || smr.sharedMesh == null) continue;
                        int index = smr.sharedMesh.GetBlendShapeIndex(el.FindPropertyRelative("ShapeName")?.stringValue ?? "");
                        if (index < 0) continue;
                        renderers ??= CollectSceneRenderers();
                        if (PreviewProxyFor(smr, renderers) != null) continue; // NDMF が描く
                        list.Add(new ShapeChangerSet { target = smr, index = index, value = el.FindPropertyRelative("Value")?.floatValue ?? 0f });
                    }
                }
            }
        }
        shapeChangerCache = list;
        return list;
    }

    /// <summary>アバターの根（VRC Avatar Descriptor の付いた物）。無ければ null</summary>
    private static Transform AvatarRootOf(Transform t)
    {
        for (Transform a = t; a != null; a = a.parent)
            foreach (MonoBehaviour mb in a.GetComponents<MonoBehaviour>())
                if (mb != null && mb.GetType().Name == "VRCAvatarDescriptor") return a;
        return null;
    }

    /// <summary>描く前に当てる。戻すための手順を restore に足す</summary>
    private static void ApplyShapeChangersForRender(List<Action> restore)
    {
        List<ShapeChangerSet> sets;
        try { sets = CollectShapeChangerSets(); } catch (Exception) { return; }
        foreach (var s in sets)
        {
            if (s.target == null || s.index >= s.target.sharedMesh.blendShapeCount) continue;
            float was = s.target.GetBlendShapeWeight(s.index);
            if (Mathf.Approximately(was, s.value)) continue;
            s.target.SetBlendShapeWeight(s.index, s.value);
            var target = s.target;
            int index = s.index;
            restore.Add(() => { if (target != null) target.SetBlendShapeWeight(index, was); });
        }
    }
}
