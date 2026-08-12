"use client";

import { usePanelHost } from "../context/PanelHostContext";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// 「いま動いている」「失敗した」をその場に出し、**ログ本体はログパネルに任せる**。
//
// ログ行の羅列は各パネルから外してログパネルに寄せた（2026-08-12にユーザーが決定）。
// ただしここまで全部消すと、**ログパネルを開いていない人にはボタンを押した反応が
// 無くなる。** 集約したいのは「どこに全部があるか」であって、
// 「押した反応が無くなること」ではない。
//
// 元の作りは `{busy && <ログ>}` だったので、**終わった瞬間に消えて**
// 失敗の理由がいちばん読みたい時に読めなかった。ここは失敗を残す。
// ---------------------------------------------------------------------------

/** ログパネルを開くボタン。dockviewの外（＝出せない場所）では何も出さない */
export function OpenLogsButton({ label = "ログを見る" }: { label?: string }) {
  const panelHost = usePanelHost();
  if (!panelHost?.ready) return null;
  return (
    <button
      type="button"
      className={styles.fileDownloadLink}
      onClick={() => panelHost.addPanel("logs")}
    >
      {label}
    </button>
  );
}

export function PanelActivity({
  running,
  runningLabel = "実行中…",
  failure,
}: {
  running: boolean;
  /** 何をしているのか。「実行中…」だけだと何を待てばいいのか分からない */
  runningLabel?: string;
  /** 直前の操作が失敗した理由。**成功したら消す**（残すと嘘になる） */
  failure?: string | null;
}) {
  if (!running && !failure) return null;

  return (
    <p className={running ? styles.muted : styles.vpmProblemHint}>
      {running ? runningLabel : failure}
      {" "}
      <OpenLogsButton label={running ? "進捗をログで見る" : "ログで詳細を見る"} />
    </p>
  );
}
