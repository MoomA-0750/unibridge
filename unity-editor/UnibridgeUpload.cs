// =============================================================================
// UnibridgeUpload.cs
// VRChatアバターのアップロード（Phase 3 タスク1）。
//
// UnibridgeTools.cs とは別ファイルにしてある。あちらは「VRCSDKの型に一切依存しない」
// 設計で、SDKの無いプロジェクトでもコンパイルが通ることが前提になっている。
// アップロードはSDKの型に正面から依存するため、同居させるとSDK未導入の
// プロジェクトで Assembly-CSharp-Editor ごと落ち、unibridgeの機能が全部死ぬ。
// そこで #if VRC_SDK_VRCSDK3 で囲い、SDKが無ければスタブだけが残る形にする。
//
// 呼び出しは常駐（StartDaemon）ではなく独立した -executeMethod。理由:
//   - ビルドにはGUIモードのUnityが要る（-batchmode ではSDKのバリデーションが通らない）
//   - 同じプロジェクトを2プロセスで開けないので、backendは先に常駐を落とす
//   - -quit は付けない。asyncの継続がエディタループで回るため、-quit だと
//     完了前にプロセスが落ちる。終わったら自分で EditorApplication.Exit する
//
// 配置先: Assets/Editor/UnibridgeUpload.cs
// =============================================================================

using System;
using UnityEngine;
using UnityEditor;

#if VRC_SDK_VRCSDK3

using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading.Tasks;
using UnityEditor.SceneManagement;
using UnityEngine.SceneManagement;
using VRC.Core;
#if !UDON
// アバターの SDK（ワールドのプロジェクトには無い。UDON はワールドの SDK が定義する）
using VRC.SDK3.Avatars.Components;
using VRC.SDK3A.Editor;
#endif
using VRC.SDKBase;
using VRC.SDKBase.Editor.Api;
using VRC.SDKBase.Validation.Performance;
using VRC.SDKBase.Validation.Performance.Stats;
using VRC.SDKBase.Editor.Validation;

public static class UnibridgeUpload
{
    private const string Tag = "[UnibridgeUpload]";

    // VRChatが受け付けるビルドターゲット。Linuxエディタで動かしているので、
    // うっかり StandaloneLinux64 のバンドルを上げないための歯止め。
    // プラットフォームの切り替えはプロセス内では行わない（ドメインリロードで
    // asyncの継続が消えるため）。ターゲットは起動引数 -buildTarget で決める
    private static readonly BuildTarget[] SupportedTargets =
    {
        BuildTarget.StandaloneWindows64,
        BuildTarget.Android,
        BuildTarget.iOS,
    };

    // -------------------------------------------------------------------------
    // 結果JSON（backendとのインターフェース）
    //
    // 成功・失敗にかかわらず必ず1つ書く。backendはこれを読んで判断する。
    // 起動時に古いファイルを消すので、前回の結果を読んでしまうことはない
    // （プロセスが結果を書く前に死んだ場合はファイルが存在しない）。
    // -------------------------------------------------------------------------

    [Serializable]
    private class RemoteAvatarInfo
    {
        public string id = "";
        public string name = "";
        public string description = "";
        public string releaseStatus = "";
        public int version;
        public string updatedAt = "";
        public string thumbnailImageUrl = "";
        public string authorId = "";
        public string authorName = "";
        public bool ownedByCurrentUser;
    }

    [Serializable]
    private class ValidationIssue
    {
        public string text = "";
        /// <summary>SDKの Auto Fix（Control Panel のボタン）で直せるか</summary>
        public bool fixable;
    }

    /// <summary>SDK の Validations 欄の1行（エラー・警告・情報・リンク）</summary>
    [Serializable]
    private class ReportItem
    {
        /// <summary>"error" / "warning" / "info" / "link"</summary>
        public string level = "";
        public string text = "";
        /// <summary>level=="link" のときの URL</summary>
        public string url = "";
        public bool fixable;
    }

    /// <summary>パフォーマンスランクの1項目（SDK の表示と同じ文面）</summary>
    [Serializable]
    private class PerfStat
    {
        public string category = "";
        /// <summary>"Excellent" / "Good" / "Medium" / "Poor" / "VeryPoor" / "None"</summary>
        public string rating = "";
        public string text = "";
    }

    [Serializable]
    private class CheckReport
    {
        public bool ran;
        public bool mobile;
        public string overallRating = "";
        public ReportItem[] items = new ReportItem[0];
        public PerfStat[] stats = new PerfStat[0];
    }

    [Serializable]
    private class UploadResult
    {
        /// <summary>"prepare" / "execute" / "delete-record"</summary>
        public string phase = "";
        public bool ok;
        /// <summary>失敗時のみ。backendがUIの出し分けに使う識別子（下の一覧参照）</summary>
        public string errorCode = "";
        public string error = "";

        public string scenePath = "";
        public string targetId = "";
        public string targetName = "";
        /// <summary>対象が一意に決まらなかった場合の候補（ambiguous_target）</summary>
        public string[] candidates = new string[0];

        public string buildTarget = "";
        public string platform = "";

        public bool loggedIn;
        public string userDisplayName = "";
        public bool canPublishAvatars;

        /// <summary>"create"（新規作成）または "overwrite"（上書き）</summary>
        public string mode = "";
        /// <summary>"avatar" か "world"（シーンに VRCSceneDescriptor があり、アバターが無ければワールド）</summary>
        public string contentKind = "avatar";
        public string blueprintId = "";
        /// <summary>著作権所有の同意文。ブラウザで全文を出してユーザーに承諾させる</summary>
        public string agreementText = "";
        /// <summary>mode=="overwrite" のときだけ意味を持つ（JsonUtilityはnullを空オブジェクトにする）</summary>
        public RemoteAvatarInfo remote = new RemoteAvatarInfo();

        public bool uploaded;
        public string avatarUrl = "";
        /// <summary>VRChat上の名前（シーン上の GameObject 名 targetName とは別）</summary>
        public string avatarName = "";
        public int version;
        public long bundleBytes;
        /// <summary>新規作成でidをシーンに保存したか（次回から上書きになる）</summary>
        public bool blueprintIdSaved;
        /// <summary>採番したレコードを巻き戻せずに残した場合、その id。backendが後始末に使う</summary>
        public string orphanRecordId = "";

        /// <summary>SDKの検査で見つかった、ビルドを止める問題（validation_failed / build_failed / fix）</summary>
        public ValidationIssue[] validationIssues = new ValidationIssue[0];
        /// <summary>fix で実際に直した問題の文面</summary>
        public string[] fixedIssues = new string[0];
        /// <summary>update-info: 名前・説明・タグ・公開範囲を送ったか / サムネイルを送ったか</summary>
        public bool infoUpdated;
        public bool imageUpdated;

        /// <summary>SDK の Validations 欄と同じ一覧と、パフォーマンスランクの内訳（check / fix）</summary>
        public CheckReport report = new CheckReport();

        public long recordMs;
        public long agreeMs;
        public long buildMs;
        public long uploadMs;
        public long totalMs;

        /// <summary>list-avatars: このアカウントが上げたアバター（VRChat SDK の Content Manager と同じもの）</summary>
        public MyAvatarEntry[] myAvatars = new MyAvatarEntry[0];
    }

    [Serializable]
    private class MyAvatarEntry
    {
        public string id = "";
        public string name = "";
        public string description = "";
        public string releaseStatus = "";
        /// <summary>ISO 8601（UTC）</summary>
        public string updatedAt = "";
        public int version;
        /// <summary>上がっているプラットフォーム（standalonewindows / android / ios）</summary>
        public string[] platforms = new string[0];
        /// <summary>サムネイルを保存したか（-uploadThumbDir/{id}.jpg）</summary>
        public bool thumbnail;
    }

    // errorCode の一覧（backendはこの文字列で分岐する）:
    //   unsupported_build_target … activeBuildTargetがVRChat向けでない
    //   scene_not_found          … シーンを開けなかった
    //   scene_unsaved            … 未保存。そのまま進めるとGTKの保存ダイアログで固まる
    //   no_target                … アバター（VRCAvatarDescriptor）が見つからない
    //   ambiguous_target         … 候補が複数。candidates を見て選び直す
    //   no_descriptor            … 指定されたGameObjectがアバターではない
    //   no_pipeline_manager      … PipelineManagerが付いていない
    //   not_logged_in            … 資格情報を復元できない。Login でログインし直してもらう
    //   login_failed / login_cancelled … Login の失敗・取り消し
    //   cannot_publish           … アバターの公開権限が無いアカウント
    //   remote_not_found         … blueprintIdのアバターがVRChat側に存在しない
    //   not_owner                … blueprintIdが他人のアバター
    //   overwrite_not_allowed    … 上書きになるが許可フラグが無い
    //   blueprint_mismatch       … 確認画面で見せたidと実物が食い違う
    //   not_agreed               … 著作権所有の同意フラグが無い
    //   missing_name             … 新規作成なのに名前が無い
    //   missing_thumbnail        … サムネイル画像が無い／見つからない
    //   builder_unavailable      … SDKのビルダーを取得できない
    //   agreement_failed         … Agree() が失敗した
    //   validation_failed        … SDKの検査で問題が見つかった（validationIssues。採番の前に止める）
    //   build_failed             … ビルド失敗（バリデーション含む。理由はUnityログ）
    //   upload_failed            … アップロード失敗
    //   timeout                  … 自前のタイムアウト
    //   internal_error           … 想定外

    /// <summary>-uploadInfoPath で渡すアバター情報。日本語や改行を含む説明文を
    /// コマンドライン引数に載せずに済むよう、既存の -editsPath と同じくJSONファイルで渡す</summary>
    [Serializable]
    private class UploadInfo
    {
        public string name = "";
        public string description = "";
        public string[] tags = new string[0];
        public string releaseStatus = "private";
        public string thumbnailPath = "";
    }

    // -------------------------------------------------------------------------
    // 実行状態
    // -------------------------------------------------------------------------
    private static UploadResult result;
    private static string resultPath;
    private static double startedAt;
    private static double timeoutSeconds;
    private static bool finished;

    /// <summary>このプロセスで採番したid。アップロードまで到達しなければ消す</summary>
    private static string reservedRecordId;
    private static PipelineManager reservedPipelineManager;

    // -------------------------------------------------------------------------
    // 引数
    // -------------------------------------------------------------------------
    private static string GetArg(string name)
    {
        string[] args = Environment.GetCommandLineArgs();
        for (int i = 0; i < args.Length - 1; i++)
        {
            if (args[i] == name) return args[i + 1];
        }
        return null;
    }

    private static bool GetFlag(string name)
    {
        string v = GetArg(name);
        return v == "1" || string.Equals(v, "true", StringComparison.OrdinalIgnoreCase);
    }

    private static string OutputDir()
    {
        string dir = Environment.GetEnvironmentVariable("UNIBRIDGE_SCREENSHOT_DIR")
                     ?? Path.Combine(Path.GetTempPath(), "unibridge", "screenshots");
        Directory.CreateDirectory(dir);
        return dir;
    }

    // =========================================================================
    // 入口: アバターのアップロード
    //
    // 呼び出し（prepare。読み取りだけなので -batchmode で動く）:
    //   Unity -batchmode -force-vulkan -projectPath <proj> \
    //     -executeMethod UnibridgeUpload.UploadAvatar -uploadPhase prepare \
    //     [-scenePath Assets/Scene/base.unity] [-targetId <GlobalObjectId>]
    //     [-uploadResultPath <出力先>] [-uploadTimeout 300]
    //
    // 呼び出し（execute。ビルドが要るのでGUIモード必須）:
    //   xvfb-run -a -s "-screen 0 1920x1080x24" Unity -force-glcore \
    //     -projectPath <proj> -buildTarget StandaloneWindows64 \
    //     -executeMethod UnibridgeUpload.UploadAvatar -uploadPhase execute \
    //     -scenePath Assets/Scene/base.unity -targetId <GlobalObjectId> \
    //     -uploadInfoPath /tmp/xxx/upload-info.json -uploadAgreed 1 \
    //     [-uploadAllowOverwrite 1 -uploadExpectedBlueprintId avtr_xxx]
    //
    // どちらも -quit を付けないこと（asyncの継続が完了前に落ちる）。
    // =========================================================================
    public static void UploadAvatar()
    {
        Begin(900);
        CloseSceneViews();
        Run(RunUploadAsync);
    }

    // ★アップロードの Unity は窓ありで起きるので、前の配置の Scene ビューが毎コマ描かれる。Android の写しでは、
    //   その描画が「State comes from an incompatible keyword space」を毎コマ書き続け、ログが 30 分で 10GB になり
    //   ビルドが進まなかった（2026-11-13）。アップロードに Scene ビューは要らないので、初めに閉じる
    static void CloseSceneViews()
    {
        try
        {
            foreach (var view in SceneView.sceneViews.ToArray())
            {
                if (view is SceneView sv) sv.Close();
            }
        }
        catch (Exception e)
        {
            Debug.LogWarning("[UnibridgeUpload] could not close Scene views: " + e.Message);
        }
    }

    // =========================================================================
    // 入口: 中断で残ったアバターレコードの掃除
    //
    //   Unity -batchmode -force-vulkan -projectPath <proj> \
    //     -executeMethod UnibridgeUpload.DeleteAvatarRecord -uploadAvatarId avtr_xxx
    //
    // backendがタイムアウトでUnityをkillした場合、finallyが走らないので
    // 空のレコード（version=1 / pendingUpload=true）がVRChat側に残る。
    // 結果JSONの orphanRecordId を見てこれを叩く。
    // =========================================================================
    // =========================================================================
    // 入口: 自分が上げたアバターの一覧（VRChat SDK の Content Manager と同じ）
    //
    //   Unity -batchmode -projectPath <proj> -executeMethod UnibridgeUpload.ListMyAvatars \
    //     -uploadResultPath <結果> -uploadThumbDir <サムネイルの置き場> -uploadTimeout 180
    //
    // 一覧は `GET avatars?user=me&releaseStatus=all`（SDK の ApiAvatar.FetchList(Owner.Mine) と
    // 同じ問い合わせ）。サムネイルはログインが要るので、ここで取って JPEG にして置く
    // =========================================================================
    public static void ListMyAvatars()
    {
        Begin(180);
        result.phase = "list-avatars";
        Run(ListMyAvatarsAsync);
    }

    // =========================================================================
    // 入口: 名前・説明・タグ・公開範囲・サムネイルだけを更新する（ビルドしない）
    //
    //   Unity -batchmode -projectPath <proj> -executeMethod UnibridgeUpload.UpdateAvatarInfoOnly \
    //     -uploadAvatarId avtr_xxx -uploadInfoPath <info.json> -uploadResultPath <結果>
    //
    // SDK の Builder（上げ済みのアバター）や Content Manager で情報を書き換えて保存するのと同じ。
    // 空欄はリモートの今の値を引き継ぐ（上書きのアップロードと同じ決まり）。サムネイルは
    // thumbnailPath が空でなければ送る。自分のアバターでなければ何もしない
    // =========================================================================
    public static void UpdateAvatarInfoOnly()
    {
        Begin(300);
        result.phase = "update-info";
        Run(UpdateAvatarInfoOnlyAsync);
    }

    private static async Task UpdateAvatarInfoOnlyAsync()
    {
        string id = GetArg("-uploadAvatarId") ?? "";
        if (string.IsNullOrWhiteSpace(id))
        {
            SetFail("internal_error", "-uploadAvatarId is required");
            return;
        }
        if (!await InitRemoteConfig()) return;
        if (!await RestoreLogin()) return;

        VRCAvatar remote;
        try
        {
            remote = await VRCApi.GetAvatar(id, forceRefresh: true);
        }
        catch (Exception e)
        {
            SetFail("remote_not_found", $"No avatar on VRChat for blueprintId {id}: {e.Message}");
            return;
        }
        bool owned = APIUser.CurrentUser != null && remote.AuthorId == APIUser.CurrentUser.id;
        result.mode = "overwrite";
        result.blueprintId = id;
        result.remote = new RemoteAvatarInfo
        {
            id = remote.ID ?? id,
            name = remote.Name ?? "",
            description = remote.Description ?? "",
            releaseStatus = remote.ReleaseStatus ?? "",
            version = remote.Version,
            updatedAt = FormatUtc(remote.UpdatedAt),
            thumbnailImageUrl = remote.ThumbnailImageUrl ?? "",
            authorId = remote.AuthorId ?? "",
            authorName = remote.AuthorName ?? "",
            ownedByCurrentUser = owned,
        };
        if (!owned)
        {
            SetFail("not_owner", $"blueprintId {id} belongs to another user");
            return;
        }

        UploadInfo info = LoadUploadInfo();
        var avatar = new VRCAvatar
        {
            ID = id,
            Name = string.IsNullOrWhiteSpace(info.name) ? (remote.Name ?? "") : info.name,
            Description = string.IsNullOrWhiteSpace(info.description) ? (remote.Description ?? "") : info.description,
            Tags = info.tags != null && info.tags.Length > 0 ? info.tags.ToList() : (remote.Tags ?? new List<string>()),
            ReleaseStatus = string.IsNullOrWhiteSpace(info.releaseStatus) ? (remote.ReleaseStatus ?? "private") : info.releaseStatus,
        };

        try
        {
            if (ContentInfoChanged(remote, avatar))
            {
                avatar = await VRCApi.UpdateAvatarInfo(id, avatar);
                result.infoUpdated = true;
                Debug.Log($"{Tag} step info-updated {id}");
            }
            if (!string.IsNullOrWhiteSpace(info.thumbnailPath))
            {
                Action<string, float> onProgress = (status, percentage) =>
                    Debug.Log($"{Tag} progress upload {Mathf.RoundToInt(percentage * 100f)} {status}");
                avatar = await VRCApi.UpdateAvatarImage(id, avatar, info.thumbnailPath, onProgress);
                result.imageUpdated = true;
                Debug.Log($"{Tag} step image-updated {id}");
            }
        }
        catch (Exception e)
        {
            SetFail("upload_failed", e.Message);
            return;
        }
        result.avatarName = avatar.Name ?? "";
        result.version = avatar.Version;
        result.avatarUrl = $"https://vrchat.com/home/avatar/{id}";
        result.ok = true;
    }

    public static void DeleteAvatarRecord()
    {
        Begin(180);
        result.phase = "delete-record";
        Run(DeleteAvatarRecordAsync);
    }

    // =========================================================================
    // 入口: VRChatへのログイン
    //
    //   Unity -batchmode -projectPath <proj> -executeMethod UnibridgeUpload.Login \
    //     -loginRequestPath <依頼> -loginStatusPath <状態> -loginCodePath <コード> \
    //     -loginCancelPath <取り消し> -uploadResultPath <結果> -uploadTimeout 600
    //
    // SDK Control Panel のログイン（VRCSdkControlPanelAccount.AttemptLogin）と同じ手順:
    //   Login → 2FAを要求されたらコードを待って VerifyTwoFactorAuthCode → もう一度 Login。
    // 成功すると ApiCredentials が資格情報を保存する（Control Panel で入れたのと同じ場所）。
    //
    // **パスワードはコマンドライン引数にもログにも載せない。** 依頼ファイル（backendが
    // 0600で書く）を読んだ直後に消し、以後はこのプロセスのメモリにだけ持つ。
    // 2FAのコードも同じ（届いたら読んで消す）。
    //
    // 状態ファイルは画面の出し分け用で、秘密は含まない:
    //   logging_in / needs_code（codeType: totp | email, invalidCode）/ checking_code
    // =========================================================================
    public static void Login()
    {
        Begin(600);
        result.phase = "login";
        Run(LoginAsync);
    }

    [Serializable]
    private class LoginRequest
    {
        public string username = "";
        public string password = "";
    }

    [Serializable]
    private class LoginStatus
    {
        public string state = "";
        public string codeType = "";
        public bool invalidCode;
    }

    private static string loginStatusPath;

    private static void WriteLoginStatus(string state, string codeType = "", bool invalidCode = false)
    {
        if (string.IsNullOrEmpty(loginStatusPath)) return;
        try
        {
            var s = new LoginStatus { state = state, codeType = codeType, invalidCode = invalidCode };
            File.WriteAllText(loginStatusPath, JsonUtility.ToJson(s));
        }
        catch (Exception e)
        {
            Debug.LogWarning($"{Tag} ログイン状態を書けませんでした: {e.Message}");
        }
    }

    /// <summary>ファイルを読んで即座に消す。秘密を渡すファイル用</summary>
    private static string TakeFile(string path)
    {
        string text = File.ReadAllText(path);
        try { File.Delete(path); } catch { }
        return text;
    }

    private class LoginAttempt
    {
        public APIUser user;
        public string error;
        /// <summary>2FAを要求された場合のコードの種類（API2FA の定数）</summary>
        public string twoFactorType;
    }

    private static async Task LoginAsync()
    {
        loginStatusPath = GetArg("-loginStatusPath");
        string requestPath = GetArg("-loginRequestPath");
        string codePath = GetArg("-loginCodePath");
        string cancelPath = GetArg("-loginCancelPath");

        if (string.IsNullOrEmpty(requestPath) || !File.Exists(requestPath))
        {
            SetFail("login_failed", "No login request was passed");
            return;
        }

        LoginRequest request;
        try
        {
            request = JsonUtility.FromJson<LoginRequest>(TakeFile(requestPath));
        }
        catch (Exception e)
        {
            SetFail("login_failed", $"Could not read the login request: {e.Message}");
            return;
        }
        if (string.IsNullOrEmpty(request?.username) || string.IsNullOrEmpty(request.password))
        {
            SetFail("login_failed", "The username or password is empty");
            return;
        }

        WriteLoginStatus("logging_in");
        if (!await InitRemoteConfig()) return;

        // ★Login の前に必ず読み込む（Control Panel も InitAccount で呼んでいる）。
        //   SDKはID・パスワードを付けるリクエストに `GetTwoFactorAuthTokenCookie()` を
        //   無条件で足すが、その Cookie は Load() が作るまで null のままで、
        //   ヘッダーを書き出す所（BestHTTP）でNREになり「Response was null」で落ちる。
        //   保存済みの値が空でも Load() は空の Cookie を作るので、戻り値は見ない
        ApiCredentials.Load();

        // 2FAを通ったあとは Login をもう一度呼ぶ（Control Panel と同じ）。
        // 何度も2FAを要求されるなら何かがおかしいので、回数に上限を置く
        for (int round = 0; round < 3; round++)
        {
            WriteLoginStatus("logging_in");
            LoginAttempt attempt = await LoginOnce(request.username, request.password);

            if (attempt.user != null)
            {
                result.ok = true;
                result.loggedIn = APIUser.IsLoggedIn;
                result.userDisplayName = APIUser.CurrentUser?.displayName ?? attempt.user.displayName ?? "";
                result.canPublishAvatars = APIUser.CurrentUser?.canPublishAvatars ?? false;
                PlayerPrefs.Save();
                Debug.Log($"{Tag} logged in as {result.userDisplayName} (canPublishAvatars={result.canPublishAvatars})");
                return;
            }
            if (attempt.error != null)
            {
                SetFail("login_failed", attempt.error);
                return;
            }

            // --- 2FA。コードが届くまで待つ（何度でも打ち直せる） ---------------
            string codeType = attempt.twoFactorType == API2FA.EMAIL_BASED_ONE_TIME_PASSWORD_AUTHENTICATION
                ? "email"
                : "totp";
            bool invalid = false;
            while (true)
            {
                WriteLoginStatus("needs_code", codeType, invalid);
                double nextCheck = 0;
                bool seen = false;
                bool arrived = await WaitUntil(() =>
                {
                    // ファイルの有無を毎フレーム見に行かない。
                    // ★一度見つけたら覚えておく。WaitUntil は抜けたあと条件をもう一度
                    //   呼ぶので、間引きの間隔に当たると「まだ」と答えてしまい、
                    //   コードが届いたのに時間切れ扱いで黙って終わっていた（2026-10-05）
                    if (seen) return true;
                    if (EditorApplication.timeSinceStartup < nextCheck) return false;
                    nextCheck = EditorApplication.timeSinceStartup + 0.3;
                    seen = File.Exists(codePath) || File.Exists(cancelPath);
                    return seen;
                }, timeoutSeconds);
                if (!arrived) return; // タイムアウトは TimeoutTick が記録する

                if (File.Exists(cancelPath))
                {
                    try { File.Delete(cancelPath); } catch { }
                    APIUser.Logout();
                    SetFail("login_cancelled", "The login was cancelled");
                    return;
                }

                string code = TakeFile(codePath).Trim();
                WriteLoginStatus("checking_code", codeType);
                string verifyError = await VerifyCode(code, attempt.twoFactorType, request.username, request.password);
                if (verifyError == null) break;
                Debug.LogWarning($"{Tag} 2FA code rejected: {verifyError}");
                invalid = true;
            }
        }

        SetFail("login_failed", "VRChat kept asking for a two-factor code");
    }

    private static async Task<LoginAttempt> LoginOnce(string username, string password)
    {
        var done = new TaskCompletionSource<LoginAttempt>();

        // 3つのコールバックの扱いは Control Panel（AttemptLogin）に合わせる。
        // どれが来ても必ず done を立てる（RestoreLogin のコメントと同じ理由）
        APIUser.Login(username, password,
            c =>
            {
                try
                {
                    var user = c?.Model as APIUser;
                    if (user == null)
                    {
                        done.TrySetResult(new LoginAttempt { error = "the API returned no user" });
                        return;
                    }
                    if (c.Cookies.ContainsKey("twoFactorAuth"))
                        ApiCredentials.Set(user.username, username, "vrchat", c.Cookies["auth"], c.Cookies["twoFactorAuth"]);
                    else if (c.Cookies.ContainsKey("auth"))
                        ApiCredentials.Set(user.username, username, "vrchat", c.Cookies["auth"]);
                    else
                        ApiCredentials.SetHumanName(user.username);
                    done.TrySetResult(new LoginAttempt { user = user });
                }
                catch (Exception e)
                {
                    done.TrySetResult(new LoginAttempt { error = e.Message });
                }
            },
            c => done.TrySetResult(new LoginAttempt
            {
                error = string.IsNullOrEmpty(c?.Error) ? "VRChat rejected the login" : c.Error,
            }),
            c =>
            {
                try
                {
                    if (c != null && c.Cookies.ContainsKey("auth"))
                        ApiCredentials.Set(username, username, "vrchat", c.Cookies["auth"]);
                    var model = c?.Model as API2FA;
                    string type = model != null &&
                                  model.requiresTwoFactorAuth.Contains(API2FA.EMAIL_BASED_ONE_TIME_PASSWORD_AUTHENTICATION) &&
                                  !model.requiresTwoFactorAuth.Contains(API2FA.TIME_BASED_ONE_TIME_PASSWORD_AUTHENTICATION)
                        ? API2FA.EMAIL_BASED_ONE_TIME_PASSWORD_AUTHENTICATION
                        : API2FA.TIME_BASED_ONE_TIME_PASSWORD_AUTHENTICATION;
                    done.TrySetResult(new LoginAttempt { twoFactorType = type });
                }
                catch (Exception e)
                {
                    done.TrySetResult(new LoginAttempt { error = e.Message });
                }
            });

        if (!await WaitUntil(() => done.Task.IsCompleted, 60))
            return new LoginAttempt { error = "Timed out while logging in to VRChat" };
        return done.Task.Result;
    }

    private static async Task<string> VerifyCode(string code, string type, string username, string password)
    {
        var done = new TaskCompletionSource<string>();
        APIUser.VerifyTwoFactorAuthCode(code, type, username, password,
            _ => done.TrySetResult(null),
            c => done.TrySetResult(string.IsNullOrEmpty(c?.Error) ? "the code was not accepted" : c.Error));
        if (!await WaitUntil(() => done.Task.IsCompleted, 60))
            return "Timed out while checking the code";
        return done.Task.Result;
    }

    private static void Begin(double defaultTimeout)
    {
        result = new UploadResult();
        finished = false;
        reservedRecordId = null;
        reservedPipelineManager = null;
        startedAt = EditorApplication.timeSinceStartup;
        timeoutSeconds = defaultTimeout;

        resultPath = GetArg("-uploadResultPath");
        if (string.IsNullOrEmpty(resultPath))
            resultPath = Path.Combine(OutputDir(), "upload-result.json");

        // 前回の結果を読まれないよう、先に消しておく
        try { if (File.Exists(resultPath)) File.Delete(resultPath); } catch { }

        string timeoutArg = GetArg("-uploadTimeout");
        if (!string.IsNullOrEmpty(timeoutArg) &&
            double.TryParse(timeoutArg, System.Globalization.NumberStyles.Float,
                            System.Globalization.CultureInfo.InvariantCulture, out double t) && t > 0)
        {
            timeoutSeconds = t;
        }

        // 自前のタイムアウト。何かがモーダルを出すとメインスレッドごと止まるので
        // これは万能ではない（その場合はbackendがkillする）が、ネットワーク待ちなど
        // エディタループが回っているままのハングはここで拾える
        EditorApplication.update += TimeoutTick;
    }

    /// <summary>
    /// 本体を走らせ、終わったら必ず結果JSONを書いてプロセスを終える。
    /// 失敗を記録する SetFail は Exit を呼ばない。ExecuteUpload の finally（採番の
    /// 巻き戻し）を確実に通してから終了させたいため、終了はここに一本化してある。
    /// </summary>
    private static async void Run(Func<Task> body)
    {
        try
        {
            await body();
        }
        catch (Exception e)
        {
            Debug.LogError($"{Tag} unexpected failure: {e}");
            SetFail("internal_error", e.Message);
        }
        // 成功も失敗も記録しないまま抜けた場合。理由の無い失敗を返さない
        if (!result.ok && string.IsNullOrEmpty(result.errorCode))
            SetFail("internal_error", $"The {result.phase} step ended without recording a result");
        Finish();
    }

    private static void TimeoutTick()
    {
        if (finished) return;
        if (EditorApplication.timeSinceStartup - startedAt < timeoutSeconds) return;

        // ここから DeleteAvatar を await する余地は無いので、採番したidを
        // 結果JSONに載せてbackendに後始末（DeleteAvatarRecord）を任せる
        result.orphanRecordId = reservedRecordId ?? "";
        SetFail("timeout", $"Timed out after {timeoutSeconds} seconds");
        Finish();
    }

    // =========================================================================
    // prepare / execute 共通の前段
    // =========================================================================
    private static async Task RunUploadAsync()
    {
        string phase = GetArg("-uploadPhase") ?? "prepare";
        result.phase = phase;

        if (phase != "prepare" && phase != "execute")
        {
            SetFail("internal_error", $"-uploadPhase must be prepare or execute: {phase}");
            return;
        }

        // --- ビルドターゲット（プロセス内では切り替えない） -------------------
        BuildTarget buildTarget = EditorUserBuildSettings.activeBuildTarget;
        result.buildTarget = buildTarget.ToString();
        result.platform = VRC.Tools.Platform;
        if (!SupportedTargets.Contains(buildTarget))
        {
            SetFail("unsupported_build_target",
                    $"Build target not accepted by VRChat: {buildTarget} (pass it with -buildTarget at startup)");
            return;
        }

        // --- 対象の解決 -------------------------------------------------------
        if (!TryOpenScene(out Scene scene)) return;
        // ワールドのシーン（VRCSceneDescriptor があり、アバターが無い）はワールドとして上げる
        GameObject worldDescriptor = FindWorldDescriptor(scene);
        if (worldDescriptor != null
#if !UDON
            && !scene.GetRootGameObjects().Any(r => r.GetComponentInChildren<VRCAvatarDescriptor>(true) != null)
#endif
            )
        {
            await RunWorldUploadAsync(scene, worldDescriptor, phase);
            return;
        }
#if UDON
        SetFail("no_target", $"No world (VRC Scene Descriptor) in the scene: {scene.path}");
        await Task.CompletedTask;
#else
        if (!TryResolveTarget(scene, out GameObject targetGo)) return;

        if (targetGo.GetComponent<VRCAvatarDescriptor>() == null)
        {
            SetFail("no_descriptor", $"No VRCAvatarDescriptor on: {targetGo.name}");
            return;
        }
        if (!targetGo.TryGetComponent<PipelineManager>(out var pipelineManager))
        {
            SetFail("no_pipeline_manager", $"No PipelineManager on: {targetGo.name}");
            return;
        }

        // --- 【罠3】未保存シーンはGTKの保存ダイアログで固まる ------------------
        // SDKのビルドが活動中シーンを保存しようとする。untitledだと
        // ネイティブのファイル保存ダイアログが開いて無応答のまま止まる
        if (string.IsNullOrEmpty(scene.path))
        {
            SetFail("scene_unsaved", "The scene has never been saved. Save it as a file and try again");
            return;
        }
        if (scene.isDirty)
        {
            SetFail("scene_unsaved", $"The scene has unsaved changes: {scene.path}");
            return;
        }

        // --- 認証（unibridgeは資格情報を持たない。GUIで入れた分を復元する）-----
        if (!await InitRemoteConfig()) return;
        if (!await RestoreLogin()) return;

        result.agreementText = VRCCopyrightAgreement.AgreementText;

        // --- 新規か上書きか ---------------------------------------------------
        string blueprintId = pipelineManager.blueprintId ?? "";
        bool overwrite = !string.IsNullOrWhiteSpace(blueprintId);
        result.mode = overwrite ? "overwrite" : "create";
        result.blueprintId = overwrite ? blueprintId : "";

        VRCAvatar remote = default;
        if (overwrite)
        {
            try
            {
                remote = await VRCApi.GetAvatar(blueprintId, forceRefresh: true);
            }
            catch (Exception e)
            {
                SetFail("remote_not_found",
                        $"No avatar on VRChat for blueprintId {blueprintId}: {e.Message}");
                return;
            }

            bool owned = APIUser.CurrentUser != null && remote.AuthorId == APIUser.CurrentUser.id;
            result.remote = new RemoteAvatarInfo
            {
                id = remote.ID ?? blueprintId,
                name = remote.Name ?? "",
                description = remote.Description ?? "",
                releaseStatus = remote.ReleaseStatus ?? "",
                version = remote.Version,
                updatedAt = FormatUtc(remote.UpdatedAt),
                thumbnailImageUrl = remote.ThumbnailImageUrl ?? "",
                authorId = remote.AuthorId ?? "",
                authorName = remote.AuthorName ?? "",
                ownedByCurrentUser = owned,
            };
            if (!owned)
            {
                SetFail("not_owner", $"blueprintId {blueprintId} belongs to another user");
                return;
            }
        }

        if (phase == "prepare")
        {
            Debug.Log($"{Tag} prepare ok: mode={result.mode} blueprintId={(overwrite ? blueprintId : "<EMPTY>")}");
            result.ok = true;
            return;
        }

        await ExecuteUpload(targetGo, pipelineManager, scene, overwrite, remote);
#endif
    }

    // =========================================================================
    // execute 本体
    // =========================================================================
#if !UDON
    /// <summary>
    /// backend が置く門の印（ファイル）ができるまで待つ。引数が無ければすぐ通す。
    /// 門が開いたら、揃えられたファイルを読み込み直す（ビルドの門のとき）
    /// </summary>
    private static async Task<bool> WaitGate(string arg, string what)
    {
        string gate = GetArg(arg);
        if (string.IsNullOrEmpty(gate)) return true;
        Debug.Log($"{Tag} step waiting-{what}-gate");
        var limit = DateTime.UtcNow.AddMinutes(40);
        while (!File.Exists(gate))
        {
            // 先の送り先が失敗した（backend が取りやめの印を置く）
            if (File.Exists(gate + ".cancel")) { Debug.Log($"{Tag} step {what}-gate-cancelled"); return false; }
            if (DateTime.UtcNow > limit) return false;
            await Task.Delay(500);
        }
        if (what == "build") AssetDatabase.Refresh();
        Debug.Log($"{Tag} step {what}-gate-open");
        return true;
    }

    private static async Task ExecuteUpload(
        GameObject targetGo, PipelineManager pipelineManager, Scene scene,
        bool overwrite, VRCAvatar remote)
    {
        // ビルドだけ（送らない・採番しない・同意を送らない）。速さを測る・写しを温めるため
        bool buildOnly = GetFlag("-buildOnly");
        // --- 確認を経ていないリクエストは通さない（決定1・2）-------------------
        if (!buildOnly && !GetFlag("-uploadAgreed"))
        {
            SetFail("not_agreed", "The copyright agreement was not confirmed (-uploadAgreed 1 is required)");
            return;
        }
        if (overwrite && !buildOnly)
        {
            if (!GetFlag("-uploadAllowOverwrite"))
            {
                SetFail("overwrite_not_allowed",
                        $"This would overwrite the existing avatar '{result.remote.name}'. Confirm and allow it first");
                return;
            }
            string expected = GetArg("-uploadExpectedBlueprintId");
            if (string.IsNullOrWhiteSpace(expected) || expected != pipelineManager.blueprintId)
            {
                SetFail("blueprint_mismatch",
                        $"The overwrite target id does not match (given: {expected ?? "(none)"} / actual: {pipelineManager.blueprintId})");
                return;
            }
        }

        UploadInfo info = LoadUploadInfo();
        if (!overwrite && !buildOnly && string.IsNullOrWhiteSpace(info.name))
        {
            SetFail("missing_name", "Creating a new avatar requires a name");
            return;
        }
        if (!overwrite && string.IsNullOrWhiteSpace(info.thumbnailPath))
        {
            SetFail("missing_thumbnail", "Creating a new avatar requires a thumbnail image");
            return;
        }
        if (!string.IsNullOrWhiteSpace(info.thumbnailPath) && !File.Exists(info.thumbnailPath))
        {
            SetFail("missing_thumbnail", $"Thumbnail image not found: {info.thumbnailPath}");
            return;
        }

        // --- 【罠4】ビルダーの取得は ShowControlPanel() を正規手順で -----------
        IVRCSdkAvatarBuilderApi builder = await AcquireBuilder();
        if (builder == null)
        {
            SetFail("builder_unavailable", "Could not obtain the VRChat SDK builder");
            return;
        }

        // 進捗は既存のSSE経路でブラウザまで届く。frontendがパースできるよう
        // "progress <build|upload> <0-100|-> <status>" の形に固定する
        builder.OnSdkBuildProgress += (_, status) => Debug.Log($"{Tag} progress build - {status}");
        builder.OnSdkBuildError += (_, err) => Debug.LogError($"{Tag} build error: {err}");

        // --- SDKの検査を採番の前に走らせる ------------------------------------
        // ビルドも同じ検査をするが、そこで落ちると「VRChatに記録を作ってから
        // 巻き戻す」ことになる。問題の一覧と、それぞれ Auto Fix で直せるかを返す
        List<VRCSdkControlPanel.Issue> preIssues = RunAvatarCheck(builder, targetGo);
        if (preIssues != null && preIssues.Count > 0)
        {
            result.validationIssues = ToValidationIssues(preIssues);
            SetFail("validation_failed",
                    $"The VRChat SDK found {preIssues.Count} problem(s) that stop the build");
            return;
        }

        var avatar = new VRCAvatar
        {
            Name = string.IsNullOrWhiteSpace(info.name) ? (remote.Name ?? "") : info.name,
            Description = string.IsNullOrWhiteSpace(info.description)
                ? (overwrite ? (remote.Description ?? "") : "")
                : info.description,
            Tags = info.tags != null && info.tags.Length > 0
                ? info.tags.ToList()
                : (overwrite ? (remote.Tags ?? new List<string>()) : new List<string>()),
            ReleaseStatus = string.IsNullOrWhiteSpace(info.releaseStatus)
                ? (overwrite ? (remote.ReleaseStatus ?? "private") : "private")
                : info.releaseStatus,
            ID = overwrite ? pipelineManager.blueprintId : null,
        };

        var sw = System.Diagnostics.Stopwatch.StartNew();

        try
        {
            // --- 1. 新規なら採番。ここで初めてVRChat側に書き込みが起きる --------
            if (!overwrite && !buildOnly)
            {
                long t0 = sw.ElapsedMilliseconds;
                VRCAvatar created = await VRCApi.CreateAvatarRecord(avatar);
                result.recordMs = sw.ElapsedMilliseconds - t0;
                if (string.IsNullOrWhiteSpace(created.ID))
                {
                    SetFail("upload_failed", "Failed to reserve an avatar ID");
                    return;
                }
                avatar = created;
                // ビルドがidをバンドルに焼き込むので、ビルド前に入れる必要がある
                Undo.RecordObject(pipelineManager, "Assigning a new blueprint id");
                pipelineManager.blueprintId = created.ID;
                EditorUtility.SetDirty(pipelineManager);
                reservedRecordId = created.ID;
                reservedPipelineManager = pipelineManager;
                result.blueprintId = created.ID;
                Debug.Log($"{Tag} step record-created {created.ID}");
            }

            // --- 2. 著作権同意 -------------------------------------------------
            // ブラウザでユーザーが承諾済み（-uploadAgreed）であることを前提に、
            // このUnityセッション分の同意をAPIへ送る。HasAgreement が
            // 「API側の同意 かつ そのセッションでの同意」を要求するため、
            // プロセスを起こすたびに1回必要（＝将来のQuest分でも各プロセスで呼ぶ）
            if (!buildOnly)
            {
                long t0 = sw.ElapsedMilliseconds;
                bool agreed = await AgreeCopyright(pipelineManager.blueprintId);
                result.agreeMs = sw.ElapsedMilliseconds - t0;
                if (!agreed)
                {
                    SetFail("agreement_failed", "Could not send the copyright agreement to VRChat");
                    return;
                }
                Debug.Log($"{Tag} step agreed {pipelineManager.blueprintId}");
            }

            // --- 3. ビルド -----------------------------------------------------
            // 並べてビルドするとき: 先の送り先（PC）のビルドが済み、その結果がこの写しに揃うまで待つ
            // （SDK は送り先の間で同期パラメータを揃えるため PC を先にビルドする。backend が門の印を置く）
            if (!await WaitGate("-buildGate", "build"))
            {
                SetFail("gate_timeout", "Timed out waiting for the previous platform's build");
                return;
            }
            string bundlePath;
            // ★テストビルド（ビルドだけ）で作った中身を、何も変わっていなければアップロードで使い回す（2026-11-19、
            //   本人の頼み。モバイルの確かめのビルドと、アップロードのビルドで同じものを2回作っていた）。
            //   上書き（ID が決まっている）のときだけ。中身に ID が焼き込まれるので、新規では使えない
            string fingerprint = overwrite ? BuildFingerprint(scene, targetGo, pipelineManager.blueprintId) : null;
            string reused = !buildOnly && fingerprint != null && !GetFlag("-noBundleReuse") ? ReusableBundle(fingerprint) : null;
            if (reused != null)
            {
                bundlePath = reused;
                result.bundleBytes = new FileInfo(bundlePath).Length;
                // 並べてビルドしているとき、backend はこの行で次の送り先の門を開ける（ビルドしたときと同じ行を出す）
                Debug.Log($"{Tag} step built {bundlePath} ({result.bundleBytes} bytes) reused");
                Debug.Log($"{Tag} テストビルドの中身を使い回します（シーンと素材が変わっていないので、ビルドを飛ばします）");
                if (!await CheckBundleSize(bundlePath, result.bundleBytes)) return;
            }
            else
            {
                long t0 = sw.ElapsedMilliseconds;
                try
                {
                    bundlePath = await builder.Build(targetGo);
                }
                catch (Exception e)
                {
                    // バリデーション失敗の理由は例外に乗らない（SDKが e.Message しか
                    // errorTask に入れないため）。Unityログの
                    // "Encountered the following validation issues during build:" の
                    // 直後に出ているので、backend側で拾う（タスク4）。
                    // 検査で落ちた場合は、パネルに残った一覧も返す
                    result.validationIssues = ToValidationIssues(CollectIssues(targetGo));
                    SetFail("build_failed", e.Message);
                    return;
                }
                result.buildMs = sw.ElapsedMilliseconds - t0;
                if (string.IsNullOrWhiteSpace(bundlePath) || !File.Exists(bundlePath))
                {
                    SetFail("build_failed", "No asset bundle was produced");
                    return;
                }
                result.bundleBytes = new FileInfo(bundlePath).Length;
                Debug.Log($"{Tag} step built {bundlePath} ({result.bundleBytes} bytes)");
                // ★VRChat の大きさの上限を越えたバンドルを送らない。Android/iOS で上限（10MB・展開後 40MB）の約 2 倍の
                //   版が上がり、クライアントで「Security Checks Failed」になって使えなかった（2026-11-19、検証用アバタープロジェクト。
                //   SDK の窓を通さないので SDK の確かめが効いていなかった）
                if (!await CheckBundleSize(bundlePath, result.bundleBytes)) return;
                if (fingerprint != null) KeepBundle(bundlePath, fingerprint);
            }

            if (buildOnly)
            {
                result.totalMs = sw.ElapsedMilliseconds;
                result.ok = true;
                Debug.Log($"{Tag} step build-only done");
                return;
            }

            // 送信は1件ずつ（同じアバターの情報・サムネイルを2つのプロセスが同時に送ると、送りかけを消し合う）
            if (!await WaitGate("-sendGate", "send"))
            {
                SetFail("gate_timeout", "Timed out waiting for the previous platform's upload");
                return;
            }

            // --- 4. アップロード -----------------------------------------------
            {
                long t0 = sw.ElapsedMilliseconds;
                Action<string, float> onProgress = (status, percentage) =>
                    Debug.Log($"{Tag} progress upload {Mathf.RoundToInt(percentage * 100f)} {status}");
                VRCAvatar uploaded;
                try
                {
                    if (!overwrite)
                    {
                        uploaded = await VRCApi.CreateNewAvatar(
                            avatar.ID, avatar, bundlePath, info.thumbnailPath, onProgress);
                    }
                    else
                    {
                        // 情報が変わっていれば先に反映する（バンドル更新で
                        // 名前・説明を巻き戻してしまわないよう、SDKと同じ順序にする）
                        if (ContentInfoChanged(remote, avatar))
                        {
                            avatar = await VRCApi.UpdateAvatarInfo(avatar.ID, avatar);
                        }
                        if (!string.IsNullOrWhiteSpace(info.thumbnailPath))
                        {
                            avatar = await VRCApi.UpdateAvatarImage(
                                avatar.ID, avatar, info.thumbnailPath, onProgress);
                        }
                        uploaded = await VRCApi.UpdateAvatarBundle(
                            avatar.ID, avatar, bundlePath, onProgress);
                    }
                }
                catch (Exception e)
                {
                    SetFail("upload_failed", e.Message);
                    return;
                }
                result.uploadMs = sw.ElapsedMilliseconds - t0;
                result.uploaded = true;
                result.version = uploaded.Version;
                result.avatarUrl = $"https://vrchat.com/home/avatar/{avatar.ID}";
                result.avatarName = uploaded.Name ?? avatar.Name ?? "";
                Debug.Log($"{Tag} step uploaded {avatar.ID} version={uploaded.Version}");
            }

            // --- 5. 採番したidをシーンに保存 -------------------------------------
            // 保存しないと次回も新規作成になり、アップロードのたびにアバターが増える
            if (!overwrite)
            {
                reservedRecordId = null; // 成功したので巻き戻さない
                result.blueprintIdSaved = SaveScene(scene);
            }

            result.totalMs = sw.ElapsedMilliseconds;
            result.ok = true;
        }
        finally
        {
            // 【罠6】採番だけして先に進めなかった場合、空のレコードを残さない
            if (!string.IsNullOrEmpty(reservedRecordId))
            {
                string orphan = reservedRecordId;
                reservedRecordId = null;
                try
                {
                    await VRCApi.DeleteAvatar(orphan);
                    Debug.Log($"{Tag} step record-deleted {orphan}");
                    if (reservedPipelineManager != null)
                    {
                        // ビルド中にSDKがシーンを保存してidを書き込んでいる可能性があるので、
                        // 戻したうえでもう一度保存する
                        Undo.RecordObject(reservedPipelineManager, "Clearing id after a failed upload");
                        reservedPipelineManager.blueprintId = "";
                        EditorUtility.SetDirty(reservedPipelineManager);
                        SaveScene(scene);
                    }
                }
                catch (Exception e)
                {
                    // 消せなかった場合はbackendに後始末を任せる
                    result.orphanRecordId = orphan;
                    Debug.LogError($"{Tag} " + UnibridgeError.Text("upload.record_delete_failed", $"Failed to delete the reserved record {orphan}: {e.Message}", "id", orphan, "detail", e.Message));
                }
            }
        }
    }
#endif

    private static async Task ListMyAvatarsAsync()
    {
        if (!await InitRemoteConfig()) return;
        if (!await RestoreLogin()) return;

        var all = new List<VRCAvatar>();
        try
        {
            for (int offset = 0; offset < 500; offset += 100)
            {
                var page = await VRCApi.Get<List<VRCAvatar>>("avatars", new Dictionary<string, string>
                {
                    { "user", "me" },
                    { "releaseStatus", "all" },
                    { "sort", "updated" },
                    { "order", "descending" },
                    { "n", "100" },
                    { "offset", offset.ToString() },
                }, forceRefresh: true);
                if (page == null || page.Count == 0) break;
                all.AddRange(page);
                if (page.Count < 100) break;
            }
        }
        catch (Exception e)
        {
            SetFail("internal_error", $"Could not fetch your avatars: {e.Message}");
            return;
        }

        string thumbDir = GetArg("-uploadThumbDir");
        if (!string.IsNullOrEmpty(thumbDir)) Directory.CreateDirectory(thumbDir);

        var entries = new List<MyAvatarEntry>();
        foreach (var a in all)
        {
            var e = new MyAvatarEntry
            {
                id = a.ID ?? "",
                name = a.Name ?? "",
                description = a.Description ?? "",
                releaseStatus = a.ReleaseStatus ?? "",
                updatedAt = a.UpdatedAt.ToUniversalTime().ToString("o"),
                version = a.Version,
                platforms = (a.UnityPackages ?? new List<VRCUnityPackage>())
                    .Select(p => p.Platform ?? "").Where(p => p.Length > 0).Distinct().ToArray(),
            };
            // サムネイル（ログインが要る）。取れなくても一覧は返す
            if (!string.IsNullOrEmpty(thumbDir) && !string.IsNullOrEmpty(a.ThumbnailImageUrl) && entries.Count < 100)
            {
                try
                {
                    Texture2D tex = await VRCApi.GetImage(a.ThumbnailImageUrl);
                    if (tex != null)
                    {
                        File.WriteAllBytes(Path.Combine(thumbDir, e.id + ".jpg"), tex.EncodeToJPG(80));
                        e.thumbnail = true;
                    }
                }
                catch (Exception ex)
                {
                    Debug.LogWarning($"{Tag} thumbnail for {e.id} failed: {ex.Message}");
                }
            }
            entries.Add(e);
        }
        result.myAvatars = entries.ToArray();
        Debug.Log($"{Tag} step listed {entries.Count} avatars");
        result.ok = true;
    }

    private static async Task DeleteAvatarRecordAsync()
    {
        string id = GetArg("-uploadAvatarId");
        if (string.IsNullOrWhiteSpace(id))
        {
            SetFail("internal_error", "-uploadAvatarId was not specified");
            return;
        }
        result.blueprintId = id;

        if (!await InitRemoteConfig()) return;
        if (!await RestoreLogin()) return;

        try
        {
            await VRCApi.DeleteAvatar(id);
        }
        catch (Exception e)
        {
            SetFail("internal_error", $"Could not delete record {id}: {e.Message}");
            return;
        }
        Debug.Log($"{Tag} step record-deleted {id}");
        result.ok = true;
    }

    // =========================================================================
    // 部品
    // =========================================================================

    private static bool TryOpenScene(out Scene scene)
    {
        scene = default;
        string scenePath = GetArg("-scenePath");

        if (string.IsNullOrEmpty(scenePath))
        {
            // 指定が無ければ現在開いているシーンを使う。
            // -executeMethod で起動した直後は無題（path が空）のシーンなので、
            // そのまま進めるとSDKが保存ダイアログを開いて固まる
            Scene active = SceneManager.GetActiveScene();
            if (!active.IsValid())
            {
                SetFail("scene_not_found", "-scenePath was not given and no scene is open");
                return false;
            }
            if (string.IsNullOrEmpty(active.path))
            {
                SetFail("scene_unsaved",
                        "The open scene has unsaved changes. Point -scenePath at a saved scene");
                return false;
            }
            scene = active;
            result.scenePath = active.path;
            return true;
        }

        try
        {
            scene = EditorSceneManager.OpenScene(scenePath, OpenSceneMode.Single);
        }
        catch (Exception e)
        {
            SetFail("scene_not_found", $"Cannot open scene: {scenePath} ({e.Message})");
            return false;
        }
        if (!scene.IsValid())
        {
            SetFail("scene_not_found", $"Cannot open scene: {scenePath}");
            return false;
        }
        result.scenePath = scene.path;
        Debug.Log($"{Tag} opened scene: {scene.path}");
        return true;
    }

    /// <summary>
    /// 対象アバターを決める。-targetId（GlobalObjectId。Hierarchyパネルが持っている形）が
    /// 第一で、-targetPath（シーンルートからの相対パス）が代替。どちらも無ければ
    /// シーン内のVRCAvatarDescriptorが1つだけの場合に限り自動で選ぶ。
    /// </summary>
#if !UDON
    private static bool TryResolveTarget(Scene scene, out GameObject go) =>
        TryResolveTarget(scene, GetArg("-targetId"), GetArg("-targetPath"), result, out go);

    /// <summary>対象と結果の置き場を引数で受ける版（常駐の下調べは呼び出しごとに別の結果を持つ）</summary>
    private static bool TryResolveTarget(Scene scene, string targetId, string targetPath, UploadResult r, out GameObject go)
    {
        go = null;

        if (!string.IsNullOrEmpty(targetId))
        {
            if (!GlobalObjectId.TryParse(targetId, out GlobalObjectId gid))
            {
                SetFail(r, "no_target", $"Failed to parse GlobalObjectId: {targetId}");
                return false;
            }
            go = GlobalObjectId.GlobalObjectIdentifierToObjectSlow(gid) as GameObject;
            if (go == null)
            {
                SetFail(r, "no_target", $"The specified GameObject was not found: {targetId}");
                return false;
            }
            r.targetId = targetId;
            r.targetName = go.name;
            return true;
        }

        if (!string.IsNullOrEmpty(targetPath))
        {
            string[] parts = targetPath.Split('/');
            GameObject root = scene.GetRootGameObjects().FirstOrDefault(x => x.name == parts[0]);
            go = root == null
                ? null
                : parts.Length == 1
                    ? root
                    : root.transform.Find(string.Join("/", parts.Skip(1)))?.gameObject;
            if (go == null)
            {
                SetFail(r, "no_target", $"The specified GameObject was not found: {targetPath}");
                return false;
            }
            r.targetName = go.name;
            r.targetId = GlobalObjectId.GetGlobalObjectIdSlow(go).ToString();
            return true;
        }

        GameObject[] avatars = scene.GetRootGameObjects()
            .SelectMany(x => x.GetComponentsInChildren<VRCAvatarDescriptor>(true))
            .Select(d => d.gameObject)
            .Distinct()
            .ToArray();

        if (avatars.Length == 0)
        {
            SetFail(r, "no_target", $"No avatar (VRCAvatarDescriptor) in the scene: {scene.path}");
            return false;
        }
        if (avatars.Length > 1)
        {
            r.candidates = avatars.Select(d => d.name).ToArray();
            SetFail(r, "ambiguous_target",
                    $"The scene has more than one avatar ({string.Join(", ", r.candidates)}). Pick one with -targetId");
            return false;
        }

        go = avatars[0];
        r.targetName = go.name;
        r.targetId = GlobalObjectId.GetGlobalObjectIdSlow(go).ToString();
        return true;
    }
#endif

    /// <summary>RemoteConfigの初期化を待つ。ビルダーの取得と認証の前提</summary>
    private static Task<bool> InitRemoteConfig() => InitRemoteConfig(result, 30);

    private static async Task<bool> InitRemoteConfig(UploadResult r, double waitSeconds)
    {
        if (ConfigManager.RemoteConfig.IsInitialized()) return true;

        VRC.Core.API.SetOnlineMode(true);
        ConfigManager.RemoteConfig.Init();

        if (!await WaitUntil(() => ConfigManager.RemoteConfig.IsInitialized(), waitSeconds))
        {
            SetFail(r, "not_logged_in", "Could not initialize VRChat RemoteConfig (check your network)");
            return false;
        }
        Debug.Log($"{Tag} remote config initialized");
        return true;
    }

    /// <summary>
    /// 保存済みの資格情報を復元する（Control Panel か Login で入れたもの）。
    /// unibridge自身は認証情報を保持しない。
    /// 保存先は PlayerPrefs（~/.config/unity3d/&lt;Company&gt;/&lt;Product&gt;/prefs）と
    /// 同ディレクトリのCookieJar。2FAはこの経路では再要求されない。
    /// </summary>
    private static Task<bool> RestoreLogin() => RestoreLogin(result, 60);

    private static async Task<bool> RestoreLogin(UploadResult r, double waitSeconds)
    {
        if (!APIUser.IsLoggedIn)
        {
            if (!ApiCredentials.Load())
            {
                SetFail(r, "not_logged_in",
                        "Not logged in to VRChat in this project");
                return false;
            }

            var done = new TaskCompletionSource<string>();

            // **`c` は null で来る。** SDKは受け取った `ApiContainer` を
            // `ApiModelContainer<APIUser>` にキャストしてから渡すので、
            // モデルを伴わない応答（資格情報が通らなかったとき）は null になる。
            //
            // ここで例外を投げると `done` が永久に立たず、下の `WaitUntil` が
            // 時間切れになって**「Timed out」という嘘の理由**だけが残る。本当の理由はNREに
            // 飲み込まれてUnityのログにしか出ない（2026-08-13に実測）。
            // コールバックは何があっても `done` を立てること。
            //
            // 文面が英語なのは `SetFail` のdocコメントと同じ理由。ここは
            // `SetFail` ではないが、下で `{error}` として詳細行に埋め込まれる。
            APIUser.InitialFetchCurrentUser(
                c => done.TrySetResult(c?.Model is APIUser
                        ? null
                        : "the API returned no user for the stored credentials"),
                c => done.TrySetResult(string.IsNullOrEmpty(c?.Error)
                        ? "the API rejected the stored credentials"
                        : c.Error));

            if (!await WaitUntil(() => done.Task.IsCompleted, waitSeconds))
            {
                SetFail(r, "not_logged_in", "Timed out while checking the VRChat login");
                return false;
            }
            string error = done.Task.Result;
            if (error != null)
            {
                SetFail(r, "not_logged_in", $"Could not restore the VRChat login: {error}");
                return false;
            }
        }

        r.loggedIn = APIUser.IsLoggedIn;
        r.userDisplayName = APIUser.CurrentUser?.displayName ?? "";
        r.canPublishAvatars = APIUser.CurrentUser?.canPublishAvatars ?? false;
        Debug.Log($"{Tag} logged in as {r.userDisplayName} (canPublishAvatars={r.canPublishAvatars})");

        if (!r.canPublishAvatars)
        {
            SetFail(r, "cannot_publish", "This account is not allowed to publish avatars");
            return false;
        }
        return true;
    }

    // =========================================================================
    // SDKの検査（Control Panel の Validations 欄と同じもの）
    // =========================================================================

    /// <summary>
    /// 対象のアバターを検査し、ビルドを止める問題を返す。SDKの
    /// CheckAvatarForValidationIssues と同じ手順（ResetIssues → プロジェクト設定の確認 →
    /// OnGUIAvatarCheck）。非公開のメソッドに触るので、取れなければ null（呼び出し側は
    /// 検査を諦めてビルド任せにする）
    /// </summary>
#if !UDON
    private static List<VRCSdkControlPanel.Issue> RunAvatarCheck(IVRCSdkAvatarBuilderApi builder, GameObject targetGo)
    {
        var panel = VRCSdkControlPanel.window;
        var descriptor = targetGo.GetComponent<VRC_AvatarDescriptor>();
        MethodInfo check = builder.GetType().GetMethod(
            "OnGUIAvatarCheck", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);
        if (panel == null || descriptor == null || check == null)
        {
            Debug.LogWarning($"{Tag} SDKの検査を呼べません（panel={panel != null} descriptor={descriptor != null} check={check != null}）");
            return null;
        }

        try
        {
            panel.CheckedForIssues = false;
            panel.ResetIssues();
            var getSetup = typeof(VRC_EditorTools).GetMethod(
                "GetCheckProjectSetupMethod", BindingFlags.Static | BindingFlags.NonPublic | BindingFlags.Public);
            (getSetup?.Invoke(null, null) as MethodInfo)?.Invoke(panel, new object[] { });
            check.Invoke(builder, new object[] { descriptor });
            panel.CheckedForIssues = true;
        }
        catch (Exception e)
        {
            Debug.LogWarning($"{Tag} SDKの検査が失敗しました: {(e.InnerException ?? e).Message}");
            return null;
        }
        return DropShadersConvertedAtBuild(CollectIssues(targetGo), targetGo);
    }

    /// <summary>
    /// ★Quest・iOS で、ビルドの中（NDMF）で VRCQuestTools がモバイル用のシェーダーに変換するアバターは、
    ///   この検査（変換前のアバターを見る）の「unsupported shader」を数えない。数えると、変換を使う限り必ず
    ///   止まり、Claude がプロジェクト専用のアップローダーで検査を飛ばして上げていた（2026-11-14、検証用アバタープロジェクト。
    ///   11/3 の Quest 版もそれで上がっていた）。SDK のビルド（Build）自体はこの検査をしないので、変換に
    ///   失敗すればビルドの失敗として出る
    /// </summary>
    private static List<VRCSdkControlPanel.Issue> DropShadersConvertedAtBuild(List<VRCSdkControlPanel.Issue> issues, GameObject targetGo)
    {
        if (issues == null || issues.Count == 0 || targetGo == null) return issues;
        if (!ValidationEditorHelpers.IsMobilePlatform()) return issues;
        bool converts = targetGo.GetComponentsInChildren<Component>(true).Any(c =>
            c != null && c.GetType().FullName == "KRT.VRCQuestTools.Components.AvatarConverterSettings");
        if (!converts) return issues;
        int before = issues.Count;
        var kept = issues.Where(i => !(i.issueText ?? "").StartsWith("Avatar uses unsupported shader")).ToList();
        if (kept.Count != before)
            Debug.Log($"{Tag} VRCQuestTools がビルドの中で変換するので、変換前のシェーダーの指摘 {before - kept.Count} 件は数えません");
        return kept;
    }
#endif

    /// <summary>パネルに今残っている、対象とプロジェクト全体の問題</summary>
    private static List<VRCSdkControlPanel.Issue> CollectIssues(GameObject targetGo)
    {
        var list = new List<VRCSdkControlPanel.Issue>();
        var panel = VRCSdkControlPanel.window;
        var descriptor = targetGo != null ? targetGo.GetComponent<VRC_AvatarDescriptor>() : null;
        if (panel == null) return list;
        if (descriptor != null) list.AddRange(panel.GetGuiErrorsOrIssuesForItem(descriptor));
        list.AddRange(panel.GetGuiErrorsOrIssuesForItem(panel));
        return list;
    }

    private static ValidationIssue[] ToValidationIssues(List<VRCSdkControlPanel.Issue> issues)
    {
        return (issues ?? new List<VRCSdkControlPanel.Issue>())
            .Select(i => new ValidationIssue { text = i.issueText ?? "", fixable = i.fixThisIssue != null })
            .ToArray();
    }

    // =========================================================================
    // 入口: SDKの検査だけを走らせる（Control Panel の Validations 欄を見るのと同じ）
    //
    //   xvfb-run Unity ... -executeMethod UnibridgeUpload.CheckAvatar
    //     -scenePath <scene> [-targetId <id>] -uploadResultPath <結果>
    //
    // 何も変えない。エラー・警告・情報・リンクとパフォーマンスランクの内訳を report に返す。
    // 検査が OnGUI 前提なので GUIモード（fix と同じ）
    // =========================================================================
    public static void CheckAvatar()
    {
        Begin(600);
        result.phase = "check";
        Run(CheckAvatarAsync);
    }

#if !UDON
    private static async Task CheckAvatarAsync()
    {
        if (!TryOpenScene(out Scene scene)) return;
        if (!TryResolveTarget(scene, out GameObject targetGo)) return;
        if (targetGo.GetComponent<VRCAvatarDescriptor>() == null)
        {
            SetFail("no_descriptor", $"No VRCAvatarDescriptor on: {targetGo.name}");
            return;
        }

        IVRCSdkAvatarBuilderApi builder = await AcquireBuilder();
        if (builder == null)
        {
            SetFail("builder_unavailable", "Could not obtain the VRChat SDK builder");
            return;
        }
        List<VRCSdkControlPanel.Issue> errors = RunAvatarCheck(builder, targetGo);
        if (errors == null)
        {
            SetFail("internal_error", "Could not run the VRChat SDK checks");
            return;
        }
        result.validationIssues = ToValidationIssues(errors);
        result.report = BuildReport(targetGo);
        result.ok = true;
    }
#else
    // ワールドのプロジェクトにはアバターの SDK が無いので、アバターの検査・自動修正はできない
    private static Task CheckAvatarAsync()
    {
        SetFail("not_supported_for_worlds", "This is a world project; avatar checks are not available");
        return Task.CompletedTask;
    }
#endif

    /// <summary>
    /// パネルに今残っている、対象とプロジェクト全体のエラー・警告・情報・リンク（この順）。
    /// パネルの表は非公開なので反射で読む。読めない表は飛ばす
    /// </summary>
    private static List<(string level, VRCSdkControlPanel.Issue issue)> AllPanelIssues(GameObject targetGo)
    {
        var all = new List<(string, VRCSdkControlPanel.Issue)>();
        var panel = VRCSdkControlPanel.window;
        if (panel == null) return all;
        var subjects = new List<UnityEngine.Object>();
        var descriptor = targetGo != null ? targetGo.GetComponent<VRC_AvatarDescriptor>() : null;
        if (descriptor != null) subjects.Add(descriptor);
        subjects.Add(panel);
        foreach (var (field, level) in new[] {
            ("GUIErrors", "error"), ("GUIWarnings", "warning"), ("GUIInfos", "info"), ("GUILinks", "link") })
        {
            var dict = typeof(VRCSdkControlPanel)
                .GetField(field, BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public)
                ?.GetValue(panel) as Dictionary<UnityEngine.Object, List<VRCSdkControlPanel.Issue>>;
            if (dict == null)
            {
                Debug.LogWarning($"{Tag} SDKの検査結果 {field} を読めません");
                continue;
            }
            foreach (var subject in subjects)
            {
                if (!dict.TryGetValue(subject, out var list)) continue;
                foreach (var issue in list) all.Add((level, issue));
            }
        }
        return all;
    }

    /// <summary>
    /// 検査を走らせた直後のパネルから、対象とプロジェクト全体のエラー・警告・情報・リンクを読み、
    /// パフォーマンスランクの全項目を足す。パネルの表は非公開なので反射で読む（取れなければ空）。
    /// ランクは SDK の「詳細を出す」設定に関係なく全項目を出す（設定は本人の Unity の持ち物なので触らない）
    /// </summary>
    private static CheckReport BuildReport(GameObject targetGo)
    {
        var report = new CheckReport { ran = true, mobile = ValidationEditorHelpers.IsMobilePlatform() };
        var descriptor = targetGo.GetComponent<VRC_AvatarDescriptor>();
        var items = new List<ReportItem>();
        foreach (var (level, issue) in AllPanelIssues(targetGo))
        {
            string text = issue.issueText ?? "";
            string url = "";
            if (level == "link")
            {
                // OnGUILink は「文面\nURL」で積む
                int nl = text.LastIndexOf('\n');
                if (nl >= 0) { url = text.Substring(nl + 1); text = text.Substring(0, nl); }
            }
            items.Add(new ReportItem { level = level, text = text, url = url, fixable = issue.fixThisIssue != null });
        }
        report.items = items.ToArray();

        if (descriptor != null)
        {
            try
            {
                var perf = new AvatarPerformanceStats(report.mobile);
                AvatarPerformance.CalculatePerformanceStats(descriptor.Name, descriptor.gameObject, perf, report.mobile);
                report.overallRating = perf.GetPerformanceRatingForCategory(AvatarPerformanceCategory.Overall).ToString();
                var stats = new List<PerfStat>();
                foreach (AvatarPerformanceCategory category in Enum.GetValues(typeof(AvatarPerformanceCategory)))
                {
                    if (category == AvatarPerformanceCategory.AvatarPerformanceCategoryCount) continue;
                    SDKPerformanceDisplay.GetSDKPerformanceInfoText(perf, category, out string statText, out string _, out PerformanceInfoDisplayLevel _);
                    if (string.IsNullOrEmpty(statText)) continue;
                    stats.Add(new PerfStat
                    {
                        category = category.ToString(),
                        rating = perf.GetPerformanceRatingForCategory(category).ToString(),
                        text = statText,
                    });
                }
                report.stats = stats.ToArray();
            }
            catch (Exception e)
            {
                Debug.LogWarning($"{Tag} パフォーマンスランクを計算できません: {(e.InnerException ?? e).Message}");
            }
        }
        return report;
    }

    /// <summary>-fixIssuesPath で渡す、直す問題の文面（検査が返した text のまま）</summary>
    [Serializable]
    private class FixRequest
    {
        public string[] issues = new string[0];
    }

    // =========================================================================
    // 入口: SDKの Auto Fix を走らせる
    //
    //   xvfb-run Unity -force-glcore -projectPath <proj>     //     -executeMethod UnibridgeUpload.FixAvatarIssues     //     -scenePath <scene> [-targetId <id>] -fixIssuesPath <json> -uploadResultPath <結果>
    //
    // Control Panel の Validations 欄の「Auto Fix」と同じ処理を、文面で選んだ問題だけ呼ぶ。
    // 直したあともう一度検査し、残った問題を validationIssues に返す。
    // 検査が OnGUI 前提なので GUIモードで動かす（execute と同じ）。
    // =========================================================================
    public static void FixAvatarIssues()
    {
        Begin(600);
        result.phase = "fix";
        Run(FixAvatarIssuesAsync);
    }

#if !UDON
    private static async Task FixAvatarIssuesAsync()
    {
        string requestPath = GetArg("-fixIssuesPath");
        FixRequest request;
        try
        {
            request = JsonUtility.FromJson<FixRequest>(File.ReadAllText(requestPath));
        }
        catch (Exception e)
        {
            SetFail("internal_error", $"Could not read the list of problems to fix: {e.Message}");
            return;
        }
        var wanted = new HashSet<string>(request?.issues ?? new string[0]);

        if (!TryOpenScene(out Scene scene)) return;
        if (!TryResolveTarget(scene, out GameObject targetGo)) return;

        IVRCSdkAvatarBuilderApi builder = await AcquireBuilder();
        if (builder == null)
        {
            SetFail("builder_unavailable", "Could not obtain the VRChat SDK builder");
            return;
        }

        List<VRCSdkControlPanel.Issue> issues = RunAvatarCheck(builder, targetGo);
        if (issues == null)
        {
            SetFail("internal_error", "Could not run the VRChat SDK checks");
            return;
        }

        // 警告・情報にも Auto Fix が付くことがある（SDK のパネルではどれも押せる）
        var fixedTexts = new List<string>();
        foreach (var issue in AllPanelIssues(targetGo).Select(p => p.issue))
        {
            if (issue.fixThisIssue == null || !wanted.Contains(issue.issueText ?? "")) continue;
            try
            {
                issue.fixThisIssue();
                fixedTexts.Add(issue.issueText);
                Debug.Log($"{Tag} fixed: {issue.issueText}");
            }
            catch (Exception e)
            {
                Debug.LogError($"{Tag} Auto Fix failed: {issue.issueText}: {e}");
            }
        }

        AssetDatabase.SaveAssets();
        if (scene.isDirty) EditorSceneManager.SaveScene(scene);

        result.fixedIssues = fixedTexts.ToArray();
        result.validationIssues = ToValidationIssues(RunAvatarCheck(builder, targetGo));
        result.report = BuildReport(targetGo);
        result.ok = true;
    }
#else
    // ワールドのプロジェクトにはアバターの SDK が無いので、アバターの検査・自動修正はできない
    private static Task FixAvatarIssuesAsync()
    {
        SetFail("not_supported_for_worlds", "This is a world project; avatar checks are not available");
        return Task.CompletedTask;
    }
#endif

    /// <summary>
    /// SDKのビルダーを取る。ShowControlPanel() を正規手順で呼び、OnGUIを回してから
    /// TryGetBuilder すること。CreateInstance で static window を埋めるだけでも
    /// TryGetBuilder は通るが、バリデーション（OnGUIAvatarCheck）が
    /// 「アセットバンドルを作り終えてから」NREになる。
    /// </summary>
    // =========================================================================
    // ワールド（VRChat SDK Worlds）。アバターと同じく prepare（読むだけ）と execute（ビルドして送る）。
    //
    // ★Worlds の SDK の型（VRCSceneDescriptor・IVRCSdkWorldBuilderApi）はアバターのプロジェクトには無いので、
    //   名前で引いてリフレクションで呼ぶ（このファイルはアバターのプロジェクトでもコンパイルが通る必要がある）。
    //   VRCWorld・VRCApi・PipelineManager は共通の SDK（com.vrchat.base）にあるので直接使う。
    // --- テストビルドの使い回し ------------------------------------------------
    /// <summary>取っておく場所（backend が元のプロジェクトごとに渡す。無ければこのプロジェクトの Library の中）</summary>
    private static string BuildCacheDir()
    {
        string given = GetArg("-buildCacheDir");
        return !string.IsNullOrWhiteSpace(given) ? Path.GetFullPath(given) : Path.GetFullPath(Path.Combine(Application.dataPath, "..", "Library", "UnibridgeBuildCache"));
    }

    /// <summary>
    /// 中身を決めるものの指紋。シーンと、それが使う素材全部の中身（依存の hash）、送り先とその設定、
    /// Blueprint ID、Unity の版、プロジェクトの設定。未保存の変更があれば null（使い回さない）
    /// </summary>
    private static string BuildFingerprint(UnityEngine.SceneManagement.Scene scene, GameObject target, string blueprintId)
    {
        try
        {
            if (scene.isDirty || string.IsNullOrEmpty(scene.path)) return null;
            var sb = new System.Text.StringBuilder();
            sb.Append(Application.unityVersion).Append('|').Append(EditorUserBuildSettings.activeBuildTarget)
              .Append('|').Append(EditorUserBuildSettings.androidBuildSubtarget).Append('|').Append(blueprintId)
              .Append('|').Append(scene.path).Append('|').Append(target != null ? GetPath(target.transform) : "");
            foreach (string dep in AssetDatabase.GetDependencies(scene.path, true).OrderBy(x => x, StringComparer.Ordinal))
                sb.Append('\n').Append(dep).Append('=').Append(AssetDatabase.GetAssetDependencyHash(dep).ToString());
            string settings = Path.GetFullPath(Path.Combine(Application.dataPath, "..", "ProjectSettings"));
            foreach (string f in new[] { "ProjectSettings.asset", "QualitySettings.asset", "GraphicsSettings.asset", "TagManager.asset" })
            {
                string fp = Path.Combine(settings, f);
                if (File.Exists(fp)) sb.Append('\n').Append(f).Append('=').Append(Hash128.Compute(File.ReadAllBytes(fp)).ToString());
            }
            return Hash128.Compute(sb.ToString()).ToString();
        }
        catch (Exception e)
        {
            Debug.LogWarning($"{Tag} ビルドの指紋を作れませんでした（使い回さない）: {e.Message}");
            return null;
        }
    }

    private static string GetPath(Transform t) => t.parent == null ? t.name : GetPath(t.parent) + "/" + t.name;

    /// <summary>同じ指紋で前に作った中身があれば、その道筋（無ければ null）</summary>
    private static string ReusableBundle(string fingerprint)
    {
        string dir = BuildCacheDir();
        string target = EditorUserBuildSettings.activeBuildTarget.ToString();
        string bundle = Path.Combine(dir, target + ".vrca");
        string stamp = Path.Combine(dir, target + ".fingerprint");
        try
        {
            if (File.Exists(bundle) && File.Exists(stamp) && File.ReadAllText(stamp).Trim() == fingerprint) return bundle;
        }
        catch { }
        return null;
    }

    /// <summary>作った中身を、指紋と一緒に取っておく（次のアップロードで使い回す）</summary>
    private static void KeepBundle(string bundlePath, string fingerprint)
    {
        try
        {
            string dir = BuildCacheDir();
            Directory.CreateDirectory(dir);
            string target = EditorUserBuildSettings.activeBuildTarget.ToString();
            File.Copy(bundlePath, Path.Combine(dir, target + ".vrca"), true);
            File.WriteAllText(Path.Combine(dir, target + ".fingerprint"), fingerprint);
        }
        catch (Exception e)
        {
            Debug.LogWarning($"{Tag} ビルドの中身を取っておけませんでした: {e.Message}");
        }
    }

    /// <summary>
    /// 送り先ごとの VRChat の上限（ダウンロードの大きさ・展開後の大きさ）。https://creators.vrchat.com/avatars/avatar-size-limits/
    /// </summary>
    private static (long download, long uncompressed) AvatarSizeLimits(BuildTarget target)
    {
        const long MB = 1024L * 1024L;
        return target == BuildTarget.Android || target == BuildTarget.iOS ? (10 * MB, 40 * MB) : (200 * MB, 500 * MB);
    }

    /// <summary>
    /// 作ったバンドルが上限に収まるかを確かめる。越えていたら失敗（too_large）にして false。
    /// 展開後の大きさは、バンドルを圧縮なしで書き直して測る（VRChat が読み込むときの大きさ）
    /// </summary>
    private static async System.Threading.Tasks.Task<bool> CheckBundleSize(string bundlePath, long bytes)
    {
        var (maxDownload, maxUncompressed) = AvatarSizeLimits(EditorUserBuildSettings.activeBuildTarget);
        long uncompressed = -1;
        string tmp = Path.Combine(Path.GetTempPath(), $"unibridge-size-{Guid.NewGuid():N}.bundle");
        try
        {
            var op = AssetBundle.RecompressAssetBundleAsync(bundlePath, tmp, BuildCompression.Uncompressed);
            var deadline = DateTime.UtcNow.AddMinutes(2);
            // main thread を止めない（書き直しは Unity の更新の中で進む）
            while (!op.isDone && DateTime.UtcNow < deadline) await System.Threading.Tasks.Task.Delay(50);
            if (op.isDone && op.success && File.Exists(tmp)) uncompressed = new FileInfo(tmp).Length;
            else Debug.LogWarning($"{Tag} 展開後の大きさを測れませんでした: {op.result} {op.humanReadableResult}");
        }
        catch (Exception e)
        {
            Debug.LogWarning($"{Tag} 展開後の大きさを測れませんでした: {e.Message}");
        }
        finally
        {
            try { if (File.Exists(tmp)) File.Delete(tmp); } catch { }
        }
        string Mb(long v) => (v / 1048576.0).ToString("0.0", System.Globalization.CultureInfo.InvariantCulture);
        Debug.Log($"{Tag} size download={Mb(bytes)}MB uncompressed={(uncompressed >= 0 ? Mb(uncompressed) : "?")}MB limits={Mb(maxDownload)}/{Mb(maxUncompressed)}MB");
        bool over = bytes > maxDownload || uncompressed > maxUncompressed;
        if (!over) return true;
        SetFail("too_large",
            $"The {EditorUserBuildSettings.activeBuildTarget} build is too large for VRChat: download {Mb(bytes)} MB (limit {Mb(maxDownload)} MB), " +
            $"uncompressed {(uncompressed >= 0 ? Mb(uncompressed) : "?")} MB (limit {Mb(maxUncompressed)} MB). VRChat refuses it as \"Security Checks Failed\". " +
            "Reduce meshes (merge / remove unused blend shapes) and texture sizes for this platform, then upload again. Nothing was uploaded.");
        return false;
    }

    // ★ビルドと送信は SDK の BuildAndUpload に任せる（新規の採番・署名・バンドル・サムネイル・id の保存まで
    //   SDK がする。アバターのように手で並べると、ワールドの署名の扱いを写し損ねる）
    // =========================================================================
    private static Type FindTypeByName(string fullName)
    {
        foreach (Assembly a in AppDomain.CurrentDomain.GetAssemblies())
        {
            Type t = a.GetType(fullName, false);
            if (t != null) return t;
        }
        return null;
    }

    private static GameObject FindWorldDescriptor(Scene scene)
    {
        Type t = FindTypeByName("VRC.SDK3.Components.VRCSceneDescriptor");
        if (t == null) return null;
        foreach (GameObject root in scene.GetRootGameObjects())
        {
            Component c = root.GetComponentInChildren(t, true);
            if (c != null) return c.gameObject;
        }
        return null;
    }

    private static async Task RunWorldUploadAsync(Scene scene, GameObject descriptor, string phase)
    {
        result.contentKind = "world";
        result.targetName = descriptor.name;
        if (!descriptor.TryGetComponent<PipelineManager>(out var pipelineManager))
        {
            SetFail("no_pipeline_manager", $"No PipelineManager on: {descriptor.name}");
            return;
        }
        if (scene.isDirty)
        {
            SetFail("scene_unsaved", $"The scene has unsaved changes: {scene.path}");
            return;
        }
        if (!await InitRemoteConfig()) return;
        if (!await RestoreLogin()) return;
        result.agreementText = VRCCopyrightAgreement.AgreementText;

        string blueprintId = pipelineManager.blueprintId ?? "";
        bool overwrite = !string.IsNullOrWhiteSpace(blueprintId);
        result.mode = overwrite ? "overwrite" : "create";
        result.blueprintId = overwrite ? blueprintId : "";
        VRCWorld remote = default;
        if (overwrite)
        {
            try
            {
                remote = await VRCApi.GetWorld(blueprintId, forceRefresh: true);
            }
            catch (Exception e)
            {
                SetFail("remote_not_found", $"No world on VRChat for blueprintId {blueprintId}: {e.Message}");
                return;
            }
            bool owned = APIUser.CurrentUser != null && remote.AuthorId == APIUser.CurrentUser.id;
            result.remote = new RemoteAvatarInfo
            {
                id = remote.ID ?? blueprintId,
                name = remote.Name ?? "",
                description = remote.Description ?? "",
                releaseStatus = remote.ReleaseStatus ?? "",
                version = remote.Version,
                updatedAt = FormatUtc(remote.UpdatedAt),
                thumbnailImageUrl = remote.ThumbnailImageUrl ?? "",
                authorId = remote.AuthorId ?? "",
                authorName = remote.AuthorName ?? "",
                ownedByCurrentUser = owned,
            };
            if (!owned)
            {
                SetFail("not_owner", $"blueprintId {blueprintId} belongs to another user");
                return;
            }
        }
        if (phase == "prepare")
        {
            Debug.Log($"{Tag} prepare ok (world): mode={result.mode} blueprintId={(overwrite ? blueprintId : "<EMPTY>")}");
            result.ok = true;
            return;
        }

        // ---- execute ----
        if (!GetFlag("-uploadAgreed"))
        {
            SetFail("not_agreed", "The copyright agreement was not confirmed (-uploadAgreed 1 is required)");
            return;
        }
        if (overwrite)
        {
            if (!GetFlag("-uploadAllowOverwrite"))
            {
                SetFail("overwrite_not_allowed", $"This would overwrite the existing world '{result.remote.name}'. Confirm and allow it first");
                return;
            }
            string expected = GetArg("-uploadExpectedBlueprintId");
            if (string.IsNullOrWhiteSpace(expected) || expected != pipelineManager.blueprintId)
            {
                SetFail("blueprint_mismatch", $"The overwrite target id does not match (given: {expected ?? "(none)"} / actual: {pipelineManager.blueprintId})");
                return;
            }
        }
        UploadInfo info = LoadUploadInfo();
        if (!overwrite && string.IsNullOrWhiteSpace(info.name))
        {
            SetFail("missing_name", "Creating a new world requires a name");
            return;
        }
        if (!overwrite && string.IsNullOrWhiteSpace(info.thumbnailPath))
        {
            SetFail("missing_thumbnail", "Creating a new world requires a thumbnail image");
            return;
        }

        Type builderType = FindTypeByName("VRC.SDK3.Editor.IVRCSdkWorldBuilderApi");
        if (builderType == null)
        {
            SetFail("builder_unavailable", "The VRChat Worlds SDK is not installed");
            return;
        }
        object builder = await AcquireBuilderOf(builderType);
        if (builder == null)
        {
            SetFail("builder_unavailable", "Could not obtain the VRChat SDK world builder");
            return;
        }
        if (builder is VRC.SDKBase.Editor.IVRCSdkBuilderApi common)
        {
            common.OnSdkBuildProgress += (_, status) => Debug.Log($"{Tag} progress build - {status}");
            common.OnSdkBuildError += (_, err) => Debug.LogError($"{Tag} build error: {err}");
            common.OnSdkUploadProgress += (_, p) => Debug.Log($"{Tag} progress upload {Mathf.RoundToInt(p.percentage * 100f)} {p.status}");
        }

        // ★新しいワールドは、SDK が採番した id で著作権の同意を確かめ、無ければ人に聞く窓を出して待つ。
        //   先に id を振り（SDK の PipelineManager.AssignId と同じ）、ユーザーがブラウザで承諾した同意を
        //   その id で送っておく（同じプロセスの中で同意済みになり、窓は出ない）
        if (!overwrite)
        {
            Undo.RecordObject(pipelineManager, "Assigning a new blueprint id");
            MethodInfo assign = typeof(PipelineManager).GetMethod("AssignId", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic, null, Type.EmptyTypes, null);
            if (assign != null) assign.Invoke(pipelineManager, null);
            if (string.IsNullOrWhiteSpace(pipelineManager.blueprintId) || !pipelineManager.blueprintId.StartsWith("wrld_"))
                pipelineManager.blueprintId = "wrld_" + Guid.NewGuid().ToString();
            EditorUtility.SetDirty(pipelineManager);
            Debug.Log($"{Tag} step world-id {pipelineManager.blueprintId}");
        }
        if (!await AgreeCopyright(pipelineManager.blueprintId))
        {
            if (!overwrite) { pipelineManager.blueprintId = ""; EditorUtility.SetDirty(pipelineManager); }
            SetFail("agreement_failed", "Could not send the copyright agreement to VRChat");
            return;
        }

        var world = new VRCWorld
        {
            Name = string.IsNullOrWhiteSpace(info.name) ? (remote.Name ?? "") : info.name,
            Description = string.IsNullOrWhiteSpace(info.description) ? (overwrite ? (remote.Description ?? "") : "") : info.description,
            Tags = info.tags != null && info.tags.Length > 0 ? info.tags.ToList() : (overwrite ? (remote.Tags ?? new List<string>()) : new List<string>()),
            ReleaseStatus = string.IsNullOrWhiteSpace(info.releaseStatus) ? (overwrite ? (remote.ReleaseStatus ?? "private") : "private") : info.releaseStatus,
            Capacity = overwrite && remote.Capacity > 0 ? remote.Capacity : 32,
            RecommendedCapacity = overwrite && remote.RecommendedCapacity > 0 ? remote.RecommendedCapacity : 16,
            ID = overwrite ? pipelineManager.blueprintId : null,
        };

        MethodInfo buildAndUpload = builderType.GetMethods()
            .Where(m => m.Name == "BuildAndUpload" && m.GetParameters().Length >= 1 && m.GetParameters()[0].ParameterType == typeof(VRCWorld))
            .OrderBy(m => m.GetParameters().Length)
            .FirstOrDefault();
        if (buildAndUpload == null)
        {
            SetFail("builder_unavailable", "The world builder has no BuildAndUpload(VRCWorld, ...)");
            return;
        }
        var args = new object[buildAndUpload.GetParameters().Length];
        args[0] = world;
        for (int i = 1; i < args.Length; i++)
        {
            ParameterInfo pi = buildAndUpload.GetParameters()[i];
            if (pi.ParameterType == typeof(string)) args[i] = string.IsNullOrWhiteSpace(info.thumbnailPath) ? null : info.thumbnailPath;
            else args[i] = pi.HasDefaultValue ? pi.DefaultValue : (pi.ParameterType.IsValueType ? Activator.CreateInstance(pi.ParameterType) : null);
        }
        var sw = System.Diagnostics.Stopwatch.StartNew();
        try
        {
            await (Task)buildAndUpload.Invoke(builder, args);
        }
        catch (Exception e)
        {
            Exception inner = e is TargetInvocationException tie && tie.InnerException != null ? tie.InnerException : e;
            // 新規で送れなかったら、振った id を外す（次も新規として上げ直せるように。シーンは保存しない）
            if (!overwrite && !result.uploaded) { pipelineManager.blueprintId = ""; EditorUtility.SetDirty(pipelineManager); }
            // ★SDK の検査で止まったときは、問題の一覧を返す（"World validation failed" だけでは何を直すか分からなかった）。
            //   パネルに残っている問題から取り（Auto Fix できるかも分かる）、取れなければ例外の Errors から
            if (inner is VRC.SDKBase.Editor.ValidationException ve)
            {
                var issues = new List<VRCSdkControlPanel.Issue>();
                var panel = VRCSdkControlPanel.window;
                var sceneDescriptor = descriptor.GetComponent<VRC.SDKBase.VRC_SceneDescriptor>();
                if (panel != null)
                {
                    if (sceneDescriptor != null) issues.AddRange(panel.GetGuiErrorsOrIssuesForItem(sceneDescriptor));
                    issues.AddRange(panel.GetGuiErrorsOrIssuesForItem(panel));
                }
                result.validationIssues = issues.Count > 0
                    ? ToValidationIssues(issues)
                    : (ve.Errors ?? new List<string>()).Select(t => new ValidationIssue { text = t ?? "", fixable = false }).ToArray();
                // Auto Fix はアバターのプロジェクトだけ（/api/upload/fix はアバターを直す）。直せる印は付けない
                foreach (ValidationIssue vi in result.validationIssues)
                {
                    vi.fixable = false;
                    Debug.LogWarning($"{Tag} validation issue: {vi.text}");
                }
                SetFail("validation_failed", "The VRChat SDK found problems in the world that stop the build");
                return;
            }
            SetFail("upload_failed", inner.Message);
            return;
        }
        result.totalMs = sw.ElapsedMilliseconds;
        result.uploaded = true;
        result.blueprintId = pipelineManager.blueprintId ?? "";
        result.avatarUrl = string.IsNullOrEmpty(result.blueprintId) ? "" : $"https://vrchat.com/home/world/{result.blueprintId}";
        result.avatarName = world.Name ?? "";
        try
        {
            VRCWorld after = await VRCApi.GetWorld(result.blueprintId, forceRefresh: true);
            result.version = after.Version;
        }
        catch (Exception)
        {
            // 版が読めなくても、送れてはいる
        }
        if (!overwrite) result.blueprintIdSaved = SaveScene(scene);
        Debug.Log($"{Tag} step uploaded world {result.blueprintId} version={result.version}");
        result.ok = true;
    }

    /// <summary>SDK のビルダー（型を名前で引いたもの）を取る。アバターの AcquireBuilder と同じ手順</summary>
    private static async Task<object> AcquireBuilderOf(Type builderType)
    {
        MethodInfo show = typeof(VRCSdkControlPanel)
            .GetMethod("ShowControlPanel", BindingFlags.Static | BindingFlags.NonPublic | BindingFlags.Public);
        if (show == null) return null;
        show.Invoke(null, null);
        for (int i = 0; i < 120; i++)
        {
            if (VRCSdkControlPanel.window != null) VRCSdkControlPanel.window.Repaint();
            await WaitFrame();
        }
        MethodInfo tryGet = typeof(VRCSdkControlPanel).GetMethods(BindingFlags.Static | BindingFlags.Public)
            .FirstOrDefault(m => m.Name == "TryGetBuilder" && m.IsGenericMethodDefinition);
        if (tryGet == null) return null;
        var args = new object[] { null };
        bool ok = (bool)tryGet.MakeGenericMethod(builderType).Invoke(null, args);
        Debug.Log($"{Tag} world builder={(ok && args[0] != null ? args[0].GetType().FullName : "(none)")}");
        return ok ? args[0] : null;
    }

#if !UDON
    private static async Task<IVRCSdkAvatarBuilderApi> AcquireBuilder()
    {
        // ShowControlPanel は internal
        MethodInfo show = typeof(VRCSdkControlPanel)
            .GetMethod("ShowControlPanel", BindingFlags.Static | BindingFlags.NonPublic | BindingFlags.Public);
        if (show == null)
        {
            Debug.LogError($"{Tag} " + UnibridgeError.Text("upload.control_panel_unavailable", "Failed to open the VRChat SDK control panel (VRCSdkControlPanel.ShowControlPanel not found)"));
            return null;
        }
        show.Invoke(null, null);
        Debug.Log($"{Tag} ShowControlPanel invoked");

        // OnGUIを回してパネルの内部状態を立てる
        for (int i = 0; i < 120; i++)
        {
            if (VRCSdkControlPanel.window != null) VRCSdkControlPanel.window.Repaint();
            await WaitFrame();
        }

        if (!VRCSdkControlPanel.TryGetBuilder<IVRCSdkAvatarBuilderApi>(out var builder) || builder == null)
        {
            Debug.LogError($"{Tag} " + UnibridgeError.Text("upload.builder_unavailable", "Failed to get the avatar builder from the VRChat SDK (TryGetBuilder)"));
            return null;
        }
        Debug.Log($"{Tag} builder={builder.GetType().FullName}");
        return builder;
    }
#endif

    /// <summary>
    /// 著作権所有の同意を送る。VRCCopyrightAgreement.Agree は internal なのでリフレクション。
    /// 【重要】これはユーザーがブラウザで承諾したこと（-uploadAgreed）を受けてのみ呼ぶ。
    /// SDKの CheckCopyrightAgreement は使わない（同意が無いとモーダルで人を待つため）。
    /// </summary>
    private static async Task<bool> AgreeCopyright(string contentId)
    {
        MethodInfo agree = typeof(VRCCopyrightAgreement)
            .GetMethod("Agree", BindingFlags.Static | BindingFlags.NonPublic | BindingFlags.Public);
        if (agree == null)
        {
            Debug.LogError($"{Tag} " + UnibridgeError.Text("upload.copyright_agree_unavailable", "Failed to send the copyright agreement (VRCCopyrightAgreement.Agree not found)"));
            return false;
        }
        var task = (Task<bool>)agree.Invoke(null, new object[] { contentId });
        return await task;
    }

    /// <summary>
    /// 名前・説明・タグ・公開範囲がリモートと違うか。VRCAvatar.ContentInfoEqual は
    /// Tags や Name が null だと落ちるので、こちらで包んで「判定できなければ更新する」に倒す。
    /// </summary>
    private static bool ContentInfoChanged(VRCAvatar remote, VRCAvatar local)
    {
        try
        {
            return !remote.ContentInfoEqual(local);
        }
        catch
        {
            return true;
        }
    }

    /// <summary>
    /// SDKが返す DateTime に末尾のZを付けてブラウザへ渡す。
    /// VRChat APIの日時はUTCだが、SDKのデシリアライザ（DateTimeNoneHandler）が
    /// タイムゾーン指定の無い文字列として DateTime.Parse するため Kind が Unspecified になり、
    /// そのまま渡すとブラウザ側でローカル時刻と解釈されて9時間ずれる。
    /// 「いつ更新されたアバターを上書きするのか」の表示に効くので、ここで確定させる。
    /// </summary>
    private static string FormatUtc(DateTime value)
    {
        if (value == DateTime.MinValue) return "";
        return DateTime.SpecifyKind(value, DateTimeKind.Utc).ToString("o");
    }

    private static UploadInfo LoadUploadInfo()
    {
        string infoPath = GetArg("-uploadInfoPath");
        if (string.IsNullOrEmpty(infoPath) || !File.Exists(infoPath)) return new UploadInfo();
        try
        {
            var info = JsonUtility.FromJson<UploadInfo>(File.ReadAllText(infoPath)) ?? new UploadInfo();
            if (info.tags == null) info.tags = new string[0];
            return info;
        }
        catch (Exception e)
        {
            Debug.LogWarning($"{Tag} -uploadInfoPath を読めませんでした: {e.Message}");
            return new UploadInfo();
        }
    }

    private static bool SaveScene(Scene scene)
    {
        try
        {
            EditorSceneManager.MarkSceneDirty(scene);
            bool saved = EditorSceneManager.SaveScene(scene);
            Debug.Log($"{Tag} saved scene {scene.path}: {saved}");
            return saved;
        }
        catch (Exception e)
        {
            Debug.LogError($"{Tag} " + UnibridgeError.Text("upload.scene_save_failed", $"Failed to save the scene: {e.Message}", "detail", e.Message));
            return false;
        }
    }

    /// <summary>
    /// 条件が立つまで待つ。**待ち時間は必ず秒で数えること。**
    ///
    /// `WaitFrame` の回数で打ち切ってはいけない。batchmodeの
    /// `EditorApplication.update` は描画に縛られずに回るので、
    /// 「600フレーム」は**実測で約2秒**にしかならなかった（2026-08-13、M1 Mac）。
    /// VRChatとの往復はそれより普通に長く、RemoteConfigの初期化が
    /// **諦めたあとに完了していた**。ネットワークの遅い日に落ちる、
    /// 再現しにくい失敗になる。
    /// </summary>
    private static async Task<bool> WaitUntil(Func<bool> condition, double timeoutSeconds)
    {
        double deadline = EditorApplication.timeSinceStartup + timeoutSeconds;
        while (!condition() && EditorApplication.timeSinceStartup < deadline)
            await WaitFrame();
        return condition();
    }

    /// <summary>1フレーム進める。asyncの継続はエディタループで回るのでこれで待てる</summary>
    private static Task WaitFrame()
    {
        var tcs = new TaskCompletionSource<bool>();
        void Tick()
        {
            EditorApplication.update -= Tick;
            tcs.TrySetResult(true);
        }
        EditorApplication.update += Tick;
        return tcs.Task;
    }

    // -------------------------------------------------------------------------
    // 終了処理
    // -------------------------------------------------------------------------

    /// <summary>
    /// 失敗を記録する。`message` は `result.error` として画面の「詳細」行に出る。
    ///
    /// **`message` は英語で書くこと**（2026-08-13に決めた。`dev/done/i18n/findings.md` 5章）。
    /// 画面は「詳細（この行）」「SDKのバリデーション内訳」「案内（`upload.err.&lt;code&gt;`）」の
    /// 3段で、日英の切り替えが効くのは案内だけ。詳細は Unity と VRChat SDK の状態を
    /// 中継する診断用の行で、`e.Message` や SDK のログ抜粋のように**元から英語で
    /// 翻訳できないものが同じ行に混ざる**ため、ここだけ日本語にしても揃わない。
    ///
    /// 辞書に寄せる案（コード＋値にして frontend で組み立てる）は採らなかった。
    /// 上記の理由で完成しない上に、`SetFail` を1つ足すたびに ja/en 2つの辞書エントリが
    /// 要る。C#はこのリポジトリで辞書から最も遠く、抜けると詳細そのものが消える
    /// （案内の fallback に落ちる）。英語なら最悪でも情報は残る。
    ///
    /// 埋め込んだ値（名前・パス・blueprintId）は消さないこと。そちらが本体。
    /// </summary>
    private static void SetFail(string code, string message) => SetFail(result, code, message);

    /// <summary>結果の置き場を引数で受ける版。終わったあと（finished）に書かないのは、本来の結果（result）のときだけ</summary>
    private static void SetFail(UploadResult r, string code, string message)
    {
        if ((r == result && finished) || !string.IsNullOrEmpty(r.errorCode)) return;
        r.ok = false;
        r.errorCode = code;
        r.error = message;
        Debug.LogError($"{Tag} {code}: {message}");
    }

    private static void Finish()
    {
        if (finished) return;
        finished = true;
        EditorApplication.update -= TimeoutTick;

        try
        {
            if (result.totalMs == 0)
                result.totalMs = (long)((EditorApplication.timeSinceStartup - startedAt) * 1000);
            string dir = Path.GetDirectoryName(resultPath);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            File.WriteAllText(resultPath, JsonUtility.ToJson(result, true));
            Debug.Log($"{Tag} result {resultPath}");
        }
        catch (Exception e)
        {
            Debug.LogError($"{Tag} " + UnibridgeError.Text("upload.result_write_failed", $"Failed to write the result JSON: {e.Message}", "detail", e.Message) + "\n" + e);
        }

        int code = result.ok ? 0 : 1;
        Debug.Log($"{Tag} done exitCode={code}");
        EditorApplication.Exit(code);
    }

    // =========================================================================
    // 上書き先の今の情報を、常駐の Unity から VRChat に問い合わせる（アップロードの確認を開いたとき）
    //
    // ★下調べの前の確認では、上書き先の名前・版を「自分のアバターの一覧」の控えから出していたので、
    //   控えが古いと版が食い違い、同意したあとにもう一度聞いていた（2026-11-14）。下調べと同じ
    //   VRCApi.GetAvatar で今の値を取る。常駐の仕事は同期で処理するので、ここでは問い合わせを
    //   始めるだけにし、結果は outPath に書く（backend が数秒待って読む）
    // =========================================================================

    [Serializable]
    private class RemoteFetchResult
    {
        public bool ok;
        public string error = "";
        public string userDisplayName = "";
        public RemoteAvatarInfo remote = new RemoteAvatarInfo();
    }

    /// <summary>問い合わせを始める。始められなければ false</summary>
    internal static bool StartFetchRemoteAvatar(string blueprintId, string outPath)
    {
        if (string.IsNullOrWhiteSpace(blueprintId) || string.IsNullOrWhiteSpace(outPath)) return false;
        try { if (File.Exists(outPath)) File.Delete(outPath); } catch { }
        _ = FetchRemoteAvatarAsync(blueprintId, outPath);
        return true;
    }

    private static async Task FetchRemoteAvatarAsync(string blueprintId, string outPath)
    {
        var r = new RemoteFetchResult();
        try
        {
            if (!APIUser.IsLoggedIn)
            {
                if (!ApiCredentials.Load()) throw new Exception("not logged in to VRChat in this project");
                var done = new TaskCompletionSource<string>();
                APIUser.InitialFetchCurrentUser(
                    c => done.TrySetResult(c?.Model is APIUser ? null : "the API returned no user for the stored credentials"),
                    c => done.TrySetResult(string.IsNullOrEmpty(c?.Error) ? "the API rejected the stored credentials" : c.Error));
                var first = await Task.WhenAny(done.Task, Task.Delay(20000));
                if (first != done.Task) throw new Exception("timed out while checking the VRChat login");
                if (done.Task.Result != null) throw new Exception(done.Task.Result);
            }
#if UDON
            // ワールドのプロジェクト（アバターの SDK が無い）では問い合わせない
            await Task.Yield();
            throw new Exception("not an avatar project");
#else
            VRCAvatar remote = await VRCApi.GetAvatar(blueprintId, forceRefresh: true);
            bool owned = APIUser.CurrentUser != null && remote.AuthorId == APIUser.CurrentUser.id;
            r.userDisplayName = APIUser.CurrentUser?.displayName ?? "";
            r.remote = new RemoteAvatarInfo
            {
                id = remote.ID ?? blueprintId,
                name = remote.Name ?? "",
                description = remote.Description ?? "",
                releaseStatus = remote.ReleaseStatus ?? "",
                version = remote.Version,
                updatedAt = FormatUtc(remote.UpdatedAt),
                thumbnailImageUrl = remote.ThumbnailImageUrl ?? "",
                authorId = remote.AuthorId ?? "",
                authorName = remote.AuthorName ?? "",
                ownedByCurrentUser = owned,
            };
            r.ok = true;
#endif
        }
        catch (Exception e)
        {
            r.error = (e.InnerException ?? e).Message;
        }
        try
        {
            File.WriteAllText(outPath + ".tmp", JsonUtility.ToJson(r));
            if (File.Exists(outPath)) File.Delete(outPath);
            File.Move(outPath + ".tmp", outPath);
        }
        catch (Exception e)
        {
            Debug.LogWarning($"[UnibridgeUpload] 上書き先の情報を書けませんでした: {e.Message}");
        }
    }

    // =========================================================================
    // 下調べを常駐の Unity で（起動し直さずに）走らせる
    //
    // ★下調べのたびに Unity を新しく起動していて（写しの Unity。起動とシーンの読み込みで 1〜2 分）、
    //   アップロードを頼んでから待たされていた（2026-11-15、本人の要望）。下調べは読むだけ（シーンの
    //   対象・Blueprint ID・ログイン・VRChat の上書き先・同意文）なので、元のプロジェクトの常駐が
    //   同じシーンを保存済みで開いていれば、そこで足りる。開いているシーンが違う・未保存・ワールド・
    //   送り先が違うなど、常駐では言い切れないときは "daemon_fallback" を書き、backend は今までどおり
    //   写しの Unity で下調べする。常駐の仕事は同期で処理するので、ここでは始めるだけで、結果は outPath に書く
    // =========================================================================

    // ★前は一回のアップロード用の static（result・finished・GetArg の上書き）を使い回していた。
    //   InitRemoteConfig・RestoreLogin・GetAvatar を待つあいだにほかの常駐の仕事が走り、上書きした
    //   引数が漏れる・二つ重なると結果が混ざる・backend が 60 秒で諦めて写しの Unity が書いた結果を
    //   あとから上書きする、ことがあった（2026-11-15）。呼び出しごとに結果を持ち、重ねては走らせず、
    //   Unity の中で 40 秒で切り上げ、最後に始めた呼び出しだけが書く
    private const double PrepareInDaemonSeconds = 40;
    private static int prepareInDaemonSeq;
    private static bool prepareInDaemonRunning;

    internal static bool StartPrepareInDaemon(string scenePath, string targetId, string targetPath, string buildTarget, string outPath)
    {
        if (string.IsNullOrWhiteSpace(outPath)) return false;
        try { if (File.Exists(outPath)) File.Delete(outPath); } catch { }
        int seq = ++prepareInDaemonSeq;
        if (prepareInDaemonRunning)
        {
            // 前の下調べがまだ走っている。重ねずに写しの Unity へ回す（前の呼び出しはもう書かない）
            WritePrepareResult(new UploadResult
            {
                phase = "prepare", ok = false, errorCode = "daemon_fallback",
                error = "another check is still running in the resident Unity",
            }, outPath);
            return true;
        }
        _ = PrepareInDaemonAsync(seq, scenePath, targetId, targetPath, buildTarget, outPath);
        return true;
    }

    private static void WritePrepareResult(UploadResult r, string outPath)
    {
        try
        {
            string dir = Path.GetDirectoryName(outPath);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            File.WriteAllText(outPath + ".tmp", JsonUtility.ToJson(r, true));
            if (File.Exists(outPath)) File.Delete(outPath);
            File.Move(outPath + ".tmp", outPath);
            Debug.Log($"{Tag} result {outPath}");
        }
        catch (Exception e)
        {
            Debug.LogWarning($"{Tag} 下調べの結果を書けませんでした: {e.Message}");
        }
    }

    private static async Task PrepareInDaemonAsync(int seq, string scenePath, string targetId, string targetPath, string buildTarget, string outPath)
    {
        prepareInDaemonRunning = true;
        var r = new UploadResult { phase = "prepare" };
        double started = EditorApplication.timeSinceStartup;
        double deadline = started + PrepareInDaemonSeconds;
        double Remaining() => Math.Max(0, deadline - EditorApplication.timeSinceStartup);
        bool TimedOut() => EditorApplication.timeSinceStartup >= deadline;
        void Fallback(string why)
        {
            r = new UploadResult { phase = "prepare", ok = false, errorCode = "daemon_fallback", error = why };
        }
        const string TimedOutText = "timed out in the resident Unity";
        try
        {
            BuildTarget active = EditorUserBuildSettings.activeBuildTarget;
            r.buildTarget = active.ToString();
            r.platform = VRC.Tools.Platform;
            Scene scene = SceneManager.GetActiveScene();
            // 起動したばかりの常駐は無題のシーンのまま。変更が無ければ、下調べするシーンを開いてよい
            // （本人が見ているシーンを替えることにならない）
            // （無題のシーンに本人の物が無いことは、既定の Main Camera・Directional Light 以外が無いことで見る）
            bool untitledOnly = true;
            for (int i = 0; i < SceneManager.sceneCount; i++)
            {
                Scene sc = SceneManager.GetSceneAt(i);
                // NDMF のプレビューのシーン（Packages/nadena.dev.ndmf/...）など、パッケージが開くシーンは本人の物ではない
                if (sc.path.StartsWith("Packages/")) continue;
                if (!string.IsNullOrEmpty(sc.path)) untitledOnly = false;
                else if (sc.IsValid() && sc.isLoaded && sc.GetRootGameObjects().Any(g => g.name != "Main Camera" && g.name != "Directional Light")) untitledOnly = false;
            }
            var loaded = Enumerable.Range(0, SceneManager.sceneCount).Select(SceneManager.GetSceneAt).ToList();
            Debug.Log($"{Tag} resident prepare: active='{scene.path}' scenes=[{string.Join(", ", loaded.Select(x => $"'{x.path}'{(x.isLoaded ? "" : "(unloaded)")}{(x.isDirty ? "*" : "")}"))}] untitledOnly={untitledOnly}");
            // 下調べするシーンが（アクティブでなくても）読み込まれていれば、それを使う
            Scene already = loaded.FirstOrDefault(x => x.isLoaded && !string.IsNullOrEmpty(scenePath) && x.path == scenePath);
            if (already.IsValid())
            {
                scene = already;
            }
            else if (!string.IsNullOrEmpty(scenePath) && untitledOnly)
            {
                try { scene = EditorSceneManager.OpenScene(scenePath, OpenSceneMode.Single); }
                catch (Exception e) { Debug.LogWarning($"{Tag} 下調べのシーンを開けませんでした: {e.Message}"); }
            }
            if (!string.IsNullOrEmpty(buildTarget) && !string.Equals(buildTarget, active.ToString(), StringComparison.OrdinalIgnoreCase))
                Fallback($"the resident Unity targets {active}, not {buildTarget}");
            else if (!SupportedTargets.Contains(active))
                Fallback($"the resident Unity targets {active}");
            else if (!scene.IsValid() || string.IsNullOrEmpty(scene.path))
                Fallback("no saved scene is open in the resident Unity");
            else if (!string.IsNullOrEmpty(scenePath) && scene.path != scenePath)
                Fallback($"the resident Unity has {scene.path} open, not {scenePath}");
            else if (scene.isDirty)
                Fallback($"the open scene has unsaved changes: {scene.path}");
            else if (FindWorldDescriptor(scene) != null)
                Fallback("world scenes are checked in a fresh Unity");
            else
            {
                r.scenePath = scene.path;
#if UDON
                Fallback("not an avatar project");
                await Task.CompletedTask;
#else
                // 対象は引数から直接読む（GetArg は常駐のほかの仕事と共有なので使わない）
                if (TryResolveTarget(scene, targetId, targetPath, r, out GameObject targetGo))
                {
                    if (targetGo.GetComponent<VRCAvatarDescriptor>() == null)
                        SetFail(r, "no_descriptor", $"No VRCAvatarDescriptor on: {targetGo.name}");
                    else if (!targetGo.TryGetComponent<PipelineManager>(out var pipelineManager))
                        SetFail(r, "no_pipeline_manager", $"No PipelineManager on: {targetGo.name}");
                    else
                    {
                        bool signedIn = await InitRemoteConfig(r, Math.Min(30, Remaining()));
                        if (signedIn && !TimedOut()) signedIn = await RestoreLogin(r, Math.Min(60, Remaining()));
                        if (TimedOut())
                            Fallback(TimedOutText);
                        else if (signedIn)
                        {
                            r.agreementText = VRCCopyrightAgreement.AgreementText;
                            // 待つあいだに消された・替えられたときに備えて、ここで読み直す
                            string blueprintId = pipelineManager != null ? pipelineManager.blueprintId ?? "" : "";
                            bool overwrite = !string.IsNullOrWhiteSpace(blueprintId);
                            r.mode = overwrite ? "overwrite" : "create";
                            r.blueprintId = overwrite ? blueprintId : "";
                            bool ok = true;
                            if (overwrite)
                            {
                                try
                                {
                                    Task<VRCAvatar> fetch = VRCApi.GetAvatar(blueprintId, forceRefresh: true);
                                    if (await Task.WhenAny(fetch, Task.Delay(TimeSpan.FromSeconds(Remaining()))) != fetch)
                                    {
                                        Fallback(TimedOutText);
                                        ok = false;
                                    }
                                    else
                                    {
                                        VRCAvatar remote = await fetch;
                                        bool owned = APIUser.CurrentUser != null && remote.AuthorId == APIUser.CurrentUser.id;
                                        r.remote = new RemoteAvatarInfo
                                        {
                                            id = remote.ID ?? blueprintId,
                                            name = remote.Name ?? "",
                                            description = remote.Description ?? "",
                                            releaseStatus = remote.ReleaseStatus ?? "",
                                            version = remote.Version,
                                            updatedAt = FormatUtc(remote.UpdatedAt),
                                            thumbnailImageUrl = remote.ThumbnailImageUrl ?? "",
                                            authorId = remote.AuthorId ?? "",
                                            authorName = remote.AuthorName ?? "",
                                            ownedByCurrentUser = owned,
                                        };
                                        if (!owned)
                                        {
                                            SetFail(r, "not_owner", $"blueprintId {blueprintId} belongs to another user");
                                            ok = false;
                                        }
                                    }
                                }
                                catch (Exception e)
                                {
                                    SetFail(r, "remote_not_found", $"No avatar on VRChat for blueprintId {blueprintId}: {(e.InnerException ?? e).Message}");
                                    ok = false;
                                }
                            }
                            if (ok)
                            {
                                r.ok = true;
                                Debug.Log($"{Tag} prepare ok (resident Unity): mode={r.mode} blueprintId={(overwrite ? blueprintId : "<EMPTY>")}");
                            }
                        }
                    }
                }
#endif
            }
        }
        catch (Exception e)
        {
            Fallback($"unexpected failure in the resident Unity: {e.Message}");
        }
        finally
        {
            prepareInDaemonRunning = false;
        }
        if (seq != prepareInDaemonSeq)
        {
            Debug.LogWarning($"{Tag} 下調べのあとに次の下調べが来たので、この結果は書きません");
            return;
        }
        r.totalMs = (long)((EditorApplication.timeSinceStartup - started) * 1000);
        WritePrepareResult(r, outPath);
    }
}

#else

// VRChat SDK（VRC_SDK_VRCSDK3）が入っていないプロジェクト向けのスタブ。
// -executeMethod のメソッド解決が失敗して意味の分からない落ち方をするより、
// 理由を出して終わる方がbackendにとって扱いやすい。
public static class UnibridgeUpload
{
    internal static bool StartFetchRemoteAvatar(string blueprintId, string outPath) => false;
    internal static bool StartPrepareInDaemon(string scenePath, string targetId, string targetPath, string buildTarget, string outPath) => false;

    private static readonly string Message =
        "[UnibridgeUpload] " + UnibridgeError.Text("upload.sdk_missing", "Upload failed: the VRChat SDK (VRCSDK3) isn't installed in this project");

    public static void UploadAvatar()
    {
        Debug.LogError(Message);
        EditorApplication.Exit(1);
    }

    public static void DeleteAvatarRecord()
    {
        Debug.LogError(Message);
        EditorApplication.Exit(1);
    }

    public static void ListMyAvatars()
    {
        Debug.LogError(Message);
        EditorApplication.Exit(1);
    }

    public static void Login()
    {
        Debug.LogError(Message);
        EditorApplication.Exit(1);
    }

    public static void UpdateAvatarInfoOnly()
    {
        Debug.LogError(Message);
        EditorApplication.Exit(1);
    }

    public static void CheckAvatar()
    {
        Debug.LogError(Message);
        EditorApplication.Exit(1);
    }

    public static void FixAvatarIssues()
    {
        Debug.LogError(Message);
        EditorApplication.Exit(1);
    }
}

#endif
