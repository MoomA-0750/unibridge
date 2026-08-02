"use client";

import { useUpload } from "../context/UploadContext";
import { UploadAgreementDialog } from "./UploadAgreementDialog";

/**
 * 確認ダイアログの置き場。
 *
 * **パネルの中ではなく画面全体のモーダルとして出す。** dockviewのタブを
 * 切り替えるとパネルはアンマウントされるので、パネル内に置くと
 * 同意を求めている最中にダイアログごと消えてしまう。
 */
export function UploadDialogHost() {
  const { stage, prepared, info, buildTargets, agreeAndExecute, cancel } = useUpload();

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
