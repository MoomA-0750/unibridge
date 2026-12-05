// =============================================================================
// UnibridgeCatalog.cs
// 「このプロジェクトで付けられるコンポーネント」の一覧と、型IDの解決。
//
// UnibridgeTools の一部（partial）。分けたのは行数の都合ではなく、
// **ここだけは「プロジェクトに何が入っているか」を読む側**だからで、
// 中身が変わる理由（＝インストールされているパッケージ）が他と違う。
//
// 方針上いちばん大事なこと:
//   **このファイルはツール名を1つも知らない。**
//   MA も NDMF も FaceEmo も出てこない。TypeCache が返したものを、
//   属性と可否だけで振り分ける。個別ツールへの対応は
//   `~/.unibridge/tool-data/` 側（backend）に置く。
//
// 配置先: Assets/Editor/UnibridgeCatalog.cs
// =============================================================================

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEngine;
using UnityEditor;
using UnityEditor.Compilation;

public static partial class UnibridgeTools
{
    // =========================================================================
    // 型ID（D3''）
    //
    // 実測（findings.md F6）で当初の設計をひっくり返した:
    //
    //   Type.GetType("FullName, AssemblyName")  → 449 / 449 解決できた
    //   MonoScript の GUID                      → 209 / 449 しか解決できない
    //
    // GUIDが引けないのは UnityEngine.CoreModule(27) や Physics2DModule(28) の
    // ような **MonoScriptアセットを持たないビルトイン**。「GUIDを第一」にすると
    // 付けられるコンポーネントの半分が表現できなくなる。
    //
    // AssemblyQualifiedName の `Version=` 問題は、バージョンを含まない
    // `"FullName, AssemblyName"` 形式を使えば起きない（449/449で実測済み）。
    //
    // **単純名での解決は禁止。** 単純名が衝突している Component が3組7件あり、
    // `AvatarActivator` は3つのパッケージで同名だった。先勝ちで引くと
    // アセンブリの読み込み順しだいで**別のツールの型を掴む**。
    // FullNameでの衝突は0組だった。
    // =========================================================================

    /// <summary>型から `"Namespace.Type, AssemblyName"` を作る。これが型IDの正</summary>
    private static string MakeTypeId(Type t)
    {
        return t.FullName + ", " + t.Assembly.GetName().Name;
    }

    /// <summary>
    /// 型IDから Component の型を引く。
    ///
    /// `scriptGuid` は**補助**。名前空間のリネームには型IDより強いので、
    /// 送られてきたら突き合わせに使う。**食い違ったら解決せず例外**にする
    /// （どちらかが古い画面から来ているので、黙ってどちらかを採ると
    /// 別の型のコンポーネントを付けることになる）。
    /// </summary>
    private static Type ResolveComponentTypeId(string typeId, string scriptGuid)
    {
        if (string.IsNullOrEmpty(typeId))
            throw new UnibridgeError("catalog.type_id_required", "No type ID was specified");
        if (typeId.IndexOf(',') < 0)
            throw new UnibridgeError(
                "catalog.type_id_invalid", $"Type ID must be in the form \"Namespace.Type, AssemblyName\" (got: \"{typeId}\")", "id", typeId);

        Type byId = Type.GetType(typeId, false);

        // GetTypeは呼び出し側アセンブリとmscorlibしか自動で探さないので、
        // 読み込み済みの中から総当たりで拾い直す（TypeCacheは0msで返る）
        if (byId == null)
        {
            foreach (Type t in TypeCache.GetTypesDerivedFrom<Component>())
            {
                if (MakeTypeId(t) == typeId) { byId = t; break; }
            }
        }

        Type byGuid = string.IsNullOrEmpty(scriptGuid) ? null : ResolveTypeByScriptGuid(scriptGuid);

        if (byId != null && byGuid != null && byId != byGuid)
        {
            throw new UnibridgeError(
                "catalog.type_id_mismatch",
                $"The type ID and script GUID point to different types ({MakeTypeId(byId)} and {MakeTypeId(byGuid)}). The list may be out of date.",
                "byId", MakeTypeId(byId), "byGuid", MakeTypeId(byGuid));
        }

        Type resolved = byId ?? byGuid;
        if (resolved == null)
            throw new UnibridgeError("catalog.type_not_found", $"Type not found: {typeId}", "id", typeId);
        if (!typeof(Component).IsAssignableFrom(resolved))
            throw new UnibridgeError("catalog.not_component", $"Not a Component: {typeId}", "id", typeId);

        return resolved;
    }

    private static Type ResolveTypeByScriptGuid(string guid)
    {
        string path = AssetDatabase.GUIDToAssetPath(guid);
        if (string.IsNullOrEmpty(path)) return null;
        var script = AssetDatabase.LoadAssetAtPath<MonoScript>(path);
        return script == null ? null : script.GetClass();
    }

    /// <summary>
    /// Type → MonoScriptのGUID の逆引き。**引けない型のほうが多い**（449中240件）。
    /// 全MonoScriptを1度だけ走査して作る（実測: 検索13ms + GetClass 34ms）。
    /// </summary>
    private static Dictionary<Type, string> _scriptGuidByType;

    private static string TryGetScriptGuid(Type t)
    {
        if (_scriptGuidByType == null)
        {
            _scriptGuidByType = new Dictionary<Type, string>();
            foreach (string guid in AssetDatabase.FindAssets("t:MonoScript"))
            {
                string path = AssetDatabase.GUIDToAssetPath(guid);
                if (string.IsNullOrEmpty(path)) continue;
                var script = AssetDatabase.LoadAssetAtPath<MonoScript>(path);
                if (script == null) continue;

                Type cls;
                // 参照が解決できないスクリプトは GetClass で落ちることがある。
                // 補助情報なので、引けないものは黙って飛ばす
                try { cls = script.GetClass(); } catch { continue; }
                if (cls == null) continue;

                // 同じ型に複数のMonoScriptが対応することは無い前提だが、
                // あった場合は先勝ちで構わない（補助情報なので）
                if (!_scriptGuidByType.ContainsKey(cls)) _scriptGuidByType[cls] = guid;
            }
        }

        string found;
        return _scriptGuidByType.TryGetValue(t, out found) ? found : null;
    }

    // =========================================================================
    // エディタ専用アセンブリの判定（D23）
    //
    // **アセンブリ名に "Editor" が入っているかで判定してはいけない。**
    // 実測（findings.md F12）で18件が引っかかったが、その中には
    // `VRC.Core.PipelineManager @VRCCore-Editor` が入っていた。これは
    // **VRChatアバターのBlueprint IDを持つ、全アバターに必ず付いている
    // ランタイムのコンポーネント**で、名前で弾くと最重要のものが消える。
    //
    // 正しくは「asmdefでエディタ専用としてコンパイルされたスクリプト
    // アセンブリか」を聞く。プリコンパイル済みDLL（VRCCore-Editor.dll は
    // これ）はスクリプトアセンブリではないので、この判定に掛からない。
    // =========================================================================

    private static HashSet<string> _editorOnlyAssemblies;

    private static bool IsEditorOnlyAssembly(string assemblyName)
    {
        if (_editorOnlyAssemblies == null)
        {
            _editorOnlyAssemblies = new HashSet<string>();
            try
            {
                var player = new HashSet<string>(
                    CompilationPipeline.GetAssemblies(AssembliesType.Player)
                        .Select(a => a.name));
                foreach (var a in CompilationPipeline.GetAssemblies(AssembliesType.Editor))
                {
                    if (!player.Contains(a.name)) _editorOnlyAssemblies.Add(a.name);
                }
            }
            catch (Exception e)
            {
                // 判定できないなら**除外しない**側に倒す。付けられるはずのものが
                // 一覧から消えるより、付けてから困るほうがまだ気づける
                Debug.LogWarning($"[UnibridgeTools] エディタ専用アセンブリの判定に失敗しました: {e.Message}");
            }
        }
        return _editorOnlyAssemblies.Contains(assemblyName);
    }

    // =========================================================================
    // カタログ（D1 / D23）
    //
    // **平坦なリスト＋検索。ツリーは作らない。**
    // `[AddComponentMenu]` のパスで木を組むと、Unity本体のフォールバック規則
    // （属性が無ければ `Scripts/型名`、空文字なら隠す）を再実装することになる。
    //
    // 列挙の条件については**プラン(D23)から1点変えた**。D23は
    // 「`[AddComponentMenu]` があり、かつパスが空でないもの」だったが、
    // 実測（F12）では 449件中 **属性を持つのは149件、うち41件が空文字**で、
    // 素直に適用すると一覧は108件になる。落ちるのは `BoxCollider` や
    // `SkinnedMeshRenderer` のような**ビルトイン**で、これらはC#の属性ではなく
    // ネイティブ側でメニューに載っているため属性を持たない。
    //
    // → 実際の条件は「**中身の無いメニューパスを持つものだけ除外**」にした。
    //    空文字と `"/"` は作者の明示的な「Add Componentに出すな」なので尊重する。
    //    属性が無いものは Unity 本体も `Scripts/` 以下に出しているので出す。
    //    平坦なリストなのでフォールバック規則の再現は「ラベル＝型名」の1行で済む。
    //
    // 落としたものは件数だけでなく**型ごとに理由を残す**。
    // 「なぜあのコンポーネントが出ないのか」を後から追えないと、
    // パッケージ更新で静かに消えたときに気づけない。
    // =========================================================================

    [Serializable]
    private class ComponentTypeEntry
    {
        /// <summary>`"Namespace.Type, AssemblyName"`。**これが指定に使う正のID**</summary>
        public string id;
        public string name;
        public string fullName;
        public string assembly;
        /// <summary>`[AddComponentMenu]` のパス。属性が無ければ空</summary>
        public string menuPath;
        /// <summary>一覧に出す名前。メニューパスの末尾、無ければ型名</summary>
        public string label;
        /// <summary>検索の足しになる区切り。メニューパスの親、無ければ "Scripts"</summary>
        public string group;
        /// <summary>補助の識別子（D3''）。ビルトインでは空になる</summary>
        public string scriptGuid;
        /// <summary>`[DisallowMultipleComponent]`。既に付いていれば追加は失敗する</summary>
        public bool disallowMultiple;
        /// <summary>`[RequireComponent]` で一緒に生える型（単純名）。**複数形で読む**（F8）</summary>
        public string[] requires;
    }

    [Serializable]
    private class ExcludedComponentType
    {
        public string fullName;
        public string assembly;
        /// <summary>
        /// 落とした理由のコード。日本語はfrontend側で当てる。
        /// abstract / generic / obsolete / editor-assembly / hidden-menu / not-addable
        /// </summary>
        public string reason;
    }

    [Serializable]
    private class ComponentTypeCatalog
    {
        public bool ok;
        public ComponentTypeEntry[] types;
        public ExcludedComponentType[] excluded;
        /// <summary>TypeCacheが返した総数（除外前）</summary>
        public int totalScanned;
    }

    /// <summary>
    /// `[RequireComponent]` が要求する型の単純名。
    ///
    /// **必ず複数形の `GetCustomAttributes` を使う。** 実測（F8）で
    /// `RequireComponent` を2つ以上持つ型が24件あり、単数形の
    /// `GetCustomAttribute&lt;T&gt;()` は `AmbiguousMatchException` を投げる。
    /// </summary>
    private static string[] RequiredComponentNames(Type t)
    {
        var names = new List<string>();
        foreach (var attr in t.GetCustomAttributes(typeof(RequireComponent), true))
        {
            var req = attr as RequireComponent;
            if (req == null) continue;
            if (req.m_Type0 != null) names.Add(req.m_Type0.Name);
            if (req.m_Type1 != null) names.Add(req.m_Type1.Name);
            if (req.m_Type2 != null) names.Add(req.m_Type2.Name);
        }
        return names.Distinct().ToArray();
    }

    // -------------------------------------------------------------------------
    // 付けられるコンポーネントの一覧を出す
    // 呼び出し: -executeMethod UnibridgeTools.ListComponentTypes
    // -------------------------------------------------------------------------
    public static void ListComponentTypes()
    {
        try
        {
            var types = new List<ComponentTypeEntry>();
            var excluded = new List<ExcludedComponentType>();
            int scanned = 0;

            foreach (Type t in TypeCache.GetTypesDerivedFrom<Component>())
            {
                if (t == null) continue;
                scanned++;

                string asmName = t.Assembly.GetName().Name;
                string reason = ExclusionReason(t, asmName);
                if (reason != null)
                {
                    excluded.Add(new ExcludedComponentType
                    {
                        fullName = t.FullName,
                        assembly = asmName,
                        reason = reason,
                    });
                    continue;
                }

                string menuPath = AddComponentMenuPath(t);
                types.Add(new ComponentTypeEntry
                {
                    id = MakeTypeId(t),
                    name = t.Name,
                    fullName = t.FullName,
                    assembly = asmName,
                    menuPath = menuPath ?? "",
                    label = LabelOf(t, menuPath),
                    group = GroupOf(t, menuPath),
                    scriptGuid = TryGetScriptGuid(t) ?? "",
                    disallowMultiple =
                        t.GetCustomAttributes(typeof(DisallowMultipleComponent), true).Length > 0,
                    requires = RequiredComponentNames(t),
                });
            }

            // 名前順。frontendは検索で絞るので、ここでの順序は「同じ入力なら同じ並び」
            // であることだけが要件（差分を見たときに並びのゆれが混ざらないように）
            types.Sort((a, b) =>
            {
                int byLabel = string.Compare(a.label, b.label, StringComparison.OrdinalIgnoreCase);
                return byLabel != 0 ? byLabel : string.Compare(a.id, b.id, StringComparison.Ordinal);
            });
            excluded.Sort((a, b) => string.Compare(a.fullName, b.fullName, StringComparison.Ordinal));

            var catalog = new ComponentTypeCatalog
            {
                ok = true,
                types = types.ToArray(),
                excluded = excluded.ToArray(),
                totalScanned = scanned,
            };

            string dir = System.Environment.GetEnvironmentVariable("UNIBRIDGE_SCREENSHOT_DIR")
                         ?? Path.Combine(Path.GetTempPath(), "unibridge", "screenshots");
            Directory.CreateDirectory(dir);
            File.WriteAllText(
                Path.Combine(dir, "component-types.json"),
                JsonUtility.ToJson(catalog, true));

            // 除外の内訳はログにも残す。一覧から消えたことに気づく手がかりは多い方がいい
            string breakdown = string.Join(", ", excluded
                .GroupBy(e => e.reason)
                .OrderByDescending(g => g.Count())
                .Select(g => $"{g.Key}={g.Count()}"));
            Debug.Log($"[UnibridgeTools] コンポーネント型: {types.Count}件（走査{scanned}件 / 除外{excluded.Count}件: {breakdown}）");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] ListComponentTypes failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    /// <summary>一覧から落とす理由。落とさないならnull</summary>
    private static string ExclusionReason(Type t, string asmName)
    {
        if (t.IsAbstract) return "abstract";
        if (t.IsGenericType || t.ContainsGenericParameters) return "generic";
        if (t.GetCustomAttributes(typeof(ObsoleteAttribute), true).Length > 0) return "obsolete";

        // Transform は全GameObjectに必ず1つあり、2つ目は付けられない。
        // Unity自身の Add Component にも出てこない
        if (t == typeof(Transform) || t == typeof(RectTransform)) return "not-addable";

        // asmdefでエディタ専用にコンパイルされたもの。シーンに付けると
        // ビルド時に参照が解決できない（プリコンパイルDLLは掛からない。上の注記）
        if (IsEditorOnlyAssembly(asmName)) return "editor-assembly";

        // 「Add Componentに出すな」の慣用句。**書き方が1つではない。**
        // 実測で `[AddComponentMenu("")]` が38件、そして `[AddComponentMenu("/")]` が
        // 3件あった（MAの `Activator` / `AvatarActivator`、NDMFの `ProxyTagComponent`）。
        // どれも内部用のマーカーで、人が手で付けるものではない。
        // 「区切り記号と空白を取り除いたら何も残らないパス」を隠す指定とみなす
        string menuPath = AddComponentMenuPath(t);
        if (menuPath != null && menuPath.Replace("/", "").Trim().Length == 0) return "hidden-menu";

        return null;
    }

    /// <summary>`[AddComponentMenu]` のパス。属性が無ければ null、`("")` なら空文字</summary>
    private static string AddComponentMenuPath(Type t)
    {
        var attrs = t.GetCustomAttributes(typeof(AddComponentMenu), true);
        if (attrs.Length == 0) return null;
        var menu = attrs[0] as AddComponentMenu;
        return menu == null ? null : (menu.componentMenu ?? "");
    }

    private static string LabelOf(Type t, string menuPath)
    {
        if (string.IsNullOrEmpty(menuPath)) return ObjectNames.NicifyVariableName(t.Name);
        int slash = menuPath.LastIndexOf('/');
        return slash < 0 ? menuPath : menuPath.Substring(slash + 1);
    }

    private static string GroupOf(Type t, string menuPath)
    {
        if (string.IsNullOrEmpty(menuPath)) return "Scripts";
        int slash = menuPath.LastIndexOf('/');
        return slash <= 0 ? "" : menuPath.Substring(0, slash);
    }
}
