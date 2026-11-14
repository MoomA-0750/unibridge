"use client";

import { useEffect, useState } from "react";
import type { UploadBuildTarget, UploadInfo, UploadResult } from "@/lib/types";
import { UPLOAD_BUILD_TARGET_LABEL } from "../context/UploadContext";
import { useLocale, useT } from "../context/LocaleContext";
import type { MessageKey, MessageParams } from "@/lib/i18n";
import { intlTag, type Locale } from "@/lib/i18n/locale";
import styles from "../ui.module.css";
import { KNOWN_AGREEMENT_TEXT } from "@/lib/upload-agreement";

// ---------------------------------------------------------------------------
// アップロード前の確認ダイアログ（Phase 3 タスク3の本体）
//
// 守っていること:
//   - **著作権同意文（agreementText）を全文そのまま出す。** 要約や省略はしない
//   - **同意のチェックを入れないとアップロードのボタンが押せない。**
//     プログラムからの自動同意はしない（ユーザーの決定事項）
//   - 上書きのときは「**いつ更新された何を**上書きするのか」を出し、
//     同意とは別のチェックで確認を取る
//   - 送る内容（名前・公開範囲・サムネイル）を押す前に見せる
//   - **新規作成に必須のものが欠けていたらここで止める**（名前 /
//     「サムネイルを変更しない」）。Unityに投げると3分待たされた末に
//     missing_name・missing_thumbnail で落ちるため
// ---------------------------------------------------------------------------

/** UTCのISO文字列をローカル時刻で読める形にする（Unity側が末尾Zを付けてくれている） */
function formatUpdatedAt(
  iso: string,
  t: (key: MessageKey, params?: MessageParams) => string,
  locale: Locale,
): string {
  if (!iso) return t("upload.dialog.updated_unknown");
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  // 引数無しの `toLocaleString()` は**ブラウザの設定**に従う。
  // 設定パネルで選んだ言語と食い違うので、必ずタグを渡す
  return t("upload.dialog.updated_line", {
    local: d.toLocaleString(intlTag(locale)),
    utc: d.toISOString().replace(".000Z", "Z"),
  });
}

function ReleaseStatusLabel({ status }: { status: string }) {
  const t = useT();
  if (status === "public") return <>{t("upload.dialog.status_public")}</>;
  if (status === "private") return <>{t("upload.dialog.status_private")}</>;
  return <>{status || t("upload.dialog.status_unset")}</>;
}

export function UploadAgreementDialog({
  prepared,
  info,
  buildTargets,
  onAgree,
  onCancel,
  draft,
  inline = false,
}: {
  prepared: UploadResult;
  info: UploadInfo | null;
  /** ユーザーが選んだアップロード先（送る順に正規化済み） */
  buildTargets: UploadBuildTarget[];
  onAgree: () => void;
  onCancel: () => void;
  /**
   * 下調べの前の確認（先に同意する）。prepared は分かったものから組み立てた仮のもの。
   * modeKnown: 新規か上書きかが分かった / remoteKnown: 上書き先の名前・版を一覧から出せた / loading: 調べている
   */
  draft?: { modeKnown: boolean; remoteKnown: boolean; loading: boolean };
  /** チャットの中に置く（画面全体を覆わない） */
  inline?: boolean;
}) {
  const { t, locale } = useLocale();
  const [agreed, setAgreed] = useState(false);
  const [overwriteConfirmed, setOverwriteConfirmed] = useState(false);

  const overwrite = prepared.mode === "overwrite";
  const remote = prepared.remote;
  const remoteKnown = !draft || draft.remoteKnown;
  // 新規作成は名前が必須（無いまま投げると約3分待たされた末に missing_name になる）。
  // 下調べの前で新規か上書きかが分からないときは止めない（新規なら下調べのあとこのダイアログで止まる）
  const missingName = !overwrite && (!draft || draft.modeKnown) && !info?.name?.trim();
  // サムネイルも同じ。「変更しない」は上書き専用で、新規作成のまま投げると
  // Unity側が missing_thumbnail で止まる（こちらも気づくのは3分後）
  const keepThumbnail = info?.keepThumbnail === true;
  const missingThumbnail = !overwrite && keepThumbnail;
  const canUpload =
    agreed && (!overwrite || overwriteConfirmed) && !missingName && !missingThumbnail && !draft?.loading;
  const includesQuest = buildTargets.includes("Android") || buildTargets.includes("iOS");

  useEffect(() => {
    if (inline) return;
    const onKeyDown = (e: KeyboardEvent) => {
      // Escは「取りやめ」にだけ倒す。誤操作でアップロードが始まる方向には倒さない
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onCancel, inline]);

  const body = (
    <>
        <h2 className={styles.modalTitle} id="upload-dialog-title">
          {draft && !draft.modeKnown
            ? t("upload.dialog.title_unknown")
            : prepared.contentKind === "world"
            ? overwrite
              ? t("upload.dialog.title_overwrite_world")
              : t("upload.dialog.title_new_world")
            : overwrite
              ? t("upload.dialog.title_overwrite")
              : t("upload.dialog.title_new")}
        </h2>

        {/* --- 何を、どこへ ------------------------------------------------ */}
        <dl className={styles.modalFacts}>
          <dt>{t("upload.dialog.target")}</dt>
          <dd>
            {prepared.targetName}
            <span className={styles.muted}>
              {t("upload.dialog.target_scene", { path: prepared.scenePath })}
            </span>
          </dd>
          {prepared.userDisplayName && (
            <>
              <dt>{t("upload.dialog.account")}</dt>
              <dd>{prepared.userDisplayName}</dd>
            </>
          )}
          {/* **prepared.buildTarget は出さない。** あれは「プロジェクトの
              現在のアクティブビルドターゲット」であって、これから上げる先ではない
              （前回Questに上げていればAndroidのまま残っている） */}
          <dt>{t("upload.dialog.destination")}</dt>
          <dd>
            {buildTargets
              .map((bt) => UPLOAD_BUILD_TARGET_LABEL[bt])
              .join(t("upload.platform_join"))}
            {buildTargets.length > 1 && (
              <span className={styles.muted}>
                {t("upload.dialog.order", {
                  order: buildTargets
                    .map((bt) => UPLOAD_BUILD_TARGET_LABEL[bt])
                    .join(t("upload.platform_join")),
                })}
              </span>
            )}
          </dd>
        </dl>

        {includesQuest && (
          <p className={styles.muted}>
            {t("upload.dialog.quest_before")}
            <strong>{t("upload.dialog.quest_strong1")}</strong>
            {t("upload.dialog.quest_middle")}
            <strong>{t("upload.dialog.quest_strong2")}</strong>
            {t("upload.dialog.quest_before_code")}
            <code>VRChat/Mobile/*</code>
            {t("upload.dialog.quest_after")}
          </p>
        )}

        {/* --- 上書きの確認 ------------------------------------------------- */}
        {overwrite && (
          <div className={styles.modalWarn}>
            <p className={styles.modalWarnTitle}>
              {t("upload.dialog.overwrite_warn")}
            </p>
            {!remoteKnown && <p className={styles.muted}>{t("upload.dialog.remote_unknown")}</p>}
            <dl className={styles.modalFacts}>
              {remoteKnown && (
              <>
              <dt>{t("upload.dialog.avatar_name")}</dt>
              <dd>{remote.name || t("upload.dialog.no_name")}</dd>
              <dt>{t("upload.dialog.version")}</dt>
              <dd>
                {t("upload.dialog.version_current", { version: remote.version })}
                <span className={styles.muted}>
                  {t("upload.dialog.version_note")}
                </span>
              </dd>
              <dt>{t("upload.dialog.updated_at")}</dt>
              <dd>{formatUpdatedAt(remote.updatedAt, t, locale)}</dd>
              <dt>{t("upload.dialog.release_status")}</dt>
              <dd>
                <ReleaseStatusLabel status={remote.releaseStatus} />
              </dd>
              </>
              )}
              <dt>Blueprint ID</dt>
              <dd className={styles.modalMono}>{prepared.blueprintId}</dd>
            </dl>
          </div>
        )}

        {/* --- 送る内容 ------------------------------------------------------ */}
        <dl className={styles.modalFacts}>
          <dt>{t("upload.dialog.name")}</dt>
          <dd>
            {info?.name?.trim() ||
              (overwrite ? (
                <span className={styles.muted}>
                  {/* 下調べの前で上書き先の名前が分からなければ「変えない」とだけ言う */}
                  {remoteKnown ? t("upload.dialog.keep_name", { name: remote.name }) : t("upload.dialog.keep")}
                </span>
              ) : (
                <span className={styles.modalMissing}>
                  {t("upload.dialog.name_missing")}
                </span>
              ))}
          </dd>
          <dt>{t("upload.dialog.description")}</dt>
          <dd>
            {info?.description?.trim() || (
              <span className={styles.muted}>
                {overwrite ? t("upload.dialog.keep") : t("upload.dialog.none")}
              </span>
            )}
          </dd>
          <dt>{t("upload.dialog.release_status")}</dt>
          <dd>
            {info?.releaseStatus ? (
              <ReleaseStatusLabel status={info.releaseStatus} />
            ) : overwrite && !remoteKnown ? (
              <span className={styles.muted}>{t("upload.dialog.keep")}</span>
            ) : overwrite ? (
              <span className={styles.muted}>
                {t("upload.dialog.keep_status_before")}
                <ReleaseStatusLabel status={remote.releaseStatus} />
                {t("upload.dialog.keep_status_after")}
              </span>
            ) : (
              <ReleaseStatusLabel status="private" />
            )}
          </dd>
          <dt>{t("upload.dialog.tags")}</dt>
          <dd>
            {info?.tags && info.tags.length > 0 ? (
              info.tags.join(" / ")
            ) : (
              <span className={styles.muted}>
                {overwrite ? t("upload.dialog.keep") : t("upload.dialog.none")}
              </span>
            )}
          </dd>
          <dt>{t("upload.dialog.thumbnail")}</dt>
          <dd className={styles.muted}>
            {/* サムネイルを送れば既存の画像は置き換わる。「何が変わるのか」の
                一部なので、変えるのか変えないのかを確認画面で言い切っておく */}
            {keepThumbnail ? (
              missingThumbnail ? (
                <span className={styles.modalMissing}>
                  {t("upload.dialog.thumb_keep_unavailable")}
                </span>
              ) : (
                <>
                  <strong>{t("upload.dialog.thumb_keep_strong")}</strong>
                  {t("upload.dialog.thumb_keep_note")}
                </>
              )
            ) : (
              <>
                {info?.thumbnailPath ? (
                  <>
                    {t("upload.dialog.thumb_specified")}
                    <span className={styles.modalMono}>
                      {t("upload.dialog.thumb_path", { path: info.thumbnailPath })}
                    </span>
                  </>
                ) : (
                  t("upload.dialog.thumb_latest_preview")
                )}
                {overwrite
                  ? t("upload.dialog.thumb_replaced")
                  : t("upload.dialog.thumb_used")}
                {/* サムネイルはアバターの属性なので、プラットフォームごとに
                    送るものではない。同じ画像を送り直すとVRChatが拒否するため、
                    2つ目以降には送らない（backendがそうしている） */}
                {buildTargets.length > 1 && (
                  <>
                    {t("upload.dialog.thumb_first_only", {
                      platform: UPLOAD_BUILD_TARGET_LABEL[buildTargets[0]],
                    })}
                  </>
                )}
              </>
            )}
          </dd>
        </dl>

        {/* --- 著作権同意文（全文） ------------------------------------------ */}
        <div className={styles.agreementBlock}>
          <p className={styles.agreementLabel}>
            {t("upload.dialog.agreement_label")}
          </p>
          <p className={styles.agreementText}>{prepared.agreementText}</p>
          {/*
            **参考訳は日本語で見ている時だけ出す。** 原文が英語なので、
            英語表示のときに出しても「英語の下に英語」か、意味の無い重複になる。
            訳を出さない判断は元からの方針（SDKが文面を変えたら訳は出さない）と同じ筋
          */}
          {locale === "ja" && prepared.agreementText === KNOWN_AGREEMENT_TEXT && (
            <p className={styles.agreementTranslation}>
              {t("upload.dialog.agreement_translation")}
              <br />
              {t("upload.dialog.agreement_translation_note")}
            </p>
          )}
        </div>

        <label className={styles.modalCheck}>
          <input
            type="checkbox"
            checked={agreed}
            onChange={(e) => setAgreed(e.target.checked)}
          />
          {t("upload.dialog.agree_check")}
        </label>

        {overwrite && (
          <label className={styles.modalCheck}>
            <input
              type="checkbox"
              checked={overwriteConfirmed}
              onChange={(e) => setOverwriteConfirmed(e.target.checked)}
            />
            {remoteKnown
              ? t("upload.dialog.overwrite_check", {
                  name: remote.name,
                  version: remote.version,
                })
              : t("upload.dialog.overwrite_check_unknown", { id: prepared.blueprintId })}
          </label>
        )}

        {missingName && (
          <p className={styles.modalMissing}>
            {t("upload.dialog.missing_name")}
          </p>
        )}

        {missingThumbnail && (
          <p className={styles.modalMissing}>
            {t("upload.dialog.missing_thumbnail")}
          </p>
        )}

        {draft && (
          <p className={styles.muted}>{draft.loading ? t("upload.dialog.draft_loading") : t("upload.dialog.draft_note")}</p>
        )}

        <div className={styles.modalActions}>
          <button type="button" className={styles.retry} onClick={onCancel}>
            {t("upload.dialog.cancel")}
          </button>
          <button
            type="button"
            className={styles.modalPrimary}
            onClick={onAgree}
            disabled={!canUpload}
          >
            {overwrite
              ? t("upload.dialog.agree_overwrite")
              : t("upload.dialog.agree_upload")}
            {t("upload.dialog.estimate_suffix", {
              minutes: buildTargets.length * 3,
            })}
          </button>
        </div>
    </>
  );

  if (inline) {
    return (
      <div className={styles.uploadConsentCard} role="group" aria-labelledby="upload-dialog-title">
        {body}
      </div>
    );
  }
  return (
    <div className={styles.modalOverlay} onClick={onCancel}>
      <div
        className={styles.modal}
        role="dialog"
        aria-modal="true"
        aria-labelledby="upload-dialog-title"
        onClick={(e) => e.stopPropagation()}
      >
        {body}
      </div>
    </div>
  );
}
