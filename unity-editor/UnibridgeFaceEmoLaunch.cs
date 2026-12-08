using System;
using System.Linq;
using System.Reflection;
using UnityEditor;
using UnityEngine;

// ---------------------------------------------------------------------------
// 選んだアバターで FaceEmo を開く。
// FaceEmo は Unity の Hierarchy の「アバターの行の右端」に起動ボタンを描く
// （EditorApplication.hierarchyWindowItemOnGUI）。unibridge の Hierarchy は自前で描くので出ないため、
// 同じ処理（既にあるランチャー → 復元の控え → 新しく作る）を FaceEmo の非公開の関数からそのまま呼ぶ。
// FaceEmo が入っていなければ、メニューは押せない。型は名前で探す（FaceEmo に依存せずコンパイルできる）。
// 画面の Hierarchy は、アバターの行の「FaceEmo」ボタンからこの項目を実行する。
// ---------------------------------------------------------------------------
public static partial class UnibridgeTools
{
    const string FaceEmoLaunchMenu = "Tools/Unibridge/Launch FaceEmo for Selected Avatar";

    static Type FindTypeByName(string fullName)
    {
        foreach (Assembly a in AppDomain.CurrentDomain.GetAssemblies())
        {
            Type t = null;
            try { t = a.GetType(fullName, false); } catch { }
            if (t != null) return t;
        }
        return null;
    }

    static Component FaceEmoSelectedDescriptor()
    {
        GameObject go = Selection.activeGameObject;
        Type d = FindTypeByName("VRC.SDK3.Avatars.Components.VRCAvatarDescriptor");
        if (go == null || d == null) return null;
        return go.GetComponent(d);
    }

    [MenuItem(FaceEmoLaunchMenu, true)]
    static bool ValidateLaunchFaceEmoForSelectedAvatar()
        => FindTypeByName("Suzuryg.FaceEmo.AppMain.FaceEmoLauncher") != null && FaceEmoSelectedDescriptor() != null;

    [MenuItem(FaceEmoLaunchMenu, false, 2000)]
    static void LaunchFaceEmoForSelectedAvatar() => RunWithEvent(LaunchFaceEmo);

    static void LaunchFaceEmo()
    {
        Component descriptor = FaceEmoSelectedDescriptor();
        Type launcher = FindTypeByName("Suzuryg.FaceEmo.AppMain.FaceEmoLauncher");
        if (descriptor == null || launcher == null) return;

        const BindingFlags flags = BindingFlags.Static | BindingFlags.NonPublic | BindingFlags.Public;
        Type loc = FindTypeByName("Suzuryg.FaceEmo.Detail.Localization.LocalizationSetting");
        object table = loc?.GetMethod("GetTable", flags)?.Invoke(null, new[] { loc.GetMethod("GetLocale", flags).Invoke(null, null) });

        MethodInfo canLaunch = launcher.GetMethod("CanLaunch", flags);
        if (canLaunch != null && !(bool)canLaunch.Invoke(null, null)) return;
        if ((bool)launcher.GetMethod("TryLaunchFromExisting", flags).Invoke(null, new object[] { descriptor })) return;
        if ((bool)launcher.GetMethod("TryLaunchFromCheckpoint", flags).Invoke(null, new[] { descriptor, table })) return;
        launcher.GetMethod("LaunchFromNew", flags).Invoke(null, new[] { descriptor, table });
    }
}
