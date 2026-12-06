import fs from "fs";
import path from "path";
import { config } from "../config.js";
import { CodedError } from "../api-errors.js";
import { runUnityJob } from "./process.js";
import { requireWindowsUsable, throwIfNeedsGui } from "./window-gate.js";
import type { OnLog } from "../logs/bus.js";
import type { EditorWindowInputJobData } from "../jobs/types.js";

// ---------------------------------------------------------------------------
// 浮いた `EditorWindow` へ入力を送る（L3-c）。Unity側は `SendEditorWindowInput`。
//
// **worker の switch から切り出してある。** 理由は2つ:
//   1. ここだけを直接呼んで実測できる（この環境にはRedisが無く、BullMQを
//      通す経路をそのまま走らせられない。撮る側も同じ形で測っている）
//   2. 押す＝書き込む操作なので、本番の経路は必ずキューを通る（plan.md 7.4）。
//      キューを外すのではなく、**キューが呼ぶ中身を外から呼べるようにする**
//
// ★世代IDはbackendでは検証しない。**Unityだけが今の世代を知っている**ので、
//   ここで持っている値と突き合わせても「backendが覚えている古い値」同士の
//   比較にしかならない。判定はUnity側でやり、こちらはその失敗を型に直す
// ---------------------------------------------------------------------------

/** Unity が `[UnibridgeWindows] input {...}` の1行で返してくるもの */
const INPUT_LINE = /^\[UnibridgeWindows\] input (\{.*\})$/;

/** 出力ファイルの取り合いを避けるための連番（capture と同じ） */
let inputSeq = 0;

export type EditorWindowInputOutcome = {
  /** Unity側の結果JSON（`sent` / `used` / `opened` など） */
  result: unknown;
  /** 結果行を取り落とした場合に、理由を探せるだけのログ */
  logs: string[];
};

export async function runEditorWindowInput(
  data: EditorWindowInputJobData,
  onLog?: OnLog,
  /** モーダル中に、キューを通さずに押す（`POST /api/editor-windows/:id/modal-input`） */
  opts: { modalPassthrough?: boolean } = {},
): Promise<EditorWindowInputOutcome> {
  requireWindowsUsable();

  fs.mkdirSync(config.screenshotDir, { recursive: true });
  const inputPath = path.join(config.screenshotDir, `editor-window-input-${inputSeq++}.json`);
  // Unity側は JsonUtility で読む。**省略されたフィールドを埋めてから渡す**
  // （JsonUtility は欠けたフィールドを既定値にするので実害は無いが、
  //  何を送ったかがそのまま履歴とログに残る形にしておきたい）
  fs.writeFileSync(
    inputPath,
    JSON.stringify({
      events: data.events.map((e) => ({
        type: e.type,
        x: e.x,
        y: e.y,
        button: e.button ?? 0,
        clickCount: e.clickCount ?? 1,
        deltaX: e.deltaX ?? 0,
        deltaY: e.deltaY ?? 0,
        key: e.key ?? "",
        character: e.character ?? "",
        assetPath: e.assetPath ?? "",
        objectId: e.objectId ?? "",
        color: e.color ?? "",
        intensity: e.intensity ?? 0,
        shift: e.shift ?? false,
        ctrl: e.ctrl ?? false,
        alt: e.alt ?? false,
        command: e.command ?? false,
      })),
      // JsonUtility は無いときに既定値（style が空）になる。空なら Unity 側は使わない
      anchor: data.anchor ?? { style: "", text: "", x: 0, y: 0, w: 0, h: 0 },
    })
  );

  const lines: string[] = [];
  let raw: string | null = null;
  try {
    await runUnityJob(
      {
        executeMethod: "UnibridgeTools.SendEditorWindowInput",
        // **`idempotent` を付けない**（D20）。クリックの再送は二重押下になる。
        // 「返事が来なかったのでもう一度」が一番やってはいけない操作
        extraArgs: [
          "-windowId", String(data.windowId),
          "-generation", data.generation,
          "-inputPath", inputPath,
          ...(data.undoMergeKey ? ["-undoMergeKey", data.undoMergeKey] : []),
        ],
        modalPassthrough: opts.modalPassthrough === true,
      },
      (line, level) => {
        lines.push(line);
        onLog?.(line, level);
        const m = INPUT_LINE.exec(line);
        if (m) raw = m[1];
      }
    );
  } catch (e) {
    // 世代違いは「失敗」ではなく**やり直しの合図**なので、他の失敗と分けて返す。
    // 画面には「撮り直してから押してください」と出したい
    if (e instanceof Error && e.message.includes("stale_generation:")) {
      throw new CodedError("editor_window_stale_generation", { windowId: data.windowId });
    }
    throwIfNeedsGui(lines);
    throw e;
  } finally {
    try {
      fs.unlinkSync(inputPath);
    } catch {
      // 消せなくても実害は無い（次回は別の連番になる）
    }
  }

  if (raw === null) {
    // 成功したのに結果行が無い＝こちらがログ行を取り落としている。
    // **押したことは事実なので、成功として黙って返さない**
    throw new CodedError("editor_window_no_result", { windowId: data.windowId });
  }

  return { result: JSON.parse(raw), logs: lines.slice(-10) };
}
