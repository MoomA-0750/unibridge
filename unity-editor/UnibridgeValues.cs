using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEngine;
using UnityEditor;
using UnityEditor.SceneManagement;

// ---------------------------------------------------------------------------
// 値を読む・変える（Claude パネルの返答に埋めるカードと、Claude の道具 set_values が使う）。
//
// 値は「アバターからの道筋・型・プロパティ」で指す（アニメーションの曲線と同じ指し方。
// 例: Body / SkinnedMeshRenderer / blendShape.eye_smile_1）。同じ指し方で2か所を読み書きする:
//   - scene: シーンの今の値（ふだんの顔）。変えるとシーンを保存する
//   - clip:  アニメーション（.anim）の値（表情）。無い曲線は足し、無い .anim は作る
//
// 呼び出し:
//   ReadBindingValues -kind scene|clip -bindingsFile <json> [-clipPath ..] [-avatarId ..] [-scenePath ..]
//   SetBindingValues  -kind scene|clip -bindingsFile <json> [-clipPath ..] [-avatarId ..] [-scenePath ..]
// bindingsFile: {"items":[{"path":"Body","type":"SkinnedMeshRenderer","property":"blendShape.x","value":50,"remove":false}]}
//
// 結果は1行: [UnibridgeValues] result {"avatar":"..","items":[{"exists":true,"value":50,"min":0,"max":100,"kind":"float"}]}
// ★シーンの値の変更は Undo に積む（常駐が1回の仕事を Ctrl+Z の1段にする）。.anim の変更も Undo に積む
// ---------------------------------------------------------------------------
public static partial class UnibridgeTools
{
    [Serializable]
    private class BindingItem
    {
        public string path = "";
        public string type = "";
        public string property = "";
        public float value;
        public bool remove;
        /// <summary>material だけ: テクスチャの欄に texture（Assets/...、"" で外す）を差す</summary>
        public bool setTexture;
        public string texture = "";
    }

    [Serializable]
    private class BindingList
    {
        public BindingItem[] items = new BindingItem[0];
    }

    private static BindingList ReadBindingsArg(out string error)
    {
        error = "";
        string file = GetArg("-bindingsFile");
        if (string.IsNullOrEmpty(file) || !File.Exists(file))
        {
            error = "-bindingsFile is required";
            return null;
        }
        var list = JsonUtility.FromJson<BindingList>(File.ReadAllText(file));
        if (list == null || list.items == null || list.items.Length == 0)
        {
            error = "no values";
            return null;
        }
        return list;
    }

    /// <summary>型の名前（SkinnedMeshRenderer・UnityEngine.SkinnedMeshRenderer など）から型を引く。省略はプロパティから決める</summary>
    private static Type ResolveBindingType(string typeName, string property)
    {
        if (string.IsNullOrEmpty(typeName))
        {
            if (property.StartsWith("blendShape.")) return typeof(SkinnedMeshRenderer);
            if (property == "m_IsActive") return typeof(GameObject);
            if (property.StartsWith("m_LocalPosition.") || property.StartsWith("m_LocalScale.")) return typeof(Transform);
            return null;
        }
        if (typeName == "GameObject") return typeof(GameObject);
        if (typeName == "Material") return typeof(Material);
        // ★値を1つ引くたびに全部のアセンブリの型を舐めていた。引いた結果（見つからなかったことも）を控える
        //   （2026-11-15。コンパイルし直すと static ごと消えるので、古い型が残ることはない）
        if (bindingTypeCache.TryGetValue(typeName, out Type cached)) return cached;
        Type t = typeof(Component).Assembly.GetType("UnityEngine." + typeName);
        if (t == null)
        {
            foreach (var asm in AppDomain.CurrentDomain.GetAssemblies())
            {
                Type[] types;
                try { types = asm.GetTypes(); } catch (Exception) { continue; }
                foreach (var x in types)
                {
                    if ((x.Name == typeName || x.FullName == typeName) && (typeof(Component).IsAssignableFrom(x) || x == typeof(GameObject)))
                    {
                        t = x;
                        break;
                    }
                }
                if (t != null) break;
            }
        }
        bindingTypeCache[typeName] = t;
        return t;
    }
    private static readonly Dictionary<string, Type> bindingTypeCache = new Dictionary<string, Type>();

    /// <summary>
    /// 値を Modular Avatar が上書きしているものの一覧（ビルドと NDMF のプレビューで、シーンの値の代わりに使われる）。
    /// 鍵は「アバターからの道筋|プロパティ」（blendShape.名前 か m_IsActive）。
    /// ★素体のシェイプキーを書いても、衣装の Shape Changer が同じシェイプキーを決めていれば見た目は変わらない。
    ///   Claude は「書いたのに変わらない」を古い絵のせいと取り違えていた（2026-11-13、tofu の salt-avatar）。
    ///   読むのは Shape Changer（シェイプキー）と Object Toggle（表示）。型は名前で探す
    ///   （MA を参照しない。入っていないプロジェクトでもコンパイルが通る）
    /// </summary>
    private static Dictionary<string, string> ModularAvatarControls(GameObject root)
    {
        var map = new Dictionary<string, List<string>>();
        void Add(string key, string what)
        {
            if (!map.TryGetValue(key, out var l)) map[key] = l = new List<string>();
            if (!l.Contains(what)) l.Add(what);
        }
        foreach (var mb in root.GetComponentsInChildren<MonoBehaviour>(true))
        {
            if (mb == null) continue;
            string tn = mb.GetType().Name;
            bool changer = tn == "ModularAvatarShapeChanger";
            bool toggle = tn == "ModularAvatarObjectToggle";
            if (!changer && !toggle) continue;
            var so = new SerializedObject(mb);
            SerializedProperty list = so.FindProperty(changer ? "m_shapes" : "m_objects");
            if (list == null || !list.isArray) continue;
            string where = AnimationUtility.CalculateTransformPath(mb.transform, root.transform);
            string on = mb.gameObject.activeInHierarchy && mb.enabled ? "active" : "inactive; applies when it is turned on";
            for (int i = 0; i < list.arraySize; i++)
            {
                SerializedProperty el = list.GetArrayElementAtIndex(i);
                string refPath = el.FindPropertyRelative("Object.referencePath")?.stringValue ?? "";
                if (changer)
                {
                    string name = el.FindPropertyRelative("ShapeName")?.stringValue ?? "";
                    int type = el.FindPropertyRelative("ChangeType")?.intValue ?? 0;
                    float value = el.FindPropertyRelative("Value")?.floatValue ?? 0f;
                    Add($"{refPath}|blendShape.{name}", $"Modular Avatar Shape Changer on {where} ({(type == 0 ? "Delete" : $"Set {value}")}, {on})");
                }
                else
                {
                    bool active = el.FindPropertyRelative("Active")?.boolValue ?? false;
                    Add($"{refPath}|m_IsActive", $"Modular Avatar Object Toggle on {where} (turns it {(active ? "on" : "off")}, {on})");
                }
            }
        }
        return map.ToDictionary(kv => kv.Key, kv => string.Join("; ", kv.Value));
    }

    /// <summary>値の JSON に、MA が上書きしていることを添える</summary>
    private static string WithControl(string json, Dictionary<string, string> controls, BindingItem it)
    {
        if (!controls.TryGetValue($"{it.path ?? ""}|{it.property}", out string by)) return json;
        return json.Substring(0, json.Length - 1) + $",\"controlledBy\":\"{EscapeJson(by)}\"}}";
    }

    private static string ValueJson(bool exists, float value, string kind, float? min, float? max, string error = null)
    {
        var c = System.Globalization.CultureInfo.InvariantCulture;
        string s = $"{{\"exists\":{(exists ? "true" : "false")},\"value\":{value.ToString("R", c)},\"kind\":\"{kind}\"";
        if (min.HasValue) s += $",\"min\":{min.Value.ToString("R", c)}";
        if (max.HasValue) s += $",\"max\":{max.Value.ToString("R", c)}";
        if (error != null) s += $",\"error\":\"{EscapeJson(error)}\"";
        return s + "}";
    }

    /// <summary>オン/オフの値か（スライダーではなく切り替えで出す）</summary>
    private static bool IsToggleProperty(string property) => property == "m_IsActive" || property == "m_Enabled";

    private static float? MinFor(string property)
    {
        if (property.StartsWith("blendShape.") || IsToggleProperty(property)) return 0f;
        if (IsHsvg(property, out char c)) return c == 'x' ? -0.5f : c == 'w' ? 0.01f : 0f;
        if (IsColorChannel(property)) return 0f;
        return null;
    }

    private static float? MaxFor(string property)
    {
        if (property.StartsWith("blendShape.")) return 100f;
        if (IsToggleProperty(property)) return 1f;
        if (IsHsvg(property, out char c)) return c == 'x' ? 0.5f : 2f;
        if (IsColorChannel(property)) return 1f;
        return null;
    }

    /// <summary>lilToon の色の調整（_MainTexHSVG・_Main2ndTexHSVG など。x=色相, y=彩度, z=明度, w=ガンマ）</summary>
    private static bool IsHsvg(string property, out char component)
    {
        component = property.Length > 2 ? property[property.Length - 1] : ' ';
        return property.Contains("HSVG.") && "xyzw".IndexOf(component) >= 0;
    }

    private static bool IsColorChannel(string property) =>
        property.Length > 2 && property[property.Length - 2] == '.' && "rgba".IndexOf(property[property.Length - 1]) >= 0;

    // -------------------------------------------------------------------------
    // マテリアルの値（色の調整のカード）。property は "_Color.r"・"_MainTexHSVG.x"・"_Cutoff" の形。
    // ★色を変える頼みで、Claude が .mat を外で書いて（作った GUID で）Unity に読ませられず、本人が
    //   Unity を起こし直していた。値は Unity で読み書きし、カードで本人が微調整できるようにする（2026-11-13）
    // -------------------------------------------------------------------------

    private static bool TryReadMaterialValue(Material mat, string property, out float value, out string error)
    {
        value = 0f;
        error = null;
        int dot = property.LastIndexOf('.');
        string name = dot > 0 ? property.Substring(0, dot) : property;
        string comp = dot > 0 ? property.Substring(dot + 1) : "";
        if (!mat.HasProperty(name)) { error = $"{mat.name} has no property {name}"; return false; }
        if (comp.Length == 1 && "rgba".Contains(comp) && IsColorProperty(mat, name))
        {
            Color c = mat.GetColor(name);
            value = comp == "r" ? c.r : comp == "g" ? c.g : comp == "b" ? c.b : c.a;
            return true;
        }
        if (comp.Length == 1 && "xyzw".Contains(comp))
        {
            Vector4 v = mat.GetVector(name);
            value = comp == "x" ? v.x : comp == "y" ? v.y : comp == "z" ? v.z : v.w;
            return true;
        }
        if (comp.Length == 0) { value = mat.GetFloat(name); return true; }
        error = $"unknown component {comp}";
        return false;
    }

    private static bool TryWriteMaterialValue(Material mat, string property, float value, out string error)
    {
        error = null;
        int dot = property.LastIndexOf('.');
        string name = dot > 0 ? property.Substring(0, dot) : property;
        string comp = dot > 0 ? property.Substring(dot + 1) : "";
        if (!mat.HasProperty(name)) { error = $"{mat.name} has no property {name}"; return false; }
        if (comp.Length == 1 && "rgba".Contains(comp) && IsColorProperty(mat, name))
        {
            Color c = mat.GetColor(name);
            if (comp == "r") c.r = value; else if (comp == "g") c.g = value; else if (comp == "b") c.b = value; else c.a = value;
            mat.SetColor(name, c);
            return true;
        }
        if (comp.Length == 1 && "xyzw".Contains(comp))
        {
            Vector4 v = mat.GetVector(name);
            if (comp == "x") v.x = value; else if (comp == "y") v.y = value; else if (comp == "z") v.z = value; else v.w = value;
            mat.SetVector(name, v);
            return true;
        }
        if (comp.Length == 0) { mat.SetFloat(name, value); return true; }
        error = $"unknown component {comp}";
        return false;
    }

    private static bool TryWriteMaterialTexture(Material mat, string name, string assetPath, out string error)
    {
        error = null;
        if (!mat.HasProperty(name)) { error = $"{mat.name} has no property {name}"; return false; }
        Shader sh = mat.shader;
        int i = sh != null ? sh.FindPropertyIndex(name) : -1;
        if (i < 0 || sh.GetPropertyType(i) != UnityEngine.Rendering.ShaderPropertyType.Texture)
        {
            error = $"{name} is not a texture slot";
            return false;
        }
        Texture tex = null;
        if (!string.IsNullOrEmpty(assetPath))
        {
            string p = NormalizeAssetPath(assetPath);
            tex = AssetDatabase.LoadAssetAtPath<Texture>(p);
            if (tex == null) { error = $"no texture at {p}"; return false; }
        }
        mat.SetTexture(name, tex);
        return true;
    }

    private static bool IsColorProperty(Material mat, string name)
    {
        Shader sh = mat.shader;
        int i = sh != null ? sh.FindPropertyIndex(name) : -1;
        return i >= 0 && sh.GetPropertyType(i) == UnityEngine.Rendering.ShaderPropertyType.Color;
    }

    private static Material LoadMaterialArg(out string error)
    {
        error = null;
        string path = NormalizeAssetPath(GetArg("-clipPath") ?? "");
        var mat = AssetDatabase.LoadAssetAtPath<Material>(path);
        if (mat == null) error = $"no material at {path}";
        return mat;
    }
    private static string KindFor(string property) => IsToggleProperty(property) ? "bool" : "float";

    public static void ReadBindingValues()
    {
        try
        {
            BindingList list = ReadBindingsArg(out string err);
            if (list == null) { Debug.LogError($"[UnibridgeValues] error {err}"); Done(1); return; }
            string kind = GetArg("-kind") ?? "scene";
            if (kind == "material")
            {
                Material mat = LoadMaterialArg(out string merr);
                if (mat == null) { Debug.LogError($"[UnibridgeValues] error {merr}"); Done(1); return; }
                var mItems = new List<string>();
                foreach (var it in list.items)
                {
                    // テクスチャの欄（_MainTex など）は、差さっているテクスチャのパスを返す。★読めず、Claude が .mat を
                    //   grep してテクスチャの GUID を探していた（2026-11-20 の試験）
                    if (mat.HasProperty(it.property) && mat.shader != null)
                    {
                        int pi = mat.shader.FindPropertyIndex(it.property);
                        if (pi >= 0 && mat.shader.GetPropertyType(pi) == UnityEngine.Rendering.ShaderPropertyType.Texture)
                        {
                            Texture tex = mat.GetTexture(it.property);
                            string texPath = tex != null ? AssetDatabase.GetAssetPath(tex) : "";
                            mItems.Add($"{{\"path\":\"{EscapeJson(it.path)}\",\"property\":\"{EscapeJson(it.property)}\",\"exists\":true,\"value\":{(tex != null ? 1 : 0)},\"kind\":\"texture\",\"texture\":\"{EscapeJson(texPath)}\"}}");
                            continue;
                        }
                    }
                    bool ok = TryReadMaterialValue(mat, it.property, out float v, out string e);
                    string json = ValueJson(ok, v, KindFor(it.property), MinFor(it.property), MaxFor(it.property), ok ? null : e);
                    mItems.Add($"{{\"path\":\"{EscapeJson(it.path)}\",\"property\":\"{EscapeJson(it.property)}\"," + json.Substring(1));
                }
                Debug.Log($"[UnibridgeValues] result {{\"avatar\":\"\",\"items\":[{string.Join(",", mItems)}]}}");
                Done(0);
                return;
            }
            var outItems = new List<string>();
            string avatarName = "";

            if (kind == "clip")
            {
                // ★書く側と同じく区切りを揃える（\ 区切りで来ると読めず、値が無いと返していた。2026-11-15）
                string clipPath = NormalizeAssetPath(GetArg("-clipPath") ?? "");
                var clip = AssetDatabase.LoadAssetAtPath<AnimationClip>(clipPath);
                foreach (var it in list.items)
                {
                    Type t = ResolveBindingType(it.type, it.property);
                    if (t == null) { outItems.Add(ValueJson(false, 0, "float", null, null, "unknown type")); continue; }
                    AnimationCurve curve = clip != null
                        ? AnimationUtility.GetEditorCurve(clip, EditorCurveBinding.FloatCurve(it.path, t, it.property))
                        : null;
                    bool has = curve != null && curve.length > 0;
                    outItems.Add(ValueJson(has, has ? curve.keys[0].value : 0f, KindFor(it.property), MinFor(it.property), MaxFor(it.property)));
                }
            }
            else
            {
                TryLoadScene(out string _);
                GameObject root = ResolveClipAvatar(out string avatarError);
                if (root == null) { Debug.LogError($"[UnibridgeValues] error {avatarError}"); Done(1); return; }
                avatarName = root.name;
                var controls = ModularAvatarControls(root);
                foreach (var it in ExpandAllBlendShapes(root, list.items))
                {
                    bool ok = TryReadSceneValue(root, it, out float v, out string e);
                    string json = WithControl(ValueJson(ok, v, KindFor(it.property), MinFor(it.property), MaxFor(it.property), ok ? null : e), controls, it);
                    // 道筋と名前も返す（blendShape.* を広げると、頼んだ並びと数が変わる）
                    outItems.Add($"{{\"path\":\"{EscapeJson(it.path)}\",\"property\":\"{EscapeJson(it.property)}\"," + json.Substring(1));
                }
            }
            Debug.Log($"[UnibridgeValues] result {{\"avatar\":\"{EscapeJson(avatarName)}\",\"items\":[{string.Join(",", outItems)}]}}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeValues] error {e.Message}");
            Done(1);
            return;
        }
        Done(0);
    }

    public static void SetBindingValues()
    {
        try
        {
            BindingList list = ReadBindingsArg(out string err);
            if (list == null) { Debug.LogError($"[UnibridgeValues] error {err}"); Done(1); return; }
            string kind = GetArg("-kind") ?? "scene";
            if (kind == "material")
            {
                Material mat = LoadMaterialArg(out string merr);
                if (mat == null) { Debug.LogError($"[UnibridgeValues] error {merr}"); Done(1); return; }
                Undo.RecordObject(mat, "Edit material values");
                var mItems = new List<string>();
                bool mFailed = false;
                foreach (var it in list.items)
                {
                    if (it.setTexture)
                    {
                        // テクスチャの欄（lilToon の _Main2ndTex・_Main2ndBlendMask など）
                        bool tok = TryWriteMaterialTexture(mat, it.property, it.texture, out string te);
                        mFailed |= !tok;
                        // 断ったとき（テクスチャの欄でない）は読み返さない。色の欄で GetTexture を呼ぶと Unity の誤りが出る
                        Texture nowTex = tok ? mat.GetTexture(it.property) : null;
                        string nowPath = nowTex != null ? AssetDatabase.GetAssetPath(nowTex) : "";
                        mItems.Add($"{{\"exists\":{(tok ? "true" : "false")},\"value\":{(nowTex != null ? 1 : 0)},\"kind\":\"texture\",\"texture\":\"{EscapeJson(nowPath)}\"" +
                            (tok ? "" : $",\"error\":\"{EscapeJson(te)}\"") + "}");
                        continue;
                    }
                    bool ok = TryWriteMaterialValue(mat, it.property, it.value, out string e);
                    mFailed |= !ok;
                    TryReadMaterialValue(mat, it.property, out float now, out string _);
                    mItems.Add(ValueJson(ok, now, KindFor(it.property), MinFor(it.property), MaxFor(it.property), ok ? null : e));
                }
                EditorUtility.SetDirty(mat);
                AssetDatabase.SaveAssetIfDirty(mat);
                Debug.Log($"[UnibridgeValues] result {{\"avatar\":\"\",\"items\":[{string.Join(",", mItems)}]}}");
                if (mFailed) { Done(1); return; }
                Done(0);
                return;
            }

            if (kind == "clip")
            {
                string clipPath = NormalizeAssetPath(GetArg("-clipPath") ?? "");
                if (!clipPath.StartsWith("Assets/") || !clipPath.EndsWith(".anim"))
                {
                    Debug.LogError("[UnibridgeValues] error clipPath must be Assets/....anim");
                    Done(1);
                    return;
                }
                var clip = AssetDatabase.LoadAssetAtPath<AnimationClip>(clipPath);
                if (clip == null)
                {
                    // 新しい表情: 置き場が無ければ断る（勝手にフォルダを掘らない）
                    string dir = Path.GetDirectoryName(clipPath).Replace('\\', '/');
                    if (!AssetDatabase.IsValidFolder(dir))
                    {
                        Debug.LogError($"[UnibridgeValues] error the folder does not exist: {dir}");
                        Done(1);
                        return;
                    }
                    clip = new AnimationClip { frameRate = 60 };
                    AssetDatabase.CreateAsset(clip, clipPath);
                    Debug.Log($"[UnibridgeValues] created {clipPath}");
                }
                Undo.RecordObject(clip, "Edit animation values");
                var outItems = new List<string>();
                foreach (var it in list.items)
                {
                    Type t = ResolveBindingType(it.type, it.property);
                    if (t == null) { outItems.Add(ValueJson(false, 0, "float", null, null, "unknown type")); continue; }
                    var binding = EditorCurveBinding.FloatCurve(it.path, t, it.property);
                    if (it.remove)
                    {
                        AnimationUtility.SetEditorCurve(clip, binding, null);
                        outItems.Add(ValueJson(false, 0, KindFor(it.property), MinFor(it.property), MaxFor(it.property)));
                        continue;
                    }
                    AnimationCurve curve = AnimationUtility.GetEditorCurve(clip, binding);
                    if (curve != null && curve.length > 0)
                    {
                        // 表情のクリップは同じ値のキーが並んでいる（動かない）。キーの時刻は保って、値だけそろえる
                        Keyframe[] keys = curve.keys;
                        for (int k = 0; k < keys.Length; k++) keys[k].value = it.value;
                        curve.keys = keys;
                    }
                    else
                    {
                        float end = clip.length > 0f ? clip.length : 1f / Mathf.Max(1f, clip.frameRate);
                        curve = new AnimationCurve(new Keyframe(0f, it.value), new Keyframe(end, it.value));
                    }
                    AnimationUtility.SetEditorCurve(clip, binding, curve);
                    outItems.Add(ValueJson(true, it.value, KindFor(it.property), MinFor(it.property), MaxFor(it.property)));
                }
                EditorUtility.SetDirty(clip);
                AssetDatabase.SaveAssetIfDirty(clip);
                Debug.Log($"[UnibridgeValues] result {{\"avatar\":\"\",\"items\":[{string.Join(",", outItems)}]}}");
            }
            else
            {
                TryLoadScene(out string _);
                GameObject root = ResolveClipAvatar(out string avatarError);
                if (root == null) { Debug.LogError($"[UnibridgeValues] error {avatarError}"); Done(1); return; }
                var outItems = new List<string>();
                var controls = ModularAvatarControls(root);
                bool anyFailed = false;
                // ★1件でも失敗したら保存しないが、書けた分はシーンに残り、次の保存で一緒に保存されていた。
                //   失敗したら、この依頼で書いた分を Undo で戻す（2026-11-15）
                int undoGroup = Undo.GetCurrentGroup();
                var results = new List<(BindingItem it, bool ok, string error)>();
                foreach (var it in list.items)
                {
                    bool ok;
                    string e;
                    try { ok = TryWriteSceneValue(root, it, out e); }
                    catch (Exception ex) { ok = false; e = ex.Message; }
                    anyFailed |= !ok;
                    results.Add((it, ok, e));
                }
                if (anyFailed) Undo.RevertAllDownToGroup(undoGroup);
                foreach (var (it, ok, e) in results)
                {
                    TryReadSceneValue(root, it, out float now, out string _);
                    // 失敗した依頼では、書けた分も戻したので書けなかったと返す
                    string error = ok ? (anyFailed ? "not written because another value failed" : null) : e;
                    // 書いた値を Modular Avatar が上書きしているなら、そのことを添える（見た目に出ない理由）
                    outItems.Add(WithControl(ValueJson(ok && !anyFailed, now, KindFor(it.property), MinFor(it.property), MaxFor(it.property), error), controls, it));
                }
                if (!anyFailed) SaveEditedScene(root.scene);
                Debug.Log($"[UnibridgeValues] result {{\"avatar\":\"{EscapeJson(root.name)}\",\"items\":[{string.Join(",", outItems)}]}}");
                if (anyFailed) { Done(1); return; }
            }
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeValues] error {e.Message}");
            Debug.LogError($"[UnibridgeTools] SetBindingValues failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    /// <summary>
    /// property が "blendShape.*" の項目を、そのメッシュのブレンドシェイプ全部に広げる。
    /// ★Claude がシーンのファイル（YAML）を読んで顔の値を比べていたが、ファイルにはプレハブの既定値や
    ///   FBX の値が出てこず、違う値を「同じ」と答えていた（2026-11-12）。Unity が使っている値をまとめて返す
    /// </summary>
    private static IEnumerable<BindingItem> ExpandAllBlendShapes(GameObject root, BindingItem[] items)
    {
        foreach (var it in items)
        {
            if (it.property != "blendShape.*") { yield return it; continue; }
            Transform t = string.IsNullOrEmpty(it.path) ? root.transform : root.transform.Find(it.path);
            var smr = t != null ? t.GetComponent<SkinnedMeshRenderer>() : null;
            Mesh mesh = smr != null ? smr.sharedMesh : null;
            if (mesh == null) { yield return it; continue; }
            for (int i = 0; i < mesh.blendShapeCount; i++)
                yield return new BindingItem { path = it.path, type = "SkinnedMeshRenderer", property = "blendShape." + mesh.GetBlendShapeName(i) };
        }
    }

    private static UnityEngine.Object ResolveBindingTarget(GameObject root, BindingItem it, out string error)
    {
        error = "";
        Transform t = string.IsNullOrEmpty(it.path) ? root.transform : root.transform.Find(it.path);
        if (t == null) { error = $"no GameObject at {it.path}"; return null; }
        Type type = ResolveBindingType(it.type, it.property);
        if (type == null) { error = $"unknown type {it.type}"; return null; }
        if (type == typeof(GameObject)) return t.gameObject;
        Component c = t.GetComponent(type);
        if (c == null) error = $"no {type.Name} on {it.path}";
        return c;
    }

    private static bool TryReadSceneValue(GameObject root, BindingItem it, out float value, out string error)
    {
        value = 0f;
        UnityEngine.Object target = ResolveBindingTarget(root, it, out error);
        if (target == null) return false;
        string p = it.property;
        if (target is SkinnedMeshRenderer smr && p.StartsWith("blendShape."))
        {
            int i = smr.sharedMesh != null ? smr.sharedMesh.GetBlendShapeIndex(p.Substring(11)) : -1;
            if (i < 0) { error = $"no blend shape {p.Substring(11)}"; return false; }
            value = smr.GetBlendShapeWeight(i);
            return true;
        }
        if (target is GameObject go && p == "m_IsActive") { value = go.activeSelf ? 1 : 0; return true; }
        if (p == "m_Enabled" && target is Behaviour b) { value = b.enabled ? 1 : 0; return true; }
        if (p == "m_Enabled" && target is Renderer r) { value = r.enabled ? 1 : 0; return true; }
        var so = new SerializedObject(target);
        SerializedProperty prop = so.FindProperty(p);
        if (prop == null) { error = $"no property {p}"; return false; }
        switch (prop.propertyType)
        {
            case SerializedPropertyType.Float: value = prop.floatValue; return true;
            case SerializedPropertyType.Integer: value = prop.intValue; return true;
            case SerializedPropertyType.Boolean: value = prop.boolValue ? 1 : 0; return true;
        }
        error = $"{p} is not a number";
        return false;
    }

    private static bool TryWriteSceneValue(GameObject root, BindingItem it, out string error)
    {
        UnityEngine.Object target = ResolveBindingTarget(root, it, out error);
        if (target == null) return false;
        string p = it.property;
        float v = it.value;
        if (target is SkinnedMeshRenderer smr && p.StartsWith("blendShape."))
        {
            int i = smr.sharedMesh != null ? smr.sharedMesh.GetBlendShapeIndex(p.Substring(11)) : -1;
            if (i < 0) { error = $"no blend shape {p.Substring(11)}"; return false; }
            Undo.RecordObject(smr, "Edit values");
            smr.SetBlendShapeWeight(i, v);
            return true;
        }
        if (target is GameObject go && p == "m_IsActive")
        {
            Undo.RecordObject(go, "Edit values");
            go.SetActive(v > 0.5f);
            return true;
        }
        if (p == "m_Enabled" && target is Behaviour b) { Undo.RecordObject(b, "Edit values"); b.enabled = v > 0.5f; return true; }
        if (p == "m_Enabled" && target is Renderer r) { Undo.RecordObject(r, "Edit values"); r.enabled = v > 0.5f; return true; }
        var so = new SerializedObject(target);
        SerializedProperty prop = so.FindProperty(p);
        if (prop == null) { error = $"no property {p}"; return false; }
        switch (prop.propertyType)
        {
            case SerializedPropertyType.Float: prop.floatValue = v; break;
            case SerializedPropertyType.Integer: prop.intValue = Mathf.RoundToInt(v); break;
            case SerializedPropertyType.Boolean: prop.boolValue = v > 0.5f; break;
            default: error = $"{p} is not a number"; return false;
        }
        so.ApplyModifiedProperties();
        return true;
    }
}
