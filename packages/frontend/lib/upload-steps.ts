import type { UploadBuildTarget } from "./types";

// ---------------------------------------------------------------------------
// アップロードの「いまどの段階か」を、ジョブのログ行から組み立てる。
//
// ★Unity は自分のダイアログで段階と進捗を出しているのに、画面は「Checking…」や進捗1行だけで
//   「ただ待っている」ように見えていた（本人の指摘）。行は Unity 側（UnibridgeUpload.cs）と
//   backend（unity/upload.ts）が出すもので、ここで照合している文面を向こうで変えると、
//   エラーも出ないまま段階が進まなくなる。変えるときは両方を一緒に変えること。
//
// ログ行を全部受け取り直せば同じ結果になる（ページを更新して追い直すとき、行は最初から届く）。
// ---------------------------------------------------------------------------

export type UploadStepKey = "thumbnail" | "launch" | "login" | "target" | "validate" | "build" | "upload";

export type UploadStepState = "pending" | "active" | "done";

export type UploadStep = {
  key: UploadStepKey;
  state: UploadStepState;
  /** 進行中の細かい状況（SDK の文面そのまま）か、終わったときの結果（容量・版） */
  detail?: { kind: "status"; text: string } | { kind: "bytes"; bytes: number } | { kind: "version"; version: number };
  /** 送っている割合（送る段階だけ） */
  percent?: number | null;
};

export type UploadStepGroup = {
  /** execute のときのプラットフォーム。prepare は null */
  buildTarget: UploadBuildTarget | null;
  steps: UploadStep[];
};

const OPENED_SCENE = /^\[UnibridgeUpload\] opened scene: /;
const LOGGED_IN = /^\[UnibridgeUpload\] logged in as /;
const PREPARE_OK = /^\[UnibridgeUpload\] prepare ok: /;
const PROGRESS = /^\[UnibridgeUpload\] progress (build|upload) (\d+|-) (.*)$/;
const BUILT = /^\[UnibridgeUpload\] step built .* \((\d+) bytes\)$/;
const UPLOADED = /^\[UnibridgeUpload\] step uploaded \S+ version=(\d+)$/;
/** backend の `[Upload] 〈ターゲット〉 向けのアップロードを開始します`（UploadContext の TARGET_START_LINE と同じ文面） */
const TARGET_START = /^\[Upload\] (\S+) 向けのアップロードを開始します$/;
/** backend がアップロードのジョブの中でサムネイルを撮るときの行（jobs/worker.ts と同じ文面） */
const THUMBNAIL_START = /^\[Upload\] サムネイルを今の視点で撮ります$/;
const THUMBNAIL_DONE = /^\[Upload\] サムネイルを撮りました$/;
/** SDK の検査の段階（それ以外の build の行はビルド） */
const VALIDATING = /^Validat/i;

function make(keys: UploadStepKey[]): UploadStep[] {
  return keys.map((key) => ({ key, state: "pending" }));
}

/** 最初の pending を active にする（それより前は全部終わっている前提） */
function activateNext(steps: UploadStep[]): void {
  if (steps.some((s) => s.state === "active")) return;
  const next = steps.find((s) => s.state === "pending");
  if (next) next.state = "active";
}

/** key まで（key を含む）を終わったことにする */
function finishThrough(steps: UploadStep[], key: UploadStepKey): UploadStep | undefined {
  const idx = steps.findIndex((s) => s.key === key);
  if (idx < 0) return undefined;
  for (let i = 0; i <= idx; i++) {
    if (steps[i].state !== "done") {
      steps[i].state = "done";
      // 進行中の文面は残さない（終わった段階に「Building…」が残ると止まって見える）
      if (steps[i].detail?.kind === "status") steps[i].detail = undefined;
      steps[i].percent = undefined;
    }
  }
  return steps[idx];
}

/** key を進行中にする（前の段階は終わったことにする） */
function startAt(steps: UploadStep[], key: UploadStepKey): UploadStep | undefined {
  const idx = steps.findIndex((s) => s.key === key);
  if (idx < 0) return undefined;
  if (idx > 0) finishThrough(steps, steps[idx - 1].key);
  if (steps[idx].state === "pending") steps[idx].state = "active";
  return steps[idx];
}

/** 下調べ（Review the upload）の段階 */
export function prepareSteps(lines: readonly string[], finished: boolean): UploadStepGroup[] {
  const steps = make(["launch", "login", "target"]);
  for (const line of lines) {
    if (OPENED_SCENE.test(line)) finishThrough(steps, "launch");
    else if (LOGGED_IN.test(line)) finishThrough(steps, "login");
    else if (PREPARE_OK.test(line)) finishThrough(steps, "target");
  }
  if (!finished) activateNext(steps);
  return [{ buildTarget: null, steps }];
}

/**
 * アップロードの段階。プラットフォームごとに Unity を1回起動するので、組で返す。
 * `thumbnail` は、ジョブの中でサムネイルを撮り直すときだけ（最初のプラットフォームの前に撮る）
 */
export function executeSteps(
  lines: readonly string[],
  buildTargets: readonly UploadBuildTarget[],
  opts: { thumbnail: boolean; finished: boolean },
): UploadStepGroup[] {
  const groups: UploadStepGroup[] = buildTargets.map((bt) => ({
    buildTarget: bt,
    steps: make(["launch", "login", "validate", "build", "upload"]),
  }));
  if (opts.thumbnail) groups[0]?.steps.unshift({ key: "thumbnail", state: "pending" });

  let current: UploadStepGroup | undefined;
  for (const line of lines) {
    if (THUMBNAIL_START.test(line) || THUMBNAIL_DONE.test(line)) {
      const s = groups[0]?.steps.find((x) => x.key === "thumbnail");
      if (s) s.state = THUMBNAIL_DONE.test(line) ? "done" : "active";
      continue;
    }
    const started = TARGET_START.exec(line);
    if (started) {
      current = groups.find((g) => g.buildTarget === started[1]);
      continue;
    }
    if (!current) continue;
    const steps = current.steps;
    if (OPENED_SCENE.test(line)) {
      finishThrough(steps, "launch");
      continue;
    }
    if (LOGGED_IN.test(line)) {
      finishThrough(steps, "login");
      continue;
    }
    const built = BUILT.exec(line);
    if (built) {
      const s = finishThrough(steps, "build");
      if (s) s.detail = { kind: "bytes", bytes: Number(built[1]) };
      continue;
    }
    const uploaded = UPLOADED.exec(line);
    if (uploaded) {
      const s = finishThrough(steps, "upload");
      if (s) s.detail = { kind: "version", version: Number(uploaded[1]) };
      continue;
    }
    const p = PROGRESS.exec(line);
    if (p) {
      const status = p[3];
      if (p[1] === "build") {
        const s = startAt(steps, VALIDATING.test(status) ? "validate" : "build");
        if (s && s.state === "active") s.detail = { kind: "status", text: status };
      } else {
        const s = startAt(steps, "upload");
        if (s && s.state === "active") {
          s.detail = { kind: "status", text: status };
          s.percent = p[2] === "-" ? null : Number(p[2]);
        }
      }
    }
  }

  if (!opts.finished) {
    // 進めているのは、最後に始まったプラットフォーム（まだ始まっていなければ最初）
    const live = current ?? groups[0];
    if (live) activateNext(live.steps);
  }
  return groups;
}

/**
 * 段階を組み立てるのに要る行だけを溜める。要らない行なら `lines` をそのまま返す（描き直さない）。
 * ★ジョブの行を全部溜めて、届くたびに配列を丸ごと写し・全部の行を照らし直していたので、
 *   行が数千になると1行ごとに重くなっていた（2026-11-15）。
 * - `[UnibridgeUpload]`・`[Upload]`・`[Mirror]` で始まる行だけ残す（上の照合はどれもこのどれかで始まる）
 * - 進み具合の行が続くときは、同じ段階なら前の行を置き換える（最後の行だけが段階の中身を決める）
 */
export function appendStepLine(lines: readonly string[], line: string): readonly string[] {
  if (!line.startsWith("[UnibridgeUpload] ") && !line.startsWith("[Upload] ") && !line.startsWith("[Mirror] ")) return lines;
  const cur = PROGRESS.exec(line);
  const last = lines.length > 0 ? lines[lines.length - 1] : null;
  const prev = cur && last ? PROGRESS.exec(last) : null;
  if (cur && prev && cur[1] === prev[1] && (cur[1] === "upload" || VALIDATING.test(cur[3]) === VALIDATING.test(prev[3]))) {
    return [...lines.slice(0, -1), line];
  }
  return [...lines, line];
}
