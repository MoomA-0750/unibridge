// =============================================================================
// UnibridgeMenus.cs
// メニュー項目（`[MenuItem]`）の列挙と実行。L2。
//
// UnibridgeTools の一部（partial）。分けた理由は UnibridgeCatalog.cs と同じで、
// **中身が変わる理由が他と違う**（＝インストールされているパッケージ）。
//
// 方針上いちばん大事なこと:
//   **このファイルはツール名を1つも知らない。**
//   NDMF も MA も FaceEmo も出てこない。`TypeCache` が返した属性を、
//   パスの接頭辞・宣言元アセンブリ・引数の形だけで振り分ける。
//   個別ツールへの対応は `~/.unibridge/tool-data/`（backend）側に置く。
//
// このファイルが前提にしている実測（dev/done/editor-tool-integration/findings.md）:
//   F2  メニューのパスは静的に読めない（45%が非リテラル）。実行時列挙が唯一の手段
//   F3  実行結果はシーンに出るが `isDirty` は False。次に開き直されると無言で消える
//   F4  `ExecuteMenuItem` の戻り値は成功を意味しない。ログを併記しないと嘘をつく
//   F5  パス照合は大文字小文字を区別する。validate の対が孤立している項目が実在する
//   F11 `Menu.GetChecked` は batchmode で1手ずれる
//   F13 batchmode のモーダルは固まらず、すべて否定側に倒れる（＝黙って何もしない）
//
// 配置先: Assets/Editor/UnibridgeMenus.cs
// =============================================================================

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using UnityEngine;
using UnityEditor;
using UnityEditor.SceneManagement;

public static partial class UnibridgeTools
{
    // =========================================================================
    // Selection の規約（D22）
    //
    // **Selection は必ず try/finally で立てて戻す。リクエストを跨いで持ち越さない。**
    // 常駐では1つのUnityが連続してリクエストを処理するので、立てっぱなしにすると
    // 「前回選んだものを見ている validate 関数」が次のリクエストに紛れ込む。
    // 症状は「同じ操作なのに前に何をしたかで結果が変わる」で、いちばん追いにくい。
    // =========================================================================
    private class SelectionScope : IDisposable
    {
        private readonly UnityEngine.Object[] savedObjects;
        private readonly UnityEngine.Object savedActive;

        public SelectionScope(UnityEngine.Object target)
        {
            savedObjects = Selection.objects;
            savedActive = Selection.activeObject;

            if (target == null)
            {
                Selection.objects = new UnityEngine.Object[0];
                Selection.activeObject = null;
            }
            else
            {
                Selection.objects = new[] { target };
                Selection.activeObject = target;
            }
        }

        /// <summary>いくつかを選んだことにする（最後の物が activeObject。Inspector はまとめて直す表示になる）</summary>
        public SelectionScope(UnityEngine.Object[] targets)
        {
            savedObjects = Selection.objects;
            savedActive = Selection.activeObject;
            Selection.objects = targets ?? new UnityEngine.Object[0];
            Selection.activeObject = targets != null && targets.Length > 0 ? targets[targets.Length - 1] : null;
        }

        public void Dispose()
        {
            Selection.objects = savedObjects ?? new UnityEngine.Object[0];
            Selection.activeObject = savedActive;
        }
    }

    // =========================================================================
    // メニューパスの正規化
    // =========================================================================

    /// <summary>
    /// ホットキーの接尾辞を落とす。`"Window/General/Console %#c"` → `"Window/General/Console"`。
    ///
    /// `ExecuteMenuItem` / `Menu.GetEnabled` に渡すのは**この形**。属性の生の文字列を
    /// そのまま渡すと `no menu named` で弾かれる。
    ///
    /// 判定は「最後の空白より後ろが `% # &amp; _` で始まり、あとは英数字と修飾記号だけ」。
    /// 名前の一部にたまたま記号が入っている項目を巻き込まないよう、条件は狭く取る。
    /// </summary>
    private static string StripMenuHotkey(string raw)
    {
        if (string.IsNullOrEmpty(raw)) return raw ?? "";

        int space = raw.LastIndexOf(' ');
        if (space <= 0) return raw;

        string tail = raw.Substring(space + 1);
        if (tail.Length == 0) return raw;
        if ("%#&_".IndexOf(tail[0]) < 0) return raw;

        for (int i = 1; i < tail.Length; i++)
        {
            char c = tail[i];
            if (char.IsLetterOrDigit(c)) continue;
            if ("%#&_".IndexOf(c) >= 0) continue;
            return raw;
        }

        return raw.Substring(0, space).TrimEnd();
    }

    /// <summary>末端の表示名。`...` は表示から落とす（**実行パスからは落とさない**）</summary>
    private static string MenuLabelOf(string path)
    {
        int slash = path.LastIndexOf('/');
        string leaf = slash < 0 ? path : path.Substring(slash + 1);
        if (leaf.EndsWith("...")) leaf = leaf.Substring(0, leaf.Length - 3);
        if (leaf.EndsWith("…")) leaf = leaf.Substring(0, leaf.Length - 1);
        return leaf.TrimEnd();
    }

    private static string MenuGroupOf(string path)
    {
        int slash = path.LastIndexOf('/');
        return slash <= 0 ? "" : path.Substring(0, slash);
    }

    private static string DeclaringMethodName(MethodInfo m)
    {
        string type = m.DeclaringType != null ? m.DeclaringType.FullName : "?";
        return type + "." + m.Name;
    }

    private static string DeclaringAssemblyName(MethodInfo m)
    {
        return m.DeclaringType != null ? m.DeclaringType.Assembly.GetName().Name : "";
    }

    /// <summary>`(MenuCommand)` 1引数のメソッドか（D8'。型名ではなく**引数の形**で見る）</summary>
    private static bool TakesMenuCommand(MethodInfo m)
    {
        var ps = m.GetParameters();
        return ps.Length == 1 && ps[0].ParameterType == typeof(MenuCommand);
    }

    /// <summary>batchmodeかGUIか。実行の記録に付ける（D10''）</summary>
    private static string CurrentEditorMode()
    {
        return Application.isBatchMode ? "batch" : "gui";
    }

    /// <summary>
    /// `Menu.GetChecked` の値を信じてよいか。
    ///
    /// **判定材料は batchmode かどうかではない**（実測でここが変わった）。
    /// F11 は「batchmodeでは1手ずれる」と記録したが、あれは**一発実行**
    /// （`-executeMethod` で起動してその場で終わる）での観測だった。
    /// トグルの実装は `EditorApplication.delayCall` 経由で `Menu.SetChecked` を
    /// 呼ぶのが普通で、一発実行ではエディタのループが回らないまま終わるため
    /// 反映が次回に持ち越される。
    ///
    /// 常駐は `EditorApplication.update` を回し続けているのでこの問題が起きない。
    /// 2026-08-21に常駐で実測し、NDMFのトグル3つとも同じリクエストの中で
    /// 新しい値に変わることを確認した（findings.md F19-3）。
    /// </summary>
    private static bool MenuCheckedStateReliable()
    {
        // requestArgs が非nullなら常駐のリクエスト処理中＝エディタのループが回っている
        return requestArgs != null;
    }

    // =========================================================================
    // 一覧の形
    // =========================================================================

    [Serializable]
    private class MenuItemEntry
    {
        /// <summary>実行に使うパス（ホットキーを落とした形）</summary>
        public string path;
        /// <summary>属性に書かれていた生の文字列。剥がし間違いに気づけるように残す</summary>
        public string rawPath;
        public string label;
        public string group;
        public string assembly;
        /// <summary>`DeclaringType.FullName + "." + Name`。実行時の突き合わせに使う</summary>
        public string method;
        /// <summary>
        /// validate の対があるか（F5）。**false なら `enabled` は当てにならない。**
        /// 大文字小文字違いで対が孤立している実例があるので、これは表示で区別する
        /// </summary>
        public bool hasValidate;
        /// <summary>`(MenuCommand)` を取るか。true なら実行は `MethodInfo` の直呼び（D8'）</summary>
        public bool takesMenuCommand;
        public int priority;
        /// <summary>`Selection` を立てた**後**の `Menu.GetEnabled`（D9'）</summary>
        public bool enabled;
        /// <summary>`Menu.GetChecked`。**batchmodeでは1手ずれる**（F11）</summary>
        public bool checkedNow;
    }

    [Serializable]
    private class ExcludedMenuItem
    {
        public string path;
        public string assembly;
        /// <summary>
        /// 落とした理由のコード。日本語はfrontend側で当てる。
        /// validate / context-menu / internal / project-window / editor-builtin / duplicate
        /// </summary>
        public string reason;
    }

    [Serializable]
    private class MenuItemCatalog
    {
        public bool ok;
        public MenuItemEntry[] items;
        public ExcludedMenuItem[] excluded;
        /// <summary>展開した属性の総数（除外前）</summary>
        public int totalScanned;
        public string targetId;
        public string targetName;
        public string scenePath;
        public string mode;
        /// <summary>
        /// `checkedNow` を信じてよいか。**batchmodeでは false**（F11）。
        /// 状態を持つ項目は `EditorApplication.delayCall` 経由で `Menu.SetChecked` する
        /// 作りが普通で、batchmodeでは delayCall が自動で回らないため1手遅れて見える
        /// </summary>
        public bool checkedStateReliable;
        /// <summary>`Menu.GetEnabled` を全件舐めるのにかかった時間。重くなったら気づけるように</summary>
        public int enabledProbeMs;
        /// <summary>ホットキーを剥がした件数。剥がし規則の効き具合を外から見るため</summary>
        public int hotkeyStripped;
    }

    // -------------------------------------------------------------------------
    // メニュー項目の一覧を出す
    // 呼び出し: -executeMethod UnibridgeTools.ListMenuItems
    //           [-scenePath Assets/Scene/foo.unity] [-targetId <GlobalObjectId>]
    //
    // -targetId を渡すと、それを Selection に立てた状態で `Menu.GetEnabled` を測る。
    // validate 関数は Selection を読むので、渡さないとほとんどが disabled になる（D9'）。
    // -------------------------------------------------------------------------
    public static void ListMenuItems()
    {
        try
        {
            string targetId = GetArg("-targetId");
            GameObject target = null;
            string scenePath = "";

            if (!string.IsNullOrEmpty(targetId))
            {
                TryLoadScene(out string loadedScene);
                scenePath = loadedScene ?? EditorSceneManager.GetActiveScene().path;

                if (!GlobalObjectId.TryParse(targetId, out GlobalObjectId gid))
                    throw new UnibridgeError("menus.invalid_object_id", $"Invalid GlobalObjectId: {targetId}", "id", targetId);
                target = GlobalObjectId.GlobalObjectIdentifierToObjectSlow(gid) as GameObject;
                if (target == null)
                    throw new UnibridgeError("menus.gameobject_not_found", $"GameObject not found: {targetId}", "id", targetId);
            }

            var methods = TypeCache.GetMethodsWithAttribute<MenuItem>();

            // 1周目: validate の対があるパスを集める。
            // **照合は大文字小文字を区別する**（F5）。Unity自身がそうなので、
            // ここで寛容にすると「対がある」と嘘をつくことになる
            var validatePaths = new HashSet<string>(StringComparer.Ordinal);
            foreach (MethodInfo m in methods)
            {
                foreach (MenuItem a in m.GetCustomAttributes<MenuItem>())
                {
                    if (a.validate) validatePaths.Add(StripMenuHotkey(a.menuItem));
                }
            }

            // 2周目: 一覧を作る
            var entries = new List<MenuItemEntry>();
            var excluded = new List<ExcludedMenuItem>();
            var seen = new HashSet<string>(StringComparer.Ordinal);
            var strippedSamples = new List<string>();
            int scanned = 0;
            int hotkeyStripped = 0;

            foreach (MethodInfo m in methods)
            {
                foreach (MenuItem a in m.GetCustomAttributes<MenuItem>())
                {
                    scanned++;

                    string raw = a.menuItem ?? "";
                    string path = StripMenuHotkey(raw);
                    if (path != raw)
                    {
                        hotkeyStripped++;
                        // 剥がし規則が効きすぎていないかを外から見るための標本。
                        // このプロジェクトでは剥がした37件が全部Unity本体側で
                        // 一覧に残らなかったため、実行で裏を取る機会が無かった
                        if (strippedSamples.Count < 5) strippedSamples.Add($"{raw} -> {path}");
                    }

                    string asm = DeclaringAssemblyName(m);
                    string reason = MenuExclusionReason(a, path, asm);

                    if (reason == null && !seen.Add(path))
                    {
                        // 同じパスに本体が2つ。先に見つけた方を使う
                        reason = "duplicate";
                    }

                    if (reason != null)
                    {
                        excluded.Add(new ExcludedMenuItem { path = path, assembly = asm, reason = reason });
                        continue;
                    }

                    entries.Add(new MenuItemEntry
                    {
                        path = path,
                        rawPath = raw,
                        label = MenuLabelOf(path),
                        group = MenuGroupOf(path),
                        assembly = asm,
                        method = DeclaringMethodName(m),
                        hasValidate = validatePaths.Contains(path),
                        takesMenuCommand = TakesMenuCommand(m),
                        priority = a.priority,
                        enabled = false,
                        checkedNow = false,
                    });
                }
            }

            // enabled / checked は Selection を立てた**後**に測る（D9'）。
            // validate 関数は他人のコードなので、1件が投げても一覧全体を落とさない
            var sw = System.Diagnostics.Stopwatch.StartNew();
            using (new SelectionScope(target))
            {
                foreach (MenuItemEntry e in entries)
                {
                    try { e.enabled = Menu.GetEnabled(e.path); }
                    catch (Exception ex)
                    {
                        e.enabled = false;
                        Debug.LogWarning($"[UnibridgeTools] Menu.GetEnabled が失敗しました: {e.path} ({ex.Message})");
                    }
                    try { e.checkedNow = Menu.GetChecked(e.path); }
                    catch { e.checkedNow = false; }
                }
            }
            sw.Stop();

            entries.Sort((a, b) => string.Compare(a.path, b.path, StringComparison.Ordinal));
            excluded.Sort((a, b) => string.Compare(a.path, b.path, StringComparison.Ordinal));

            var catalog = new MenuItemCatalog
            {
                ok = true,
                items = entries.ToArray(),
                excluded = excluded.ToArray(),
                totalScanned = scanned,
                targetId = targetId ?? "",
                targetName = target != null ? target.name : "",
                scenePath = scenePath,
                mode = CurrentEditorMode(),
                checkedStateReliable = MenuCheckedStateReliable(),
                enabledProbeMs = (int)sw.ElapsedMilliseconds,
                hotkeyStripped = hotkeyStripped,
            };

            WriteResultJson("menu-items.json", JsonUtility.ToJson(catalog, true));

            string breakdown = string.Join(", ", excluded
                .GroupBy(e => e.reason)
                .OrderByDescending(g => g.Count())
                .Select(g => $"{g.Key}={g.Count()}"));
            Debug.Log($"[UnibridgeTools] メニュー項目: {entries.Count}件"
                      + $"（走査{scanned}件 / 除外{excluded.Count}件: {breakdown}）"
                      + $" enabled={entries.Count(e => e.enabled)}"
                      + $" ホットキー剥がし={hotkeyStripped}件 / GetEnabled {sw.ElapsedMilliseconds}ms");

            if (strippedSamples.Count > 0)
                Debug.Log("[UnibridgeTools] ホットキーの剥がし例: " + string.Join(" | ", strippedSamples));

            // **パスを作り損ねたことに気づくための検査。**
            // validate の対が無い項目は必ず enabled になる（Unityは対が無ければ
            // 常に有効として扱う）。にもかかわらず false なら、それは
            // 「Unityがそのパスを知らない」＝こちらの作ったパスが間違っている合図
            var badPaths = entries.Where(e => !e.enabled && !e.hasValidate).Select(e => e.path).ToArray();
            if (badPaths.Length > 0)
                Debug.LogWarning($"[UnibridgeTools] パスをUnityが認識していない可能性のある項目が{badPaths.Length}件あります: "
                                 + string.Join(" | ", badPaths.Take(10)));
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] ListMenuItems failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    /// <summary>一覧から落とす理由。落とさないならnull</summary>
    private static string MenuExclusionReason(MenuItem attr, string path, string asmName)
    {
        // validate 関数そのもの。項目ではないので一覧には出さない（対の有無は別に持つ）
        if (attr.validate) return "validate";

        // `CONTEXT/…` は対象を `MenuCommand` で受け取る作りで、
        // `ExecuteMenuItem` からは対象を渡せない。しかも**対象が無くても True を返す**（F4）。
        // 残すと「成功した」と嘘を報告することになる
        if (path.StartsWith("CONTEXT/", StringComparison.Ordinal)) return "context-menu";

        // Unity内部用。人が押すものではない
        if (path.StartsWith("internal:", StringComparison.Ordinal)) return "internal";

        // Projectウィンドウの選択が前提。unibridgeにその選択という概念が無い
        if (path.StartsWith("Assets/", StringComparison.Ordinal)) return "project-window";

        // Unity本体の機能。`File/Exit` や `Assets/Reimport All` を一覧に出さない。
        // **アセンブリ名の接頭辞で判定する**ので、ここにもツール名は出てこない。
        // `Unity.*`（TextMeshPro等のパッケージ）は本体ではないので落とさない
        if (asmName.StartsWith("UnityEditor", StringComparison.Ordinal)
            || asmName.StartsWith("UnityEngine", StringComparison.Ordinal)) return "editor-builtin";

        return null;
    }

    // =========================================================================
    // 実行
    // =========================================================================

    [Serializable]
    private class MenuRunLogEntry
    {
        /// <summary>Error / Exception / Assert / Warning</summary>
        public string type;
        public string message;
        public string stackTrace;
    }

    [Serializable]
    private class SceneRootRef
    {
        public string id;
        public string name;
    }

    [Serializable]
    private class MenuRunResult
    {
        public bool ok;
        public string menuPath;
        public string method;
        /// <summary>"execute-menu-item" または "method-invoke"（D8'）</summary>
        public string invocation;
        /// <summary>
        /// `ExecuteMenuItem` の戻り値（D28'）。**成功を意味しない**（F4）。
        /// 分かるのは「メニュー項目を叩けたか」だけ。
        /// 直呼び（`method-invoke`）の場合は「例外で終わらなかったか」を表す
        /// </summary>
        public bool returnValue;
        public int elapsedMs;
        public string scenePath;
        public string targetId;
        public string targetName;
        public string mode;

        /// <summary>実行で**増えた**シーンのルート（F3）。保存はしていない</summary>
        public SceneRootRef[] addedSceneRoots;
        public SceneRootRef[] removedSceneRoots;
        /// <summary>
        /// `Assets` 配下に増えたもの（F3。孤児になりうる生成物）。
        /// ★**2026-08-25に直下から再帰に広げた**（F48）。多いときは
        /// `ObservationLimit` 件で切り、実数は `createdAssetsTotal` に入る
        /// </summary>
        public string[] createdAssets;
        public string[] deletedAssets;
        /// <summary>切り詰める前の実数。配列の長さと違えば「まだある」</summary>
        public int createdAssetsTotal;
        public int deletedAssetsTotal;

        /// <summary>
        /// ★**`Assets` の外**（`ProjectSettings` / `Packages`）で増減したもの（F48）。
        /// **申告の判定には混ぜない**（`writes` の語彙に天井が無いため。F47-1）。
        /// 判定はしないが、起きたことは隠さない
        /// </summary>
        public string[] createdOutside;
        public string[] deletedOutside;
        public int createdOutsideTotal;
        public int deletedOutsideTotal;

        public MenuRunLogEntry[] errors;
        public MenuRunLogEntry[] warnings;
        /// <summary>実行中に Error / Exception が出たか。`returnValue` とは独立（F4）</summary>
        public bool hadErrors;

        /// <summary>
        /// bake後も False のことがある（F3）。**「何も起きなかった」の根拠にはならない。**
        /// 判断材料としてではなく、Unityがそう言っているという事実として載せる
        /// </summary>
        public bool sceneDirty;

        /// <summary>実行でPlay Modeに入ったか。入られると以降の編集は保存されない（D22）</summary>
        public bool playModeEntered;

        public bool checkedBefore;
        public bool checkedAfter;
        public bool checkedStateReliable;

        /// <summary>"" / menu_disabled / menu_not_executed / menu_threw / domain_reload</summary>
        public string failureCode;
        public string failureMessage;
    }

    /// <summary>
    /// 実行中であることの印（D30）。**ドメインリロードを跨いで残る。**
    /// 残っていたら「前回の実行はリロードで中断された」と分かる。
    /// これが無いと、D20のリトライ対象（一時的な失敗）と区別が付かない。
    /// </summary>
    private const string MenuRunSessionKey = "Unibridge.MenuRunInFlight";

    /// <summary>
    /// 結果を出力ディレクトリへ固定名で置く（backendが名前で読む）。
    /// メニュー系だけでなく `UnibridgeWindows.cs` からも使う共通の置き場
    /// </summary>
    private static void WriteResultJson(string fileName, string json)
    {
        string dir = System.Environment.GetEnvironmentVariable("UNIBRIDGE_SCREENSHOT_DIR")
                     ?? Path.Combine(Path.GetTempPath(), "unibridge", "screenshots");
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, fileName), json);
    }

    private static void WriteMenuRunResult(MenuRunResult result)
    {
        result.addedSceneRoots = result.addedSceneRoots ?? new SceneRootRef[0];
        result.removedSceneRoots = result.removedSceneRoots ?? new SceneRootRef[0];
        result.createdAssets = result.createdAssets ?? new string[0];
        result.deletedAssets = result.deletedAssets ?? new string[0];
        result.createdOutside = result.createdOutside ?? new string[0];
        result.deletedOutside = result.deletedOutside ?? new string[0];
        result.errors = result.errors ?? new MenuRunLogEntry[0];
        result.warnings = result.warnings ?? new MenuRunLogEntry[0];
        WriteResultJson("menu-run.json", JsonUtility.ToJson(result, true));
    }

    /// <summary>
    /// パスから**本体の**メソッドを引く（validate ではない方）。
    /// 見つからなければ null。照合は大文字小文字を区別する（F5）
    /// </summary>
    private static MethodInfo FindMenuMethod(string path)
    {
        foreach (MethodInfo m in TypeCache.GetMethodsWithAttribute<MenuItem>())
        {
            foreach (MenuItem a in m.GetCustomAttributes<MenuItem>())
            {
                if (a.validate) continue;
                if (string.Equals(StripMenuHotkey(a.menuItem ?? ""), path, StringComparison.Ordinal))
                    return m;
            }
        }
        return null;
    }

    /// <summary>
    /// シーンのルートの顔ぶれ。**名前ではなく InstanceID で控える。**
    /// 同名のルートは普通にありうるし、実行結果が既存と同名になることもある
    /// （bakeの生成物は元と1文字違いなので、名前で突き合わせると取り違えやすい）
    /// </summary>
    private static Dictionary<int, string> SnapshotSceneRoots()
    {
        var roots = new Dictionary<int, string>();
        var scene = EditorSceneManager.GetActiveScene();
        if (!scene.IsValid()) return roots;

        foreach (GameObject go in scene.GetRootGameObjects())
        {
            roots[go.GetInstanceID()] = go.name;
        }
        return roots;
    }

    /// <summary>
    /// 観測した顔ぶれを結果に載せるときの上限。
    ///
    /// ★**全部載せない。** bakeのような処理は `Assets/` の下に数百件作ることがあり、
    ///   そのまま並べると結果のJSONも画面のリストも読めなくなる。
    ///   **件数（`*Total`）は別に持つ**ので、切り詰めたことは隠れない
    /// </summary>
    private const int ObservationLimit = 200;

    private static string[] Capped(IEnumerable<string> all)
    {
        return all.OrderBy(s => s, StringComparer.Ordinal).Take(ObservationLimit).ToArray();
    }

    /// <summary>
    /// あるフォルダ配下の顔ぶれを**再帰で**拾う。`.meta` は数えない
    /// （本体と1対1で増えるだけなので、数えると件数が倍になるだけ）。
    ///
    /// フォルダ自体も入れる（`GetFiles` ではなく `GetFileSystemEntries`）。
    /// 空のフォルダが増えた場合、中身が無いので `GetFiles` では見えない。
    /// </summary>
    private static void CollectInto(HashSet<string> set, string root)
    {
        if (!Directory.Exists(root)) return;
        foreach (string entry in Directory.GetFileSystemEntries(root, "*", SearchOption.AllDirectories))
        {
            if (entry.EndsWith(".meta", StringComparison.OrdinalIgnoreCase)) continue;
            // Windowsの `\` を混ぜない。backendとfrontendはこの文字列をそのまま出す
            set.Add(entry.Replace('\\', '/'));
        }
    }

    /// <summary>
    /// `Assets` 配下の顔ぶれ。★**2026-08-25に直下から再帰に広げた**（F44-5 / F48）。
    ///
    /// 直下しか見ていなかったので、**既にあるフォルダの中に**書かれたものが
    /// まったく見えなかった。新しいフォルダを作る処理は直下に現れるので拾えていたが、
    /// `Assets/ZZZ_GeneratedAssets/` が既に在る状態での2回目以降は素通りしていた。
    /// </summary>
    private static HashSet<string> SnapshotAssets()
    {
        var set = new HashSet<string>(StringComparer.Ordinal);
        CollectInto(set, "Assets");
        return set;
    }

    /// <summary>
    /// ★**`Assets` の外**（`ProjectSettings` と `Packages`）の顔ぶれ。
    ///
    /// **申告（`writes`）の判定には混ぜない。** `writes` の語彙は
    /// `none` / `scene` / `assets` の3つで `assets` が天井なので、ここの変化を
    /// 判定に混ぜても「申告超え」にはなりようがない（F47-1）。
    /// かといって語彙を増やすと「`ProjectSettings` を書き換えると約束するレシピ」
    /// という、意味があるとは思えないものを作ることになる。
    /// **だから観測としてだけ出す**——判定はしないが、起きたことは隠さない。
    ///
    /// 実際、L4の実測の後に `ProjectSettings/` に差分が残っていた（F44-5）。
    /// 中身はUnityが既定値を書き直しただけだったが、**それが分かったのは
    /// `git status` を見たからで、unibridgeは何も言っていなかった**。
    /// </summary>
    private static HashSet<string> SnapshotOutsideAssets()
    {
        var set = new HashSet<string>(StringComparer.Ordinal);
        CollectInto(set, "ProjectSettings");
        CollectInto(set, "Packages");
        return set;
    }

    // -------------------------------------------------------------------------
    // メニュー項目を実行する
    // 呼び出し: -executeMethod UnibridgeTools.RunMenuItem
    //           [-scenePath Assets/Scene/foo.unity] -menuPath "Tools/…"
    //           -expectedMethod "Namespace.Type.Method" [-targetId <GlobalObjectId>]
    //
    // 【重要】**実行・観測・後始末をこの1リクエストの中で完結させる**（F3）。
    // 実行結果はシーンに出るが `isDirty` は False のままで、次に誰かが
    // `OpenScene` を呼ぶと警告もログも無しに消える。「実行するリクエスト」と
    // 「結果を見るリクエスト」を分けると、2手目で見るものが無くなる。
    //
    // 断られた場合も**操作としては完了**（ok=false + failureCode）。
    // 落ちたのか断られたのかを backend が区別できるようにするため。
    // -------------------------------------------------------------------------
    public static void RunMenuItem()
    {
        string menuPath = GetArg("-menuPath");
        var runLogs = new List<MenuRunLogEntry>();
        Application.LogCallback captureRunLog = null;

        try
        {
            string expectedMethod = GetArg("-expectedMethod");
            string targetId = GetArg("-targetId");

            if (string.IsNullOrEmpty(menuPath) || string.IsNullOrEmpty(expectedMethod))
            {
                Debug.LogError("[UnibridgeTools] -menuPath / -expectedMethod not specified");
                Done(1);
                return;
            }

            TryLoadScene(out string loadedScene);
            string scenePath = loadedScene ?? EditorSceneManager.GetActiveScene().path;

            GameObject target = null;
            if (!string.IsNullOrEmpty(targetId))
            {
                if (!GlobalObjectId.TryParse(targetId, out GlobalObjectId gid))
                    throw new UnibridgeError("menus.invalid_object_id", $"Invalid GlobalObjectId: {targetId}", "id", targetId);
                target = GlobalObjectId.GlobalObjectIdentifierToObjectSlow(gid) as GameObject;
                if (target == null)
                    throw new UnibridgeError("menus.gameobject_not_found", $"GameObject not found: {targetId}", "id", targetId);
            }

            // 画面の一覧を作った時と同じものを指しているか（D24と同じ考え方）。
            // メニューはパッケージの更新で中身が入れ替わるので、パス一致だけでは
            // 「同じ名前の別の処理」を実行してしまう
            MethodInfo method = FindMenuMethod(menuPath);
            if (method == null)
                throw new Exception($"stale_view: menu item not found: {menuPath}");

            string actualMethod = DeclaringMethodName(method);
            if (!string.Equals(actualMethod, expectedMethod, StringComparison.Ordinal))
                throw new Exception(
                    $"stale_view: {menuPath} was expected to be {expectedMethod}"
                    + $" but is now {actualMethod}. Reload the list.");

            bool viaMenuCommand = TakesMenuCommand(method);
            bool playModeBefore = EditorApplication.isPlaying || EditorApplication.isPlayingOrWillChangePlaymode;

            Dictionary<int, string> rootsBefore = SnapshotSceneRoots();
            HashSet<string> assetsBefore = SnapshotAssets();
            HashSet<string> outsideBefore = SnapshotOutsideAssets();

            bool returnValue = false;
            bool checkedBefore = false;
            bool checkedAfter = false;
            string thrownMessage = null;
            var sw = System.Diagnostics.Stopwatch.StartNew();

            using (new SelectionScope(target))
            {
                // validate は Selection を読む（D9'）ので、立てた後で聞く
                bool enabled;
                try { enabled = Menu.GetEnabled(menuPath); }
                catch (Exception ex)
                {
                    throw new Exception($"Checking whether {menuPath} can run failed: {ex.Message}");
                }

                if (!enabled)
                {
                    sw.Stop();
                    WriteMenuRunResult(new MenuRunResult
                    {
                        ok = false,
                        menuPath = menuPath,
                        method = actualMethod,
                        invocation = viaMenuCommand ? "method-invoke" : "execute-menu-item",
                        returnValue = false,
                        elapsedMs = (int)sw.ElapsedMilliseconds,
                        scenePath = scenePath,
                        targetId = targetId ?? "",
                        targetName = target != null ? target.name : "",
                        mode = CurrentEditorMode(),
                        sceneDirty = EditorSceneManager.GetActiveScene().isDirty,
                        checkedStateReliable = MenuCheckedStateReliable(),
                        failureCode = "menu_disabled",
                        failureMessage = $"{menuPath} cannot run with the current selection",
                    });
                    Debug.LogWarning($"[UnibridgeTools] {menuPath} は今の選択では実行できません"
                                     + $"（対象: {(target != null ? target.name : "なし")}）");
                    Done(0);
                    return;
                }

                try { checkedBefore = Menu.GetChecked(menuPath); } catch { }

                // 実行中のログを別に捕まえる（D28'）。**戻り値は当てにならない**ので、
                // これをしないと例外が3件出ていても「成功」と報告することになる（F4）
                captureRunLog = (condition, stackTrace, type) =>
                {
                    if (type != LogType.Error && type != LogType.Exception
                        && type != LogType.Assert && type != LogType.Warning) return;
                    if (runLogs.Count >= 200) return;
                    runLogs.Add(new MenuRunLogEntry
                    {
                        type = type.ToString(),
                        message = condition ?? "",
                        stackTrace = stackTrace ?? "",
                    });
                };
                Application.logMessageReceived += captureRunLog;

                // 中断の印（D30）。リロードで戻ってこなかった場合、次の起動でこれが残る
                SessionState.SetString(MenuRunSessionKey, menuPath);

                try
                {
                    if (viaMenuCommand)
                    {
                        // `ExecuteMenuItem` では context が渡らない（D8'）。
                        // 引数の形が `(MenuCommand)` のものは直接呼ぶ
                        method.Invoke(null, new object[] { new MenuCommand(target) });
                        returnValue = true;
                    }

                    else
                    {
                        returnValue = EditorApplication.ExecuteMenuItem(menuPath);
                    }
                }
                catch (TargetInvocationException tie)
                {
                    // 直呼びの場合だけ例外が素通しで返ってくる。中身の方を見せる。
                    //
                    // **これを「実行されなかった」と言ってはいけない。**
                    // 実際には呼ばれていて、処理の途中で落ちている。実測（F19-4）では
                    // 対象が想定と違ったツールが「エラーを画面に出そうとして」
                    // batchmodeで `EditorStyles` を触り、そこで落ちた。
                    // 「呼べなかった」と「呼んだが落ちた」は、次にやることが違う
                    Exception inner = tie.InnerException ?? tie;
                    thrownMessage = inner.Message;
                    runLogs.Add(new MenuRunLogEntry
                    {
                        type = "Exception",
                        message = inner.Message,
                        stackTrace = inner.StackTrace ?? "",
                    });
                }
                finally
                {
                    SessionState.SetString(MenuRunSessionKey, "");
                    Application.logMessageReceived -= captureRunLog;
                    captureRunLog = null;
                }

                try { checkedAfter = Menu.GetChecked(menuPath); } catch { }
            }
            sw.Stop();

            Dictionary<int, string> rootsAfter = SnapshotSceneRoots();
            HashSet<string> assetsAfter = SnapshotAssets();
            HashSet<string> outsideAfter = SnapshotOutsideAssets();

            var scene = EditorSceneManager.GetActiveScene();
            var added = new List<SceneRootRef>();
            if (scene.IsValid())
            {
                foreach (GameObject go in scene.GetRootGameObjects())
                {
                    if (rootsBefore.ContainsKey(go.GetInstanceID())) continue;
                    added.Add(new SceneRootRef
                    {
                        id = GlobalObjectId.GetGlobalObjectIdSlow(go).ToString(),
                        name = go.name,
                    });
                }
            }
            SceneRootRef[] removed = rootsBefore
                .Where(kv => !rootsAfter.ContainsKey(kv.Key))
                .Select(kv => new SceneRootRef { id = "", name = kv.Value })
                .ToArray();

            var errors = runLogs.Where(l => l.type != "Warning").ToArray();
            var warnings = runLogs.Where(l => l.type == "Warning").ToArray();
            bool playModeAfter = EditorApplication.isPlaying || EditorApplication.isPlayingOrWillChangePlaymode;

            var result = new MenuRunResult
            {
                ok = true,
                menuPath = menuPath,
                method = actualMethod,
                invocation = viaMenuCommand ? "method-invoke" : "execute-menu-item",
                returnValue = returnValue,
                elapsedMs = (int)sw.ElapsedMilliseconds,
                scenePath = scenePath,
                targetId = targetId ?? "",
                targetName = target != null ? target.name : "",
                mode = CurrentEditorMode(),
                addedSceneRoots = added.ToArray(),
                removedSceneRoots = removed,
                createdAssets = Capped(assetsAfter.Except(assetsBefore)),
                deletedAssets = Capped(assetsBefore.Except(assetsAfter)),
                createdAssetsTotal = assetsAfter.Except(assetsBefore).Count(),
                deletedAssetsTotal = assetsBefore.Except(assetsAfter).Count(),
                createdOutside = Capped(outsideAfter.Except(outsideBefore)),
                deletedOutside = Capped(outsideBefore.Except(outsideAfter)),
                createdOutsideTotal = outsideAfter.Except(outsideBefore).Count(),
                deletedOutsideTotal = outsideBefore.Except(outsideAfter).Count(),
                errors = errors,
                warnings = warnings,
                hadErrors = errors.Length > 0,
                sceneDirty = scene.IsValid() && scene.isDirty,
                playModeEntered = playModeAfter && !playModeBefore,
                checkedBefore = checkedBefore,
                checkedAfter = checkedAfter,
                checkedStateReliable = MenuCheckedStateReliable(),
                failureCode = "",
                failureMessage = "",
            };

            if (thrownMessage != null)
            {
                // 呼べたが、処理の途中で落ちた
                result.ok = false;
                result.returnValue = false;
                result.failureCode = "menu_threw";
                result.failureMessage = $"{menuPath} failed partway: {thrownMessage}";
            }
            else if (!returnValue)
            {
                // `ExecuteMenuItem` が false。ここで確定するのは「叩けなかった」だけ（F4）。
                // 中身が成功したかどうかは true でも分からないので、errors[] を見てもらう
                result.ok = false;
                result.failureCode = "menu_not_executed";
                result.failureMessage = $"{menuPath} was not run";
            }

            WriteMenuRunResult(result);

            Debug.Log($"[UnibridgeTools] {menuPath} を実行しました"
                      + $"（{result.invocation} / 戻り値={returnValue} / {sw.ElapsedMilliseconds}ms）"
                      + $" 増えたルート={result.addedSceneRoots.Length}"
                      + $" 増えたAssets={result.createdAssetsTotal}"
                      + $" Assets外の増減={result.createdOutsideTotal + result.deletedOutsideTotal}"
                      + $" エラー={errors.Length} 警告={warnings.Length}");

            // ★**`Assets` の外に手が入ったら言う**（F48）。申告の判定には混ぜないが、
            //   黙っていると `git status` を見るまで誰も気づかない（F44-5で実際にそうなった）
            if (result.createdOutsideTotal + result.deletedOutsideTotal > 0)
                Debug.LogWarning("[UnibridgeTools] Assets の外にも変化がありました（"
                                 + string.Join(", ", result.createdOutside.Concat(result.deletedOutside).Take(5))
                                 + (result.createdOutsideTotal + result.deletedOutsideTotal > 5 ? " ほか" : "")
                                 + "）。**申告の判定には含めていません**が、"
                                 + "元に戻すかは git で確かめてください");

            if (result.playModeEntered)
                Debug.LogWarning("[UnibridgeTools] このメニューはPlay Modeに入りました。"
                                 + "以降の編集は保存されません。Play を止めてください（PlayControl の stop）");

            if (result.addedSceneRoots.Length > 0)
                Debug.LogWarning("[UnibridgeTools] シーンに "
                                 + string.Join(", ", result.addedSceneRoots.Select(r => r.name))
                                 + " が増えました。**保存はしていません**。"
                                 + "別のシーンを開くと消えます");
        }
        catch (Exception e)
        {
            if (captureRunLog != null) Application.logMessageReceived -= captureRunLog;
            SessionState.SetString(MenuRunSessionKey, "");
            Debug.LogError($"[UnibridgeTools] RunMenuItem failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    /// <summary>
    /// 前回のメニュー実行がドメインリロードで中断されていたら記録する（D30）。
    ///
    /// メニュー項目の中にはスクリプトを書き換えるものがあり、その場合Unityは
    /// 実行の途中でドメインをリロードする。呼び出し側から見ると「返事が来ない」
    /// だけなので、**D20のリトライ対象（一時的な失敗）と見分けが付かない**。
    /// 印が残っていれば、リトライではなく結果の確認が要ると分かる。
    /// </summary>
    [InitializeOnLoadMethod]
    private static void ReportInterruptedMenuRun()
    {
        string inFlight = SessionState.GetString(MenuRunSessionKey, "");
        if (string.IsNullOrEmpty(inFlight)) return;
        SessionState.SetString(MenuRunSessionKey, "");

        Debug.LogWarning($"[UnibridgeTools] 前回のメニュー実行はドメインリロードで中断されました: {inFlight}。"
                         + "実行自体は完了している可能性があります。再実行の前に結果を確認してください");

        try
        {
            WriteMenuRunResult(new MenuRunResult
            {
                ok = false,
                menuPath = inFlight,
                method = "",
                invocation = "",
                returnValue = false,
                mode = CurrentEditorMode(),
                checkedStateReliable = MenuCheckedStateReliable(),
                failureCode = "domain_reload",
                failureMessage = $"A script reload interrupted {inFlight} while it was running",
            });
        }
        catch (Exception e)
        {
            Debug.LogWarning($"[UnibridgeTools] 中断の記録に失敗しました: {e.Message}");
        }
    }
}
