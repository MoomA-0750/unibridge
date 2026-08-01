"use client";

import { useEffect, useState } from "react";
import type { UploadInfo, UploadResult } from "@/lib/types";
import styles from "../ui.module.css";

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
// ---------------------------------------------------------------------------

/**
 * VRChat SDK 3.10.4 の同意文。**参考訳を出してよいかの判定にだけ使う。**
 *
 * 同意の対象はあくまでSDKが返した原文なので、SDKが文面を変えたら
 * 訳は出さない（古い訳を見せて同意させる方が有害なため）。
 */
const KNOWN_AGREEMENT_TEXT =
  "By clicking OK, I certify that I have the necessary rights to upload this content " +
  "and that it will not infringe on any third-party legal or intellectual property rights.";

const KNOWN_AGREEMENT_TRANSLATION =
  "（参考訳）私は、このコンテンツをアップロードするために必要な権利を有しており、" +
  "それが第三者の法的権利または知的財産権を侵害しないことを表明します。";

/** UTCのISO文字列をローカル時刻で読める形にする（Unity側が末尾Zを付けてくれている） */
function formatUpdatedAt(iso: string): string {
  if (!iso) return "不明";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.toLocaleString()}（UTC: ${d.toISOString().replace(".000Z", "Z")}）`;
}

function ReleaseStatusLabel({ status }: { status: string }) {
  if (status === "public") return <>公開 (public)</>;
  if (status === "private") return <>非公開 (private)</>;
  return <>{status || "未設定"}</>;
}

export function UploadAgreementDialog({
  prepared,
  info,
  onAgree,
  onCancel,
}: {
  prepared: UploadResult;
  info: UploadInfo | null;
  onAgree: () => void;
  onCancel: () => void;
}) {
  const [agreed, setAgreed] = useState(false);
  const [overwriteConfirmed, setOverwriteConfirmed] = useState(false);

  const overwrite = prepared.mode === "overwrite";
  const remote = prepared.remote;
  // 新規作成は名前が必須（無いまま投げると約3分待たされた末に missing_name になる）
  const missingName = !overwrite && !info?.name?.trim();
  const canUpload = agreed && (!overwrite || overwriteConfirmed) && !missingName;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Escは「取りやめ」にだけ倒す。誤操作でアップロードが始まる方向には倒さない
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onCancel]);

  return (
    <div className={styles.modalOverlay} onClick={onCancel}>
      <div
        className={styles.modal}
        role="dialog"
        aria-modal="true"
        aria-labelledby="upload-dialog-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className={styles.modalTitle} id="upload-dialog-title">
          {overwrite ? "アバターを上書きします" : "アバターを新規アップロードします"}
        </h2>

        {/* --- 何を、どこへ ------------------------------------------------ */}
        <dl className={styles.modalFacts}>
          <dt>対象</dt>
          <dd>
            {prepared.targetName}
            <span className={styles.muted}>（{prepared.scenePath}）</span>
          </dd>
          <dt>アカウント</dt>
          <dd>{prepared.userDisplayName}</dd>
          <dt>ビルド対象</dt>
          <dd>PC / Windows（{prepared.buildTarget}）</dd>
        </dl>

        {/* --- 上書きの確認 ------------------------------------------------- */}
        {overwrite && (
          <div className={styles.modalWarn}>
            <p className={styles.modalWarnTitle}>
              既存のアバターを上書きします。元に戻せません。
            </p>
            <dl className={styles.modalFacts}>
              <dt>アバター名</dt>
              <dd>{remote.name || "（名前なし）"}</dd>
              <dt>バージョン</dt>
              <dd>
                現在 ver {remote.version}
                <span className={styles.muted}>
                  （アップロードすると新しいバージョンになります）
                </span>
              </dd>
              <dt>最終更新</dt>
              <dd>{formatUpdatedAt(remote.updatedAt)}</dd>
              <dt>公開範囲</dt>
              <dd>
                <ReleaseStatusLabel status={remote.releaseStatus} />
              </dd>
              <dt>Blueprint ID</dt>
              <dd className={styles.modalMono}>{prepared.blueprintId}</dd>
            </dl>
          </div>
        )}

        {/* --- 送る内容 ------------------------------------------------------ */}
        <dl className={styles.modalFacts}>
          <dt>名前</dt>
          <dd>
            {info?.name?.trim() ||
              (overwrite ? (
                <span className={styles.muted}>変更しない（{remote.name}のまま）</span>
              ) : (
                <span className={styles.modalMissing}>未入力</span>
              ))}
          </dd>
          <dt>説明</dt>
          <dd>
            {info?.description?.trim() || (
              <span className={styles.muted}>
                {overwrite ? "変更しない" : "なし"}
              </span>
            )}
          </dd>
          <dt>公開範囲</dt>
          <dd>
            {info?.releaseStatus ? (
              <ReleaseStatusLabel status={info.releaseStatus} />
            ) : overwrite ? (
              <span className={styles.muted}>
                変更しない（<ReleaseStatusLabel status={remote.releaseStatus} />
                のまま）
              </span>
            ) : (
              <ReleaseStatusLabel status="private" />
            )}
          </dd>
          <dt>タグ</dt>
          <dd>
            {info?.tags && info.tags.length > 0 ? (
              info.tags.join(" / ")
            ) : (
              <span className={styles.muted}>
                {overwrite ? "変更しない" : "なし"}
              </span>
            )}
          </dd>
          <dt>サムネイル</dt>
          <dd className={styles.muted}>
            {/* 上書きでもサムネイルは必ず送るので、既存の画像は置き換わる。
                「何が変わるのか」の一部なので確認画面で言い切っておく */}
            {info?.thumbnailPath ? (
              <>
                指定した画像
                <span className={styles.modalMono}>（{info.thumbnailPath}）</span>
              </>
            ) : (
              "直近のプレビュー撮影の画像"
            )}
            {overwrite ? "に差し替わります" : "を使います"}
          </dd>
        </dl>

        {/* --- 著作権同意文（全文） ------------------------------------------ */}
        <div className={styles.agreementBlock}>
          <p className={styles.agreementLabel}>
            VRChat SDKの著作権に関する同意事項（原文）
          </p>
          <p className={styles.agreementText}>{prepared.agreementText}</p>
          {prepared.agreementText === KNOWN_AGREEMENT_TEXT && (
            <p className={styles.agreementTranslation}>
              {KNOWN_AGREEMENT_TRANSLATION}
              <br />
              ※ 同意の対象は上の原文です。訳はunibridgeが付けた参考です。
            </p>
          )}
        </div>

        <label className={styles.modalCheck}>
          <input
            type="checkbox"
            checked={agreed}
            onChange={(e) => setAgreed(e.target.checked)}
          />
          上記の同意事項に同意します
        </label>

        {overwrite && (
          <label className={styles.modalCheck}>
            <input
              type="checkbox"
              checked={overwriteConfirmed}
              onChange={(e) => setOverwriteConfirmed(e.target.checked)}
            />
            「{remote.name}」(ver {remote.version}) を上書きすることを確認しました
          </label>
        )}

        {missingName && (
          <p className={styles.modalMissing}>
            新規作成にはアバター名が必要です。いったん取りやめて、
            アップロードパネルで名前を入れてからやり直してください。
          </p>
        )}

        <div className={styles.modalActions}>
          <button type="button" className={styles.retry} onClick={onCancel}>
            取りやめる
          </button>
          <button
            type="button"
            className={styles.modalPrimary}
            onClick={onAgree}
            disabled={!canUpload}
          >
            {overwrite ? "同意して上書きする" : "同意してアップロードする"}（約3分）
          </button>
        </div>
      </div>
    </div>
  );
}
