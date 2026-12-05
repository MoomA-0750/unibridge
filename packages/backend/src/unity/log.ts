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
  // Unity 側の失敗は英語（`failed`）か、取り決めの形 `ub:<code>{…}`（UnibridgeError.cs）で書く。
  // 12-05 まで日本語の文（「できません」など）も拾っていたが、Unity 側の文は英語にした
  /\[Unibridge[A-Za-z]*\].*(failed|not specified|\bub:[a-z])/i,
  /^\s*\w*(Exception|Error):/,
  /error CS\d+/,
  /Unhandled Exception/i,
  // `-executeMethod` の呼び出し自体が失敗した場合。Unityは起動しきってから
  // この1行を出して終了するため、これを拾えないと「原因の行が1つも無い」ことになり、
  // 抜粋が終了時のアロケータ統計で埋まる（実際にこれで原因が分からなかった）。
  // クラスが無い・メソッドが無い・staticでない・複数アセンブリにある、を全部拾う
  /^\s*executeMethod (class|method)\b/,
  // executeMethod が例外を投げた場合にUnityが出す行。直後に例外が続く
  /^\s*Aborting batchmode due to failure/,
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

// ---------------------------------------------------------------------------
// マーカー行に続けて出力される「理由」を拾う
//
// VRChat SDKのバリデーション失敗は、理由が例外にもAPIにも乗らない。
// `ValidationException.Errors` に理由が全部入っているのに、SDKの `AvatarValidation`
// が `errorTask.TrySetResult(e.Message)` としているため、呼び出し元には
// `BuilderException("Avatar validation failed")` しか届かない
// （dev/done/phase3-vrchat-upload/findings.md の罠7）。
// 一方 `CheckAvatarForValidationIssues` は投げる前に
//
//   Debug.LogError("Encountered the following validation issues during build:");
//   foreach (var error in validationException.Errors) Debug.LogError(error);
//
// としているので、**理由はUnityのログからしか取れない**。
//
// ただし「マーカーの直後の行」を素直に読むことはできない。Unityのログは
// Debug.Log 1件につき
//
//   メッセージ → スタックトレース → 空行 → (Filename: ... Line: N) → 空行
//
// の順に書かれるため、直後の行はスタックトレースの1行目になる（実測）。
// そこでログを「1件のログ＝1エントリ」に分解し、**マーカーと同じ呼び出し元から
// 続けて出力されたエントリ**のメッセージだけを理由として拾う。
// 同じ呼び出し元かどうかで見るのは、SDKが上記のとおり同じメソッドの中の
// 連続した `Debug.LogError` で出しているため。無関係な後続のログを
// 巻き込まずに済む。
// ---------------------------------------------------------------------------

type ContextMarker = {
  /** この行を見つけたら、続くエントリを理由として拾う */
  pattern: RegExp;
  /** 抜粋に付ける見出し（日本語でそのまま出す） */
  label: string;
  /** 拾う理由の上限行数 */
  maxIssues: number;
};

const CONTEXT_MARKERS: ContextMarker[] = [
  {
    pattern: /^Encountered the following validation issues during build:/,
    label: "VRChat SDKのバリデーションで見つかった問題",
    maxIssues: 20,
  },
];

/** スタックトレースの1行（`UnityEngine.Debug:LogError (object)` / `Foo.Bar:Baz () (at x.cs:1)`） */
const STACK_FRAME = /^\S+:\S+\s*\(/;

/** 1件のログの終わりに入る行 */
const LOG_ENTRY_FOOTER = /^\(Filename:/;

/** スタックトレースの先頭に必ず並ぶ Debug 自身のフレーム。呼び出し元はこれより後ろ */
const DEBUG_FRAME = /^UnityEngine\.(StackTraceUtility|DebugLogHandler|Logger|Debug):/;

/**
 * フレーム末尾の `(at ファイル:行)`。
 *
 * **行番号まで込みで比べてはいけない。** マーカーと理由はSDKの同じメソッドの中の
 * 別々の行（`:2964` と `:2967`）から出ているので、外さないと同一視できない（実測）。
 */
const FRAME_LOCATION = /\s*\(at [^)]*\)\s*$/;

type LogEntry = {
  /** メッセージ本文（複数行のこともある） */
  message: string[];
  /** Debug の内部フレームを除いた最初のフレーム＝どのメソッドから出したログか */
  caller: string | null;
  /** 次のエントリの先頭 index */
  next: number;
};

/** ログの `start` 行目から1件分を読む */
function readLogEntry(all: string[], start: number): LogEntry {
  const message: string[] = [];
  let i = start;

  for (; i < all.length; i++) {
    const line = all[i].trim();
    if (!line || STACK_FRAME.test(line) || LOG_ENTRY_FOOTER.test(line)) break;
    message.push(line);
  }

  let caller: string | null = null;
  for (; i < all.length; i++) {
    const line = all[i].trim();
    if (!STACK_FRAME.test(line)) break;
    if (!caller && !DEBUG_FRAME.test(line)) caller = line.replace(FRAME_LOCATION, "");
  }

  // 空行と (Filename: ...) を読み飛ばして次のエントリの先頭に付ける
  for (; i < all.length; i++) {
    const line = all[i].trim();
    if (line && !LOG_ENTRY_FOOTER.test(line)) break;
  }

  return { message, caller, next: i };
}

type MarkerContext = { label: string; reasons: string[] };

/** マーカー行に続く理由を拾う。見つからなければ空配列 */
function collectMarkerContexts(all: string[]): MarkerContext[] {
  const contexts: MarkerContext[] = [];

  for (let i = 0; i < all.length; i++) {
    const line = all[i].trim();
    const marker = CONTEXT_MARKERS.find((m) => m.pattern.test(line));
    if (!marker) continue;

    const head = readLogEntry(all, i);
    const reasons: string[] = [];
    let cursor = head.next;

    while (cursor < all.length && reasons.length < marker.maxIssues) {
      const entry = readLogEntry(all, cursor);
      if (entry.message.length === 0) break;
      // マーカーと違う場所から出たログはもう理由ではない
      if (head.caller && entry.caller !== head.caller) break;
      reasons.push(...entry.message);
      cursor = entry.next;
      // スタックトレースが無いログ（Unityの設定次第）では続きを判別できないので、
      // 直後の1件だけを拾って止める。取りすぎて無関係な行を理由に見せない
      if (!head.caller) break;
    }

    if (reasons.length > 0) {
      contexts.push({ label: marker.label, reasons });
    }
    i = Math.max(i, cursor - 1);
  }

  return contexts;
}

type UnityLogExcerpt = {
  /** 原因として最も確からしい1行（Errorメッセージに載せる） */
  summary: string | null;
  /** ユーザーに提示する抜粋行 */
  lines: string[];
  /**
   * マーカー行に続けて出力された理由（バリデーション失敗の内訳など）。
   * 例外にもAPIにも乗らないので、ここが唯一の情報源になる
   */
  issues: string[];
};

/**
 * Unityのログから、エラーらしき行と末尾の文脈を抜き出す。
 * ログが巨大（数万行）になるため全部は返さない。
 */
export function extractUnityLogExcerpt(logPath: string): UnityLogExcerpt {
  const all = readLogLines(logPath);
  if (!all) {
    return {
      summary: null,
      lines: [`(Unityのログを読めませんでした: ${logPath})`],
      issues: [],
    };
  }

  const errors = all.filter((l) => ERROR_PATTERNS.some((re) => re.test(l)));
  const contexts = collectMarkerContexts(all);
  const issues = contexts.flatMap((c) => c.reasons);

  const lines: string[] = [];

  // 理由が取れているなら最初に出す。エラー行の羅列より読む価値がある
  for (const context of contexts) {
    lines.push(`--- ${context.label} ---`);
    lines.push(...context.reasons);
  }

  if (errors.length > 0) {
    lines.push("--- Unityログ中のエラー ---");
    lines.push(...errors.slice(0, MAX_ERROR_LINES));
    if (errors.length > MAX_ERROR_LINES) {
      lines.push(`(ほか${errors.length - MAX_ERROR_LINES}件のエラー行は省略)`);
    }
  } else if (issues.length === 0) {
    // エラーらしき行も理由も拾えなかった場合のみ末尾を出す。
    // 取れているのに末尾も足すと、Unityの終了時統計で埋まって読みにくい
    const tail = all
      .filter((l) => l.trim() && !NOISE_PATTERNS.some((re) => re.test(l)))
      .slice(-MAX_TAIL_LINES);
    lines.push("--- Unityログ中にエラー行が見つかりませんでした。末尾を表示します ---");
    lines.push(...tail);
  }

  lines.push(`(全文: ${logPath})`);

  // 理由が取れているならそれを要約にする。「Avatar validation failed」のような
  // 何も言っていないエラー行より、「肩の高さが20cm未満」の方が原因そのもの
  const summary = issues[0] ?? (errors.length > 0 ? errors[0].trim() : null);

  return { summary, lines, issues };
}

/**
 * マーカー行に続く理由だけを拾う。
 *
 * 結果JSON（errorCode入り）が書けている失敗では、ログ全体の抜粋を出すと
 * 900KBのUnityログから拾った無関係な `Exception:` 行まで並んでしまう。
 * 「例外に乗らない理由」だけが欲しい場合はこちらを使う。
 */
export function extractUnityLogIssues(logPath: string): string[] {
  const all = readLogLines(logPath);
  if (!all) return [];
  return collectMarkerContexts(all).flatMap((c) => c.reasons);
}

function readLogLines(logPath: string): string[] | null {
  try {
    return fs.readFileSync(logPath, "utf-8").split(/\r?\n/);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// ライセンスのマシン紐付けが外れた場合の検出（findings.md F0）
//
// Unityのライセンスは「マシン紐付け」で検証される。その1要素が Wi-Fi の
// MACアドレス（Legacy.MachineBinding5）で、macOS の「プライベートWi-Fiアドレス」は
// 定期的に変わる。つまり**何も壊していなくても、ある日突然Unityが起動しなくなる**。
//
// このとき起動失敗の見え方は「待ち受けが立たないまま終了した」でしかなく、
// unibridge側の機能不具合と区別がつかない。実際に2026-08-20の実測でこれに詰まり、
// 原因はエディタのログではなくライセンスクライアントのログにしか無かった。
//
// 直し方は「Unity Hub を一度起動する」だけなので、その1行を出せれば済む。
// ---------------------------------------------------------------------------

/** エディタ本体のログに出るライセンス失敗の行 */
/** ライセンスが通ったことを示す行（これが失敗の行より後なら、ライセンスの失敗ではない） */
const LICENSE_OK = /\[Licensing::Client\] Successfully resolved entitlement/;

const LICENSE_PATTERNS = [
  /No valid Unity Editor license found/i,
  /License is not active|Licensing::Module\].*(Error|failed)/i,
  /Machine ?[Bb]inding.*(validation )?failed/i,
  /Access token is unavailable/i,
];

/**
 * ライセンスクライアントのログ。エディタのログに詳細が出ないため、
 * 「どの要素が食い違ったか」はここにしか無い。
 * OSごとに場所が違うので、存在するものだけ読む
 */
function licensingClientLogPaths(): string[] {
  const home = process.env.HOME ?? process.env.USERPROFILE ?? "";
  if (!home) return [];
  return [
    // macOS
    `${home}/Library/Logs/Unity/Unity.Licensing.Client.log`,
    // Linux
    `${home}/.config/unity3d/Unity/Unity.Licensing.Client.log`,
    // Windows
    `${home}/AppData/Local/Unity/Unity.Licensing.Client.log`,
  ];
}

export type UnityLicenseFailure = {
  /** 食い違った紐付けの内訳（取れた場合のみ）。例: "Legacy.MachineBinding5: ..." */
  detail: string | null;
};

/**
 * Unityの起動失敗がライセンスのマシン紐付け切れによるものかを判定する。
 * そうでなければ null。
 */
export function detectUnityLicenseFailure(logPath: string): UnityLicenseFailure | null {
  const all = readLogLines(logPath);
  if (!all) return null;
  let lastFailure = -1;
  let lastSuccess = -1;
  all.forEach((l, i) => {
    if (LICENSE_PATTERNS.some((re) => re.test(l))) lastFailure = i;
    if (LICENSE_OK.test(l)) lastSuccess = i;
  });
  if (lastFailure < 0) return null;
  // ★起動の直後には、通るときでも一度 "Access token is unavailable" が出る。そのあとで
  //   認証が通っていれば、止まった理由はライセンスではない（スクリプトのコンパイルエラーで
  //   止まったのに「ライセンスが無効」と出ていた）
  if (lastSuccess > lastFailure) return null;

  // 内訳はライセンスクライアントのログ側にある。無くても判定は覆さない
  for (const clientLog of licensingClientLogPaths()) {
    const lines = readLogLines(clientLog);
    if (!lines) continue;
    // 末尾から探す。過去に成功した時の行を拾っても意味がない
    for (let i = lines.length - 1; i >= 0; i--) {
      if (/MachineBinding\d*:.*!=/.test(lines[i])) {
        return { detail: lines[i].trim() };
      }
    }
  }

  return { detail: null };
}
