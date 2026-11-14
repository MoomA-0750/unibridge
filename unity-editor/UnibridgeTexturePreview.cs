using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEngine;
using UnityEditor;

// ---------------------------------------------------------------------------
// テクスチャを絵にする。Claude パネルの preview_textures から呼ぶ。
//
// 呼び出し: RenderTexturePreviews -out <出力の頭> -texturesFile <1行に1つ、テクスチャかマテリアルのパス>
//           [-size 384] [-quality 85]
//
// ★テクスチャを置き換えるとき、候補の絵を利用者が見て選べなかった（2026-11-14。Claude は .png を
//   Read で見られても、利用者の画面には出せず、.psd・.tga は Claude も読めない）。Unity に読ませて
//   GPU で縮めるので、形式を問わない（圧縮済みの物も、Unity が使っている見た目のまま）。
// ★透明な所は市松模様の上に重ねる（透けている所が分かるように）。
// マテリアルを渡したら、そのメインのテクスチャ（無ければ最初のテクスチャ）を描く。
//
// 結果は1行で返す: [UnibridgeTextures] result {"items":[{"asset":"..","path":"..","ok":true,"width":..,"height":..}]}
// ---------------------------------------------------------------------------
public static partial class UnibridgeTools
{
    [Serializable]
    private class TexturePreviewItem
    {
        public string asset;
        public string texture;
        public string path;
        public bool ok;
        public string error;
        public int width;
        public int height;
    }

    [Serializable]
    private class TexturePreviewResult
    {
        public List<TexturePreviewItem> items = new List<TexturePreviewItem>();
    }

    public static void RenderTexturePreviews()
    {
        try
        {
            string outPrefix = GetArg("-out");
            string listFile = GetArg("-texturesFile");
            if (string.IsNullOrEmpty(outPrefix) || string.IsNullOrEmpty(listFile) || !File.Exists(listFile))
            {
                Debug.LogError("[UnibridgeTextures] error -out and -texturesFile are required");
                Done(1);
                return;
            }
            int size = Mathf.Clamp(ParseIntArg("-size", 384), 32, 1024);
            int quality = Mathf.Clamp(ParseIntArg("-quality", 85), 1, 100);
            string[] wanted = File.ReadAllLines(listFile).Select(l => l.Trim()).Where(l => l.Length > 0).Take(24).ToArray();

            var result = new TexturePreviewResult();
            for (int i = 0; i < wanted.Length; i++)
            {
                var item = new TexturePreviewItem { asset = wanted[i] };
                result.items.Add(item);
                try
                {
                    Texture tex = LoadPreviewTexture(wanted[i], out string texPath, out string error);
                    if (tex == null)
                    {
                        item.error = error;
                        continue;
                    }
                    item.texture = texPath;
                    item.width = tex.width;
                    item.height = tex.height;
                    string outPath = $"{outPrefix}-{i}.jpg";
                    Texture2D shot = ShrinkTexture(tex, size);
                    File.WriteAllBytes(outPath, shot.EncodeToJPG(quality));
                    UnityEngine.Object.DestroyImmediate(shot);
                    item.path = outPath;
                    item.ok = true;
                }
                catch (Exception e)
                {
                    item.error = e.Message;
                }
            }
            Debug.Log($"[UnibridgeTextures] result {JsonUtility.ToJson(result)}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTextures] error {e.Message}");
            Done(1);
            return;
        }
        Done(0);
    }

    /// <summary>テクスチャ（Texture）か、マテリアルのメインのテクスチャ</summary>
    private static Texture LoadPreviewTexture(string assetPath, out string texPath, out string error)
    {
        texPath = assetPath;
        error = "";
        UnityEngine.Object main = AssetDatabase.LoadMainAssetAtPath(assetPath);
        if (main == null)
        {
            error = "no asset at this path";
            return null;
        }
        if (main is Texture t) return t;
        if (main is Material m)
        {
            Texture found = m.HasProperty("_MainTex") ? m.GetTexture("_MainTex") : null;
            if (found == null)
            {
                foreach (string name in m.GetTexturePropertyNames())
                {
                    found = m.GetTexture(name);
                    if (found != null) break;
                }
            }
            if (found == null)
            {
                error = "the material has no texture";
                return null;
            }
            texPath = AssetDatabase.GetAssetPath(found);
            return found;
        }
        // .psd などは主な物が Texture2D でないことがある
        var sub = AssetDatabase.LoadAllAssetsAtPath(assetPath).OfType<Texture>().FirstOrDefault();
        if (sub != null) return sub;
        error = $"not a texture or material ({main.GetType().Name})";
        return null;
    }

    /// <summary>長い辺が size に収まるよう GPU で縮め、透明な所は市松模様の上に重ねる</summary>
    private static Texture2D ShrinkTexture(Texture tex, int size)
    {
        float scale = Mathf.Min(1f, (float)size / Mathf.Max(tex.width, tex.height));
        int w = Mathf.Max(1, Mathf.RoundToInt(tex.width * scale));
        int h = Mathf.Max(1, Mathf.RoundToInt(tex.height * scale));
        RenderTexture rt = RenderTexture.GetTemporary(w, h, 0, RenderTextureFormat.ARGB32, RenderTextureReadWrite.sRGB);
        RenderTexture prev = RenderTexture.active;
        try
        {
            Graphics.Blit(tex, rt);
            RenderTexture.active = rt;
            var read = new Texture2D(w, h, TextureFormat.RGBA32, false);
            read.ReadPixels(new Rect(0, 0, w, h), 0, 0);
            read.Apply();
            Color32[] px = read.GetPixels32();
            for (int y = 0; y < h; y++)
            {
                for (int x = 0; x < w; x++)
                {
                    int i = y * w + x;
                    Color32 c = px[i];
                    if (c.a == 255) continue;
                    byte bg = ((x / 12) + (y / 12)) % 2 == 0 ? (byte)204 : (byte)153;
                    float a = c.a / 255f;
                    px[i] = new Color32(
                        (byte)(c.r * a + bg * (1 - a)),
                        (byte)(c.g * a + bg * (1 - a)),
                        (byte)(c.b * a + bg * (1 - a)),
                        255);
                }
            }
            var outTex = new Texture2D(w, h, TextureFormat.RGB24, false);
            outTex.SetPixels32(px);
            outTex.Apply();
            UnityEngine.Object.DestroyImmediate(read);
            return outTex;
        }
        finally
        {
            RenderTexture.active = prev;
            RenderTexture.ReleaseTemporary(rt);
        }
    }
}
