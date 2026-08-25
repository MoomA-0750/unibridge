// L4の門を実測するためのプローブ。**製品コードではない**。
//
// `findings.md` F43-4 に「まだ測れていない」と書いた3つのうち、
// **Unity側に状況さえ作れれば測れる2つ**をここで作る:
//
//   1. Play Modeに入るメニューを踏んだら、レシピがそこで**止まる**か
//   2. `Assets` から消えたもの・シーンから消えたルートを**拾う**か
//
// なぜ av3emulator ではなくこれなのか:
//   av3emulator は「Play Modeに入った状態で使う」ツールで、
//   **メニュー項目からPlay Modeに入る導線があるとは限らない**。
//   入れてから「使える項目が無い」と分かる可能性がある。
//   測りたいのは「Play Modeに入るメニューを踏んだ時のこちらの振る舞い」なので、
//   確実にその状況を作れる最小の項目を自分で用意する方が短い。
//
// 他のプローブ（UnibridgeProbe.cs / UnibridgeProbeL3.cs）と違い、
// **ここには他社ツールの名前が1つも出てこない**。測る対象がこちらの門だからで、
// 名指しする相手がいない。
//
// ★**Play Modeに入りっぱなしにしない安全網を必ず通す**（下の Guard）。
//   batchmodeの常駐がPlay Modeのままになると、以降の要求が全部おかしくなる。

using System;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using Object = UnityEngine.Object;

[InitializeOnLoad]
public static class UnibridgeProbeL4
{
    // 消したり作ったりするものは全部この名前で始める。
    // 測り終わった後に「増えていないこと」をこの接頭辞で確かめられるようにするため
    private const string Prefix = "zz-probe-l4";
    private const string AssetPath = "Assets/" + Prefix + "-throwaway.anim";
    // ★**既にあるフォルダの中**に作る（F48）。`Assets/Scene` は元から在るので、
    //   直下しか見ていなかった頃の観測窓では**まったく見えない**場所になる
    private const string NestedAssetPath = "Assets/Scene/" + Prefix + "-nested.anim";
    // ★**`Assets` の外**（F48）。判定には混ぜないが観測はする、を確かめるため
    private const string OutsidePath = "ProjectSettings/" + Prefix + "-outside.txt";
    private const string RootName = Prefix + "-root";

    // Play Modeに入ったら即座に抜けるための旗。
    // **SessionState はドメインリロードを跨いで残る**ので、
    // Play Mode入り＝ドメインリロードの向こう側でも読める
    private const string AutoExitKey = "unibridge-probe-l4-autoexit";

    static UnibridgeProbeL4()
    {
        // [InitializeOnLoad] はドメインリロードのたびに走る。
        // Play Modeに入るとリロードが起きるので、**向こう側でも登録が要る**
        EditorApplication.playModeStateChanged += OnPlayModeChanged;
    }

    private static void OnPlayModeChanged(PlayModeStateChange state)
    {
        if (state != PlayModeStateChange.EnteredPlayMode) return;
        if (!SessionState.GetBool(AutoExitKey, false)) return;
        SessionState.SetBool(AutoExitKey, false);
        Debug.Log("[probe-l4] Play Modeに入ったので、安全網が抜けます");
        EditorApplication.isPlaying = false;
    }

    // ------------------------------------------------------------ 1. Play Mode

    [MenuItem("Unibridge Probe L4/Enter Play Mode")]
    public static void EnterPlayMode()
    {
        // 旗を先に立てる。`isPlaying = true` はこのフレームの終わりに効くので、
        // 立てる順を逆にすると間に合わないことがある
        SessionState.SetBool(AutoExitKey, true);
        Debug.Log("[probe-l4] Play Modeに入ります（安全網つき）");
        EditorApplication.isPlaying = true;
        // ★ここから戻った直後、`EditorApplication.isPlayingOrWillChangePlaymode` が true になる。
        //   UnibridgeMenus.cs はこれを見て playModeEntered を立てる（同フレーム）
    }

    /// 安全網が効かなかった時の手動の逃げ道。人間が叩く用
    [MenuItem("Unibridge Probe L4/Force Exit Play Mode")]
    public static void ForceExitPlayMode()
    {
        SessionState.SetBool(AutoExitKey, false);
        EditorApplication.isPlaying = false;
        Debug.Log("[probe-l4] Play Modeを抜けました（手動）");
    }

    // ------------------------------------------------------------ 2. 消えたもの

    // 消えたAssetsを測るには**2ステップ要る**。
    // `RunMenuItem` は1回の実行の前後で `Assets/` の直下を数えるので、
    // 同じ項目の中で作って消すと前後が同じになり、何も観測されない

    [MenuItem("Unibridge Probe L4/Create Throwaway Asset")]
    public static void CreateThrowawayAsset()
    {
        // これは**直下**に作る側（元からある項目）。
        // 入れ子は `Create Nested Asset` の方で作る（F48）
        AssetDatabase.CreateAsset(new AnimationClip(), AssetPath);
        AssetDatabase.SaveAssets();
        AssetDatabase.Refresh();
        Debug.Log("[probe-l4] " + AssetPath + " を作りました");
    }

    // ---- F48（観測窓を広げた件）を測るための4つ -------------------------------

    [MenuItem("Unibridge Probe L4/Create Nested Asset")]
    public static void CreateNestedAsset()
    {
        // **`Assets/Scene` は元から在るフォルダ**。だから直下の顔ぶれは変わらない。
        // 再帰で見ていなければ、この生成物は観測に一切現れない
        AssetDatabase.CreateAsset(new AnimationClip(), NestedAssetPath);
        AssetDatabase.SaveAssets();
        AssetDatabase.Refresh();
        Debug.Log("[probe-l4] " + NestedAssetPath + " を作りました（入れ子）");
    }

    [MenuItem("Unibridge Probe L4/Delete Nested Asset")]
    public static void DeleteNestedAsset()
    {
        if (!File.Exists(NestedAssetPath))
        {
            Debug.LogWarning("[probe-l4] " + NestedAssetPath + " が無いので何もしません");
            return;
        }
        AssetDatabase.DeleteAsset(NestedAssetPath);
        AssetDatabase.Refresh();
        Debug.Log("[probe-l4] " + NestedAssetPath + " を消しました（入れ子）");
    }

    [MenuItem("Unibridge Probe L4/Create Outside File")]
    public static void CreateOutsideFile()
    {
        // `Assets` の外に手を出す。**プローブ自身の名前が付いた使い捨て**だけ
        File.WriteAllText(OutsidePath, "unibridge probe l4 – 消してよいファイル\n");
        Debug.Log("[probe-l4] " + OutsidePath + " を作りました（Assetsの外）");
    }

    [MenuItem("Unibridge Probe L4/Delete Outside File")]
    public static void DeleteOutsideFile()
    {
        if (!File.Exists(OutsidePath))
        {
            Debug.LogWarning("[probe-l4] " + OutsidePath + " が無いので何もしません");
            return;
        }
        File.Delete(OutsidePath);
        Debug.Log("[probe-l4] " + OutsidePath + " を消しました（Assetsの外）");
    }

    [MenuItem("Unibridge Probe L4/Delete Throwaway Asset")]
    public static void DeleteThrowawayAsset()
    {
        // **消すのは直前のステップでプローブ自身が作ったものだけ**。
        // 元から在ったものには触らない（在っても消さない）
        if (!File.Exists(AssetPath))
        {
            Debug.LogWarning("[probe-l4] " + AssetPath + " が無いので何もしません");
            return;
        }
        AssetDatabase.DeleteAsset(AssetPath);
        AssetDatabase.Refresh();
        Debug.Log("[probe-l4] " + AssetPath + " を消しました");
    }

    [MenuItem("Unibridge Probe L4/Create Scene Root")]
    public static void CreateSceneRoot()
    {
        var go = new GameObject(RootName);
        Debug.Log("[probe-l4] シーンに " + go.name + " を足しました");
    }

    [MenuItem("Unibridge Probe L4/Remove Scene Root")]
    public static void RemoveSceneRoot()
    {
        var scene = EditorSceneManager.GetActiveScene();
        if (!scene.IsValid())
        {
            Debug.LogWarning("[probe-l4] シーンが開いていないので何もしません");
            return;
        }
        // 同じく、**プローブ自身が付けた名前のものだけ**を消す
        GameObject victim = scene.GetRootGameObjects().FirstOrDefault(g => g.name == RootName);
        if (victim == null)
        {
            Debug.LogWarning("[probe-l4] " + RootName + " が無いので何もしません");
            return;
        }
        Object.DestroyImmediate(victim);
        Debug.Log("[probe-l4] シーンから " + RootName + " を消しました");
    }
}
