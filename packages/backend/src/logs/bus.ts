import { config } from "../config.js";

// ---------------------------------------------------------------------------
// ログバス — 各所のログが合流する1か所
//
// これを作るまで、ログの出どころは3系統に分かれていて合流点が無かった。
//
//   1. ジョブ（BullMQ の job.log）  … そのジョブのidを知っている画面からしか読めない
//   2. SSE直結（vpm / projects）    … 押したボタンのその場だけ。切れたら消える
//   3. console.*                    … 画面に出る経路が無い
//
// そのため「Unityの起動に失敗しました（詳細は上のUnityログ抜粋を参照）」の
// **抜粋が画面のどこにも出ない**状態になっていた（3の経路や、ジョブの
// logイベントを購読していない画面で起きる）。
//
// **frontend側で集めて回る作りにはしていない。** いちばん直したい失敗は
// frontendが何も購読していない瞬間に起きるので、画面側で集めると
// その失敗だけが集約から漏れる。
// ---------------------------------------------------------------------------

/**
 * ログの出どころ。**画面の絞り込みがそのまま「どのパネルの話か」になる**
 * 粒度で切ってある（ジョブかSSEかという実装の都合では切らない）
 */
export type LogSource =
  | "unity"    // Unityの実行（ジョブ・常駐の起動と終了）
  | "vpm"      // パッケージとレジストリ
  | "git"      // Git操作
  | "upload"   // VRChatへのアップロード
  | "project"  // プロジェクトの切り替え・ファイル監視・Unity側スクリプトの配置
  | "history"  // 操作履歴の控えと巻き戻し
  | "system";  // サーバー起動・設定の移行・Redis

export const LOG_SOURCES: LogSource[] = [
  "unity",
  "vpm",
  "git",
  "upload",
  "project",
  "history",
  "system",
];

export type LogLevel = "info" | "warn" | "error";

export type LogEntry = {
  /**
   * 通し番号（1から単調増加）。
   * 再接続した画面が「どこまで受け取ったか」を言えるようにするためのもので、
   * これが無いと取りこぼしと二重表示のどちらかが必ず起きる
   */
  seq: number;
  /** 記録した時刻（epoch ms）。表示の書式はfrontendが決める */
  time: number;
  source: LogSource;
  level: LogLevel;
  line: string;
};

const MAX_ENTRIES = config.logs.maxEntries;

/** 直近 MAX_ENTRIES 件。先頭が最も古い */
const buffer: LogEntry[] = [];

let nextSeq = 1;

/**
 * 上限を超えて捨てた件数。
 *
 * **黙って捨てない。** 捨てたことを画面から分かるようにしておかないと、
 * 「出ているはずのログが無い」という別の嘘になる。
 */
let droppedCount = 0;

type Listener = (entry: LogEntry) => void;
const listeners = new Set<Listener>();

/**
 * バスにだけ流す。
 *
 * ジョブログやSSEで既にどこかに出ているもの（＝ターミナルには出していないもの）
 * に使う。ターミナルにも出したいものは `reportLog` の方。
 */
export function pushLog(
  source: LogSource,
  line: string,
  level: LogLevel = "info"
): void {
  // 複数行が1件で来ることがある（Unityのログ抜粋・git の出力）。
  // 1行1件に割ってからでないと、画面の絞り込みも折り返しも噛み合わない
  for (const part of String(line).split(/\r?\n/)) {
    if (!part.trim()) continue;
    append({ seq: nextSeq++, time: Date.now(), source, level, line: part });
  }
}

/**
 * バスに流し、ターミナルにも出す。
 *
 * 今まで `console.*` だけだったものに使う。
 * **ターミナルへの出力は消さない** — 画面に出るようにするのが目的であって、
 * 出力を移すのが目的ではない（backendを直接見ている時に消えると困る）。
 */
export function reportLog(
  source: LogSource,
  line: string,
  level: LogLevel = "info"
): void {
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
  pushLog(source, line, level);
}

function append(entry: LogEntry): void {
  buffer.push(entry);
  if (buffer.length > MAX_ENTRIES) {
    droppedCount += buffer.length - MAX_ENTRIES;
    buffer.splice(0, buffer.length - MAX_ENTRIES);
  }
  // 購読側の例外でログの記録自体が止まらないようにする
  for (const fn of listeners) {
    try {
      fn(entry);
    } catch {
      // 握りつぶす（ここで投げてもログには出せない）
    }
  }
}

export type LogSnapshot = {
  entries: LogEntry[];
  /** 現在バッファに残っている最も古い seq（空なら null） */
  firstSeq: number | null;
  /** 次に振られる seq。画面はこれを次回の since に使う */
  nextSeq: number;
  /** 上限を超えて捨てた累計件数 */
  dropped: number;
  /**
   * `since` の続きが既に捨てられていて、**間が抜けている**かどうか。
   * 立っていたら画面は「ここで途切れている」と出す
   */
  gap: boolean;
  /** バッファの上限（画面に「何件まで残るか」を出すため） */
  capacity: number;
};

/**
 * 溜まっているログを読む。
 * `since` を渡すと、その seq より後だけを返す（再接続時の続きから）。
 */
export function readLogs(since?: number): LogSnapshot {
  const firstSeq = buffer.length > 0 ? buffer[0].seq : null;
  const entries =
    since === undefined ? [...buffer] : buffer.filter((e) => e.seq > since);

  return {
    entries,
    firstSeq,
    nextSeq,
    dropped: droppedCount,
    // 続きを頼まれたのに、その次の1件が既に捨てられている状態
    gap:
      since !== undefined &&
      firstSeq !== null &&
      since + 1 < firstSeq,
    capacity: MAX_ENTRIES,
  };
}

/** 新しい行の購読。戻り値を呼ぶと解除する */
export function subscribeLogs(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** 画面の「消す」用。**捨てた件数も0に戻す**（表示と食い違わせない） */
export function clearLogs(): void {
  buffer.length = 0;
  droppedCount = 0;
}

/**
 * ジョブや処理の進捗を受け取るコールバックの型。
 *
 * **`level` を受け取れるようにしてあるのが要点。**
 * Unityログの抜粋のように「これはエラーだ」と分かっている行を、
 * 呼び出し先がそう伝えられないと、集約ログでは他の進捗と同じ色になり
 * 「エラーと警告だけ」の絞り込みからも漏れる。
 *
 * `level` を無視する既存の `(line: string) => void` はそのまま渡せる。
 */
export type OnLog = (line: string, level?: LogLevel) => void;
