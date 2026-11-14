"use client";

import { useUpload, type UploadConsent } from "../context/UploadContext";
import { UploadAgreementDialog } from "./UploadAgreementDialog";

/**
 * 確認ダイアログの置き場。
 *
 * **パネルの中ではなく画面全体のモーダルとして出す。** dockviewのタブを
 * 切り替えるとパネルはアンマウントされるので、パネル内に置くと
 * 同意を求めている最中にダイアログごと消えてしまう。
 *
 * 下調べの前の確認（先に同意する）も出す。Claude からの依頼は、Claude パネルが開いていれば
 * チャットの中のカード（UploadConsentCard）で出し、開いていなければここで出す
 */
export function UploadDialogHost() {
  const { stage, prepared, info, buildTargets, agreeAndExecute, cancel, consent, consentHosts, agreeConsent, declineConsent } =
    useUpload();

  if (consent && (consent.source === "panel" || consentHosts === 0)) {
    return <ConsentDialog consent={consent} onAgree={agreeConsent} onCancel={declineConsent} />;
  }

  if (stage !== "confirming" || !prepared) return null;

  return (
    <UploadAgreementDialog
      prepared={prepared}
      info={info}
      buildTargets={buildTargets}
      onAgree={agreeAndExecute}
      onCancel={cancel}
    />
  );
}

function ConsentDialog({ consent, onAgree, onCancel, inline }: { consent: UploadConsent; onAgree: () => void; onCancel: () => void; inline?: boolean }) {
  return (
    <UploadAgreementDialog
      // 調べ終えたら中身が変わるので、チェックを付け直してもらう
      key={`${consent.requestId ?? "panel"}-${consent.loading ? "l" : "r"}`}
      prepared={consent.draft}
      info={consent.req.info}
      buildTargets={consent.req.buildTargets}
      onAgree={onAgree}
      onCancel={onCancel}
      draft={{ modeKnown: consent.modeKnown, remoteKnown: consent.remoteKnown, loading: consent.loading }}
      inline={inline}
    />
  );
}

/** Claude パネルのチャットの中に出す、Claude からのアップロードの依頼の確認 */
export function UploadConsentCard({ consent, onAgree, onCancel }: { consent: UploadConsent; onAgree: () => void; onCancel: () => void }) {
  return <ConsentDialog consent={consent} onAgree={onAgree} onCancel={onCancel} inline />;
}
