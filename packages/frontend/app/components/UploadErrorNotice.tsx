"use client";

import type { UploadFailure } from "../context/UploadContext";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// アップロードの失敗表示（errorCodeごとの出し分け）
//
// errorCodeの一覧は dev/active/phase3-vrchat-upload-impl/tasks.md にある。
// Unity側が返す `error` は日本語でそのまま出せるので、ここでは
// **「それでユーザーは何をすればいいのか」**だけを足す。
//
// 特に `not_logged_in` は導線が要る（unibridgeは認証情報を持たない設計なので、
// ホストのUnityをGUIで開いてログインし直してもらうしかない）。
// ---------------------------------------------------------------------------

type Guidance = {
  /** 次にやること。エラー本文とは別に必ず出す */
  hint: string;
  /** 下調べからやり直せば直る見込みがあるか */
  reprepare?: boolean;
};

const GUIDANCE: Record<string, Guidance> = {
  // --- 環境・引数 -----------------------------------------------------------
  unsupported_build_target: {
    hint:
      "ビルド対象がVRChat向け（Windows / Android）になっていません。" +
      "unibridge側の不具合の可能性が高いので、ジョブのログを添えて報告してください。",
  },

  // --- 対象の解決 -----------------------------------------------------------
  scene_not_found: {
    hint: "シーンのパスを確認してください。ファイル一覧で存在を確かめられます。",
    reprepare: true,
  },
  scene_unsaved: {
    hint:
      "シーンに未保存の変更があります。保存してからやり直してください" +
      "（未保存のまま進めるとUnityが保存ダイアログを開いて応答しなくなります）。",
    reprepare: true,
  },
  no_target: {
    hint:
      "対象のアバターが見つかりません。シーンにVRCAvatarDescriptorを持つ" +
      "GameObjectを置いて保存するか、対象を指定している場合は" +
      "パネルの「シーンから探す」で選び直してください" +
      "（名前で指定した候補はシーンのルート直下にあるものしか解決できません。" +
      "入れ子になっているアバターは「シーンから探す」で選ぶ必要があります）。",
    reprepare: true,
  },
  ambiguous_target: {
    hint:
      "シーンにアバターが複数あります。パネルの「対象のアバター」で" +
      "どれを上げるか選んでからやり直してください" +
      "（候補に出ていない・入れ子になっている場合は「シーンから探す」で拾えます）。",
    reprepare: true,
  },
  no_descriptor: {
    hint: "選んだGameObjectはアバターではありません（VRCAvatarDescriptorがありません）。",
    reprepare: true,
  },
  no_pipeline_manager: {
    hint: "選んだGameObjectにPipelineManagerがありません。VRChatのアバターではない可能性があります。",
    reprepare: true,
  },

  // --- ログイン -------------------------------------------------------------
  not_logged_in: {
    hint:
      "unibridgeはVRChatのパスワードも2FAコードも保持しません。" +
      "アップロードにはホストのUnityに保存された資格情報を使うため、" +
      "ホストマシンでUnityを通常どおり（GUIで）起動し、" +
      "VRChat SDK Control Panel（メニューの VRChat SDK → Show Control Panel）で" +
      "ログインし直してください。ログインし直したあと、この画面でやり直せます。",
    reprepare: true,
  },
  cannot_publish: {
    hint:
      "このアカウントはアバターを公開できません。" +
      "VRChat側のトラストランクやアカウントの状態を確認してください。",
  },

  // --- 上書きの安全装置 -----------------------------------------------------
  remote_not_found: {
    hint:
      "シーンのBlueprint IDに対応するアバターがVRChatにありません（削除された可能性があります）。" +
      "新規作成としてアップロードするには、対象のPipelineManagerのBlueprint IDを空にしてください。",
    reprepare: true,
  },
  not_owner: {
    hint: "他人のアバターは上書きできません。新規作成するにはBlueprint IDを空にしてください。",
  },
  overwrite_not_allowed: {
    hint:
      "上書きの確認が取れていない状態でアップロードされました。" +
      "下調べからやり直して、確認画面で上書きに同意してください。",
    reprepare: true,
  },
  blueprint_mismatch: {
    hint:
      "確認画面で見せたアバターと、いまシーンにあるアバターが食い違っています。" +
      "下調べからやり直して、どのアバターを上書きするのか確認し直してください。",
    reprepare: true,
  },

  // --- 同意 -----------------------------------------------------------------
  not_agreed: {
    hint:
      "著作権所有の同意が取れていません。下調べからやり直して、" +
      "確認画面の同意文に同意してください。",
    reprepare: true,
  },

  // --- 入力 -----------------------------------------------------------------
  missing_name: {
    hint: "新規作成にはアバター名が必要です。名前を入れてからやり直してください。",
    reprepare: true,
  },
  missing_thumbnail: {
    hint:
      "新規作成にはサムネイルが必要です。プレビューパネルで一度撮影すると、" +
      "その画像がサムネイルとして使われます。",
    reprepare: true,
  },

  // --- ビルド・アップロード -------------------------------------------------
  builder_unavailable: {
    hint:
      "VRChat SDKのビルダーを取得できませんでした。" +
      "SDKのバージョンやプロジェクトの状態を確認してください。",
    reprepare: true,
  },
  agreement_failed: {
    hint: "VRChat APIへの同意の送信に失敗しました。時間をおいてやり直してください。",
    reprepare: true,
  },
  build_failed: {
    hint:
      "アバターのビルドに失敗しました。" +
      "VRChat SDKのバリデーションに引っかかっている場合は理由を上に出しています" +
      "（出ていない場合は下のログを確認してください）。" +
      "Unityで修正してからやり直してください。" +
      // Quest向けはPCで通るアバターがそのままでは通らない。ここに書いておかないと
      // 「PCは成功したのにQuestだけ落ちる」理由の説明がどこにも無い
      "Quest (Android) で失敗した場合、まずマテリアルのシェーダーを疑ってください。" +
      "VRChatのQuestは VRChat/Mobile/* 系のシェーダーしか受け付けません" +
      "（lilToon・Standard等は不可）。Inspectorのマテリアル差し替えで" +
      "Quest対応のマテリアルに変えてからやり直せます。" +
      "ポリゴン数・マテリアル枚数などのQuest固有の上限に引っかかることもあります。",
    reprepare: true,
  },
  upload_failed: {
    hint:
      "ビルドはできましたが、VRChatへの送信に失敗しました。" +
      "サムネイルが原因のことが多いので、まずそちらを疑ってください" +
      "（実測①「This file was already uploaded」＝前回とまったく同じ画像を" +
      "送ろうとした。画像を変えないまま上書きするなら、" +
      "サムネイルで「変更しない（上書きのみ）」を選んでください。" +
      "差し替えたいならプレビューを撮り直すか別の画像にしてください。" +
      "実測② 4096×4096 の画像はVRChat側が受け取らない。1200×900 程度に縮めてください）。" +
      "それでも直らなければ通信状態を確認してやり直してください。" +
      "新規作成で失敗した場合、採番されたアバターはUnityが削除するので" +
      "空のアバターは残りません。" +
      "上書きの場合は「情報→サムネイル→アバター本体」の順に送るため、" +
      "失敗しても名前・説明・タグ・公開範囲だけは反映済みのことがあります" +
      "（実測でそうなりました）。",
    reprepare: true,
  },

  // --- その他 ---------------------------------------------------------------
  timeout: {
    hint:
      "Unity側の制限時間を超えました。採番済みのアバターレコードはbackendが削除します。" +
      "時間をおいてやり直してください。",
    reprepare: true,
  },
  internal_error: {
    hint: "想定外のエラーです。下のログを添えて報告してください。",
  },
};

/** 結果JSONすら受け取れなかった場合（Unityが結果を書く前に死んだ） */
const NO_RESULT_HINT =
  "Unityが結果を返す前に終了しました。ジョブのログに理由が出ていることがあります。" +
  "採番済みのアバターレコードが残っていた場合はbackendが自動で削除します。";

export function UploadErrorNotice({
  failure,
  onReprepare,
}: {
  failure: UploadFailure;
  onReprepare?: () => void;
}) {
  const { phase, result, reason } = failure;
  const guidance = result ? GUIDANCE[result.errorCode] : undefined;

  const title =
    phase === "prepare"
      ? "アップロードの下調べに失敗しました"
      : "アップロードに失敗しました";

  return (
    <div className={styles.error} role="alert">
      <span className={styles.errorTitle}>
        {title}
        {result?.errorCode ? `（${result.errorCode}）` : ""}
      </span>
      <span className={styles.errorDetail}>{result?.error || reason}</span>

      {/*
        SDKが例外に載せない理由（バリデーションの内訳）。backendがUnityのログから
        拾ったもので、`error` より具体的なのでエラー本文の直後に出す。
        ログ欄にも同じ行が流れるが、そこは数十行あるので見落とす
      */}
      {result?.logIssues && result.logIssues.length > 0 && (
        <ul className={styles.errorList}>
          {result.logIssues.map((issue, i) => (
            <li key={i}>{issue}</li>
          ))}
        </ul>
      )}

      <span className={styles.errorDetail}>
        {result ? (guidance?.hint ?? "下のログを確認してください。") : NO_RESULT_HINT}
      </span>

      {result?.errorCode === "ambiguous_target" && result.candidates.length > 0 && (
        <span className={styles.errorDetail}>
          候補: {result.candidates.join(" / ")}
        </span>
      )}

      {result?.errorCode === "not_owner" && result.remote.authorName && (
        <span className={styles.errorDetail}>
          このアバターの作者: {result.remote.authorName}
        </span>
      )}

      {onReprepare && (!result || guidance?.reprepare) && (
        <button type="button" className={styles.retry} onClick={onReprepare}>
          下調べからやり直す
        </button>
      )}
    </div>
  );
}
