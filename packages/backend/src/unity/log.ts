import fs from "fs";

// ---------------------------------------------------------------------------
// Unity のログファイルから失敗原因を抜き出す
//
// Unity は -logFile に出力するため、stdout/stderr を拾っているだけでは
// 「exit code 1」しか分からず、原因（例外メッセージ等）がAPIに出てこなかった。
// リモートから使うのが本製品の目的なので、原因究明のたびにサーバーの
// unity.log を直接見に行くのでは意味がない。
// ---------------------------------------------------------------------------

/** ログ中で「原因」とみなす行のパターン */
const ERROR_PATTERNS = [
  // UnibridgeTools / UnibridgeUpload の両方。アップロードは結果JSONに理由が入るが、
  // それを書く前に死んだ場合はログしか手がかりがない
  /\[Unibridge[A-Za-z]*\].*(failed|not specified|パースに失敗|できません|ありません)/i,
  /^\s*\w*(Exception|Error):/,
  /error CS\d+/,
  /Unhandled Exception/i,
];

/**
 * Unityは終了時に必ずアロケータの統計を大量に吐く。末尾を見せる際に
 * これが埋め尽くすと何の役にも立たないので落とす
 */
const NOISE_PATTERNS = [
  /^\s*\[ALLOC_/,
  /^\s*(Peak|Requested|Used|Large) /,
  /^##utp:/,
  /^\s*Overflow /,
];

const MAX_ERROR_LINES = 15;
const MAX_TAIL_LINES = 20;

type UnityLogExcerpt = {
  /** 原因として最も確からしい1行（Errorメッセージに載せる） */
  summary: string | null;
  /** ユーザーに提示する抜粋行 */
  lines: string[];
};

/**
 * Unityのログから、エラーらしき行と末尾の文脈を抜き出す。
 * ログが巨大（数万行）になるため全部は返さない。
 */
export function extractUnityLogExcerpt(logPath: string): UnityLogExcerpt {
  let raw: string;
  try {
    raw = fs.readFileSync(logPath, "utf-8");
  } catch {
    return { summary: null, lines: [`(Unityのログを読めませんでした: ${logPath})`] };
  }

  const all = raw.split(/\r?\n/);
  const errors = all.filter((l) => ERROR_PATTERNS.some((re) => re.test(l)));

  const lines: string[] = [];

  if (errors.length > 0) {
    lines.push("--- Unityログ中のエラー ---");
    lines.push(...errors.slice(0, MAX_ERROR_LINES));
    if (errors.length > MAX_ERROR_LINES) {
      lines.push(`(ほか${errors.length - MAX_ERROR_LINES}件のエラー行は省略)`);
    }
  } else {
    // エラーらしき行を拾えなかった場合のみ末尾を出す。
    // エラーが取れているのに末尾も足すと、Unityの終了時統計で埋まって読みにくい
    const tail = all
      .filter((l) => l.trim() && !NOISE_PATTERNS.some((re) => re.test(l)))
      .slice(-MAX_TAIL_LINES);
    lines.push("--- Unityログ中にエラー行が見つかりませんでした。末尾を表示します ---");
    lines.push(...tail);
  }

  lines.push(`(全文: ${logPath})`);

  return { summary: errors.length > 0 ? errors[0].trim() : null, lines };
}
