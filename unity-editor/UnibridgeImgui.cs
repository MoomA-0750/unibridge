// =============================================================================
// UnibridgeImgui.cs
// IMGUI の窓が「何を描いたか」を記録する（キャプチャの代わりに、ブラウザで
// 本物の部品として描き直すため）。
//
// IMGUI は描くたびに作り直す方式で、残る木構造が無い。ただしボタン・ラベル・
// テキスト欄・トグル・折りたたみ・ポップアップ・ツリーの行は、どれも最後は
// GUIStyle の2つの描画関数を通る:
//   private Draw(position, content, controlId, isHover, isActive, on, hasKeyboardFocus)
//     … public な Draw の全オーバーロードの行き着く先
//   DrawWithTextSelection(position, content, isActive, hasKeyboardFocus, ...)
//     … 入力中のテキスト欄
//   DrawPrefixLabel(position, content, controlID)
//     … EditorGUI.PrefixLabel（欄の左のラベル）
// ★その先の Internal_Draw / Internal_Draw2 に差すと**何も拾えない**。小さい（17バイト）ので
//   呼び出し元に埋め込まれていて、差し込む前に JIT 済みの呼び出し元には効かない
//   （2026-10-05 実測。Inspector で18件・文字0件）。大きい方に差す。
//
// UI Toolkit の部品（Label / Button / TextField …）は GUIStyle を通らないので、
// 窓の rootVisualElement の木も別にたどる（CollectUieElements）。
// 撮影のための描き直し（RepaintImmediately）の間だけ、ここに Harmony の prefix を
// 差して、位置・文字・状態・スタイル名を拾う。
//
// Harmony は VRChat SDK / NDMF が同梱している 0Harmony を**リフレクションで**使う。
// 無いプロジェクトでもコンパイルが通り、記録できないと返すだけ（呼ぶ側は画像に戻る）。
//
// ★UnibridgeWindows.cs と同じ決めごと: 反射が解決できなければ黙って続けない。
//
// 配置先: Assets/Editor/UnibridgeImgui.cs
// =============================================================================

using System;
using System.Collections.Generic;
using System.Reflection;
using System.Linq;
using UnityEditor;
using UnityEngine;
using UnityEngine.UIElements;

public static partial class UnibridgeTools
{
    [Serializable]
    private class ImguiElement
    {
        /// <summary>窓ローカルの位置（ポイント）</summary>
        public float x, y, w, h;
        /// <summary>見えている範囲（スクロールの外は切る）。窓ローカル</summary>
        public float cx, cy, cw, ch;
        /// <summary>GUIStyle の名前（button / TextField / Foldout …）。種類の手がかり</summary>
        public string style = "";
        public string text = "";
        public string tooltip = "";
        public bool image;
        /// <summary>絵を部品いっぱいに引き伸ばすか（数ピクセルの色塗り用の絵。選んだ行の強調など）</summary>
        public bool stretch;
        public bool on;
        public bool hover;
        public bool active;
        public bool focus;
        public int controlId;
        /// <summary>"draw" / "draw2" / "text"（入力中のテキスト欄）</summary>
        public string via = "";
        public int fontSize;
        public string fontStyle = "";
        public string align = "";
        public string color = "";
        /// <summary>色見本（ColorField の中身）の色。"#RRGGBBAA"。色見本でなければ空</summary>
        public string swatch = "";
        public bool wordWrap;
        /// <summary>押せない（GUI.enabled が切れている間に描かれた。Script の欄など）</summary>
        public bool disabled;
        /// <summary>
        /// 絵（アイコン・サムネイル）を画像にしたもの（data URL）。batch の仮の窓には撮った絵が
        /// 無いので、テクスチャから直接作る。GUI の窓では空（ブラウザは撮った絵から切り抜く）
        /// </summary>
        public string imageData = "";
        /// <summary>描くのに使ったテクスチャ（JSON には出さない）</summary>
        [NonSerialized] public Texture texture;
    }

    [Serializable]
    private class ImguiElementList
    {
        public bool ok;
        public string reason = "";
        public ImguiElement[] elements = new ImguiElement[0];
    }

    private static bool imguiRecording;
    private static readonly List<ImguiElement> imguiRecorded = new List<ImguiElement>();
    private static bool imguiPatched;
    private static string imguiPatchError;
    private static Func<Rect, Rect> imguiUnclip;
    private static Func<Rect> imguiVisibleRect;

    // Harmony（リフレクションで使う）。仮の窓（UnibridgeVirtualWindows.cs）も同じものを使う
    private static object imguiHarmony;
    private static MethodInfo imguiHarmonyPatch;
    private static Type imguiHarmonyMethodType;

    /// <summary>
    /// 画面なしで描いている深さ（batch の仮の窓）。0 でない間は、記録だけ取って
    /// 実際の描画は飛ばす（描く先が無く、描くと Vulkan が落ちる）
    /// </summary>
    private static int imguiHeadlessDepth;

    /// <summary>画面なしで描くときの、最上位の切り抜きの右端・下端と、入れ物の大きさ（UnibridgeVirtualWindows.cs）</summary>
    private static float imguiHeadlessStaleRight, imguiHeadlessStaleBottom;
    private static Vector2 imguiHeadlessAreaSize;

    /// <summary>
    /// prefix を1つ差す。prefix は UnibridgeTools の static メソッド名で渡す。
    /// 引数名は元のメソッドと一致させること（Harmony は名前で渡す）
    /// </summary>
    private static void PatchPrefix(MethodBase original, string prefixName)
    {
        if (original == null) throw new Exception($"patch target for {prefixName} not found");
        MethodInfo prefix = typeof(UnibridgeTools).GetMethod(prefixName, BindingFlags.Static | BindingFlags.NonPublic);
        object hm = Activator.CreateInstance(imguiHarmonyMethodType, prefix);
        object[] args = new object[imguiHarmonyPatch.GetParameters().Length];
        args[0] = original;
        args[1] = hm;
        imguiHarmonyPatch.Invoke(imguiHarmony, args);
    }

    /// <summary>
    /// 描画関数に記録用の prefix を差す（プロセスで1回）。失敗したら理由を返す。
    /// 記録していない間は prefix は何もしない（フラグを見て戻るだけ）
    /// </summary>
    private static string EnsureImguiPatched()
    {
        if (imguiPatched) return null;
        if (imguiPatchError != null) return imguiPatchError;

        try
        {
            Type clip = typeof(GUI).Assembly.GetType("UnityEngine.GUIClip");
            MethodInfo unclip = clip?.GetMethod("UnclipToWindow", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic,
                                               null, new[] { typeof(Rect) }, null);
            PropertyInfo visible = clip?.GetProperty("visibleRect", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic);
            if (unclip == null || visible == null)
                return imguiPatchError = "GUIClip.UnclipToWindow / visibleRect not found";
            imguiUnclip = (Func<Rect, Rect>)Delegate.CreateDelegate(typeof(Func<Rect, Rect>), unclip);
            imguiVisibleRect = (Func<Rect>)Delegate.CreateDelegate(typeof(Func<Rect>), visible.GetGetMethod(true));

            Type harmonyType = null, harmonyMethodType = null;
            foreach (Assembly a in AppDomain.CurrentDomain.GetAssemblies())
            {
                harmonyType = harmonyType ?? a.GetType("HarmonyLib.Harmony");
                harmonyMethodType = harmonyMethodType ?? a.GetType("HarmonyLib.HarmonyMethod");
            }
            if (harmonyType == null || harmonyMethodType == null)
                return imguiPatchError = "Harmony (0Harmony) is not loaded in this project";

            imguiHarmony = Activator.CreateInstance(harmonyType, "unibridge.imgui-record");
            imguiHarmonyMethodType = harmonyMethodType;
            MethodInfo patch = null;
            foreach (MethodInfo m in harmonyType.GetMethods())
            {
                ParameterInfo[] ps = m.GetParameters();
                if (m.Name == "Patch" && ps.Length >= 2 && ps[0].ParameterType == typeof(MethodBase))
                {
                    patch = m;
                    break;
                }
            }
            if (patch == null) return imguiPatchError = "Harmony.Patch not found";
            imguiHarmonyPatch = patch;

            const BindingFlags inst = BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public;
            MethodInfo drawSink = null, textSink = null, prefixSink = null;
            foreach (MethodInfo m in typeof(GUIStyle).GetMethods(inst))
            {
                ParameterInfo[] ps = m.GetParameters();
                if (m.Name == "Draw" && ps.Length == 7 && ps[2].Name == "controlId") drawSink = m;
                if (m.Name == "DrawWithTextSelection" && ps.Length > 6 && ps[2].Name == "isActive") textSink = m;
                if (m.Name == "DrawPrefixLabel" && ps.Length == 3) prefixSink = m;
            }
            // GUI.DrawTexture の行き着く先（internal・12引数。サムネイル等の画像はここを通る）
            MethodInfo textureSink = null;
            foreach (MethodInfo m in typeof(GUI).GetMethods(BindingFlags.Static | BindingFlags.NonPublic | BindingFlags.Public))
            {
                ParameterInfo[] ps = m.GetParameters();
                if (m.Name == "DrawTexture" && ps.Length == 12 && ps[11].Name == "drawSmoothCorners") textureSink = m;
            }
            // ★色見本（ColorField の中身）は白いテクスチャに色を掛けて描くので、テクスチャの記録では
            //   拾えない（白は背景として捨てる）。色そのものを記録する。重ねて呼ばれる版の、いちばん
            //   引数の多いもの（ほかはこれを呼ぶ）にだけ差す
            MethodInfo swatchSink = typeof(EditorGUIUtility)
                .GetMethods(BindingFlags.Static | BindingFlags.NonPublic | BindingFlags.Public)
                .Where(m => m.Name == "DrawColorSwatch" && m.GetMethodBody() != null
                            && m.GetParameters().Length >= 2
                            && m.GetParameters()[0].ParameterType == typeof(Rect)
                            && m.GetParameters()[1].ParameterType == typeof(Color))
                .OrderByDescending(m => m.GetParameters().Length)
                .FirstOrDefault();
            if (swatchSink != null) PatchPrefix(swatchSink, nameof(ImguiColorSwatchPrefix));
            // ★テクスチャのプレビュー（Inspector の下の帯）は EditorGUI.DrawPreviewTexture から Graphics へ直接
            //   描くので、GUI.DrawTexture の記録では拾えず、帯に絵が出なかった。行き着く先（internal）に差す
            foreach (MethodInfo m in typeof(EditorGUI).GetMethods(BindingFlags.Static | BindingFlags.NonPublic | BindingFlags.Public))
            {
                if (m.GetMethodBody() == null) continue;
                if (m.Name != "DrawPreviewTextureInternal" && m.Name != "DrawTextureAlphaInternal" && m.Name != "DrawTextureTransparentInternal") continue;
                ParameterInfo[] ps = m.GetParameters();
                if (ps.Length >= 2 && ps[0].ParameterType == typeof(Rect) && ps[1].ParameterType == typeof(Texture))
                    PatchPrefix(m, nameof(ImguiPreviewTexturePrefix));
            }
            var targets = new[]
            {
                (textureSink, nameof(ImguiTexturePrefix)),
                (drawSink, nameof(ImguiDrawPrefix)),
                (textSink, nameof(ImguiTextPrefix)),
                (prefixSink, nameof(ImguiPrefixLabelPrefix)),
            };
            foreach (var (original, prefixName) in targets)
            {
                if (original == null) return imguiPatchError = $"GUIStyle method for {prefixName} not found";
                PatchPrefix(original, prefixName);
            }
            imguiPatched = true;
            return null;
        }
        catch (Exception e)
        {
            Exception inner = e.InnerException ?? e;
            return imguiPatchError = $"{inner.GetType().Name}: {inner.Message}";
        }
    }

    /// <summary>描き直し1回分の記録を始める</summary>
    private static string BeginImguiRecording()
    {
        string error = EnsureImguiPatched();
        if (error != null) return error;
        imguiRecorded.Clear();
        imguiRecording = true;
        return null;
    }

    private static ImguiElement[] EndImguiRecording()
    {
        imguiRecording = false;
        var result = imguiRecorded.ToArray();
        imguiRecorded.Clear();
        return result;
    }

    // --- prefix（引数名は元のメソッドと一致させること。Harmony は名前で渡す）---

    // prefix は bool を返す。false で元の描画を飛ばす（画面なしで描いている間だけ）

    private static bool ImguiDrawPrefix(GUIStyle __instance, Rect position, GUIContent content, int controlId,
                                        bool isHover, bool isActive, bool on, bool hasKeyboardFocus)
    {
        if (imguiRecording) Record(__instance, position, content, "draw", controlId, on, isHover, isActive, hasKeyboardFocus);
        return imguiHeadlessDepth == 0;
    }

    /// <summary>
    /// GUI.DrawTexture。位置だけ残し、ブラウザは撮った絵から同じ範囲を切り抜いて埋める。
    /// 白いテクスチャ（EditorGUI.DrawRect の単色の矩形・枠線）は背景なので拾わない
    /// </summary>
    private static bool ImguiTexturePrefix(Rect position, Texture image, Vector4 borderWidths)
    {
        if (imguiRecording && image != null
            && image != Texture2D.whiteTexture && image != EditorGUIUtility.whiteTexture
            && borderWidths == Vector4.zero)
        {
            Record(GUIStyle.none, position, new GUIContent(image), "texture", 0, false, false, false, false);
        }
        return imguiHeadlessDepth == 0;
    }

    /// <summary>テクスチャのプレビュー（EditorGUI.DrawPreviewTexture など）。引数は位置で受ける</summary>
    private static void ImguiPreviewTexturePrefix(Rect __0, Texture __1)
    {
        if (imguiRecording && __1 != null)
            Record(GUIStyle.none, __0, new GUIContent(__1), "texture", 0, false, false, false, false);
    }

    /// <summary>色見本。引数は位置（__0, __1）で受ける（版で名前が違ってもよいように）</summary>
    private static void ImguiColorSwatchPrefix(Rect __0, Color __1)
    {
        if (!imguiRecording) return;
        int before = imguiRecorded.Count;
        Record(GUIStyle.none, __0, GUIContent.none, "swatch", 0, false, false, false, false);
        if (imguiRecorded.Count > before)
        {
            ImguiElement e = imguiRecorded[imguiRecorded.Count - 1];
            e.style = "ColorSwatch";
            e.swatch = "#" + ColorUtility.ToHtmlStringRGBA(__1);
        }
    }

    /// <summary>EditorGUI.PrefixLabel（欄の左のラベル）はこちらを通る</summary>
    private static bool ImguiPrefixLabelPrefix(GUIStyle __instance, Rect position, GUIContent content, int controlID)
    {
        if (imguiRecording) Record(__instance, position, content, "prefix", controlID, false, false, false, false);
        return imguiHeadlessDepth == 0;
    }

    private static bool ImguiTextPrefix(GUIStyle __instance, Rect position, GUIContent content,
                                        bool isActive, bool hasKeyboardFocus)
    {
        if (imguiRecording) Record(__instance, position, content, "text", 0, false, false, isActive, hasKeyboardFocus);
        return imguiHeadlessDepth == 0;
    }

    /// <summary>
    /// UI Toolkit の部品を拾う。IMGUIContainer の中身は IMGUI 側の記録が拾うので入らない。
    /// 位置は worldBound（パネル＝窓の中身の左上が原点）
    /// </summary>
    private static List<ImguiElement> CollectUieElements(EditorWindow w)
    {
        var list = new List<ImguiElement>();
        VisualElement root = w.rootVisualElement;
        if (root == null) return list;
        Rect view = root.worldBound;
        void Walk(VisualElement ve, Rect clip)
        {
            if (ve.resolvedStyle.display == DisplayStyle.None || ve.resolvedStyle.visibility == Visibility.Hidden) return;
            Rect b = ve.worldBound;
            Rect next = clip;
            if (ve is ScrollView sv)
            {
                Rect vp = sv.contentViewport.worldBound;
                next = Rect.MinMaxRect(Mathf.Max(clip.xMin, vp.xMin), Mathf.Max(clip.yMin, vp.yMin),
                                       Mathf.Min(clip.xMax, vp.xMax), Mathf.Min(clip.yMax, vp.yMax));
            }
            if (b.xMax <= clip.xMin || b.xMin >= clip.xMax || b.yMax <= clip.yMin || b.yMin >= clip.yMax) return;
            if (ve is IMGUIContainer) return;

            string kind = null, text = null;
            bool on = false;
            Texture tex = null;
            switch (ve)
            {
                case Foldout f: kind = "uie-foldout"; text = f.text; on = f.value; break;
                // Toggle の右側の文字は label ではなく text に入る
                case Toggle t: kind = "uie-toggle"; text = string.IsNullOrEmpty(t.text) ? t.label : t.text; on = t.value; break;
                case TextField tf: kind = "uie-textfield"; text = tf.value; break;
                case Button bt:
                    // 文字の無いボタンは絵（アイコン）のボタン。絵は撮った画像から切り抜く
                    kind = "uie-button"; text = bt.text;
                    // 文字を子の Label に持つボタンもある（アイコン＋文字）
                    if (string.IsNullOrEmpty(text)) text = bt.Q<Label>()?.text;
                    if (string.IsNullOrEmpty(text))
                    {
                        kind = "uie-iconbutton"; text = bt.tooltip ?? "";
                        tex = bt.resolvedStyle.backgroundImage.texture
                              ?? bt.Q<Image>()?.image
                              ?? (Texture)bt.Q<VisualElement>(null, "unity-image")?.resolvedStyle.backgroundImage.texture;
                        if (tex == null)
                            foreach (VisualElement child in bt.Children())
                                if ((tex = child.resolvedStyle.backgroundImage.texture) != null) break;
                    }
                    break;
                case Image img: kind = "uie-image"; tex = img.image; break;
                // スライダーは値の幅が分からないので、絵を切り抜いて置き、押した点・
                // なぞった跡をそのまま送る（ブラウザ側の "region"）。ラベルは別に拾う
                case BaseSlider<float> _:
                case BaseSlider<int> _:
                    kind = "uie-slider"; break;
                case Label lb when !(ve.parent is BaseField<string>) && !(ve.parent is Button): kind = "uie-label"; text = lb.text; break;
            }
            bool pictorial = kind == "uie-iconbutton" || kind == "uie-image" || kind == "uie-slider";
            if (kind != null && !string.IsNullOrEmpty(text) || kind == "uie-toggle" || kind == "uie-textfield" || pictorial)
            {
                Color c = ve.resolvedStyle.color;
                list.Add(new ImguiElement
                {
                    x = b.x - view.x, y = b.y - view.y, w = b.width, h = b.height,
                    cx = clip.x - view.x, cy = clip.y - view.y, cw = clip.width, ch = clip.height,
                    style = kind, text = pictorial ? "" : text ?? "", via = "uie", on = on, image = pictorial,
                    tooltip = pictorial ? (text ?? "") : ve.tooltip ?? "",
                    fontSize = Mathf.RoundToInt(ve.resolvedStyle.fontSize),
                    fontStyle = ve.resolvedStyle.unityFontStyleAndWeight.ToString(),
                    align = ve.resolvedStyle.unityTextAlign.ToString(),
                    color = "#" + ColorUtility.ToHtmlStringRGBA(c),
                    wordWrap = ve.resolvedStyle.whiteSpace == WhiteSpace.Normal,
                    texture = tex ?? ve.resolvedStyle.backgroundImage.texture,
                    disabled = !ve.enabledInHierarchy,
                });
                if (kind != "uie-foldout") return; // 中の Label を二重に拾わない
            }
            foreach (VisualElement child in ve.Children()) Walk(child, next);
        }
        Walk(root, view);
        return list;
    }

    private static void Record(GUIStyle style, Rect rect, GUIContent content, string via, int controlId,
                               bool on, bool hover, bool active, bool focus)
    {
        try
        {
            if (Event.current == null || Event.current.type != EventType.Repaint) return;
            if (rect.width <= 0 || rect.height <= 0) return;

            Rect r = imguiUnclip(rect);
            Rect clip = imguiUnclip(imguiVisibleRect());
            if (imguiHeadlessDepth > 0)
            {
                // 最上位の切り抜きの固定の端で切れているなら、入れ物の端まで広げる
                if (clip.xMax >= imguiHeadlessStaleRight - 0.5f && imguiHeadlessStaleRight < imguiHeadlessAreaSize.x)
                    clip.xMax = imguiHeadlessAreaSize.x;
                if (clip.yMax >= imguiHeadlessStaleBottom - 0.5f && imguiHeadlessStaleBottom < imguiHeadlessAreaSize.y)
                    clip.yMax = imguiHeadlessAreaSize.y;
            }
            // 見えている範囲と重ならないもの（スクロールの外）は描かれないので拾わない
            if (r.xMax <= clip.xMin || r.xMin >= clip.xMax || r.yMax <= clip.yMin || r.yMin >= clip.yMax) return;

            string text = content?.text ?? "";
            bool hasImage = content?.image != null;
            // 文字も画像も無い「名前の無い飾り」は数が多い。背景（box 等）として位置だけ残す
            Color c = (on ? style.onNormal : style.normal).textColor;
            imguiRecorded.Add(new ImguiElement
            {
                x = r.x, y = r.y, w = r.width, h = r.height,
                cx = clip.x, cy = clip.y, cw = clip.width, ch = clip.height,
                style = style?.name ?? "",
                text = text,
                tooltip = content?.tooltip ?? "",
                image = hasImage,
                on = on,
                hover = hover,
                active = active,
                focus = focus,
                controlId = controlId,
                via = via,
                fontSize = style.fontSize,
                fontStyle = style.fontStyle.ToString(),
                align = style.alignment.ToString(),
                color = "#" + ColorUtility.ToHtmlStringRGBA(c),
                wordWrap = style.wordWrap,
                texture = content?.image,
                disabled = !GUI.enabled,
            });
        }
        catch
        {
            // 記録の失敗で窓の描画を壊さない
        }
    }
}
