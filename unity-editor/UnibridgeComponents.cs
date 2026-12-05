// =============================================================================
// UnibridgeComponents.cs
// コンポーネントの追加と取り外し（シーンのみ。Prefabアセット側は後回し）。
//
// UnibridgeTools の一部（partial）。
//
// ここも**ツール名を1つも知らない**。付けるものは型IDで指定され、
// 付けた後の初期化はUnityのGUIと同じ手順（Reset）をなぞるだけで、
// 「このツールならこの値」という知識は持たない。
//
// 配置先: Assets/Editor/UnibridgeComponents.cs
// =============================================================================

using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using UnityEngine;
using UnityEditor;
using UnityEditor.SceneManagement;

public static partial class UnibridgeTools
{
    // =========================================================================
    // 添字と型の照合（D24）
    //
    // **componentIndex はこちらが何もしなくてもずれる。**
    // missing script の増減、Prefabアセット側の変更、`[RequireComponent]` の
    // 自動追加、既存の `RevertRemovedComponent`——どれでもずれる。
    // 実測（findings.md F9）では、Prefabアセット側にコンポーネントを足すと
    // 開いているシーンのインスタンスの並びが**即座に追随した**
    // （`Transform, BoxCollider, Light` → `Transform, SphereCollider, BoxCollider, Light`）。
    //
    // 既存の `ApplyGameObjectEdit` は範囲チェックしかしていないので、
    // 範囲内である限り**別のコンポーネントに黙って書き込んで保存する**。
    // 削除を入れるとこの経路が値の編集にも開通するため、ここで塞ぐ。
    // =========================================================================

    /// <summary>
    /// 画面から送られてきた添字と型IDで、現物のコンポーネントを取る。
    /// 食い違ったら**書かずに例外**（backendが stale_view として返す）。
    /// </summary>
    private static Component ResolveComponentAt(
        Component[] components, int index, string expectedTypeId, string targetName)
    {
        if (index < 0 || index >= components.Length)
        {
            throw new Exception(
                $"stale_view: componentIndex {index} is out of range" +
                $" ({targetName} has {components.Length} components). The list is out of date.");
        }

        Component comp = components[index];
        if (comp == null)
            throw new Exception($"stale_view: the component at componentIndex {index} is missing");

        string actual = MakeTypeId(comp.GetType());
        if (string.IsNullOrEmpty(expectedTypeId))
        {
            // 型を送ってこない呼び出しは通さない。「送られなければ素通り」にすると、
            // 送り忘れた経路だけが黙って古い挙動に戻る（塞いだつもりで塞げていない）
            throw new UnibridgeError(
                "components.expected_type_required", $"No type ID (expectedTypeId) was specified for componentIndex {index}", "index", index);
        }
        if (actual != expectedTypeId)
        {
            throw new Exception(
                $"stale_view: componentIndex {index} was expected to be {expectedTypeId}" +
                $" but is now {actual}. The list is out of date.");
        }
        return comp;
    }

    /// <summary>DumpGameObjectDetailと同じ絞り込み。ここがずれると添字がずれる</summary>
    private static Component[] LiveComponents(GameObject go)
    {
        return go.GetComponents<Component>().Where(c => c != null).ToArray();
    }

    /// <summary>
    /// 取り外せる型か。**判定を自前の依存グラフでやらない**（D5'）。
    /// ここで落とすのは「Unityが構造上絶対に許さないもの」だけで、
    /// `[RequireComponent]` による拒否は実際に消してみてUnityに言わせる。
    /// </summary>
    private static bool IsRemovableComponentType(Type t)
    {
        return t != typeof(Transform) && t != typeof(RectTransform);
    }

    // =========================================================================
    // Unityが出したエラーを拾う
    //
    // `DestroyImmediate` は **例外も戻り値も返さない**（findings.md F8）。
    // 失敗しても静かにコンポーネントが残るだけで、理由はログにしか出ない。
    // 「削除しました」と返してしまうと画面が嘘をつくので、実行中のログを捕まえる。
    // =========================================================================

    private static List<string> CaptureErrors(Action action)
    {
        var errors = new List<string>();
        Application.LogCallback handler = (condition, stackTrace, type) =>
        {
            if (type == LogType.Error || type == LogType.Exception || type == LogType.Assert)
                errors.Add(condition);
        };

        Application.logMessageReceived += handler;
        try { action(); }
        finally { Application.logMessageReceived -= handler; }
        return errors;
    }

    /// <summary>
    /// Unityの拒否メッセージをコードとパラメータに直す（D5'）。
    /// backendは日本語を持たない方針なので、文言ではなくコードで返す。
    ///
    /// 実測で出た文言（findings.md F8）:
    ///   Can't remove AudioSource because VRCSpatialAudioSource (Script), … depends on it
    ///   Can't destroy Transform component of '…'. … not allowed.
    /// </summary>
    private static void ClassifyRemovalFailure(
        List<string> errors, out string code, out string[] by, out string message)
    {
        code = "refused";
        by = new string[0];
        message = errors.Count > 0 ? errors[0] : "";

        foreach (string e in errors)
        {
            int because = e.IndexOf("because ", StringComparison.Ordinal);
            int depends = e.IndexOf(" depends on it", StringComparison.Ordinal);
            if (because >= 0 && depends > because)
            {
                string list = e.Substring(because + 8, depends - because - 8);
                by = list.Split(',')
                    // MonoBehaviourは "Foo (Script)" の形で出る。括弧書きは落とす
                    .Select(n => n.Replace("(Script)", "").Trim())
                    .Where(n => n.Length > 0)
                    .Distinct()
                    .ToArray();
                code = "required_by";
                message = e;
                return;
            }

            if (e.IndexOf("Can't destroy", StringComparison.Ordinal) >= 0)
            {
                code = "not-removable";
                message = e;
                return;
            }
        }
    }

    // =========================================================================
    // 追加
    // =========================================================================

    /// <summary>
    /// 追加直後に `Reset()` を呼ぶ。
    ///
    /// **これはツール個別の対応ではない。** UnityのGUIでAdd Componentすると
    /// Unity自身が `Reset()` を呼ぶが、`AddComponent` / `ObjectFactory.AddComponent` /
    /// `Undo.AddComponent` は**3つとも呼ばない**（findings.md F7で実測）。
    /// 呼ばないままだと、`Reset()` で既定値を入れている拡張のコンポーネントが
    /// **C#のフィールド初期値のまま**載る。GUIで付けた場合と違う状態になり、
    /// しかも見た目は正常なので気づけない。
    ///
    /// 宣言している型にだけ効く（宣言していなければ何もしないのが正しい）。
    /// </summary>
    private static bool TryInvokeReset(Component comp)
    {
        MethodInfo reset = comp.GetType().GetMethod(
            "Reset",
            BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic,
            null, Type.EmptyTypes, null);

        // MonoBehaviour/Component/Object のどれも Reset を宣言していないので、
        // 引っかかるのは必ずそのコンポーネント側の実装
        if (reset == null) return false;

        try
        {
            reset.Invoke(comp, null);
            EditorUtility.SetDirty(comp);
            return true;
        }
        catch (Exception e)
        {
            // 初期化に失敗しても**追加自体は成立している**。消してやり直させるより、
            // 「既定値が入っていない」ことを伝えて残すほうが手当てしやすい
            Debug.LogWarning($"[UnibridgeTools] {comp.GetType().Name}.Reset() が失敗しました: {e.InnerException ?? e}");
            return false;
        }
    }

    // -------------------------------------------------------------------------
    // シーン上のGameObjectにコンポーネントを追加する
    // 呼び出し: -executeMethod UnibridgeTools.AddComponentToGameObject
    //           [-scenePath Assets/Scene/foo.unity] -targetId <GlobalObjectId>
    //           -typeId "Namespace.Type, AssemblyName" [-scriptGuid <guid>]
    // -------------------------------------------------------------------------
    public static void AddComponentToGameObject()
    {
        try
        {
            TryLoadScene(out string loadedScene);

            string targetId = GetArg("-targetId");
            string typeId = GetArg("-typeId");
            if (string.IsNullOrEmpty(targetId) || string.IsNullOrEmpty(typeId))
            {
                Debug.LogError("[UnibridgeTools] -targetId / -typeId not specified");
                Done(1);
                return;
            }

            if (!GlobalObjectId.TryParse(targetId, out GlobalObjectId gid))
                throw new UnibridgeError("components.invalid_object_id", $"Invalid GlobalObjectId: {targetId}", "id", targetId);

            var go = GlobalObjectId.GlobalObjectIdentifierToObjectSlow(gid) as GameObject;
            if (go == null)
                throw new UnibridgeError("components.gameobject_not_found", $"GameObject not found: {targetId}", "id", targetId);

            Type type = ResolveComponentTypeId(typeId, GetArg("-scriptGuid"));

            // 追加で何が増えたのかを出すために、前の顔ぶれを控える。
            // `[RequireComponent]` は**頼んでいないコンポーネントを生やす**ので、
            // 黙って増やすと「勝手に付いた」ように見える
            var before = new HashSet<Component>(LiveComponents(go));

            Component added = Undo.AddComponent(go, type);
            if (added == null)
            {
                // `[DisallowMultipleComponent]` 違反やabstractではUnityはnullを返す。
                // **末尾決め打ちで添字を返すと、ここで無関係な既存コンポーネントを指す**（D4'）
                throw new UnibridgeError(
                    "components.add_failed", $"Couldn't add {type.Name} (it may already be attached, or the type can't be added)", "type", type.Name);
            }

            bool resetInvoked = TryInvokeReset(added);

            var scene = EditorSceneManager.GetActiveScene();
            EditorSceneManager.MarkSceneDirty(scene);
            EditorSceneManager.SaveScene(scene);

            // 保存後の並びで添字を取る。**実体をIndexOfで探す**（D4'）
            Component[] after = LiveComponents(go);
            int newIndex = Array.IndexOf(after, added);
            string[] alsoAdded = after
                .Where(c => c != added && !before.Contains(c))
                .Select(c => c.GetType().Name)
                .ToArray();

            WriteStructuralEditResult(new StructuralEditResult
            {
                ok = true,
                op = "add-component",
                newId = targetId,
                newName = go.name,
                parentId = "",
                addedPrefabPath = "",
                scenePath = loadedScene ?? scene.path,
                prefabPath = "",
                componentTypeId = MakeTypeId(added.GetType()),
                componentLabel = added.GetType().Name,
                newComponentIndex = newIndex,
                alsoAdded = alsoAdded,
                resetInvoked = resetInvoked,
                failureCode = "",
                failureBy = new string[0],
                failureMessage = "",
            });

            string extra = alsoAdded.Length > 0 ? $"（一緒に {string.Join(", ", alsoAdded)} も付きました）" : "";
            Debug.Log($"[UnibridgeTools] {go.name} に {added.GetType().Name} を追加しました" +
                      $"[{newIndex}] Reset={resetInvoked}{extra}");
            Debug.Log($"[UnibridgeTools] シーンを保存しました: {scene.path}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] AddComponentToGameObject failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    // -------------------------------------------------------------------------
    // シーン上のGameObjectからコンポーネントを取り外す
    // 呼び出し: -executeMethod UnibridgeTools.RemoveComponentFromGameObject
    //           [-scenePath Assets/Scene/foo.unity] -targetId <GlobalObjectId>
    //           -componentIndex 3 -expectedTypeId "Namespace.Type, AssemblyName"
    //
    // 断られた場合も**操作としては完了**（ok=false + failureCode）。
    // 落ちたのか断られたのかを、backendが区別できるようにするため。
    // -------------------------------------------------------------------------
    public static void RemoveComponentFromGameObject()
    {
        try
        {
            TryLoadScene(out string loadedScene);

            string targetId = GetArg("-targetId");
            string indexArg = GetArg("-componentIndex");
            string expectedTypeId = GetArg("-expectedTypeId");
            if (string.IsNullOrEmpty(targetId) || string.IsNullOrEmpty(indexArg))
            {
                Debug.LogError("[UnibridgeTools] -targetId / -componentIndex not specified");
                Done(1);
                return;
            }

            if (!GlobalObjectId.TryParse(targetId, out GlobalObjectId gid))
                throw new UnibridgeError("components.invalid_object_id", $"Invalid GlobalObjectId: {targetId}", "id", targetId);

            var go = GlobalObjectId.GlobalObjectIdentifierToObjectSlow(gid) as GameObject;
            if (go == null)
                throw new UnibridgeError("components.gameobject_not_found", $"GameObject not found: {targetId}", "id", targetId);

            int index = ParseInt(indexArg, "componentIndex");
            Component[] components = LiveComponents(go);
            Component target = ResolveComponentAt(components, index, expectedTypeId, go.name);
            Type targetType = target.GetType();

            if (!IsRemovableComponentType(targetType))
            {
                WriteRemovalRefused(go, loadedScene, targetType, "not-removable",
                    new string[0], $"{targetType.Name} can't be removed");
                Debug.LogWarning($"[UnibridgeTools] {targetType.Name} は取り外せません");
                Done(0);
                return;
            }

            // **消す前に**調べる（消した後では判定材料が無くなる）。
            // Prefab由来のものを消すと removed-override になり、
            // アセット側には残る。既存の戻す経路（RevertRemovedComponentInScene）が
            // 鍵に使うのがこのassetIdなので、ここで控える（D25）
            DescribeComponentRemoval(target, out string kind, out string sourcePrefabPath, out string assetId);

            // Undo に載せて外す（Ctrl+Z で戻せる。Unity の Remove Component と同じ）
            List<string> errors = CaptureErrors(() => Undo.DestroyObjectImmediate(target));

            // **消えたことを確認する**（D5'）。DestroyImmediateは失敗しても
            // 何も返さないので、確認しないと嘘の成功を返すことになる。
            // 破棄されたUnityObjectは `== null` が真になるので、
            // ここが真＝**まだ生きている＝断られた**
            if (target != null)
            {
                ClassifyRemovalFailure(errors, out string code, out string[] by, out string message);
                WriteRemovalRefused(go, loadedScene, targetType, code, by, message);
                Debug.LogWarning($"[UnibridgeTools] {targetType.Name} を取り外せませんでした（{code}）: {message}");
                Done(0);
                return;
            }

            var scene = EditorSceneManager.GetActiveScene();
            EditorSceneManager.MarkSceneDirty(scene);
            EditorSceneManager.SaveScene(scene);

            WriteStructuralEditResult(new StructuralEditResult
            {
                ok = true,
                op = "remove-component",
                newId = targetId,
                newName = go.name,
                parentId = "",
                addedPrefabPath = "",
                scenePath = loadedScene ?? scene.path,
                prefabPath = "",
                deletedName = targetType.Name,
                removalKind = kind,
                sourcePrefabPath = sourcePrefabPath,
                assetId = assetId,
                componentTypeId = MakeTypeId(targetType),
                componentLabel = targetType.Name,
                newComponentIndex = -1,
                alsoAdded = new string[0],
                failureCode = "",
                failureBy = new string[0],
                failureMessage = "",
            });

            Debug.Log($"[UnibridgeTools] {go.name} から {targetType.Name} を取り外しました（{kind}）");
            Debug.Log($"[UnibridgeTools] シーンを保存しました: {scene.path}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] RemoveComponentFromGameObject failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    /// <summary>断られた結果を書く。**シーンは保存しない**（何も変わっていないため）</summary>
    private static void WriteRemovalRefused(
        GameObject go, string loadedScene, Type type, string code, string[] by, string message)
    {
        WriteStructuralEditResult(new StructuralEditResult
        {
            ok = false,
            op = "remove-component",
            newId = "",
            newName = go.name,
            parentId = "",
            addedPrefabPath = "",
            scenePath = loadedScene ?? EditorSceneManager.GetActiveScene().path,
            prefabPath = "",
            deletedName = type.Name,
            removalKind = "",
            sourcePrefabPath = "",
            componentTypeId = MakeTypeId(type),
            componentLabel = type.Name,
            newComponentIndex = -1,
            alsoAdded = new string[0],
            failureCode = code,
            failureBy = by,
            failureMessage = message,
        });
    }

    /// <summary>
    /// コンポーネントを消したときに何が起きるのかを、**消す前に**調べる（D25）。
    /// GameObject版（DescribeRemoval）とそろえた3分類。
    ///
    /// Prefab由来のものを消しても**Prefabアセットからは消えない**。増えるのは
    /// 「このシーンでは出さない」というオーバーライドだけで、同じPrefabを使う
    /// 他の場所には影響しない。ここを「削除しました」で済ませると画面が嘘をつく。
    /// </summary>
    private static void DescribeComponentRemoval(
        Component comp, out string kind, out string sourcePrefabPath, out string assetId)
    {
        sourcePrefabPath = "";
        assetId = "";

        // **IsAddedComponentOverride を先に見る（F15）。**
        // 実測した値:
        //   足したコンポーネント : IsPartOfPrefabInstance=False / IsAddedComponentOverride=True
        //   Prefab由来           : IsPartOfPrefabInstance=True  / IsAddedComponentOverride=False
        // GameObject版（DescribeRemoval）は IsPartOfPrefabInstance で先に弾く形だが、
        // **あちらは足したGameObjectでも True を返す**ので成立している。
        // 同じ順序をコンポーネントに持ってくると、この分岐に永久に到達しない
        // （実際、最初はそう書いてしまい plain が返っていた）
        if (PrefabUtility.IsAddedComponentOverride(comp))
        {
            // このシーンで足したもの。消すと追加のオーバーライドごと消える
            kind = "added-override-removed";
            return;
        }

        if (!PrefabUtility.IsPartOfPrefabInstance(comp))
        {
            kind = "plain";
            return;
        }

        kind = "removed-override";

        var source = PrefabUtility.GetCorrespondingObjectFromSource(comp);
        if (source != null)
        {
            sourcePrefabPath = AssetDatabase.GetAssetPath(source);
            // **戻すときの鍵。** 既存の RevertRemovedComponentInScene が
            // Prefabアセット側のこのidで現物と突き合わせる
            assetId = GlobalObjectId.GetGlobalObjectIdSlow(source).ToString();
        }
    }
}
