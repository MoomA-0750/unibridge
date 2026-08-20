// 実測用のプローブ。**製品コードではない**。
//
// `dev/active/editor-tool-integration/tasks.md` 1章の実測項目を、Unityを1回起動する間に
// まとめて測るための使い捨てスクリプト。検証用プロジェクトの Assets/Editor/ に置いて
// -executeMethod UnibridgeProbe.RunAll で叩く。
//
// **ここだけは特定ツール名（NDMF / Modular Avatar）を直接書いてよい。**
// 測る対象を名指しできなければ測定にならないため。製品コード（unity-editor/ 配下）は
// plan.md 7章の規約どおりツール名を書かない。D18のgrep検査もこのファイルを対象外にする。
//
// 出力は UNIBRIDGE_PROBE_OUT（無ければ /tmp/unibridge-probe.txt）へ1行ずつ追記する。
// 途中でUnityが固まっても、そこまでの結果が残るようにするため。

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;
using Debug = UnityEngine.Debug;
using Object = UnityEngine.Object;

public static class UnibridgeProbe
{
    private const string NdmfBakeMenu = "Tools/NDM Framework/Manual bake avatar";
    private const string NdmfApplyOnBuildMenu = "Tools/NDM Framework/Apply on Build";
    private const string MaNamespace = "nadena.dev.modular_avatar";

    private static string outPath;
    private static readonly List<string> capturedLogs = new List<string>();
    private static bool capturing;

    // ---------------------------------------------------------------- 基盤

    private static void W(string line)
    {
        try { File.AppendAllText(outPath, line + "\n", new UTF8Encoding(false)); }
        catch { /* 出力先が壊れても測定は続ける */ }
        Debug.Log("[probe] " + line);
    }

    private static void Section(string name)
    {
        W("");
        W("################ " + name);
    }

    private static void Run(string name, Action body)
    {
        Section(name);
        var sw = Stopwatch.StartNew();
        try { body(); }
        catch (Exception e) { W("!! 例外: " + e.GetType().Name + ": " + e.Message); W("!! " + e.StackTrace); }
        sw.Stop();
        W("(所要 " + sw.ElapsedMilliseconds + "ms)");
    }

    private static void StartCapture()
    {
        capturedLogs.Clear();
        if (!capturing) { Application.logMessageReceived += OnLog; capturing = true; }
    }

    private static void OnLog(string condition, string stackTrace, LogType type)
    {
        if (condition != null && condition.StartsWith("[probe] ")) return;
        if (capturedLogs.Count < 60) capturedLogs.Add("[" + type + "] " + condition);
    }

    private static void StopCapture(string label)
    {
        if (capturing) { Application.logMessageReceived -= OnLog; capturing = false; }
        W("  " + label + " のログ " + capturedLogs.Count + "件:");
        foreach (var l in capturedLogs.Take(25)) W("    | " + l.Replace("\n", " / "));
    }

    private static string ArgOrEnv(string name, string fallback)
    {
        var v = Environment.GetEnvironmentVariable(name);
        return string.IsNullOrEmpty(v) ? fallback : v;
    }

    // ---------------------------------------------------------------- 入口

    public static void RunAll()
    {
        outPath = ArgOrEnv("UNIBRIDGE_PROBE_OUT", "/tmp/unibridge-probe.txt");
        W("==== UnibridgeProbe.RunAll " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " ====");

        Run("S1 環境", S1_Environment);
        Run("S2 Componentの型（L1: 一覧の材料）", S2_ComponentTypes);
        Run("S3 MonoScript GUID から型を引けるか（D3'）", S3_MonoScriptGuid);
        Run("S4 Type.GetType と単純名の衝突（D3'）", S4_TypeResolution);
        Run("S5 MenuItem の列挙（D27）", S5_MenuItems);
        Run("S6 Menu.GetEnabled / GetChecked（D29）", S6_MenuState);
        Run("S7 AddComponent と Reset()（6章A-3）", S7_AddComponentReset);
        Run("S8 DestroyImmediate の拒否（RequireComponent / Transform）", S8_DestroyRefusal);
        Run("S9 Prefabインスタンスのコンポーネント削除（D25）", S9_PrefabRemovedComponent);
        Run("S10 Prefabアセットへの追加がインスタンスの並びに与える影響（6章C-3）", S10_PrefabOrdering);
        Run("S11 Prefabモードで Selection を立てられるか", S11_PrefabModeSelection);
        Run("S12 ExecuteMenuItem の戻り値（D28）", S12_ExecuteMenuItemReturn);
        Run("S13 ★NDMF Manual bake → その後の再オープン（D26。最重要）", S13_NdmfBake);

        W("");
        W("==== 完了 ====");
        EditorApplication.Exit(0);
    }

    /// <summary>ハングする可能性があるので別起動にする（batchmodeのモーダル）。</summary>
    public static void RunDialogProbe()
    {
        outPath = ArgOrEnv("UNIBRIDGE_PROBE_OUT", "/tmp/unibridge-probe-dialog.txt");
        W("==== UnibridgeProbe.RunDialogProbe " + DateTime.Now.ToString("HH:mm:ss") + " ====");
        Run("S14 batchmode でのモーダル", S14_Dialogs);
        W("==== 完了（固まらずに返った） ====");
        EditorApplication.Exit(0);
    }

    // ---------------------------------------------------------------- S1

    private static void S1_Environment()
    {
        W("  Unity: " + Application.unityVersion);
        W("  isBatchMode: " + Application.isBatchMode);
        W("  platform: " + Application.platform);
        W("  activeBuildTarget: " + EditorUserBuildSettings.activeBuildTarget);
        W("  isPlaying: " + EditorApplication.isPlaying);
        var asms = AppDomain.CurrentDomain.GetAssemblies();
        W("  読み込まれているアセンブリ: " + asms.Length + "本");
        W("  projectPath: " + Path.GetFullPath("."));
    }

    // ---------------------------------------------------------------- S2

    private static void S2_ComponentTypes()
    {
        var sw = Stopwatch.StartNew();
        var all = TypeCache.GetTypesDerivedFrom<Component>();
        sw.Stop();
        W("  TypeCache.GetTypesDerivedFrom<Component>() = " + all.Count + "件 (" + sw.ElapsedMilliseconds + "ms)");

        var concrete = all.Where(t => !t.IsAbstract && !t.IsGenericTypeDefinition).ToList();
        W("  うち abstract/generic を除く: " + concrete.Count + "件");

        var byAsm = concrete.GroupBy(t => t.Assembly.GetName().Name)
                            .OrderByDescending(g => g.Count()).ToList();
        W("  アセンブリ別 上位15:");
        foreach (var g in byAsm.Take(15)) W("    " + g.Count().ToString().PadLeft(5) + "  " + g.Key);
        W("  アセンブリ総数: " + byAsm.Count);

        // AddComponentMenu 属性
        int withAttr = 0, emptyAttr = 0;
        var emptyOnes = new List<string>();
        var maTypes = new List<string>();
        foreach (var t in concrete)
        {
            var a = t.GetCustomAttribute<AddComponentMenu>();
            if (a != null)
            {
                withAttr++;
                if (string.IsNullOrEmpty(a.componentMenu)) { emptyAttr++; if (emptyOnes.Count < 25) emptyOnes.Add(t.FullName); }
            }
            if (t.Namespace != null && t.Namespace.StartsWith(MaNamespace)) maTypes.Add(t.Name + (a == null ? "  [属性なし]" : "  \"" + a.componentMenu + "\""));
        }
        W("  AddComponentMenu を持つ: " + withAttr + "件 / そのうち空文字: " + emptyAttr + "件");
        W("  空文字だったもの（＝Add Componentメニューに出ない指定）:");
        foreach (var n in emptyOnes) W("    - " + n);

        W("  Modular Avatar 名前空間の Component: " + maTypes.Count + "件");
        foreach (var n in maTypes.OrderBy(x => x).Take(45)) W("    - " + n);

        // Editorアセンブリ由来のComponentが混ざるか（シーンに付けると壊れる候補）
        var editorAsm = concrete.Where(t => t.Assembly.GetName().Name.IndexOf("Editor", StringComparison.OrdinalIgnoreCase) >= 0).ToList();
        W("  アセンブリ名に Editor を含む Component: " + editorAsm.Count + "件");
        foreach (var t in editorAsm.Take(15)) W("    - " + t.FullName + "  @" + t.Assembly.GetName().Name);
    }

    // ---------------------------------------------------------------- S3

    private static void S3_MonoScriptGuid()
    {
        var sw = Stopwatch.StartNew();
        var guids = AssetDatabase.FindAssets("t:MonoScript");
        sw.Stop();
        W("  FindAssets(\"t:MonoScript\") = " + guids.Length + "件 (" + sw.ElapsedMilliseconds + "ms)");

        int inAssets = 0, inPackages = 0, other = 0;
        var map = new Dictionary<Type, string>();
        int resolved = 0, dup = 0;
        var sw2 = Stopwatch.StartNew();
        foreach (var g in guids)
        {
            var p = AssetDatabase.GUIDToAssetPath(g);
            if (p.StartsWith("Assets/")) inAssets++;
            else if (p.StartsWith("Packages/")) inPackages++;
            else other++;

            var ms = AssetDatabase.LoadAssetAtPath<MonoScript>(p);
            if (ms == null) continue;
            var cls = ms.GetClass();
            if (cls == null) continue;
            resolved++;
            if (map.ContainsKey(cls)) dup++;
            else map[cls] = g;
        }
        sw2.Stop();
        W("  Assets配下=" + inAssets + " / Packages配下=" + inPackages + " / その他=" + other);
        W("  GetClass() が型を返したもの: " + resolved + "件（型が重複: " + dup + "件） 全走査 " + sw2.ElapsedMilliseconds + "ms");

        var concrete = TypeCache.GetTypesDerivedFrom<Component>().Where(t => !t.IsAbstract && !t.IsGenericTypeDefinition).ToList();
        int covered = concrete.Count(t => map.ContainsKey(t));
        W("  Component型のうちGUIDを引けたもの: " + covered + " / " + concrete.Count);

        var notCovered = concrete.Where(t => !map.ContainsKey(t)).GroupBy(t => t.Assembly.GetName().Name)
                                 .OrderByDescending(g => g.Count()).Take(10);
        W("  引けなかったもののアセンブリ別 上位10（＝GUID方式が効かない範囲）:");
        foreach (var g in notCovered) W("    " + g.Count().ToString().PadLeft(5) + "  " + g.Key);

        var maCovered = concrete.Where(t => t.Namespace != null && t.Namespace.StartsWith(MaNamespace)).ToList();
        W("  MAのComponentのGUID被覆: " + maCovered.Count(t => map.ContainsKey(t)) + " / " + maCovered.Count);
        foreach (var t in maCovered.Take(3))
            W("    例: " + t.Name + " -> " + (map.ContainsKey(t) ? map[t] : "(なし)"));
    }

    // ---------------------------------------------------------------- S4

    private static void S4_TypeResolution()
    {
        var concrete = TypeCache.GetTypesDerivedFrom<Component>().Where(t => !t.IsAbstract && !t.IsGenericTypeDefinition).ToList();

        // 単純名の衝突（現行 ResolveTypeByName は「先勝ち」なので、衝突数がそのまま誤爆の規模）
        var bySimple = concrete.GroupBy(t => t.Name).Where(g => g.Count() > 1).OrderByDescending(g => g.Count()).ToList();
        W("  単純名が衝突している Component: " + bySimple.Count + "組 / 影響する型 " + bySimple.Sum(g => g.Count()) + "件");
        foreach (var g in bySimple.Take(12))
            W("    " + g.Key + " x" + g.Count() + "  [" + string.Join(" | ", g.Select(t => t.FullName + "@" + t.Assembly.GetName().Name).Take(4)) + "]");

        // FullName も衝突するか
        var byFull = concrete.GroupBy(t => t.FullName).Where(g => g.Count() > 1).ToList();
        W("  FullName が衝突している Component: " + byFull.Count + "組");
        foreach (var g in byFull.Take(5)) W("    " + g.Key + " x" + g.Count());

        // "FullName, AssemblyName"（バージョン抜き）で解決できるか
        int ok = 0, ng = 0;
        var ngSamples = new List<string>();
        foreach (var t in concrete)
        {
            var key = t.FullName + ", " + t.Assembly.GetName().Name;
            var got = Type.GetType(key, false);
            if (got == t) ok++;
            else { ng++; if (ngSamples.Count < 12) ngSamples.Add(key + " -> " + (got == null ? "null" : got.FullName)); }
        }
        W("  Type.GetType(\"FullName, AssemblyName\") 成功: " + ok + " / 失敗: " + ng);
        foreach (var s in ngSamples) W("    NG: " + s);

        // AssemblyQualifiedName ならどうか
        int okQ = 0, ngQ = 0;
        foreach (var t in concrete)
        {
            var got = Type.GetType(t.AssemblyQualifiedName, false);
            if (got == t) okQ++; else ngQ++;
        }
        W("  Type.GetType(AssemblyQualifiedName) 成功: " + okQ + " / 失敗: " + ngQ);
    }

    // ---------------------------------------------------------------- S5

    private static void S5_MenuItems()
    {
        // MenuItem 属性のどのメンバがpublicで読めるか（D27の前提）
        var mi = typeof(MenuItem);
        W("  MenuItem のpublicフィールド: " + string.Join(", ", mi.GetFields(BindingFlags.Public | BindingFlags.Instance).Select(f => f.FieldType.Name + " " + f.Name)));
        W("  MenuItem のpublicプロパティ: " + string.Join(", ", mi.GetProperties(BindingFlags.Public | BindingFlags.Instance).Select(p => p.PropertyType.Name + " " + p.Name)));
        W("  MenuItem の非publicフィールド: " + string.Join(", ", mi.GetFields(BindingFlags.NonPublic | BindingFlags.Instance).Select(f => f.FieldType.Name + " " + f.Name)));

        var sw = Stopwatch.StartNew();
        var methods = TypeCache.GetMethodsWithAttribute<MenuItem>();
        sw.Stop();
        W("  TypeCache.GetMethodsWithAttribute<MenuItem>() = " + methods.Count + "件 (" + sw.ElapsedMilliseconds + "ms)");

        var recs = new List<Tuple<string, bool, string, string>>(); // path, validate, asm, method
        foreach (var m in methods)
        {
            foreach (var a in m.GetCustomAttributes<MenuItem>())
            {
                bool v = false;
                try { v = (bool)(mi.GetField("validate", BindingFlags.Public | BindingFlags.Instance | BindingFlags.NonPublic)?.GetValue(a) ?? false); }
                catch { }
                recs.Add(Tuple.Create(a.menuItem, v, m.DeclaringType != null ? m.DeclaringType.Assembly.GetName().Name : "?", (m.DeclaringType != null ? m.DeclaringType.FullName : "?") + "." + m.Name));
            }
        }
        W("  属性の実体（1メソッドが複数持つ場合を展開）: " + recs.Count + "件");
        W("  validate=true と判定できたもの: " + recs.Count(r => r.Item2) + "件  ← 0ならフィールドが読めていない");

        var byAsm = recs.GroupBy(r => r.Item3).OrderByDescending(g => g.Count()).ToList();
        W("  アセンブリ別 上位20（＝フィルタの要否）:");
        foreach (var g in byAsm.Take(20)) W("    " + g.Count().ToString().PadLeft(5) + "  " + g.Key);
        W("  アセンブリ総数: " + byAsm.Count);

        W("  接頭辞別:");
        foreach (var g in recs.GroupBy(r => r.Item1.Split('/')[0]).OrderByDescending(g => g.Count()).Take(20))
            W("    " + g.Count().ToString().PadLeft(5) + "  " + g.Key + "/");
        W("  \"internal:\" 始まり: " + recs.Count(r => r.Item1.StartsWith("internal:")));
        W("  CONTEXT/ 始まり: " + recs.Count(r => r.Item1.StartsWith("CONTEXT/")));

        // 大文字小文字だけ違う組
        var caseGroups = recs.GroupBy(r => r.Item1.ToLowerInvariant())
                             .Where(g => g.Select(x => x.Item1).Distinct().Count() > 1).ToList();
        W("  ★大文字小文字だけが違うパスの組: " + caseGroups.Count + "組");
        foreach (var g in caseGroups.Take(10))
            W("    " + string.Join(" ||| ", g.Select(x => "\"" + x.Item1 + "\"(validate=" + x.Item2 + ", " + x.Item4 + ")").Distinct().Take(4)));

        // validate が判定できない場合の代替: 戻り値がboolのものを数える
        var boolReturn = methods.Count(m => m.ReturnType == typeof(bool));
        W("  戻り値がboolのメソッド: " + boolReturn + "件（validateの代替判定になりうる）");
        var withParams = methods.Count(m => m.GetParameters().Length > 0);
        W("  引数を取るメソッド: " + withParams + "件（MenuCommandを取るCONTEXT系）");

        // 対象ツールの登録内容
        W("  NDMF / MA / FaceEmo / bone-renamer の登録:");
        foreach (var r in recs.Where(r => r.Item3.IndexOf("nadena", StringComparison.OrdinalIgnoreCase) >= 0
                                       || r.Item3.IndexOf("suzuryg", StringComparison.OrdinalIgnoreCase) >= 0
                                       || r.Item3.IndexOf("azukimochi", StringComparison.OrdinalIgnoreCase) >= 0)
                              .OrderBy(r => r.Item1))
            W("    \"" + r.Item1 + "\"  validate=" + r.Item2 + "  [" + r.Item3 + "] " + r.Item4);
    }

    // ---------------------------------------------------------------- S6

    private static Type DescriptorType()
    {
        return TypeCache.GetTypesDerivedFrom<Component>().FirstOrDefault(t => t.Name == "VRCAvatarDescriptor");
    }

    /// <summary>Assets配下のシーンを片端から開いて、アバターが居るものを選ぶ。</summary>
    private static string FindAvatarScene()
    {
        var descType = DescriptorType();
        W("  VRCAvatarDescriptor 型: " + (descType == null ? "(見つからない)" : descType.FullName));
        var scenes = AssetDatabase.FindAssets("t:Scene")
            .Select(AssetDatabase.GUIDToAssetPath)
            .Where(p => p.StartsWith("Assets/"))
            .OrderBy(p => p).ToList();
        W("  Assets配下のシーン " + scenes.Count + "件: " + string.Join(" | ", scenes));
        if (descType == null) return scenes.FirstOrDefault();

        string best = null; int bestCount = 0;
        foreach (var p in scenes)
        {
            try
            {
                EditorSceneManager.OpenScene(p, OpenSceneMode.Single);
                int n = Object.FindObjectsOfType(descType, true).Length;
                int roots = SceneManager.GetActiveScene().GetRootGameObjects().Length;
                W("    " + p + " -> Descriptor " + n + "件 / ルート " + roots);
                if (n > bestCount) { bestCount = n; best = p; }
            }
            catch (Exception e) { W("    " + p + " -> 開けない: " + e.Message); }
        }
        return best ?? scenes.FirstOrDefault();
    }

    private static GameObject FindAvatarRoot()
    {
        var descType = DescriptorType();
        if (descType == null) { W("  (VRCAvatarDescriptor 型が見つからない)"); return null; }
        var found = Object.FindObjectsOfType(descType, true);
        W("  シーン内の VRCAvatarDescriptor: " + found.Length + "件");
        if (found.Length == 0) return null;
        return ((Component)found[0]).gameObject;
    }

    private static string openedScenePath;

    private static void EnsureScene()
    {
        if (!string.IsNullOrEmpty(openedScenePath)) return;
        var p = FindAvatarScene();
        W("  ★使うシーン: " + (p ?? "(見つからない)"));
        if (p == null) return;
        var sw = Stopwatch.StartNew();
        if (SceneManager.GetActiveScene().path != p)
            EditorSceneManager.OpenScene(p, OpenSceneMode.Single);
        sw.Stop();
        openedScenePath = p;
        W("  OpenScene 所要: " + sw.ElapsedMilliseconds + "ms / ルート数 " + SceneManager.GetActiveScene().GetRootGameObjects().Length);
    }

    private static void S6_MenuState()
    {
        EnsureScene();
        var avatar = FindAvatarRoot();
        W("  アバターのルート: " + (avatar == null ? "(なし)" : avatar.name));

        Selection.activeGameObject = null;
        Selection.objects = new Object[0];
        W("  [選択なし] Menu.GetEnabled(bake) = " + Menu.GetEnabled(NdmfBakeMenu));

        if (avatar != null)
        {
            Selection.activeGameObject = avatar;
            W("  Selection.activeGameObject 読み戻し: " + (Selection.activeGameObject == null ? "null" : Selection.activeGameObject.name));
            W("  [アバター選択] Menu.GetEnabled(bake) = " + Menu.GetEnabled(NdmfBakeMenu));
        }

        W("  存在しないパスの GetEnabled = " + Menu.GetEnabled("Tools/No/Such/Item"));

        // 大文字小文字
        W("  小文字化したパスの GetEnabled = " + Menu.GetEnabled(NdmfBakeMenu.ToLowerInvariant()));

        // GetChecked を、切り替えて戻して確かめる
        var before = Menu.GetChecked(NdmfApplyOnBuildMenu);
        W("  GetChecked(Apply on Build) 初期値 = " + before);
        var ok = EditorApplication.ExecuteMenuItem(NdmfApplyOnBuildMenu);
        var after = Menu.GetChecked(NdmfApplyOnBuildMenu);
        W("  トグル実行 戻り値=" + ok + " / 直後の GetChecked = " + after + "  ← 変わっていれば追随している");
        EditorApplication.ExecuteMenuItem(NdmfApplyOnBuildMenu);
        var restored = Menu.GetChecked(NdmfApplyOnBuildMenu);
        W("  戻した後の GetChecked = " + restored + "（初期値と一致すべき: " + (restored == before) + "）");
        W("  ★1手ずれて見えるのは Menu.SetChecked が delayCall 経由のため、という仮説の確認:");
        try
        {
            var pump = typeof(EditorApplication).GetMethod("Internal_CallDelayFunctions", BindingFlags.NonPublic | BindingFlags.Static);
            W("    Internal_CallDelayFunctions: " + (pump != null ? "ある" : "ない"));
            if (pump != null) { pump.Invoke(null, null); W("    ポンプ後の GetChecked = " + Menu.GetChecked(NdmfApplyOnBuildMenu)); }
        }
        catch (Exception e) { W("    ポンプ失敗: " + (e.InnerException ?? e).Message); }

        Selection.activeGameObject = null;
    }

    // ---------------------------------------------------------------- S7

    private static Type FindMaType(string simpleName)
    {
        return TypeCache.GetTypesDerivedFrom<Component>()
            .FirstOrDefault(t => t.Name == simpleName && t.Namespace != null && t.Namespace.StartsWith(MaNamespace));
    }

    private static void S7_AddComponentReset()
    {
        EnsureScene();

        // IsResetFromInspector が、プローブの呼び出し文脈で何を返すか
        var rt = AppDomain.CurrentDomain.GetAssemblies()
            .SelectMany(a => { try { return a.GetTypes(); } catch { return new Type[0]; } })
            .FirstOrDefault(t => t.FullName == "nadena.dev.modular_avatar.core.RuntimeUtil");
        if (rt != null)
        {
            var m = rt.GetMethod("IsResetFromInspector", BindingFlags.Public | BindingFlags.Static);
            W("  RuntimeUtil.IsResetFromInspector 見つかった: " + (m != null));
            if (m != null)
            {
                try { W("  プローブから直接呼んだ戻り値 = " + m.Invoke(null, new object[] { 1 })); }
                catch (Exception e) { W("  呼び出し例外: " + (e.InnerException ?? e).Message); }
            }
        }
        else W("  RuntimeUtil 型が見つからない（名前空間が違う可能性）");

        foreach (var name in new[] { "ModularAvatarMergeAnimator", "ModularAvatarMenuItem", "ModularAvatarObjectToggle" })
        {
            var t = FindMaType(name);
            if (t == null) { W("  " + name + ": 型が見つからない"); continue; }
            W("  --- " + name + " (" + t.FullName + ")");
            var resetM = t.GetMethod("Reset", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic, null, Type.EmptyTypes, null);
            W("      Reset() を持つ: " + (resetM != null) + (resetM != null ? " (宣言型 " + resetM.DeclaringType.Name + ")" : ""));

            foreach (var how in new[] { "AddComponent", "ObjectFactory", "Undo" })
            {
                var go = new GameObject("__probe_" + name + "_" + how);
                try
                {
                    Component c;
                    if (how == "AddComponent") c = go.AddComponent(t);
                    else if (how == "ObjectFactory") c = ObjectFactory.AddComponent(go, t);
                    else c = Undo.AddComponent(go, t);

                    var j1 = EditorJsonUtility.ToJson(c);
                    if (resetM != null) { try { resetM.Invoke(c, null); } catch (Exception e) { W("      Reset呼び出し例外: " + (e.InnerException ?? e).Message); } }
                    var j2 = EditorJsonUtility.ToJson(c);
                    var same = j1 == j2;
                    W("      " + how.PadRight(13) + " 追加直後とReset()後が同一: " + same);
                    W("        追加直後 : " + Trunc(j1, 300));
                    if (!same) W("        Reset後  : " + Trunc(j2, 300));
                }
                catch (Exception e) { W("      " + how + " 失敗: " + e.GetType().Name + ": " + e.Message); }
                finally { Object.DestroyImmediate(go); }
            }
        }
    }

    private static string Trunc(string s, int n)
    {
        if (s == null) return "null";
        s = s.Replace("\n", " ").Replace("\r", "");
        return s.Length <= n ? s : s.Substring(0, n) + "…(" + s.Length + "文字)";
    }

    // ---------------------------------------------------------------- S8

    private static void S8_DestroyRefusal()
    {
        EnsureScene();

        // (a) Transform は消せない（確実に用意できるケース）
        var go = new GameObject("__probe_destroy");
        StartCapture();
        try { Object.DestroyImmediate(go.GetComponent<Transform>()); }
        catch (Exception e) { W("  Transform削除で例外: " + e.GetType().Name + ": " + e.Message); }
        StopCapture("Transform削除");
        W("  Transform削除後も残っている: " + (go.GetComponent<Transform>() != null));

        // (b) RequireComponent に守られたもの
        // 同じ型に RequireComponent が複数付いていることがある（GetCustomAttribute<T>() は
        // そこで AmbiguousMatchException を投げる）。必ず複数形で取る
        Func<Type, RequireComponent> firstReq = t => t.GetCustomAttributes<RequireComponent>().FirstOrDefault();
        var multi = TypeCache.GetTypesDerivedFrom<Component>()
            .Count(t => t.GetCustomAttributes<RequireComponent>().Count() > 1);
        W("  RequireComponent を2つ以上持つ型: " + multi + "件（単数形のGetCustomAttributeは例外になる）");
        var req = TypeCache.GetTypesDerivedFrom<Component>()
            .Where(t => !t.IsAbstract && !t.IsGenericTypeDefinition && firstReq(t) != null)
            .FirstOrDefault(t => firstReq(t).m_Type0 != null
                              && !firstReq(t).m_Type0.IsAbstract
                              && firstReq(t).m_Type0 != typeof(Transform));
        if (req == null) W("  RequireComponent を持つ手ごろな型が見つからない");
        else
        {
            var needed = firstReq(req).m_Type0;
            W("  試す型: " + req.FullName + " が要求する " + needed.FullName);
            var go2 = new GameObject("__probe_require");
            try
            {
                go2.AddComponent(req);
                var target = go2.GetComponent(needed);
                W("  要求された側は自動で付いたか: " + (target != null));
                if (target != null)
                {
                    StartCapture();
                    try { Object.DestroyImmediate(target); }
                    catch (Exception e) { W("  例外: " + e.GetType().Name + ": " + e.Message); }
                    StopCapture("RequireComponent削除");
                    W("  ★削除後も残っている: " + (go2.GetComponent(needed) != null) + "  ← trueなら「無言で何もしない」");
                }
            }
            catch (Exception e) { W("  失敗: " + e.Message); }
            finally { Object.DestroyImmediate(go2); }
        }
        Object.DestroyImmediate(go);
    }

    // ---------------------------------------------------------------- S9

    private static void S9_PrefabRemovedComponent()
    {
        EnsureScene();
        var roots = SceneManager.GetActiveScene().GetRootGameObjects();
        var instRoot = roots.FirstOrDefault(r => PrefabUtility.IsPartOfPrefabInstance(r));
        if (instRoot == null) { W("  シーンにPrefabインスタンスのルートが無い"); return; }
        W("  対象: " + instRoot.name + " (source " + PrefabUtility.GetPrefabAssetPathOfNearestInstanceRoot(instRoot) + ")");

        var before = PrefabUtility.GetRemovedComponents(instRoot);
        W("  削除前の removed-override: " + before.Count);

        // Prefab由来のコンポーネントを1つ選ぶ（Transform以外）
        Component victim = null;
        foreach (var c in instRoot.GetComponentsInChildren<Component>(true))
        {
            if (c == null) continue;
            if (c is Transform) continue;
            if (!PrefabUtility.IsPartOfPrefabInstance(c)) continue;
            if (PrefabUtility.IsAddedComponentOverride(c)) continue;
            victim = c; break;
        }
        if (victim == null) { W("  消せそうなPrefab由来コンポーネントが無い"); return; }
        W("  消す対象: " + victim.GetType().Name + " on " + victim.gameObject.name);

        StartCapture();
        try { Object.DestroyImmediate(victim, true); }
        catch (Exception e) { W("  例外: " + e.GetType().Name + ": " + e.Message); }
        StopCapture("Prefabインスタンスのコンポーネント削除");

        var after = PrefabUtility.GetRemovedComponents(instRoot);
        W("  ★削除後の removed-override: " + after.Count + "（増えていれば override として記録されている）");
        foreach (var r in after.Take(5))
            W("    - " + (r.assetComponent == null ? "?" : r.assetComponent.GetType().Name));

        // 元に戻す（保存しないので実害は無いが、後続の測定を汚さない）
        foreach (var r in after)
        {
            try { PrefabUtility.RevertRemovedComponent(instRoot, r.assetComponent, InteractionMode.AutomatedAction); }
            catch (Exception e) { W("  Revert失敗: " + e.GetType().Name + ": " + e.Message); }
        }
        W("  Revert後の removed-override: " + PrefabUtility.GetRemovedComponents(instRoot).Count);
    }

    // ---------------------------------------------------------------- S10

    private const string TmpFolder = "Assets/__unibridge_probe_tmp";

    private static void S10_PrefabOrdering()
    {
        if (!AssetDatabase.IsValidFolder(TmpFolder)) AssetDatabase.CreateFolder("Assets", "__unibridge_probe_tmp");
        var path = TmpFolder + "/probe.prefab";

        var src = new GameObject("probe");
        src.AddComponent<BoxCollider>();
        src.AddComponent<Light>();
        var asset = PrefabUtility.SaveAsPrefabAsset(src, path);
        Object.DestroyImmediate(src);
        W("  一時Prefabを作成: " + path);

        var inst = (GameObject)PrefabUtility.InstantiatePrefab(asset);
        W("  インスタンス側の並び(前): " + string.Join(", ", inst.GetComponents<Component>().Select(c => c == null ? "(null)" : c.GetType().Name)));

        // アセット側の先頭寄りにコンポーネントを足す
        var assetRoot = AssetDatabase.LoadAssetAtPath<GameObject>(path);
        var added = assetRoot.AddComponent<SphereCollider>();
        // 上へ移動できるか
        try
        {
            var moved = UnityEditorInternal.ComponentUtility.MoveComponentUp(added) && UnityEditorInternal.ComponentUtility.MoveComponentUp(added);
            W("  アセット側で MoveComponentUp: " + moved);
        }
        catch (Exception e) { W("  MoveComponentUp 例外: " + e.Message); }
        PrefabUtility.SavePrefabAsset(assetRoot);
        W("  アセット側の並び: " + string.Join(", ", assetRoot.GetComponents<Component>().Select(c => c == null ? "(null)" : c.GetType().Name)));

        W("  ★インスタンス側の並び(後): " + string.Join(", ", inst.GetComponents<Component>().Select(c => c == null ? "(null)" : c.GetType().Name)));
        W("  ★＝componentIndex がアセット側の編集でずれるかどうか");

        Object.DestroyImmediate(inst);
        AssetDatabase.DeleteAsset(TmpFolder);
        W("  一時Prefabを削除: 残っていない = " + !AssetDatabase.IsValidFolder(TmpFolder));
    }

    // ---------------------------------------------------------------- S11

    private static void S11_PrefabModeSelection()
    {
        var guid = AssetDatabase.FindAssets("t:Prefab", new[] { "Assets" }).FirstOrDefault();
        if (guid == null) { W("  Prefabアセットが無い"); return; }
        var path = AssetDatabase.GUIDToAssetPath(guid);
        W("  対象: " + path);

        GameObject contents = null;
        try
        {
            contents = PrefabUtility.LoadPrefabContents(path);
            W("  LoadPrefabContents 成功: " + contents.name + " / scene=" + contents.scene.name + " (isLoaded=" + contents.scene.isLoaded + ")");

            Selection.activeGameObject = contents;
            var read = Selection.activeGameObject;
            W("  ★Selection.activeGameObject 読み戻し: " + (read == null ? "null" : read.name) + "  ← nullならプレビューシーンのオブジェクトは選択できない");
            W("  その状態での Menu.GetEnabled(bake) = " + Menu.GetEnabled(NdmfBakeMenu));

            var descType = DescriptorType();
            if (descType != null) W("  このPrefabがアバターか: " + (contents.GetComponentInChildren(descType, true) != null));
        }
        catch (Exception e) { W("  例外: " + e.GetType().Name + ": " + e.Message); }
        finally
        {
            Selection.activeGameObject = null;
            if (contents != null) PrefabUtility.UnloadPrefabContents(contents);
        }
    }

    // ---------------------------------------------------------------- S12

    private static void S12_ExecuteMenuItemReturn()
    {
        Selection.activeGameObject = null;
        Selection.objects = new Object[0];

        StartCapture();
        var r1 = EditorApplication.ExecuteMenuItem("This/Does/Not/Exist");
        StopCapture("存在しないパス");
        W("  存在しないパス -> " + r1);

        // validate が false になるはずの状況（選択なしでbake）
        StartCapture();
        var r2 = EditorApplication.ExecuteMenuItem(NdmfBakeMenu);
        StopCapture("選択なしでbake");
        W("  ★選択なしで bake -> " + r2 + "  ← trueだと validate を無視して走っている");

        // CONTEXT/ の項目（対象が無い状態）
        var ctx = TypeCache.GetMethodsWithAttribute<MenuItem>()
            .SelectMany(m => m.GetCustomAttributes<MenuItem>())
            .Select(a => a.menuItem)
            .FirstOrDefault(p => p.StartsWith("CONTEXT/"));
        if (ctx == null) W("  CONTEXT/ の項目が無い");
        else
        {
            W("  CONTEXT の例: \"" + ctx + "\"");
            StartCapture();
            bool r3 = false;
            try { r3 = EditorApplication.ExecuteMenuItem(ctx); }
            catch (Exception e) { W("  例外: " + e.GetType().Name + ": " + e.Message); }
            StopCapture("CONTEXT実行");
            W("  ★CONTEXT/ を対象なしで実行 -> " + r3);
        }

        // 大文字小文字を変えたパス
        StartCapture();
        var r4 = EditorApplication.ExecuteMenuItem(NdmfBakeMenu.ToLowerInvariant());
        StopCapture("小文字化パス");
        W("  ★小文字化したパス -> " + r4 + "  ← trueならパス照合は大文字小文字を区別しない");
    }

    // ---------------------------------------------------------------- S13

    private static string[] SnapshotAssets()
    {
        return Directory.GetFileSystemEntries(Application.dataPath, "*", SearchOption.TopDirectoryOnly)
                        .Select(Path.GetFileName).OrderBy(x => x, StringComparer.Ordinal).ToArray();
    }

    private static void S13_NdmfBake()
    {
        EnsureScene();
        if (string.IsNullOrEmpty(openedScenePath)) { W("  シーンが開けていないので測定できない"); return; }
        // S9/S10/S12 の副作用を持ち込まないよう、必ず開き直してから測る
        EditorSceneManager.OpenScene(openedScenePath, OpenSceneMode.Single);
        var scene = SceneManager.GetActiveScene();
        var avatar = FindAvatarRoot();
        if (avatar == null) { W("  アバターが見つからないので測定できない"); return; }

        var rootsBefore = scene.GetRootGameObjects().Select(g => g.name).ToArray();
        var assetsBefore = SnapshotAssets();
        W("  bake前のルート(" + rootsBefore.Length + "): " + string.Join(" | ", rootsBefore));
        W("  bake前の Assets 直下(" + assetsBefore.Length + "件)");
        W("  bake前の scene.isDirty = " + scene.isDirty);

        Selection.activeGameObject = avatar;
        W("  Menu.GetEnabled(bake) = " + Menu.GetEnabled(NdmfBakeMenu));

        StartCapture();
        var sw = Stopwatch.StartNew();
        bool ok = false;
        try { ok = EditorApplication.ExecuteMenuItem(NdmfBakeMenu); }
        catch (Exception e) { W("  ★bakeで例外: " + e.GetType().Name + ": " + e.Message); W("  " + e.StackTrace); }
        sw.Stop();
        StopCapture("NDMF bake");
        W("  ★ExecuteMenuItem(bake) = " + ok + " / 所要 " + sw.ElapsedMilliseconds + "ms");

        var sceneAfter = SceneManager.GetActiveScene();
        var rootsAfter = sceneAfter.GetRootGameObjects().Select(g => g.name).ToArray();
        W("  ★bake後のルート(" + rootsAfter.Length + "): " + string.Join(" | ", rootsAfter));
        var added = rootsAfter.Except(rootsBefore).ToArray();
        W("  ★増えたルート: " + (added.Length == 0 ? "(なし)" : string.Join(" | ", added)));
        W("  bake後の scene.isDirty = " + sceneAfter.isDirty);
        W("  シーンパスは同じか: " + (sceneAfter.path == openedScenePath) + " (" + sceneAfter.path + ")");

        var assetsAfter = SnapshotAssets();
        var newAssets = assetsAfter.Except(assetsBefore).ToArray();
        W("  ★Assets直下に増えたもの: " + (newAssets.Length == 0 ? "(なし)" : string.Join(" | ", newAssets)));

        // ここが本題: 「次のリクエストが TryLoadScene で無条件に開き直す」を再現する
        W("");
        W("  --- 次のリクエストを模す: OpenScene(同じパス, Single) を無条件に呼ぶ ---");
        StartCapture();
        try
        {
            EditorSceneManager.OpenScene(openedScenePath, OpenSceneMode.Single);
        }
        catch (Exception e) { W("  再オープンで例外: " + e.GetType().Name + ": " + e.Message); }
        StopCapture("再オープン");

        var rootsReopen = SceneManager.GetActiveScene().GetRootGameObjects().Select(g => g.name).ToArray();
        W("  ★再オープン後のルート(" + rootsReopen.Length + "): " + string.Join(" | ", rootsReopen));
        var survived = added.Where(a => rootsReopen.Contains(a)).ToArray();
        W("  ★★bake結果が残っているか: " + (added.Length == 0 ? "(bakeで何も増えなかったので判定不能)" : (survived.Length > 0 ? "残った (" + string.Join(",", survived) + ")" : "消えた")));

        Selection.activeGameObject = null;
    }

    // ---------------------------------------------------------------- S14

    private static void S14_Dialogs()
    {
        W("  isBatchMode = " + Application.isBatchMode);

        var sw = Stopwatch.StartNew();
        W("  DisplayDialog を呼ぶ（固まったらここで止まる）…");
        bool r = EditorUtility.DisplayDialog("probe", "batchmodeでこれは返るか", "OK", "Cancel");
        sw.Stop();
        W("  ★DisplayDialog(OK/Cancel) -> " + r + " (" + sw.ElapsedMilliseconds + "ms)  ← trueなら無人でOKが押されたことになる");

        sw.Restart();
        int r2 = EditorUtility.DisplayDialogComplex("probe", "3択", "A", "B", "C");
        sw.Stop();
        W("  ★DisplayDialogComplex -> " + r2 + " (" + sw.ElapsedMilliseconds + "ms) 0=A 1=B 2=C");

        sw.Restart();
        bool r3 = EditorUtility.DisplayDialog("probe", "OKだけ", "OK");
        sw.Stop();
        W("  ★DisplayDialog(OKのみ) -> " + r3 + " (" + sw.ElapsedMilliseconds + "ms)");
    }
}
