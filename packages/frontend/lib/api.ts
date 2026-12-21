import { flushPendingInput } from "./pending-input";
import { readFramedStream, readFramedStreamInWorker } from "./framed-stream";
import { withProject } from "./project-scope";
import { getAnimRecording } from "./animRecord";
import { isTransientError, RETRY_DELAYS_MS, sleep, waitUntilVisible } from "./connection";
import { markVideoBroken, VideoStallError, type VideoSink } from "./video-sink";
import type {
  CurrentProjectResponse,
  FileEntry,
  FileListResponse,
  GitBranchesResponse,
  GitInitResponse,
  GitStatusResponse,
  GuiWriteReport,
  HierarchyResponse,
  HistoryResponse,
  InspectorResponse,
  LayoutScope,
  LayoutsResponse,
  MigrationBundleV1,
  MigrationInventory,
  MigrationMergeMode,
  MigrationPreview,
  MigrationSectionId,
  OpenProjectResponse,
  PrefabsResponse,
  PreviewFrame,
  PreviewMetaResponse,
  PreviewPose,
  ProjectListResponse,
  PropertyEdit,
  SafetyRemoteVerifyResult,
  SafetyReport,
  SavedLayout,
  ScenesResponse,
  SetCurrentProjectResponse,
  SettingsResponse,
  StructuralEditResult,
  SubmitJobResponse,
  UnityStatusResponse,
  UploadBuildTarget,
  UploadExecuteRequest,
  UploadPhase,
  UploadPrepareRequest,
  UploadResult,
  VpmCatalogResponse,
  VpmRegistriesResponse,
  VpmStatusResponse,
  VpmToolsResponse,
} from "./types";
import type {
  ComponentTypeCatalog,
  EditorWindowCaptureMeta,
  EditorWindowCatalog,
  EditorWindowEntry,
  EditorWindowInputAnchor,
  EditorWindowInputEvent,
  EditorWindowInputResult,
  EditorWindowShot,
  EditorWindowElement,
  EditorWindowTargetResult,
  EditorWindowTypeCatalog,
  MenuItemCatalog,
  MenuOutcomeRecord,
  MenuRunResult,
  PreviewFocusResult,
  ToolAdapterCatalog,
  ToolAdapterOutcomeRecord,
  ToolAdapterRunResult,
} from "@unibridge/shared";

/**
 * backendのAPIクライアント。
 *
 * 通信先を相対パス `/api/...` に固定しているのが要点。
 * next.config.ts の rewrites がこれをbackendへ中継するため、
 * ブラウザから見たオリジンはNext.jsの1つだけになる。
 * localhost / LAN / Tailscale のどこから開いても同じコードで動く。
 *
 * エラーは握り潰さず必ず例外として投げる。
 * Phase 0で `/api/vpm/status` が内部エラーを `.catch(() => [])` で潰した結果
 * 「更新可能パッケージ0件」という嘘の値を返していたため、
 * 「エラーはUIに表示する」ことがPhase 1の受け入れ条件になっている。
 */

/**
 * APIがエラーを返したことを表す例外。UIはこれを捕まえて内容を表示する。
 *
 * **文面はここで組み立てない。** backendは `{ error, code, params }` を返すので、
 * `code` と `params` をそのまま持ち回り、**表示する時点の言語で**訳す
 * （`ErrorNotice`）。ここで文字列にしてしまうと、言語を切り替えても
 * 画面に出ているエラーだけ前の言語のまま残る。
 *
 * `message` は訳せなかった時の落ちどころ（backendが返す英語の文章、
 * またはプレーンテキストの本文）。
 */
export class ApiError extends Error {
  constructor(
    /** HTTPステータスコード（ネットワーク到達前の失敗は0） */
    readonly status: number,
    /** 訳せなかった時に出す本文（backendの `error`。英語） */
    message: string,
    /** レスポンス本文の生データ（JSONパースできた場合はその値） */
    readonly body?: unknown,
    /** backendが返したエラーコード（`lib/i18n` の `error.<code>` を引く） */
    readonly code?: string,
    /** コードに埋める値 */
    readonly params?: Record<string, string | number>,
    /** ステータスからの補足（backendが理由を言っていない時だけ入る） */
    readonly hintCode?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** ステータスコードに応じた補足のコード。原因の切り分けを助ける。 */
function hintCodeFor(status: number): string | undefined {
  if (status === 409) return "hint.409";
  if (status === 404) return "hint.404";
  if (status === 502) return "hint.502";
  if (status >= 500) return "hint.500";
  return undefined;
}

/**
 * 頼みを送る。**読むだけの頼み（GET）は、一時的な失敗なら自分でやり直す**（lib/connection.ts）。
 * ページが裏にある間は待ち、表に出てからやり直す。書く頼みは2回届くと困るので、やり直さない
 */
/**
 * 同時に飛んでいる同じ GET は1本にまとめる。★開いた直後に、いくつものパネルが同じもの（jobs/running を 6 回・
 * editor-windows を 3 回など）を同じ瞬間に取っていた（2026-11-20 の計測）。止める合図（signal）を持つ頼みと、
 * キャッシュの指定がある頼みはまとめない。結果は呼んだ側ごとに写しを渡す（片方が書き換えても、もう片方に響かない）
 */
const inflightGets = new Map<string, Promise<unknown>>();

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  if (method !== "GET") return requestOnce<T>(path, init);
  if (!init?.signal && !init?.cache) {
    const key = `${path}|${JSON.stringify(init?.headers ?? {})}`;
    let p = inflightGets.get(key);
    if (!p) {
      p = requestGet<T>(path, init).finally(() => inflightGets.delete(key));
      inflightGets.set(key, p);
    }
    const v = await p;
    return (typeof structuredClone === "function" && v !== null && typeof v === "object" ? structuredClone(v) : v) as T;
  }
  return requestGet<T>(path, init);
}

async function requestGet<T>(path: string, init?: RequestInit): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await requestOnce<T>(path, init);
    } catch (e) {
      if (attempt >= RETRY_DELAYS_MS.length || !isTransientError(e) || init?.signal?.aborted) throw e;
      await sleep(RETRY_DELAYS_MS[attempt]);
      await waitUntilVisible();
      if (init?.signal?.aborted) throw e;
    }
  }
}

/**
 * backend の `error` を文にする。入口の型の検査（@hono/zod-validator）に落ちると `error` が ZodError の
 * オブジェクトで、そのまま文字にすると「[object Object]」と出た（2026-11-20）。どの項目がどう違うかを出す
 */
function describeErrorField(error: unknown): string {
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const issues = (error as { issues?: unknown }).issues;
    if (Array.isArray(issues) && issues.length) {
      return issues
        .slice(0, 3)
        .map((i: { path?: unknown[]; message?: unknown }) => {
          const where = Array.isArray(i?.path) && i.path.length ? `${i.path.join(".")}: ` : "";
          return `${where}${String(i?.message ?? "")}`;
        })
        .join("; ");
    }
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message) return message;
    try {
      return JSON.stringify(error).slice(0, 300);
    } catch {
      // 下へ
    }
  }
  return String(error);
}

async function requestOnce<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
  } catch (e) {
    // backendが落ちている / Next.jsのプロキシ先に繋がらない等
    throw new ApiError(
      0,
      `Could not reach the backend (${path}). Check that the backend is running.`,
      e,
      "unreachable",
      { path },
    );
  }

  // backendは常にJSONを返すとは限らない。
  // Phase 0で確認した通り、routes/git.ts の onError は詳細を落として
  // プレーンテキストの "Internal Server Error" を返すことがある。
  const raw = await res.text();
  let parsed: unknown = undefined;
  if (raw) {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = raw;
    }
  }

  if (!res.ok) {
    // backendが自分の言葉で理由を言っているか（JSONの `error`）
    const explained =
      parsed && typeof parsed === "object" && "error" in parsed
        ? describeErrorField((parsed as { error: unknown }).error)
        : null;
    const fromBody =
      explained ?? (typeof parsed === "string" && parsed ? parsed : res.statusText);

    // 訳すためのコードと値（backendが載せてくる。古いbackendには無い）
    const asObject =
      parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
    const code = typeof asObject?.code === "string" ? asObject.code : undefined;
    const params =
      asObject?.params && typeof asObject.params === "object"
        ? (asObject.params as Record<string, string | number>)
        : undefined;

    /**
     * ステータスからの推測は、**backendが理由を言っていない時だけ**足す。
     *
     * 足しっぱなしにしていたら、レイアウト名の重複（409）に
     * 「プロジェクトが開かれていない可能性があります」が付いて嘘になっていた。
     * プレーンテキストの本文（git の "Internal Server Error" 等）は
     * 理由になっていないので、そちらには今までどおり付ける。
     */
    const hintCode = explained === null ? hintCodeFor(res.status) : undefined;
    throw new ApiError(res.status, fromBody, parsed, code, params, hintCode);
  }

  return parsed as T;
}

// ---------------------------------------------------------------------------
// プロジェクト
// ---------------------------------------------------------------------------

/** PROJECTS_ROOT配下のUnityプロジェクト一覧 */
export function fetchProjects(): Promise<ProjectListResponse> {
  return request<ProjectListResponse>("/api/projects", { cache: "no-store" });
}

/** 現在開いているプロジェクト */
export function fetchCurrentProject(): Promise<CurrentProjectResponse> {
  return request<CurrentProjectResponse>("/api/projects/current", {
    cache: "no-store",
  });
}

/** プロジェクトを開く（切り替え）。backend側で選択状態が永続化される。 */
export function setCurrentProject(id: string): Promise<SetCurrentProjectResponse> {
  return request<SetCurrentProjectResponse>("/api/projects/current", {
    method: "PUT",
    body: JSON.stringify({ id }),
  });
}

/**
 * 選択中のプロジェクトをUnityで開く（常駐の起動＋初回プレビューの撮影）。
 * 常駐の起動には20秒ほどかかるが、backendはキューに積んだ時点で返す。
 */
export function openProjectInUnity(): Promise<OpenProjectResponse> {
  return request<OpenProjectResponse>("/api/projects/current/open", {
    method: "POST",
  });
}

/**
 * Unity（常駐）を終了させる。プロジェクトの選択自体は解除しない。
 *
 * 画面からは呼んでいない（「Unityを閉じる」ボタンは廃止し、常駐は自動終了と
 * backend側の判断に任せる方針にしたため）。APIと合わせて残してある。
 */
export function closeProjectInUnity(): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>("/api/projects/current/close", {
    method: "POST",
  });
}

/** 常駐Unityの状態（画面上部のバーの表示用） */
/**
 * 常駐のモードを一時的に切り替える。常駐は止まり、次の操作がそのモードで起動する。
 * **保存されない**（backendが起動し直せば `.env` の値に戻る）
 */
export function setUnityMode(
  mode: "batch" | "gui",
): Promise<{ wantedMode: "batch" | "gui"; configuredMode: "batch" | "gui" }> {
  return request("/api/unity/mode", { method: "POST", body: JSON.stringify({ mode }) });
}

/** ツールの確認ダイアログを閉じる（＝キャンセル）。撮れないダイアログに当たったときの出口 */
/** Unity のダイアログ（DisplayDialog）で押すボタン。番号は status.dialog.buttons の並び */
export function answerUnityDialog(index: number): Promise<{ ok: boolean }> {
  return request("/api/unity/answer-dialog", { method: "POST", body: JSON.stringify({ index }) });
}

export function escapeUnityModal(): Promise<{ closed: number; windows: string[] }> {
  return request("/api/unity/escape-modal", { method: "POST", body: "{}" });
}

/** Unity の上部の Play・Pause・Step と同じ（切り替えは次のフレーム。状態は fetchUnityStatus で見る） */
export function postPlayControl(action: "play" | "stop" | "pause" | "resume" | "step"): Promise<{ ok: boolean }> {
  return request("/api/unity/play", { method: "POST", body: JSON.stringify({ action }) });
}

/** 上限で閉じると知らされた Unity を閉じずに残す（代わりにほかの Unity を閉じる） */
export function keepUnityOpen(): Promise<{ ok: boolean }> {
  return request("/api/unity/keep-open", { method: "POST", body: "{}" });
}

/** 上限で閉じた知らせを消す */
export function dismissUnityLimitNotice(): Promise<{ ok: boolean }> {
  return request("/api/unity/dismiss-limit-notice", { method: "POST", body: "{}" });
}

/** プロジェクトの Unity の仕事（一覧の画面で出す分） */
export type ProjectActivityJob = {
  id: string;
  name: string;
  state: "active" | "waiting";
  quiet: boolean;
  detail: string | null;
  startedAt: number | null;
};

/** `GET /api/projects/activity` のプロジェクト1つ分 */
export type ProjectActivity = {
  /** 常駐（止まっていて仕事も無ければ null） */
  unity: { state: "stopped" | "starting" | "stopping" | "running"; mode: "batch" | "gui" | null; lastUsedAt: number | null; jobs: ProjectActivityJob[] } | null;
  /** アップロード用の写しの Unity */
  mirrors: { target: string | null; state: "stopped" | "starting" | "stopping" | "running"; jobs: ProjectActivityJob[] }[];
  /** このプロジェクトを開いている作業画面（タブ）の数 */
  viewers: number;
  /** VPM・Git などの長い操作 */
  operations: { kind: string; label: string; startedAt: number }[];
  /** Claude の返答 */
  assistant: { title: string; startedAt: number | null } | null;
  /** 上限で閉じる予定・閉じた */
  limit: { state: "closing" | "closed"; at: number } | null;
};

export type ProjectActivityResponse = {
  /** 立てておける常駐の数 */
  maxDaemons: number;
  /** 動いている常駐の数（起動中・止めている途中を含む） */
  running: number;
  /** 何か動いている・開いているプロジェクトだけ */
  projects: Record<string, ProjectActivity>;
};

export function fetchProjectActivity(ids: string[]): Promise<ProjectActivityResponse> {
  return request(`/api/projects/activity?ids=${encodeURIComponent(ids.join(","))}`, { cache: "no-store" });
}

/** 開くと上限を超えるとき、代わりに閉じることになる Unity（key が null なら閉じられるものが無い） */
export type ClosePreview = { max: number; running: number; key: string | null; viewers: number } | null;

export function fetchClosePreview(projectId: string): Promise<{ preview: ClosePreview }> {
  return request(`/api/projects/${encodeURIComponent(projectId)}/close-preview`, { cache: "no-store" });
}

export function fetchUnityStatus(signal?: AbortSignal): Promise<UnityStatusResponse> {
  return request<UnityStatusResponse>("/api/unity/status", {
    cache: "no-store",
    signal,
  });
}

/**
 * GUI常駐にしてからプロジェクトに増えた差分（F28-8）。
 *
 * ★**自動で取りに行かない。** `git status` を毎回回すので、
 * 見たい時に押してもらう（`/api/unity/status` のような定期取得はしない）
 */
export function fetchGuiWrites(signal?: AbortSignal): Promise<GuiWriteReport> {
  return request<GuiWriteReport>("/api/unity/gui-writes", {
    cache: "no-store",
    signal,
  });
}

// ---------------------------------------------------------------------------
// ファイルブラウザ
// ---------------------------------------------------------------------------

/** 現在のプロジェクト内のディレクトリ一覧（relPath省略時はルート） */
export function fetchFileList(relPath: string): Promise<FileListResponse> {
  const q = relPath ? `?path=${encodeURIComponent(relPath)}` : "";
  return request<FileListResponse>(`/api/files${q}`, { cache: "no-store" });
}

/** 名前で探した結果（見つかりすぎたら truncated） */
export type FileSearchResponse = { entries: FileEntry[]; truncated: boolean };

/** 今のプロジェクトの relPath の下を名前で探す（空白で区切った語をすべて含むもの） */
export function searchFiles(relPath: string, q: string, signal?: AbortSignal): Promise<FileSearchResponse> {
  return request<FileSearchResponse>(
    `/api/files/search?path=${encodeURIComponent(relPath)}&q=${encodeURIComponent(q)}`,
    { cache: "no-store", signal },
  );
}

/** 落としたもの（project を渡せばそのプロジェクト）の path の下を名前で探す。zip の中は見ない */
export function searchBrowserFiles(
  path: string,
  q: string,
  project?: string,
  signal?: AbortSignal,
): Promise<FileSearchResponse> {
  const pj = project ? `&project=${encodeURIComponent(project)}` : "";
  return request<FileSearchResponse>(
    `/api/browser/files/search?path=${encodeURIComponent(path)}&q=${encodeURIComponent(q)}${pj}`,
    { cache: "no-store", signal },
  );
}

/**
 * ダウンロードURL。生バイナリを`<a href>`のブラウザ標準ダウンロードに
 * 任せるため、fetch/Blob化はしない（数GB級のファイルをメモリに載せないため）。
 */
export function fileDownloadUrl(relPath: string): string {
  return withProject(`/api/files/download?path=${encodeURIComponent(relPath)}`);
}

// ---------------------------------------------------------------------------
// VPMパッケージ管理
// ---------------------------------------------------------------------------

/** インストール済みパッケージと更新可能状況 */
export function fetchVpmStatus(): Promise<VpmStatusResponse> {
  return request<VpmStatusResponse>("/api/vpm/status", { cache: "no-store" });
}

/**
 * vrc-getが入っているか探し直させる。
 *
 * backendは探索結果を握ったままなので、**入れた直後は「見つからない」のまま**。
 * 導入を促す以上、backendを再起動せずに反映できる経路が要る。
 */
export function recheckVrcget(): Promise<VpmToolsResponse> {
  return request<VpmToolsResponse>("/api/vpm/tools/recheck", { method: "POST" });
}

/**
 * 登録済みリポジトリの中にある「入れられるもの」。
 *
 * インストール済みかどうかは backend が vpm-manifest.json を見て付ける。
 * **更新可否は入っていない**（それは `/api/vpm/status` の担当）。
 */
export function fetchVpmCatalog(): Promise<VpmCatalogResponse> {
  return request<VpmCatalogResponse>("/api/vpm/catalog", { cache: "no-store" });
}

/** 登録済みのVPMリポジトリ（どこに登録されているかの区別つき） */
export function fetchVpmRegistries(): Promise<VpmRegistriesResponse> {
  return request<VpmRegistriesResponse>("/api/vpm/registries", {
    cache: "no-store",
  });
}

/**
 * リポジトリの登録を解除する。
 *
 * 追加の方は `POST /api/vpm/registries` がSSEなので `streamSSE` を直接使う
 * （`vrc-get repo add` はレジストリJSONを取りに行くため数秒かかることがあり、
 * その間の様子と失敗の理由を画面に出したい）。
 */
export function removeVpmRegistry(url: string): Promise<VpmRegistriesResponse> {
  return request<VpmRegistriesResponse>("/api/vpm/registries", {
    method: "DELETE",
    body: JSON.stringify({ url }),
  });
}

// ---------------------------------------------------------------------------
// 設定
// ---------------------------------------------------------------------------

/** 設定パネルに出す現在値（すべて読み取り専用） */
export function fetchSettings(): Promise<SettingsResponse> {
  return request<SettingsResponse>("/api/settings", { cache: "no-store" });
}

// ---------------------------------------------------------------------------
// Git操作
// ---------------------------------------------------------------------------

export function fetchGitStatus(): Promise<GitStatusResponse> {
  return request<GitStatusResponse>("/api/git/local/status", { cache: "no-store" });
}

export function fetchGitBranches(): Promise<GitBranchesResponse> {
  return request<GitBranchesResponse>("/api/git/local/branches", {
    cache: "no-store",
  });
}

/** プロジェクトをGit管理下に置く（`git init` ＋ Unity向けの `.gitignore`） */
export function initGitRepo(): Promise<GitInitResponse> {
  return request("/api/git/local/init", {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function stageFiles(files: string[]): Promise<{ staged: string[] }> {
  return request("/api/git/local/stage", {
    method: "POST",
    body: JSON.stringify({ files }),
  });
}

export function commitFiles(
  message: string,
  files?: string[],
): Promise<{ hash: string; message: string }> {
  return request("/api/git/local/commit", {
    method: "POST",
    body: JSON.stringify(files && files.length > 0 ? { message, files } : { message }),
  });
}

export function pushGit(): Promise<{ output: string }> {
  return request("/api/git/local/push", {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function pullGit(): Promise<{ output: string }> {
  return request("/api/git/local/pull", {
    method: "POST",
    body: JSON.stringify({}),
  });
}

// ---------------------------------------------------------------------------
// 手動プレビュー
// ---------------------------------------------------------------------------

/** プロジェクト内のシーン一覧（FSスキャン、Unity起動不要で高速） */
export function fetchScenes(): Promise<ScenesResponse> {
  return request<ScenesResponse>("/api/scenes", { cache: "no-store" });
}

/** 最新スクリーンショットのメタ情報 */
export function fetchPreviewMeta(): Promise<PreviewMetaResponse> {
  return request<PreviewMetaResponse>("/api/preview/meta", {
    cache: "no-store",
  });
}

/**
 * スクリーンショット撮影ジョブを投入する。
 *
 * `pose` を渡すと**その視点で撮る**（プレビューで動かした視点。Q28）。
 * 渡さなければ今までどおり自動フレーミングになる。
 */
export function submitScreenshotJob(
  scenePath?: string,
  pose?: PreviewPose,
  /** 撮る大きさ（省略時は 1280x720。アップロードのサムネイルは省略する） */
  size?: { width: number; height: number },
  /** Scene の表示（lib/sceneView.ts の sceneViewFlags） */
  view?: string,
): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>("/api/jobs", {
    method: "POST",
    body: JSON.stringify({ name: "screenshot", scenePath, pose, ...size, ...(view ? { view } : {}) }),
  });
}

/** キャッシュを回避した最新スクリーンショットのURL */
export function previewImageUrl(cacheBust: string | number): string {
  return withProject(`/api/preview?t=${cacheBust}`);
}

/**
 * ストリーム用に1枚もらう。
 *
 * **1枚受け取ってから次を頼む**こと。常駐Unityは1件ずつしか処理しないので、
 * 積み増すと編集やHierarchy取得がフレームの行列の後ろに並ぶ
 * （`dev/done/preview-stream/plan.md`）。
 *
 * `pose` を渡さないと、Unityが自動フレーミングした視点を計算して
 * `PreviewFrame.pose` に載せて返す。以後はそれを起点に動かす。
 *
 * `focusId` は**視点を渡さない時だけ**効く（寄せるとは構図を計算し直すこと
 * なので、構図そのものである視点が来ているなら寄せる余地が無い）。
 */
/**
 * 押し出し型のストリームを開く（`GET /api/preview/stream`）。
 *
 * backend が描けた順に流してくるので、1枚ごとの往復を待たない。視点・枠の大きさ・
 * 受け取った番号は `updatePreviewStream` で別に送る。受け取りが追いついていない枚数が
 * 一定を超えると backend は描くのを待つので、**受け取ったら必ず ack を返す**こと。
 *
 * 開けなかった（古い backend で 404 など）場合は例外。呼ぶ側は `fetchPreviewFrame` に戻る
 *
 * `sink` を渡すと動画（H.264）で頼む。backend が動画にできれば、絵は sink に流れ、
 * 返る1枚の `url` は null になる（JPEG のときだけ URL が入る）。途中で JPEG に
 * 切り替わることもある（backend で符号化に失敗したとき）
 */
export async function openPreviewStream(
  opts: {
    width: number;
    height: number;
    quality: number;
    scenePath?: string;
    game?: boolean;
    sink?: VideoSink | null;
    /** Scene の表示（lib/sceneView.ts の sceneViewFlags） */
    view?: string;
    /**
     * 覚えている視点。渡すと1枚目から決まった視点で描く（backend はエンコーダを作り直さずに済む）。
     * 無ければ backend が自動で寄せる
     */
    pose?: PreviewPose | null;
    /**
     * Preview タブの選んだ物を描く（Scene ではなく）。視点は yaw・pitch・distance（寄り。1 で形に合わせた距離）。
     * 動画で流せないときは開けずに例外になる（呼ぶ側は1枚ずつの頼みに戻る）
     */
    object?: { assetPath?: string; targetId?: string; rev: string; yaw: number; pitch: number; distance: number };
  },
  signal: AbortSignal,
): Promise<{
  sid: string;
  /** 動画で流れてくるか（hello の時点の形式） */
  video: boolean;
  next: () => Promise<{
    seq: number;
    /** どの視点の更新で描いた1枚か（操作から表示までを測る） */
    poseN?: number;
    pose: PreviewPose | null;
    url: string | null;
    bytes: number;
    /** backend が送ってから届くまで（時計のずれを含む。ack と一緒に返す） */
    delay: number | null;
  } | null>;
}> {
  const params = new URLSearchParams({
    width: String(opts.width),
    height: String(opts.height),
    quality: String(opts.quality),
  });
  if (opts.scenePath) params.set("scenePath", opts.scenePath);
  if (opts.view) params.set("view", opts.view);
  // Game ビュー（シーンのカメラから見た絵）
  if (opts.game) params.set("game", "1");
  if (opts.pose && !opts.game && !opts.object) {
    for (const k of ["targetX", "targetY", "targetZ", "yaw", "pitch", "distance"] as const) params.set(k, String(opts.pose[k]));
    if (opts.pose.ortho) params.set("ortho", "1");
  }
  if (opts.object) {
    params.set("object", "1");
    if (opts.object.assetPath) params.set("assetPath", opts.object.assetPath);
    else if (opts.object.targetId) params.set("targetId", opts.object.targetId);
    params.set("rev", opts.object.rev);
    params.set("yaw", opts.object.yaw.toFixed(1));
    params.set("pitch", opts.object.pitch.toFixed(1));
    params.set("distance", opts.object.distance.toFixed(3));
  }
  if (opts.sink) {
    params.set("codec", "h264");
    params.set("sink", opts.sink.kind);
  }
  const url = `/api/preview/stream?${params}`;
  // 届いた時刻を測るので Worker で読む（framed-stream.ts）。作れなければここで読む
  let readMessage: () => Promise<{ header: Record<string, unknown>; body: Uint8Array<ArrayBuffer>; receivedAt?: number } | null>;
  const inWorker = await readFramedStreamInWorker(url, signal).catch(() => null);
  if (inWorker) {
    if (!inWorker.next) {
      throw new ApiError(inWorker.status, `Could not open the preview stream (${inWorker.status})`, null);
    }
    readMessage = inWorker.next;
  } else {
    const res = await fetch(url, { signal, cache: "no-store" });
    if (!res.ok || !res.body) {
      throw new ApiError(res.status, `Could not open the preview stream (${res.status})`, null);
    }
    readMessage = readFramedStream(res.body);
  }
  const hello = await readMessage();
  if (!hello || hello.header.type !== "hello") {
    throw new ApiError(0, "The preview stream did not start", null);
  }

  const sink = opts.sink ?? null;
  return {
    sid: String(hello.header.sid),
    video: hello.header.codec === "h264" && sink !== null,
    next: async () => {
      let m = await readMessage();
      for (;;) {
        if (!m) return null;
        if (m.header.type === "error") {
          throw new ApiError(
            500,
            String(m.header.error ?? "Preview stream failed"),
            m.header,
            typeof m.header.code === "string" ? m.header.code : undefined,
            (m.header.params as Record<string, string | number> | undefined) ?? undefined,
          );
        }
        if (sink?.error) {
          // 映せなかった。このページでは以後 JPEG で頼む（呼ぶ側が開き直す）。描かれずに止まっただけなら
          // 映し方は壊れていないので、動画のまま開き直す
          if (!(sink.error instanceof VideoStallError)) markVideoBroken();
          throw new ApiError(0, sink.error.message, sink.error);
        }
        if (m.header.type !== "config") break;
        sink?.configure(m.body, Number(m.header.width), Number(m.header.height));
        m = await readMessage();
      }
      const delay = typeof m.header.sentAt === "number" ? (m.receivedAt ?? Date.now()) - m.header.sentAt : null;
      if (m.header.codec === "h264" && sink) {
        const seq = Number(m.header.seq);
        sink.stats?.onReceived(seq, typeof m.header.poseN === "number" ? m.header.poseN : undefined, serverTimings(m.header));
        sink.push(m.body, m.header.key === true, {
          seq,
          capturedAt: typeof m.header.capturedAt === "number" ? m.header.capturedAt : undefined,
          poseN: typeof m.header.poseN === "number" ? m.header.poseN : undefined,
        });
        return {
          poseN: typeof m.header.poseN === "number" ? m.header.poseN : undefined,
          seq: Number(m.header.seq),
          pose: (m.header.pose as PreviewPose | null) ?? null,
          url: null,
          bytes: m.body.length,
          delay,
        };
      }
      const blob = new Blob([m.body], { type: "image/jpeg" });
      return {
        poseN: typeof m.header.poseN === "number" ? m.header.poseN : undefined,
        seq: Number(m.header.seq),
        pose: (m.header.pose as PreviewPose | null) ?? null,
        url: URL.createObjectURL(blob),
        bytes: blob.size,
        delay,
      };
    },
  };
}

/** 1枚の見出しにある backend の時刻と所要時間（実測の記録に残す） */
function serverTimings(h: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of ["sentAt", "capturedAt", "renderMs", "unityMs", "jobMs", "encodeMs", "readbackMs", "queueMs", "ticking", "clientFps", "unacked"]) {
    if (typeof h[k] === "number") out[k] = h[k] as number;
  }
  return out;
}

/** 受け取った番号・視点・枠の大きさを送る。`pose: null` は「構図を計算し直す」 */
export async function updatePreviewStream(
  sid: string,
  body: {
    /** 通し番号。重ねて送るので、backend はこれで古い更新を捨てる */
    n: number;
    ack?: number;
    /**
     * ack した1枚が、backend が送ってから届くまでの ms（見出しの sentAt との差）。
     * backend はこれでビットレートを決める。ack が届くまでの時間は、視点の更新と
     * 同じ POST に乗るので回線の混み具合を表さない
     */
    delay?: number;
    /** 画面が実際に描けている fps（backend はこれより速く送らない） */
    fps?: number;
    pose?: PreviewPose | null;
    width?: number;
    height?: number;
    /** 縁取る物（Hierarchy で選んでいる物の id。空なら縁取らない） */
    selected?: string;
    /** Scene の表示（空ならふつう） */
    view?: string;
    /** Preview の配信で、中身が変わった（描き直す。形を焼き直す） */
    rev?: string;
  },
): Promise<void> {
  await fetch(`/api/preview/stream/${sid}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
}

/**
 * Scene の絵の中の点（width×height の絵の x・y）に写っている物を引く。何も無ければ id は空。
 * Prefab の中の物は、まず Prefab の根（根かその中の親を選んでいれば押した物。Unity と同じ）
 */
export async function pickPreviewObject(body: {
  x: number;
  y: number;
  width: number;
  height: number;
  pose: PreviewPose;
  currentId?: string;
  scenePath?: string;
}): Promise<{ id: string; name: string }> {
  return await request<{ id: string; name: string }>("/api/preview/pick", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Scene で囲んだ枠に写っている物（隠した物・押せなくした物は除く） */
export async function pickPreviewRect(body: {
  x: number;
  y: number;
  rectWidth: number;
  rectHeight: number;
  width: number;
  height: number;
  pose: PreviewPose;
  scenePath?: string;
}): Promise<{ ids: string[] }> {
  return await request<{ ids: string[] }>("/api/preview/pick", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export type SceneVisibility = { hidden: string[]; unpickable: string[] };

/** Hierarchy の目（隠している物）と押せなくした物 */
export async function fetchSceneVisibility(): Promise<SceneVisibility> {
  return await request<SceneVisibility>("/api/hierarchy/visibility");
}

export type SceneHandle = {
  id: string;
  componentIndex: number;
  typeId: string;
  property: string;
  label: string;
  world: [number, number, number];
  originPosition: [number, number, number];
  originRotation: [number, number, number, number];
  originScale: [number, number, number];
};
export type SceneHandles = {
  hasCenter: boolean;
  center: [number, number, number];
  /** Renderer の範囲の半分の大きさ（世界の軸の向き） */
  extents?: [number, number, number];
  handles: SceneHandle[];
};

/** 画面の点にいちばん近い頂点（頂点に吸着。Unity の V キー） */
export async function findNearestVertex(body: {
  x: number;
  y: number;
  width: number;
  height: number;
  pose: PreviewPose;
  onlyId?: string;
  excludeId?: string;
  scenePath?: string;
}): Promise<{ found: boolean; world: [number, number, number] }> {
  return await request<{ found: boolean; world: [number, number, number] }>("/api/preview/vertex", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** 選んでいる物の Scene の取っ手（Viewpoint など）と、Renderer の範囲の中心 */
export async function fetchSceneHandles(ids: string[]): Promise<SceneHandles> {
  return await request<SceneHandles>(`/api/hierarchy/handles?ids=${encodeURIComponent(ids.join(","))}`);
}

export async function setSceneVisibility(body: {
  ids: string[];
  what: "hidden" | "picking";
  value: boolean;
  children?: boolean;
}): Promise<void> {
  await request<{ ok: true }>("/api/hierarchy/visibility", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function fetchPreviewFrame(
  opts: {
    pose?: PreviewPose | null;
    width?: number;
    height?: number;
    quality?: number;
    scenePath?: string;
    focusId?: string | null;
    view?: string;
    /** 輪郭を描く選んでいる物（配信と同じ。カンマ区切り） */
    selectedId?: string;
  },
  signal?: AbortSignal,
): Promise<PreviewFrame> {
  const params = new URLSearchParams();
  if (opts.view) params.set("view", opts.view);
  if (opts.selectedId) params.set("selectedId", opts.selectedId);
  if (opts.width) params.set("width", String(Math.round(opts.width)));
  if (opts.height) params.set("height", String(Math.round(opts.height)));
  if (opts.quality) params.set("quality", String(opts.quality));
  if (opts.scenePath) params.set("scenePath", opts.scenePath);
  if (opts.focusId) params.set("focusId", opts.focusId);
  if (opts.pose) {
    for (const [k, v] of Object.entries(opts.pose)) {
      if (typeof v === "boolean") {
        if (v) params.set(k, "1");
      } else params.set(k, String(v));
    }
  }

  let res: Response;
  try {
    res = await fetch(`/api/preview/frame?${params}`, { signal, cache: "no-store" });
  } catch (e) {
    // 中断（パネルを閉じた・ストリームを止めた）は失敗ではない
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new ApiError(
      0,
      "Could not reach the backend (/api/preview/frame)",
      e,
      "unreachable",
      { path: "/api/preview/frame" },
    );
  }

  if (!res.ok) {
    const raw = await res.text();
    let explained = raw;
    try {
      const parsed = JSON.parse(raw) as { error?: unknown };
      if (parsed && parsed.error !== undefined) explained = String(parsed.error);
    } catch {
      // JSONでなければ本文をそのまま出す
    }
    throw new ApiError(res.status, explained || res.statusText, raw);
  }

  const blob = await res.blob();
  const header = res.headers.get("X-Preview-Pose");
  let pose: PreviewPose | null = null;
  if (header) {
    try {
      pose = JSON.parse(header) as PreviewPose;
    } catch {
      // 視点が読めなくても絵は出せる。次の1枚で読み直せばよい
    }
  }

  const focusHeader = res.headers.get("X-Preview-Focus");
  let focus: PreviewFocusResult | null = null;
  if (focusHeader) {
    try {
      focus = JSON.parse(focusHeader) as PreviewFocusResult;
    } catch {
      // 読めなくても絵は出せる。ただし**寄れた扱いにはしない**
    }
  }

  return { url: URL.createObjectURL(blob), bytes: blob.size, pose, focus };
}

// ---------------------------------------------------------------------------
// Hierarchy（Phase 2）
// ---------------------------------------------------------------------------

/** 最後にダンプしたHierarchy（GameObject階層） */
export function fetchHierarchy(): Promise<HierarchyResponse> {
  // no-cache: 毎回たずねるが、中身が同じなら backend が 304 を返し、ブラウザが持っている木を使う（ETag）
  return request<HierarchyResponse>("/api/hierarchy", { cache: "no-cache" });
}

/** プロジェクト内のPrefab一覧（FSスキャン、Unity起動不要で高速） */
export function fetchPrefabs(): Promise<PrefabsResponse> {
  return request<PrefabsResponse>("/api/prefabs", { cache: "no-store" });
}

/**
 * Hierarchyダンプジョブを投入する（Unity起動を伴う）。
 * prefabPathを指定するとシーンではなくPrefabアセットが対象になる（Phase 2タスク4）。
 */
/**
 * 空のシーンを作る。
 *
 * **`/api/jobs` ではなく `/api/scenes` に投げる。** 先に断れる条件
 * （プロジェクトの外・すでにある・拡張子違い）をジョブにする前に見たいため。
 * 返るのはジョブIDなので、あとの追い方は他と同じ
 */
export function submitCreateSceneJob(scenePath: string): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>("/api/scenes", {
    method: "POST",
    body: JSON.stringify({ scenePath }),
  });
}

/**
 * プロジェクト内に置いた .unitypackage を取り込む。
 *
 * `submitCreateSceneJob` と同じく専用の口に投げる。プロジェクトの外・
 * 拡張子違い・無いファイルを、Unityを起動する前に断るため
 */
export function submitPackageImportJob(
  path: string,
  select?: PackageSelection,
): Promise<SubmitJobResponse & { jobs?: { id: string; name: string }[] }> {
  // zip を渡すと、中の .unitypackage ごとにジョブが積まれて `jobs` に並ぶ（zip の中の順）
  return request("/api/files/import-package", {
    method: "POST",
    body: JSON.stringify({ path, select }),
  });
}

/**
 * アセットを同じ場所に複製する（Unity が重ならない名前を付ける）。
 * 終わると、ジョブの結果に複製先のパスが載る（`{ source, path }`）
 */
export function submitAssetDuplicateJob(path: string): Promise<SubmitJobResponse> {
  return request("/api/files/duplicate", { method: "POST", body: JSON.stringify({ path }) });
}

/**
 * 開いているシーンを、開き直さずにそのまま保存する。
 * メニュー実行の結果は常駐のメモリにしか無いので、残したいときに使う
 */
export async function submitSceneSaveJob(
  scenePath: string,
  label?: string,
): Promise<SubmitJobResponse> {
  await flushPendingInput();
  return request<SubmitJobResponse>("/api/jobs", {
    method: "POST",
    body: JSON.stringify({ name: "scene-save", scenePath, label }),
  });
}

export function submitHierarchyDumpJob(
  scenePath?: string,
  prefabPath?: string,
): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>("/api/jobs", {
    method: "POST",
    body: JSON.stringify({ name: "hierarchy-dump", scenePath, prefabPath }),
  });
}

/** 最後にダンプしたGameObjectの詳細（コンポーネント・プロパティ） */
export function fetchInspector(): Promise<InspectorResponse> {
  return request<InspectorResponse>("/api/inspector", { cache: "no-store" });
}

/**
 * 指定GameObjectの詳細ダンプジョブを投入する（Unity起動を伴う）。
 * シーンモードのtargetIdはGlobalObjectId、Prefabモードはヒエラルキーパス
 * （ルートは""）。
 */
export function submitInspectorDumpJob(
  targetId: string,
  scenePath?: string,
  prefabPath?: string,
  /** 上の部分（GameObject の欄と Transform）だけ。候補も作らない（速い） */
  headerOnly?: boolean,
  /** 上の部分だけのときも中身を入れる型（自前で描く型。`lib/own-components.ts`） */
  ownTypes?: string[],
): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>("/api/jobs", {
    method: "POST",
    body: JSON.stringify({
      name: "inspector-dump",
      targetId,
      scenePath,
      prefabPath,
      headerOnly,
      ownTypes: headerOnly && ownTypes?.length ? ownTypes.join(";") : undefined,
    }),
  });
}

// ---------------------------------------------------------------------------
// VRChatアバターのアップロード（Phase 3）
//
// 2段構え。**この順序と分担を崩さないこと**（決定事項）:
//   1. prepare … 読み取りだけ。何も採番しないしアップロードもしない（約28秒）
//   2. ブラウザで同意文を全文見せ、上書きなら対象を見せて確認を取る
//   3. execute … その承諾に基づいて採番 → 同意 → ビルド → アップロード（約143秒）
//
// どちらもBullMQのジョブidを返す。進捗は GET /api/jobs/:id/logs/stream（SSE）、
// 結果は GET /api/upload/result/:phase で読む。
// ---------------------------------------------------------------------------

/** 同意済みのアップロード（backend が下調べ → 同意どおりならアップロードまで進める） */
export type UploadFlow = {
  id: string;
  state: "preparing" | "executing" | "confirming" | "succeeded" | "failed";
  prepareJobId: string;
  executeJobId?: string;
  prepared?: import("./types").UploadResult;
  message?: string;
  results?: unknown[];
};

export function startUploadFlow(body: Record<string, unknown>): Promise<UploadFlow> {
  return request<UploadFlow>("/api/upload/flows", { method: "POST", body: JSON.stringify(body) });
}

export function fetchUploadFlow(id: string): Promise<UploadFlow> {
  return request<UploadFlow>(`/api/upload/flows/${encodeURIComponent(id)}`, { cache: "no-store" });
}

/** アップロードの下調べジョブを投入する（読み取りだけ。VRChat側は何も変わらない） */
export function submitUploadPrepare(
  body: UploadPrepareRequest,
): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>("/api/upload/prepare", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/**
 * アップロード本体のジョブを投入する。
 *
 * **`agreed` はユーザーが同意文を読んで承諾した場合にのみ立てる。**
 * プログラムの判断で立ててはいけない（Phase 3の決定事項）。
 */
/** ジョブにしていない長い操作の記録（型と使い方は `lib/operations.ts`） */
export async function fetchOperationsRaw(kind: string): Promise<unknown[]> {
  const res = await request<{ items: unknown[] }>(`/api/operations?kind=${encodeURIComponent(kind)}`, { cache: "no-store" });
  return res.items;
}

/** 走っている（待っている）ジョブのうち、画面が追い直せるもの（`GET /api/jobs/running`） */
export type RunningJob = {
  id: string;
  name: string;
  state: "active" | "waiting";
  runKey: string;
  timestamp: number;
  data: Record<string, unknown>;
};

export async function fetchRunningJobs(): Promise<RunningJob[]> {
  const res = await request<{ items: RunningJob[] }>("/api/jobs/running", { cache: "no-store" });
  return res.items;
}

/** 名前（と目印）で、走っているジョブを1つ探す。読めなければ null（いつもどおりの画面にする） */
export async function findRunningJob(name: string, runKey?: string): Promise<RunningJob | null> {
  try {
    const items = await fetchRunningJobs();
    return items.find((j) => j.name === name && (runKey === undefined || j.runKey === runKey)) ?? null;
  } catch {
    return null;
  }
}

export function submitUploadExecute(
  body: UploadExecuteRequest,
): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>("/api/upload/execute", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/**
 * Claude などから頼まれたアップロード（backend の `upload-requests.ts`）。
 * 画面は受け持って、いつもの下調べと確認ダイアログを出す。**同意は確認ダイアログで人が押す**
 */
export type UploadRequestItem = {
  id: string;
  projectId: string;
  scenePath?: string;
  targetId?: string;
  targetPath?: string;
  buildTargets: UploadBuildTarget[];
  info: { name?: string; description?: string; tags?: string[]; releaseStatus?: "private" | "public"; keepThumbnail?: boolean };
  status: string;
  /** 確認に出す名前（Claude が指したアバターの道筋） */
  targetName?: string;
};

/** 画面が名乗る（どの画面にアップロードの確認を出すかを backend が決める） */
export type UploadPresence = { client: string; lastInputAt: number; label: string };

export async function fetchActiveUploadRequest(presence?: UploadPresence): Promise<UploadRequestItem | null> {
  const q = presence
    ? `?${new URLSearchParams({ client: presence.client, lastInputAt: String(presence.lastInputAt), label: presence.label })}`
    : "";
  const res = await request<{ request: UploadRequestItem | null }>(`/api/upload/requests/active${q}`, { cache: "no-store" });
  return res.request;
}

export function fetchUploadRequest(id: string): Promise<UploadRequestItem> {
  return request<UploadRequestItem>(`/api/upload/requests/${encodeURIComponent(id)}`, { cache: "no-store" });
}

export function claimUploadRequest(id: string, client: string, label?: string, consented?: boolean): Promise<UploadRequestItem> {
  return request<UploadRequestItem>(`/api/upload/requests/${encodeURIComponent(id)}/claim`, {
    method: "POST",
    // consented: 本人がこの画面の確認で同意を押した（どの画面が受け持つかの順を問わない）
    body: JSON.stringify({ client, label, ...(consented ? { consented: true } : {}) }),
  });
}

/** 本人が確認のカードで「やめる」を押した（受け持つ前の依頼を断る） */
export function declineUploadRequest(id: string): Promise<UploadRequestItem> {
  return request<UploadRequestItem>(`/api/upload/requests/${encodeURIComponent(id)}/cancel`, {
    method: "POST",
    body: JSON.stringify({ by: "user" }),
  });
}

export function reportUploadRequest(
  id: string,
  body: { client: string; status: string; message?: string; results?: unknown[] },
): Promise<UploadRequestItem> {
  return request<UploadRequestItem>(`/api/upload/requests/${encodeURIComponent(id)}/report`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/**
 * 直前のアップロードジョブが書いた結果JSON。
 *
 * 404は「まだ実行していない」か「結果を書く前にUnityが死んだ」。
 * executeはプラットフォームごとに分かれる。
 */
export function fetchUploadResult(
  phase: UploadPhase,
  buildTarget?: UploadBuildTarget,
): Promise<UploadResult> {
  const q = buildTarget ? `?buildTarget=${encodeURIComponent(buildTarget)}` : "";
  return request<UploadResult>(`/api/upload/result/${phase}${q}`, {
    cache: "no-store",
  });
}

// ---------------------------------------------------------------------------
// VRChatへのログイン
//
// パスワードとコードはbackendのメモリとUnityにだけ渡り、ジョブ・ログ・履歴には残らない。
// 成功するとUnityのVRChat SDKが、Control Panelで入れたときと同じ場所に資格情報を保存する。
// ---------------------------------------------------------------------------

/**
 * SDKの検査で見つかった問題を Auto Fix で直すジョブを投入する
 * （Control Panel の Validations 欄の「Auto Fix」と同じ処理）。結果はジョブの戻り値
 */
/** 名前・説明・タグ・公開範囲・サムネイルだけを更新する（ビルドしない）。VRChat 側が書き換わる */
export function submitUploadUpdateInfo(body: {
  avatarId: string;
  info: { name?: string; description?: string; tags?: string[]; releaseStatus?: "private" | "public"; thumbnailPath?: string };
  usePreviewThumbnail?: boolean;
  /** usePreviewThumbnail のとき、送る直前にジョブの中で今の視点から撮り直す */
  captureThumbnail?: boolean;
  thumbnailPose?: PreviewPose;
  scenePath?: string;
}): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>("/api/upload/update-info", { method: "POST", body: JSON.stringify(body) });
}

/** SDK の検査だけを走らせる（何も変えない。1分半ほど） */
export function submitUploadCheck(body: { scenePath?: string; targetId?: string }): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>("/api/upload/check", { method: "POST", body: JSON.stringify(body) });
}

export function submitUploadFix(body: {
  scenePath?: string;
  targetId?: string;
  issues: string[];
}): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>("/api/upload/fix", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export type VrchatLoginProgress = {
  jobId: string | null;
  jobState: string | null;
  /** Unityが走っている間だけ入る */
  status: {
    state: "logging_in" | "needs_code" | "checking_code";
    codeType: "totp" | "email" | "";
    invalidCode: boolean;
  } | null;
  /** 終わっていれば入る */
  result: UploadResult | null;
};

export function startVrchatLogin(username: string, password: string): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>("/api/upload/login", {
    method: "POST",
    body: JSON.stringify({ username, password }),
  });
}

export function fetchVrchatLogin(): Promise<VrchatLoginProgress> {
  return request<VrchatLoginProgress>("/api/upload/login", { cache: "no-store" });
}

export function sendVrchatLoginCode(code: string): Promise<{ ok: true }> {
  return request<{ ok: true }>("/api/upload/login/code", {
    method: "POST",
    body: JSON.stringify({ code }),
  });
}

export function cancelVrchatLogin(): Promise<{ ok: true }> {
  return request<{ ok: true }>("/api/upload/login/cancel", { method: "POST" });
}

/** プロパティ編集を適用してシーン/Prefabに保存するジョブを投入する（Unity起動を伴う） */
/** 値の指し方（アニメーションの曲線と同じ）。アバターからの道筋・型・プロパティ */
export type ValueBinding = { path: string; type?: string; property: string };

export type BindingValueState = {
  /** clip: その曲線があるか。scene: 読めたか */
  exists: boolean;
  value: number;
  kind: "float" | "bool";
  min?: number;
  max?: number;
  error?: string;
};

/** 値を読む（シーンの今の値か、.anim の値）。仕事の列は通らない */
export function readBindingValues(body: {
  kind: "scene" | "clip" | "material";
  clipPath?: string;
  bindings: ValueBinding[];
}): Promise<{ avatar: string; items: BindingValueState[] }> {
  return request("/api/preview/values", { method: "POST", body: JSON.stringify(body) });
}

/** Animation パネルの1操作（backend の AnimEditOp と同じ） */
export type AnimEditOp = {
  op: "set-key" | "delete-key" | "move-key" | "delete-curve" | "set-loop";
  path?: string;
  type?: string;
  property?: string;
  time?: number;
  newTime?: number;
  value?: number;
  loop?: boolean;
};

/** .anim を書き換える（キーを打つ・動かす・消す。仕事の列を通り、操作履歴に載る） */
export function submitAnimEdit(body: { clipPath: string; ops: AnimEditOp[]; label?: string }): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>("/api/jobs", { method: "POST", body: JSON.stringify({ name: "anim-edit", ...body }) });
}

/** Animator パネルの1操作（backend の AnimatorEditOp と同じ） */
export type AnimatorEditOp = {
  op:
    | "add-param"
    | "remove-param"
    | "set-param-default"
    | "add-state"
    | "delete-state"
    | "rename-state"
    | "set-motion"
    | "set-speed"
    | "set-write-defaults"
    | "set-default-state"
    | "move-state"
    | "add-transition"
    | "delete-transition"
    | "set-transition"
    | "add-layer"
    | "remove-layer"
    | "rename-layer"
    | "set-layer"
    | "move-layer"
    | "add-blendtree-state"
    | "set-blendtree"
    | "add-blend-child"
    | "add-blend-child-tree"
    | "remove-blend-child"
    | "set-blend-child"
    | "add-behaviour"
    | "remove-behaviour"
    | "set-behaviour";
  paramName?: string;
  paramName2?: string;
  /** パラメーターの型（Float など）・レイヤーのブレンド（Override|Additive）・ブレンドツリーの種類 */
  paramType?: string;
  toIndex?: number;
  treeId?: string;
  timeScale?: number;
  typeName?: string;
  path?: string;
  propType?: string;
  editValue?: string;
  value?: number;
  flag?: boolean;
  machineId?: string;
  stateId?: string;
  name?: string;
  x?: number;
  y?: number;
  motionPath?: string;
  fromKind?: "state" | "any" | "entry";
  fromId?: string;
  index?: number;
  toKind?: "state" | "exit";
  toId?: string;
  hasExitTime?: boolean;
  exitTime?: number;
  duration?: number;
  conditions?: { parameter: string; mode: string; threshold: number }[];
};

/** .controller を書き換える（仕事の列を通り、操作履歴に載る） */
export function submitAnimatorEdit(body: {
  controllerPath: string;
  ops: AnimatorEditOp[];
  label?: string;
}): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>("/api/jobs", { method: "POST", body: JSON.stringify({ name: "animator-edit", ...body }) });
}

/** 値を変える（仕事の列を通り、操作履歴に載る） */
export function submitValuesEdit(body: {
  kind: "scene" | "clip" | "material";
  clipPath?: string;
  values: (ValueBinding & { value: number; remove?: boolean })[];
  label?: string;
}): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>("/api/jobs", { method: "POST", body: JSON.stringify({ name: "values-edit", ...body }) });
}

/** アニメーションを当てて顔を撮る（"(none)" で当てない顔）。絵は base64 の JPEG */
export function previewClips(body: {
  clips: string[];
  /** focus: focus の値が変える場所に寄る（値のカード） */
  framing?: "face" | "body" | "focus";
  focus?: ValueBinding[];
  width?: number;
  height?: number;
  quality?: number;
  /** 書かずにクリップの上から当てる値（値のカードで動かしている途中） */
  overrides?: (ValueBinding & { value: number })[];
  /** 向き: 寄る向きからの回り込み（度）・見下ろす角度（度）・寄り（1 が既定） */
  yaw?: number;
  pitch?: number;
  zoom?: number;
  /** front: yaw をアバターの正面から数える（省けば寄る向きから。背中側の物は後ろが 0） */
  yawFrom?: "front";
}): Promise<{ avatar: string; items: { clip: string; ok: boolean; error?: string; image?: string }[] }> {
  return request("/api/preview/clips", { method: "POST", body: JSON.stringify(body) });
}

export function submitApplyEditJob(
  targetId: string,
  edits: PropertyEdit[],
  scenePath?: string,
  prefabPath?: string,
  /** 操作履歴に出す表示名。対象の名前を知っているのはfrontendだけなので添える */
  label?: string,
): Promise<SubmitJobResponse> {
  // 録画モード（Animation パネル）の間は、シーンに書かずにクリップのキーにする（Prefab を開いている間は録画しない）
  const record = prefabPath ? null : getAnimRecording();
  return request<SubmitJobResponse>("/api/jobs", {
    method: "POST",
    body: JSON.stringify({
      name: "apply-edit",
      targetId,
      edits,
      scenePath,
      prefabPath,
      label,
      ...(record ? { record } : {}),
    }),
  });
}

/**
 * 付けられるコンポーネントの一覧を作るジョブを投入する（Unity起動を伴う）。
 *
 * **開くたびに呼ぶものではない。** 中身が変わるのはプロジェクトに入っている
 * パッケージが変わったときだけなので、必要になったときに1度だけ作って使い回す。
 */
export function submitComponentTypesJob(): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>("/api/jobs", {
    method: "POST",
    body: JSON.stringify({ name: "component-types" }),
  });
}

/**
 * 作ってある一覧を取る。**404は「まだ一度も作っていない」**なので、
 * 呼び出し側は `submitComponentTypesJob()` を投げてから取り直す。
 */
export function fetchComponentTypes(): Promise<ComponentTypeCatalog> {
  return request<ComponentTypeCatalog>("/api/component-types", {
    cache: "no-store",
  });
}

/**
 * コンポーネントを1つ追加するジョブを投入する。
 *
 * **`typeId` は必ず `"Namespace.Type, AssemblyName"` の形**。単純名で指定すると
 * 別のツールの同名の型を掴むことがある（実測で3組7件の衝突があった）。
 */
export function submitAddComponentJob(
  targetId: string,
  typeId: string,
  scriptGuid?: string,
  scenePath?: string,
  /** 操作履歴に出す表示名 */
  label?: string,
): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>("/api/jobs", {
    method: "POST",
    body: JSON.stringify({
      name: "structural-edit",
      op: "add-component",
      targetId,
      typeId,
      scriptGuid,
      scenePath,
      label,
    }),
  });
}

/**
 * コンポーネントを1つ取り外すジョブを投入する。
 *
 * **取り外せるとは限らない。** 依存されている場合はUnityが断り、
 * 結果は `GET /api/structural-edit/result` に `ok=false` と理由のコードで返る
 * （ジョブ自体は成功する。落ちたのか断られたのかを区別するため）。
 *
 * `expectedTypeId` は `ComponentDetail.typeId` をそのまま渡す（D24）。
 */
export function submitRemoveComponentJob(
  targetId: string,
  componentIndex: number,
  expectedTypeId: string,
  scenePath?: string,
  /** 操作履歴に出す表示名 */
  label?: string,
): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>("/api/jobs", {
    method: "POST",
    body: JSON.stringify({
      name: "structural-edit",
      op: "remove-component",
      targetId,
      componentIndex,
      expectedTypeId,
      scenePath,
      label,
    }),
  });
}

/**
 * 構造的な変更（GameObjectの追加）のジョブを投入する。
 *
 * **1リクエスト1操作**（値の編集と違いバッチにしない）。
 * parentIdはシーンモードではGlobalObjectId、Prefabモードでは
 * ヒエラルキーパス（ルート自身は""）。
 */
export function submitAddPrefabJob(
  parentId: string,
  addPrefabPath: string,
  scenePath?: string,
  prefabPath?: string,
  /** 操作履歴に出す表示名 */
  label?: string,
): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>("/api/jobs", {
    method: "POST",
    body: JSON.stringify({
      name: "structural-edit",
      op: "add-prefab",
      parentId,
      addPrefabPath,
      scenePath,
      prefabPath,
      label,
    }),
  });
}

/**
 * 構造的な変更（GameObjectの削除）のジョブを投入する。
 *
 * **Undoが無い**（戻す手段はGitパネルだけ）ので、呼ぶ前にユーザーの確認を取ること。
 * targetIdはシーンモードではGlobalObjectId、Prefabモードでは
 * ヒエラルキーパス（ルート自身の""は削除できないのでbackendが400にする）。
 */
export function submitDeleteGameObjectJob(
  targetId: string,
  scenePath?: string,
  prefabPath?: string,
  /** 操作履歴に出す表示名 */
  label?: string,
): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>("/api/jobs", {
    method: "POST",
    body: JSON.stringify({
      name: "structural-edit",
      op: "delete-gameobject",
      targetId,
      scenePath,
      prefabPath,
      label,
    }),
  });
}

/** Unity の Undo／Redo（state は次に戻す・やり直す操作の名前を聞くだけ）。結果は undo・redo・did（戻した操作の名前） */
export type UndoState = { undo: string; redo: string; did: string };

export async function submitUndoJob(action: "undo" | "redo" | "state", scenePath?: string, label?: string): Promise<SubmitJobResponse> {
  if (action !== "state") await flushPendingInput();
  return request<SubmitJobResponse>("/api/jobs", {
    method: "POST",
    body: JSON.stringify({ name: "undo-op", action, scenePath, label }),
  });
}

/** GameObject の操作（Unity のショートカットと同じ。シーンのみ）。できた物の id は結果の newIds */
export type GameObjectOpAction =
  | "create-empty"
  | "duplicate"
  | "paste"
  | "move"
  | "set-active"
  | "unpack"
  | "unpack-completely"
  | "make-prefab"
  | "make-variant";

/** GameObject の操作の指定（どれを・どこへ） */
export type GameObjectOpOptions = {
  targetIds?: string[];
  parentId?: string;
  parentMode?: "same" | "under" | "root";
  /** move で、この物の前・後ろへ並べる（親はこの物の親になる） */
  siblingOf?: string;
  place?: "before" | "after";
  newName?: string;
  /** set-active で揃える値 */
  active?: boolean;
  /** make-prefab・make-variant で書き出すフォルダ（Assets の中。省くと既定の場所） */
  folder?: string;
};

export function submitGameObjectOpJob(
  body: GameObjectOpOptions & { action: GameObjectOpAction; scenePath?: string; label?: string },
): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>("/api/jobs", {
    method: "POST",
    body: JSON.stringify({ name: "structural-edit", op: "gameobject-op", ...body }),
  });
}

/**
 * 隠しているGameObject（Prefabの削除オーバーライド）を1件だけ戻すジョブを投入する。
 *
 * **履歴からの巻き戻しとは別物**。あちらはファイル1本の時間を戻すので後の変更も
 * 失われるが、これはオーバーライド1件だけを取り消す。
 * `assetId` は `GET /api/hierarchy` の `removedGameObjects[].assetId`
 * （Unity側が現物と突き合わせるので、一覧が古ければ**戻さずに失敗する**）。
 */
export function submitRevertRemovedGameObjectJob(
  instanceId: string,
  assetId: string,
  scenePath?: string,
  prefabPath?: string,
  /** 操作履歴に出す表示名 */
  label?: string,
): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>("/api/jobs", {
    method: "POST",
    body: JSON.stringify({
      name: "structural-edit",
      op: "revert-removed-gameobject",
      instanceId,
      assetId,
      scenePath,
      prefabPath,
      label,
    }),
  });
}

/**
 * 隠しているコンポーネント（Prefabの削除オーバーライド）を1件だけ戻すジョブを投入する。
 *
 * GameObject版と同じ形。`assetId` は `GET /api/hierarchy` の
 * `removedComponents[].assetId`（Unity側が現物と突き合わせる）。
 */
export function submitRevertRemovedComponentJob(
  instanceId: string,
  assetId: string,
  scenePath?: string,
  prefabPath?: string,
  /** 操作履歴に出す表示名 */
  label?: string,
): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>("/api/jobs", {
    method: "POST",
    body: JSON.stringify({
      name: "structural-edit",
      op: "revert-removed-component",
      instanceId,
      assetId,
      scenePath,
      prefabPath,
      label,
    }),
  });
}

/** 直近の構造的な変更の結果（追加されたGameObjectのid）を読む */
export function fetchStructuralEditResult(): Promise<StructuralEditResult> {
  return request<StructuralEditResult>("/api/structural-edit/result", {
    cache: "no-store",
  });
}

// ---------------------------------------------------------------------------
// 操作履歴
// ---------------------------------------------------------------------------

/** 現在のプロジェクトの操作履歴（新しい順） */
export function fetchHistory(limit = 100): Promise<HistoryResponse> {
  return request<HistoryResponse>(`/api/history?limit=${limit}`, {
    cache: "no-store",
  });
}

/**
 * その操作の**直前**のファイルそのもの（控え）のダウンロードURL。
 * 巻き戻す前に中身を確かめられるようにしてある。
 */
export function historySnapshotUrl(entryId: string): string {
  return withProject(`/api/history/${encodeURIComponent(entryId)}/snapshot`);
}

/**
 * その操作の**直前**の状態へファイルを書き戻すジョブを投入する（T2）。
 *
 * `expectedCurrentSha256` は**画面が見ていた現物**のsha256。押してから実行されるまでの
 * 間に別の操作が挟まると食い違い、backendが巻き戻しを断る
 * （ユーザーが見ていない変更を消さないため）。
 */
/** Claude の1回の返答ぶんの変更をまとめて戻す（触ったファイルごとに戻す仕事を積む） */
export function revertAssistantReply(replyId: string): Promise<{ jobs: { id: string; assetPath: string; count: number }[] }> {
  return request(`/api/history/reply/${encodeURIComponent(replyId)}/revert`, { method: "POST" });
}

export function submitHistoryRevertJob(
  entryId: string,
  expectedCurrentSha256: string,
  label?: string,
): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>(
    `/api/history/${encodeURIComponent(entryId)}/revert`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expectedCurrentSha256, label }),
    },
  );
}

// ---------------------------------------------------------------------------
// 集約ログ
//
// **受信はここを通らない。** `EventSource("/api/logs/stream")` を直接使う
// （GETなのでブラウザ標準のもので足りる。`lib/sse.ts` はPOST用）。
// 接続すると溜まっている分が先に流れてくるので、過去分を別途取る必要も無い。
// ---------------------------------------------------------------------------

/** 溜まっているログを消す（backendのバッファごと。全員に効く） */
export type UnityConsoleItem = {
  seq: number;
  time: number;
  type: "Log" | "Warning" | "Error" | "Exception" | "Assert";
  message: string;
  stack: string;
};

export type UnityConsoleResponse = {
  /** 常駐が動いているか（動いていなければ読まない。起こさない） */
  running: boolean;
  /** 消した時点の番号（これ以前は消す） */
  cleared: number;
  last: number;
  /** 多すぎて古い分を飛ばした */
  skipped: boolean;
  items: UnityConsoleItem[];
};

/** Unity の Console（since より新しい分） */
export function fetchUnityConsole(since: number, signal?: AbortSignal): Promise<UnityConsoleResponse> {
  return request<UnityConsoleResponse>(`/api/logs/unity?since=${since}`, { cache: "no-store", signal });
}

export function clearUnityConsole(): Promise<{ cleared: boolean }> {
  return request<{ cleared: boolean }>("/api/logs/unity", { method: "DELETE" });
}

export function clearLogs(): Promise<{ cleared: boolean }> {
  return request<{ cleared: boolean }>("/api/logs", { method: "DELETE" });
}

// ---------------------------------------------------------------------------
// 保存したレイアウト
//
// **保存したと画面に出せるのは、これが返ってきた時だけ。**
// 失敗はいつもどおり例外として投げる（`request` が理由を持っている）。
// ---------------------------------------------------------------------------

/** その画面で保存したレイアウト（新しい順） */
export function fetchLayouts(scope: LayoutScope): Promise<LayoutsResponse> {
  return request<LayoutsResponse>(`/api/layouts?scope=${scope}`, {
    cache: "no-store",
  });
}

/** 名前を付けて新しく保存する */
export function createLayout(input: {
  name: string;
  scope: LayoutScope;
  savedWidth: number | null;
  grid: unknown;
}): Promise<{ layout: SavedLayout }> {
  return request<{ layout: SavedLayout }>("/api/layouts", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

/**
 * 上書き保存。**ユーザーが押した時だけ呼ぶ。**
 * 呼び出し中のレイアウトを自動で書き換えてはいけない（元メモp.18）。
 */
export function updateLayout(
  id: string,
  input: { name?: string; savedWidth: number | null; grid: unknown },
): Promise<{ layout: SavedLayout }> {
  return request<{ layout: SavedLayout }>(`/api/layouts/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
}

export function deleteLayout(id: string): Promise<{ deleted: boolean }> {
  return request<{ deleted: boolean }>(`/api/layouts/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

// ---------------------------------------------------------------------------
// メニュー項目（L2）
// ---------------------------------------------------------------------------

/**
 * メニュー項目の一覧を作るジョブを投入する。
 *
 * **`targetId` を渡すかどうかで結果が変わる。** 検証関数は `Selection` を読むので、
 * 渡さないとアバターに対する項目がほぼ全部 disabled で返る
 * （実測: 選択なし89件 → アバター選択103件）。
 * 「今これを選んでいる状態で押せるものはどれか」を出すなら必ず渡す。
 */
export function submitMenuItemsJob(
  targetId?: string,
  scenePath?: string
): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>("/api/jobs", {
    method: "POST",
    body: JSON.stringify({ name: "menu-items", targetId, scenePath }),
  });
}

/** 作ってある一覧を取る。**404は「まだ一度も作っていない」** */
export function fetchMenuItems(): Promise<MenuItemCatalog> {
  return request<MenuItemCatalog>("/api/menus/items", { cache: "no-store" });
}

/**
 * メニュー項目を1つ実行するジョブを投入する。
 *
 * **`expectedMethod` は一覧から取ったものをそのまま渡す**（省略できない）。
 * パッケージの更新で、同じパスが別の処理に差し替わっていることがある。
 *
 * **やり直しを自動でしないこと。** べき等ではないので、トグルなら元に戻り、
 * 生成系なら生成物が2つできる。
 */
export function submitMenuRunJob(
  menuPath: string,
  expectedMethod: string,
  targetId?: string,
  scenePath?: string
): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>("/api/jobs", {
    method: "POST",
    body: JSON.stringify({ name: "menu-run", menuPath, expectedMethod, targetId, scenePath }),
  });
}

/**
 * 直近の実行結果。
 *
 * **`ok` と「中身が成功したか」は別物。** `returnValue` が true でも
 * 実行中に例外が出ていることがあるので、`hadErrors` と `errors[]` まで見る。
 */
export function fetchMenuRunResult(): Promise<MenuRunResult> {
  return request<MenuRunResult>("/api/menus/run-result", { cache: "no-store" });
}

/** 「この項目をこのモードで実行したら何が起きたか」の蓄積。押す前の警告に使う */
export function fetchMenuOutcomes(): Promise<{ outcomes: MenuOutcomeRecord[] }> {
  return request<{ outcomes: MenuOutcomeRecord[] }>("/api/menus/outcomes", {
    cache: "no-store",
  });
}

// ---------------------------------------------------------------------------
// EditorWindow（L3-b）
//
// **GUIモードの常駐でだけ使える。** batchのときbackendは13msで断る
// （Unityを起こしてから断ると20秒待たせることになるため）。
// ---------------------------------------------------------------------------

/** 開ける型の一覧。Unityを起こすので速くはない */
export function fetchEditorWindowTypes(): Promise<EditorWindowTypeCatalog> {
  return request<EditorWindowTypeCatalog>("/api/editor-windows/types", { cache: "no-store" });
}

/** 今開いている窓 */
export function fetchEditorWindows(): Promise<EditorWindowCatalog> {
  return request<EditorWindowCatalog>("/api/editor-windows", { cache: "no-store" });
}

/**
 * 型を浮かせて開く。
 *
 * **再送すると窓が2枚できる**（Unity側は `CreateInstance` を使うので
 * `GetWindow` にあった重複排除が無い）。押し直しをUIで防ぐこと
 */
/** Inspector のプレビューを別の窓にする（本家の「Convert to Floating Window」）。作った窓を返す */
export function detachInspectorPreview(inspectorWindowId: number): Promise<EditorWindowEntry> {
  return request<EditorWindowEntry>(`/api/editor-windows/${inspectorWindowId}/detach-preview`, { method: "POST" });
}

export function openEditorWindow(opts: {
  type: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}): Promise<EditorWindowEntry> {
  return request<EditorWindowEntry>("/api/editor-windows/open", {
    method: "POST",
    body: JSON.stringify(opts),
  });
}

export function closeEditorWindow(id: number): Promise<{ ok: boolean; id: number }> {
  return request<{ ok: boolean; id: number }>(`/api/editor-windows/${id}/close`, {
    method: "POST",
  });
}

/**
 * 1枚撮る。**GETではなくPOST**（`RepaintImmediately` の副作用があるので、
 * ブラウザやプロキシの先読みで走ってはいけない）。
 *
 * 返ってくる `meta` の `generation` / `id` / `position` は、次に押す時
 * （L3-c）に必須になる。**座標をここでキャッシュしない**（F29-6）
 */
/** 選んだ物のプレビュー（`fetchObjectPreview`）。描けない物は null */
export type ObjectPreview = { url: string; kind: string } | null;

/**
 * 選んだ物のプレビューを Unity に描かせる（画面の「Preview」パネル）。
 * Material は球に塗り、Mesh・GameObject は形に合わせて寄せ、テクスチャは縦横比を保ってそのまま。
 * 返す url は呼んだ側が `URL.revokeObjectURL` で捨てる
 */
export async function fetchObjectPreview(
  target: { assetPath?: string; targetId?: string; scenePath?: string },
  size: { width: number; height: number },
  angle: { yaw: number; pitch: number; distance?: number; rev?: string },
  signal?: AbortSignal,
): Promise<ObjectPreview> {
  const q = new URLSearchParams({
    width: String(Math.round(size.width)),
    height: String(Math.round(size.height)),
    yaw: angle.yaw.toFixed(1),
    pitch: angle.pitch.toFixed(1),
  });
  if (angle.distance !== undefined) q.set("distance", angle.distance.toFixed(3));
  if (angle.rev !== undefined) q.set("rev", angle.rev);
  if (target.assetPath) q.set("assetPath", target.assetPath);
  else if (target.targetId) {
    q.set("targetId", target.targetId);
    if (target.scenePath) q.set("scenePath", target.scenePath);
  }
  const path = `/api/preview/object?${q}`;
  let res: Response;
  try {
    res = await fetch(path, { signal, cache: "no-store" });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new ApiError(0, `Could not reach the backend (${path})`, e, "unreachable", { path });
  }
  if (res.status === 204) return null;
  if (!res.ok) {
    const raw = await res.text();
    let parsed: { error?: unknown; code?: string; params?: Record<string, string | number> } | null = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // JSONでなければ本文をそのまま出す
    }
    throw new ApiError(res.status, parsed?.error !== undefined ? String(parsed.error) : raw || res.statusText, raw, parsed?.code, parsed?.params);
  }
  const blob = await res.blob();
  return { url: URL.createObjectURL(blob), kind: res.headers.get("X-Preview-Kind") ?? "" };
}

export async function captureEditorWindow(
  id: number,
  signal?: AbortSignal,
): Promise<EditorWindowShot> {
  let res: Response;
  // 画像と、窓が描いた要素の一覧を1回で受け取る（同じ描き直しのもの）
  // UI Toolkit の部分の絵は、画面と同じ配色（明るい・暗い）で Unity に描かせる
  const theme = typeof document !== "undefined" ? document.documentElement.dataset.theme : undefined;
  const path = `/api/editor-windows/${id}/elements${theme === "light" || theme === "dark" ? `?uiTheme=${theme}` : ""}`;
  const requestedAt = performance.now();
  try {
    res = await fetch(path, { method: "POST", signal, cache: "no-store" });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new ApiError(0, `Could not reach the backend (${path})`, e, "unreachable", { path });
  }

  const raw = await res.text();
  if (!res.ok) {
    // 断られた理由（GUIでない・ドックに載っている等）は本文のJSONに入っている
    let explained = raw;
    let code: string | undefined;
    let params: Record<string, string | number> | undefined;
    try {
      const parsed = JSON.parse(raw) as {
        error?: unknown;
        code?: string;
        params?: Record<string, string | number>;
      };
      if (parsed?.error !== undefined) explained = String(parsed.error);
      code = parsed?.code;
      params = parsed?.params;
    } catch {
      // JSONでなければ本文をそのまま出す
    }
    throw new ApiError(res.status, explained || res.statusText, raw, code, params);
  }

  const body = JSON.parse(raw) as {
    meta: EditorWindowCaptureMeta | null;
    ok: boolean;
    reason: string;
    elements: EditorWindowElement[];
    image: string;
  };
  const base64 = body.image.slice(body.image.indexOf(",") + 1);
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const mime = body.image.slice(5, body.image.indexOf(";")) || "image/png";
  const blob = new Blob([bytes], { type: mime });
  return {
    url: URL.createObjectURL(blob),
    bytes: blob.size,
    // メタが無い＝世代も座標も分からない＝**押せない**
    meta: body.meta,
    elements: body.ok ? body.elements : null,
    elementsReason: body.ok ? undefined : body.reason,
    requestedAt,
  };
}

/**
 * 窓に対象を差して固定する（L3-a2 / F29）。`targetId` を省くと施錠を外す。
 *
 * **これを呼ばないとインスペクタは空のまま撮れる。** `Selection` は
 * リクエストを跨がない（D22）ので、次に撮った時にはもう何も選ばれていない。
 * 跨いで残るのは施錠だけ、という形にしてある
 */
export function setEditorWindowTarget(
  id: number,
  targetId?: string,
  /** Project で選んだアセット（targetId より優先） */
  assetPath?: string,
  /** 複数（2つ以上なら targetId より優先。まとめて直す表示になる） */
  targetIds?: string[],
  /** Project で複数選んだアセット（2つ以上なら assetPath より優先。まとめて直す表示になる） */
  assetPaths?: string[],
): Promise<EditorWindowTargetResult> {
  return request<EditorWindowTargetResult>(`/api/editor-windows/${id}/target`, {
    method: "POST",
    body: JSON.stringify({
      targetId: targetId ?? "",
      assetPath: assetPath ?? "",
      ...(targetIds && targetIds.length > 1 ? { targetIds } : {}),
      ...(assetPaths && assetPaths.length > 1 ? { assetPaths } : {}),
    }),
  });
}

/**
 * 窓に入力を送るジョブを投入する（L3-c）。
 *
 * **撮る経路と違ってキューを通る。** 押すのは書き込む操作で、押した先が
 * bakeでもアップロードでもありうるので履歴に載せる（plan.md 7.4）。
 *
 * ★`generation` は撮った時のものをそのまま渡す。常駐が入れ替わっていれば
 * Unityが拒否する（`editor_window_stale_generation`）。
 * **やり直しを自動でしないこと。** クリックの再送は二重押下になる（D20）
 */
export function submitEditorWindowInputJob(
  windowId: number,
  generation: string,
  events: EditorWindowInputEvent[],
  anchor?: EditorWindowInputAnchor,
  label?: string,
  /** 引いている間の送り（`submitEditorWindowLiveInput`）と同じ目印。Ctrl+Z を1回にまとめる */
  undoMergeKey?: string,
): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>("/api/jobs", {
    method: "POST",
    body: JSON.stringify({
      name: "editor-window-input",
      windowId,
      generation,
      events,
      anchor,
      label,
      undoMergeKey,
    }),
  });
}

/**
 * スライダーを引いている間の値の送り。**仕事の列も撮り直しも通さない**（離したときは
 * 今までどおり `submitEditorWindowInputJob` で確定する。同じ `undoMergeKey` を付ける）。
 * 書き込む仕事が走っていれば backend が断る（409 `editor_window_live_busy`）
 */
export function submitEditorWindowLiveInput(
  windowId: number,
  generation: string,
  events: EditorWindowInputEvent[],
  undoMergeKey: string,
): Promise<{ result: EditorWindowInputResult | null }> {
  return request(`/api/editor-windows/${windowId}/live-input`, {
    method: "POST",
    body: JSON.stringify({ generation, events, undoMergeKey }),
  });
}

/**
 * **ツールの確認ダイアログが開いている間だけ**、キューを通さずに押す。
 *
 * ダイアログを開いたのはキューの先頭で走っている入力ジョブ自身で、Unityの中で
 * 止まっている。普段の口（ジョブ）に積むと永遠に順番が来ない。
 * ダイアログが開いていなければ backend が断る（409 `editor_window_not_modal`）
 */
export function submitEditorWindowModalInput(
  windowId: number,
  generation: string,
  events: EditorWindowInputEvent[],
  anchor?: EditorWindowInputAnchor,
): Promise<{ result: EditorWindowInputResult | null }> {
  return request(`/api/editor-windows/${windowId}/modal-input`, {
    method: "POST",
    body: JSON.stringify({ generation, events, anchor }),
  });
}

// ---------------------------------------------------------------------------
// ツールのレシピ（L4）
//
// **読めなかったものも含めて全部返る。** 一覧から消さないのが仕様
// （書いた本人が唯一のデバッガなので、消えると気づけない）。
// ---------------------------------------------------------------------------

export function fetchToolAdapters(): Promise<ToolAdapterCatalog> {
  return request<ToolAdapterCatalog>("/api/tool-adapters", { cache: "no-store" });
}

/**
 * 直近の実行結果。**ジョブが失敗した後にも読む**——
 * 「どこまで進んだか」はジョブの成否より大事で、そこにしか書いていない
 */
export function fetchToolAdapterRunResult(): Promise<ToolAdapterRunResult> {
  return request<ToolAdapterRunResult>("/api/tool-adapters/run-result", {
    cache: "no-store",
  });
}

export function fetchToolAdapterOutcomes(): Promise<{ outcomes: ToolAdapterOutcomeRecord[] }> {
  return request<{ outcomes: ToolAdapterOutcomeRecord[] }>("/api/tool-adapters/outcomes", {
    cache: "no-store",
  });
}

/**
 * レシピを1本走らせるジョブを投入する。
 *
 * **やり直しを自動でしないこと。** べき等ではない——2回走らせると
 * コンポーネントが2つ付く（`menu-run` と同じ理由）。
 */
export function submitToolAdapterRunJob(
  adapterId: string,
  targetId: string,
  scenePath?: string,
  label?: string
): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>("/api/jobs", {
    method: "POST",
    body: JSON.stringify({ name: "tool-adapter-run", adapterId, targetId, scenePath, label }),
  });
}

// ---------------------------------------------------------------------------
// Claude パネル。会話はセッションとして複数持ち、返答は backend の中で進む
// （画面はセッションを読みに行くだけ。パネルを閉じても返答は止まらない）
// ---------------------------------------------------------------------------

export type AssistantToolCall = { id: string; name: string; summary: string; ok?: boolean; note?: string };
export type AssistantMessage = {
  /** 返答の印（この返答の変更をまとめて戻すのに使う） */
  id?: string;
  role: "user" | "assistant";
  text: string;
  tools?: AssistantToolCall[];
  error?: string;
  at: string;
  /** "resume" = 再起動のあとに backend が出した続きの頼み（Claude への指示を兼ねるので text は日本語のまま。画面は訳した一文を出す） */
  kind?: "resume";
};

export type AssistantSessionSummary = {
  id: string;
  title: string;
  projectId: string | null;
  createdAt: string;
  updatedAt: string;
  running: boolean;
  messageCount: number;
};

export type AssistantSession = {
  /** 変わったかどうかの印（送り返すと、同じなら中身を受け取らない） */
  etag?: string;
  id: string;
  agent?: AssistantAgent;
  agentModel?: string;
  title: string;
  projectId: string | null;
  messages: AssistantMessage[];
  /** 返答中に送って、まだ Claude が読んでいない発言 */
  queued?: { text: string; at: string }[];
  running: boolean;
  /** 返答の合間に会話を整理している */
  compacting?: boolean;
  /** 整理の代わりに新しい会話へ引き継いでいる（compacting も true） */
  handingOff?: boolean;
  /** 会話の大きさ（最後に Claude が読んだ量、トークン）と、整理した回数・引き継いだ回数 */
  context?: { tokens: number; at: string; compactions?: number; compactedAt?: string; handoffs?: number; handedOffAt?: string };
  /** 自動で整理し始める大きさ（トークン） */
  compactAt?: number;
  /** 返答している Claude のモデル（claude-opus-5-5 など） */
  model?: string;
  /** 本人が選んだモデル・Effort */
  choice?: AssistantChoice;
  permissions: { id: string; summary: string; toolName: string }[];
  updatedAt: string;
};

/** 何も選んでいないときに Claude Code が使うモデル（別名か id）と Effort。分からなければ null */
export function fetchAssistantDefaults(): Promise<{ model: string | null; effort: AssistantChoice["effort"] | null }> {
  return request("/api/assistant/defaults", { cache: "no-store" });
}

export function fetchAssistantSessions(): Promise<{ sessions: AssistantSessionSummary[]; running: string | null }> {
  return request("/api/assistant/sessions", { cache: "no-store" });
}

export type AssistantAgent = "claude" | "codex" | "agy";
export type AssistantModels = { codex: { id: string; name: string }[]; agy: { id: string; name: string }[]; status?: Record<"codex" | "agy", "ok" | "auth_required" | "unavailable">; cached?: Record<"codex" | "agy", boolean> };
export function fetchAssistantModels(): Promise<AssistantModels> {
  return request("/api/assistant/models", { cache: "no-store" });
}
export function createAssistantSession(agent: AssistantAgent = "claude"): Promise<AssistantSession> {
  return request("/api/assistant/sessions", { method: "POST", body: JSON.stringify({ agent }) });
}

/** `etag` を渡すと、変わっていなければ `{ unchanged: true }` だけが返る */
export function fetchAssistantSession(
  id: string,
  etag?: string,
): Promise<AssistantSession | { unchanged: true; etag: string }> {
  const q = etag ? `?etag=${encodeURIComponent(etag)}` : "";
  return request(`/api/assistant/sessions/${encodeURIComponent(id)}${q}`, { cache: "no-store" });
}

export function deleteAssistantSession(id: string): Promise<{ ok: boolean }> {
  return request(`/api/assistant/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** 発言する。返答を待たずに返る（返答はセッションを読みに行って見る） */
/** 入力欄の下で選ぶモデルと Effort（省けば Claude Code の既定） */
export const ASSISTANT_MODELS = ["opus", "fable", "sonnet", "haiku"] as const;
export const ASSISTANT_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type AssistantChoice = { model?: (typeof ASSISTANT_MODELS)[number]; effort?: (typeof ASSISTANT_EFFORTS)[number] };

export function sendAssistantMessage(
  id: string,
  message: string,
  mode: AssistantMode,
  images?: string[],
  choice?: AssistantChoice,
  agentModel?: string,
): Promise<{ ok: boolean }> {
  return request(`/api/assistant/sessions/${encodeURIComponent(id)}/messages`, {
    method: "POST",
    body: JSON.stringify({ message, mode, ...(images?.length ? { images } : {}), ...(choice?.model ? { model: choice.model } : {}), ...(choice?.effort ? { effort: choice.effort } : {}), ...(agentModel !== undefined ? { agentModel } : {}) }),
  });
}

/** 使用量の上限（5時間・週）。Claude Code が返答の中で知らせた最後のもの。utilization は 0〜1、resetsAt は秒 */
export type AssistantUsageLimit = { type: string; utilization: number | null; resetsAt: number | null; status: string; at: string };
export function fetchAssistantUsage(): Promise<{ limits: AssistantUsageLimit[] }> {
  return request("/api/assistant/usage", { cache: "no-store" });
}

/**
 * 発言に添える画像を控える（返る id を sendAssistantMessage の images に渡す）。
 * 端末の側で長い辺を 1568px までに縮めて JPEG にしてから送る（Claude が読む大きさ。iPhone の写真も軽くなる）
 */
export async function uploadAssistantImage(file: Blob): Promise<{ id: string; url: string }> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1568 / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  const blob: Blob = await new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("could not encode the image"))), "image/jpeg", 0.88),
  );
  const res = await request<{ id: string }>("/api/assistant/images", {
    method: "POST",
    headers: { "Content-Type": "image/jpeg" },
    body: blob,
  });
  return { id: res.id, url: assistantImageUrl(res.id) };
}

export function assistantImageUrl(id: string): string {
  return `/api/assistant/images/${encodeURIComponent(id)}`;
}

export type ShotFraming = "eyes" | "face" | "upper" | "body";

/** 返答の絵の撮り方（撮り直せる絵だけ。撮り直せなければ null） */
export async function fetchAssistantShot(id: string): Promise<{ framing: ShotFraming | null } | null> {
  try {
    return await request<{ framing: ShotFraming | null }>(`/api/assistant/images/${encodeURIComponent(id)}/shot`);
  } catch {
    return null;
  }
}

/** 返答の絵を別の構図で撮り直す（新しい絵の id） */
export function reframeAssistantImage(id: string, framing: ShotFraming): Promise<{ id: string }> {
  return request<{ id: string }>(`/api/assistant/images/${encodeURIComponent(id)}/reframe`, {
    method: "POST",
    body: JSON.stringify({ framing }),
  });
}

/** 返答を止める。会話の id を渡すと、その会話の返答を止める（別のプロジェクトのものでも） */
export function cancelAssistant(sessionId?: string): Promise<{ cancelled: boolean }> {
  return request("/api/assistant/cancel", {
    method: "POST",
    ...(sessionId ? { body: JSON.stringify({ sessionId }) } : {}),
  });
}

/** Claude Code の許可モード（backend の ASSISTANT_MODES と同じ並び） */
export const ASSISTANT_MODES = ["manual", "acceptEdits", "auto", "plan"] as const;
export type AssistantMode = (typeof ASSISTANT_MODES)[number];

/** 許可を聞かれた道具に答える */
export function decideAssistantPermission(id: string, allow: boolean): Promise<{ ok: boolean }> {
  return request(`/api/assistant/permission/${encodeURIComponent(id)}/decide`, {
    method: "POST",
    body: JSON.stringify({ allow }),
  });
}

/** 窓の大きさを変える（タブの幅に合わせる）。ツールが決めた最小より小さくはならない */
export function resizeEditorWindow(
  id: number,
  size: { width?: number; height?: number },
): Promise<{ ok: boolean; id: number }> {
  return request(`/api/editor-windows/${id}/resize`, { method: "POST", body: JSON.stringify(size) });
}

// ---------------------------------------------------------------------------
// Blueprint ID（VRChat SDK の Builder の Attach / Detach と Content Manager に当たるもの）
// ---------------------------------------------------------------------------

export type MyAvatar = {
  id: string;
  name: string;
  description: string;
  releaseStatus: string;
  updatedAt: string;
  version: number;
  platforms: string[];
  thumbnail: boolean;
};

export type MyAvatarList = {
  ok: boolean;
  errorCode: string;
  error: string;
  userDisplayName: string;
  avatars: MyAvatar[];
};

/** 直前に取った一覧（まだ取っていなければ 404） */
export function fetchMyAvatars(): Promise<MyAvatarList> {
  return request("/api/upload/avatars", { cache: "no-store" });
}

/** VRChat から一覧を取り直すジョブを積む（数十秒） */
export function submitMyAvatarsRefresh(): Promise<SubmitJobResponse> {
  return request("/api/upload/avatars/refresh", { method: "POST" });
}

export function myAvatarThumbnailUrl(id: string, bust: string): string {
  return withProject(`/api/upload/avatars/${encodeURIComponent(id)}/thumbnail?t=${encodeURIComponent(bust)}`);
}

export type BlueprintInfo = {
  found: boolean;
  componentIndex: number;
  typeId: string;
  blueprintId: string;
};

/** 上書き先のアバターの今の情報（常駐の Unity から VRChat に問い合わせる。数秒） */
export function fetchRemoteAvatar(blueprintId: string): Promise<{ ok: boolean; error?: string; userDisplayName?: string; remote?: import("./types").UploadRemoteAvatar }> {
  return request("/api/upload/remote", { method: "POST", body: JSON.stringify({ blueprintId }) });
}

/** 対象のアバターの Blueprint ID（PipelineManager の blueprintId） */
export function fetchBlueprint(targetId: string, scenePath?: string): Promise<BlueprintInfo> {
  return request("/api/upload/blueprint", { method: "POST", body: JSON.stringify({ targetId, scenePath }) });
}

/**
 * アセットのサムネイル（Project のアイコン表示。Unity の AssetPreview）。
 * pending はまだ Unity が作っている途中のもの（少し待って頼み直す）
 */
export async function fetchAssetPreviews(paths: string[]): Promise<{ previews: Record<string, string>; pending: string[] }> {
  const res = await request<{ previews: Record<string, string>; pending: string[] }>("/api/files/previews", {
    method: "POST",
    body: JSON.stringify({ paths }),
  });
  // 絵は <img> で読むのでプロジェクトのヘッダを付けられない。URL で名乗る（無いと 404 で壊れた絵になった）
  for (const [path, url] of Object.entries(res.previews)) res.previews[path] = withProject(url);
  return res;
}

// ---------------------------------------------------------------------------
// 画面の中のブラウザ（backend の routes/browser.ts）
// ---------------------------------------------------------------------------

export type BrowserDownload = {
  name: string;
  state: "inProgress" | "completed" | "canceled";
  receivedBytes: number;
  totalBytes: number;
  /** 落としている途中・失敗したものだけ（取り消しに使う） */
  id?: string;
  startedAt?: number;
  /** 外のアプリ（BLM）が落とすもの。取り込み・置くの操作は出さない */
  external?: boolean;
};

/** 画面に出すダウンロードの名前（BLM が落とし始めて名前がまだ分からないときは空で来る） */
export function downloadDisplayName(d: BrowserDownload, t: (key: "browser.download_blm_pending") => string): string {
  return d.external && !d.name ? t("browser.download_blm_pending") : d.name;
}

export type BrowserState = {
  running: boolean;
  url: string;
  title: string;
  /** ページの読み込みが終わった回数（読むモードが取り直す時を知る） */
  loadSeq: number;
  /** ページの DOM が変わった回数（読むモードが見ているとき。動く部分を取り直す時を知る） */
  domSeq: number;
  /** サーバーのブラウザが開けなかった BLM の deeplink（`booth-library-manager://…`）。この端末が開く */
  openLink: { seq: number; url: string } | null;
  downloads: BrowserDownload[];
};

/** 読むモード: 読み込み後のページを 1 枚の自己完結の HTML にしたもの（CSS・画像は埋め込み済み・スクリプトなし） */
export type BrowserReadable = {
  url: string;
  title: string;
  /** 画像・フォントは `ub-res://<内容の印>`（サーバーが /api/browser/res/<印> で配る）。CSP の `__UB_ORIGIN__` は画面の生まれに置き換える */
  html: string;
  loadSeq: number;
  docSeq?: number;
  domSeq: number;
  /** 中身の印。since に送った印と同じなら same が付き、html は空 */
  hash?: string;
  same?: boolean;
  stats: { parts: number; inlined: number; skipped: number; bytes: number };
};

/** prep: 取る前にサーバーのページを下までなぞって遅延読み込みの画像を読み込ませる。size: 読むモードの表示の大きさ（幅で切り替わるページがこの幅で描かれる）。
 *  scrollbars: この端末のスクロールバーが幅を取るか（取らない＝重ねて出す端末では、サーバーもスクロールバーを隠して同じ幅で描く） */
export function fetchBrowserReadable(tab?: string, prep = false, size?: { width: number; height: number; scrollbars?: boolean }, since?: string | null): Promise<BrowserReadable> {
  return request<BrowserReadable>(`/api/browser/readable${tabQuery(tab)}`, {
    method: "POST",
    body: JSON.stringify({ prep, ...(size ? { width: size.width, height: size.height, ...(size.scrollbars === undefined ? {} : { scrollbars: size.scrollbars }) } : {}), ...(since ? { since } : {}) }),
    cache: "no-store",
  });
}

/** 読むモードで画面（静的なコピー）に起きた操作。要素は `data-ubn` の印で結ぶ */
export type ReadableEvent =
  | { t: "hover"; id: number | null }
  | { t: "input"; id: number; value: string }
  | { t: "change"; id: number; value?: string; checked?: boolean }
  | { t: "key"; id: number; type: "keydown" | "keyup"; key: string; code: string; shift?: boolean; ctrl?: boolean; alt?: boolean; meta?: boolean }
  | { t: "focus"; id: number }
  | { t: "scroll"; x: number; y: number }
  | { t: "submit"; formId: number; submitterId?: number; fields: { id: number; value?: string; checked?: boolean }[] };

/** 画面に起きた操作を、まとめて（順番どおり）サーバーのページの同じ要素へ送る */
export function sendReadableEvents(events: ReadableEvent[], tab?: string): Promise<{ ok: boolean }> {
  return request(`/api/browser/readable/events${tabQuery(tab)}`, { method: "POST", body: JSON.stringify({ events }) });
}

/** 読むモードで押された要素（静的なコピーの `data-ubn` の印）を、サーバーのページで押す */
export function browserReadableClick(id: number, tab?: string): Promise<{ ok: boolean }> {
  return request(`/api/browser/readable/click${tabQuery(tab)}`, { method: "POST", body: JSON.stringify({ id }) });
}

export type BrowserInputEvent =
  | { type: "mouseDown" | "mouseUp" | "mouseMove"; x: number; y: number; button?: "left" | "right" | "middle"; clickCount?: number }
  | { type: "wheel"; x: number; y: number; deltaX: number; deltaY: number }
  | { type: "text"; text: string }
  | { type: "key"; key: string; ctrl?: boolean; shift?: boolean; alt?: boolean; meta?: boolean };

/**
 * ブラウザのパネルのタブ。★パネルごとに別のページを持つ（1つ目のパネルは "main"。Claude の道具や
 * BOOTH のカードが開くのも main）。省略は main
 */
function tabQuery(tab?: string): string {
  return tab && tab !== "main" ? `?tab=${encodeURIComponent(tab)}` : "";
}

export function fetchBrowserState(tab?: string, wait?: { load: number; dom: number; signal?: AbortSignal }): Promise<BrowserState> {
  // wait: 長いポーリング（その値から変わるか約 20 秒経つまでサーバーが待つ）
  const q = wait ? `${tabQuery(tab) ? `${tabQuery(tab)}&` : "?"}load=${wait.load}&dom=${wait.dom}` : tabQuery(tab);
  return request<BrowserState>(`/api/browser/state${q}`, { cache: "no-store", ...(wait?.signal ? { signal: wait.signal } : {}) });
}

export function startBrowser(tab?: string): Promise<{ ok: boolean }> {
  return request(`/api/browser/start${tabQuery(tab)}`, { method: "POST" });
}

export function browserNavigate(body: { url: string } | { action: "back" | "forward" | "reload" }, tab?: string): Promise<{ ok: boolean }> {
  return request(`/api/browser/navigate${tabQuery(tab)}`, { method: "POST", body: JSON.stringify(body) });
}

export function browserResize(width: number, height: number, tab?: string): Promise<{ ok: boolean }> {
  return request(`/api/browser/resize${tabQuery(tab)}`, { method: "POST", body: JSON.stringify({ width, height }) });
}

export function browserInput(events: BrowserInputEvent[], tab?: string): Promise<{ ok: boolean }> {
  return request(`/api/browser/input${tabQuery(tab)}`, { method: "POST", body: JSON.stringify({ events }) });
}

/** 落としたものを見て回る。path は downloads からの相対パス、zip の中は `a.zip!/中/の/パス` */
export function fetchDownloadFiles(path: string): Promise<{ path: string; entries: FileEntry[] }> {
  return request(`/api/browser/files?path=${encodeURIComponent(path)}`, { cache: "no-store" });
}

/** zip を同じ場所のフォルダへ展開する。返るのは展開先のパス */
export function extractDownload(path: string): Promise<{ ok: boolean; path: string }> {
  return request("/api/browser/files/extract", { method: "POST", body: JSON.stringify({ path }) });
}

/** ファイルかフォルダをプロジェクト直下に写す。返るのはプロジェクトの中のパス（取り込みに渡せる） */
export function placeDownload(
  path: string,
  to?: { project: string; dest: string },
): Promise<{ ok: boolean; path: string; refreshJob?: string | null }> {
  // to を省くと、開いているプロジェクトの直下に置く
  return request("/api/browser/files/place", { method: "POST", body: JSON.stringify({ path, ...to }) });
}

/** ファイルパネルの場所。落としたもの、またはプロジェクト */
export type FsLoc = { kind: "download" } | { kind: "project"; project: string };

/**
 * ファイルパネルの操作（Unity の外のファイル）。削除は OS のゴミ箱へ。プロジェクトのアセットは .meta も一緒に動く。
 * 開いているプロジェクトの Assets の中は submitAssetOp を使う（ここでは断られる）
 */
export function fsOp(body: {
  op: "mkdir" | "rename" | "delete" | "copy" | "move";
  loc: FsLoc;
  path: string;
  newName?: string;
  to?: { loc: FsLoc; dir: string };
}): Promise<{ ok: boolean; path: string; refreshJob?: string | null }> {
  return request("/api/browser/fs-op", { method: "POST", body: JSON.stringify(body) });
}

/** Project パネルのアセット操作（Unity の中で行う。削除は OS のゴミ箱へ） */
export type AssetOp = {
  op: "create-folder" | "create" | "rename" | "move" | "copy" | "delete";
  /** 対象（create・create-folder は作る先のフォルダ） */
  path: string;
  /** move・copy の行き先のフォルダ */
  dest?: string;
  newName?: string;
  kind?: "material" | "animation-clip" | "animator-controller" | "avatar-mask" | "script" | "scriptable";
  /** kind が scriptable のとき、作る型（fetchCreatableAssets の type） */
  typeName?: string;
};

/** 拡張が登録した作れるもの（Unity の Assets/Create の CreateAssetMenu） */
export type CreatableAsset = { menu: string; fileName: string; type: string; order: number };

let creatableCache: Promise<CreatableAsset[]> | null = null;
/** 作れるものの一覧（プロジェクトを開いている間は使い回す。パッケージを入れたら forget で取り直す） */
export function fetchCreatableAssets(forget = false): Promise<CreatableAsset[]> {
  if (forget || !creatableCache) {
    creatableCache = request<{ items: CreatableAsset[] }>("/api/files/creatable").then((r) => r.items ?? []);
    creatableCache.catch(() => {
      creatableCache = null;
    });
  }
  return creatableCache;
}

export function submitAssetOp(body: AssetOp): Promise<{ id: string }> {
  return request("/api/files/asset-op", { method: "POST", body: JSON.stringify(body) });
}

/**
 * ほかのプロジェクトのファイル・フォルダを、プロジェクトの中のフォルダへ写す（.meta も一緒に）。
 * 写した先が開いているプロジェクトなら、Unity に読み込ませるジョブ（refreshJob）が積まれる
 */
export function copyProjectFile(
  from: string,
  path: string,
  to: { project?: string; dest: string },
): Promise<{ ok: boolean; path: string; refreshJob?: string | null }> {
  return request("/api/browser/project-files/copy", { method: "POST", body: JSON.stringify({ from, path, ...to }) });
}

/** 落としたものを、プロジェクトに写さずに開いているプロジェクトへ取り込む（zip なら中の .unitypackage をすべて） */
export function importDownload(
  path: string,
  select?: PackageSelection,
): Promise<{ id: string; jobs: { id: string; name: string }[] }> {
  return request("/api/browser/files/import", { method: "POST", body: JSON.stringify({ path, select }) });
}

/** 取り込む前に見せる中身の1件 */
export type PackageContentsItem = {
  guid: string;
  path: string;
  folder: boolean;
  size: number | null;
  /** 開いているプロジェクトにもうある（status !== "new"） */
  exists: boolean;
  /** new: プロジェクトに無い / same: もうあって中身も同じ / changed: もうあるが中身が違う */
  status: "new" | "same" | "changed";
  /** プロジェクトの中で同じ GUID のものがある場所（包みのパスと違えば、Unity はそちらへ取り込む） */
  existingPath: string | null;
};

export type PackageContents = {
  project: string | null;
  packages: { name: string; items: PackageContentsItem[] }[];
};

/** 取り込むもの。キーは包みの番号（zip なら中の .unitypackage の順）、値は GUID */
export type PackageSelection = Record<string, string[]>;

/** .unitypackage・zip の中身。source は落としたもの（download）か、開いているプロジェクトの中（project） */
export function fetchPackageContents(source: "download" | "project", path: string): Promise<PackageContents> {
  const base = source === "download" ? "/api/browser/files/package-contents" : "/api/files/package-contents";
  return request(`${base}?path=${encodeURIComponent(path)}`, { cache: "no-store" });
}

/** ジョブの今の様子（待っている・動いている、最後のログ） */
/**
 * 仕事の状態。`opts.logs === false` ならログを付けない。`opts.logsSince` を渡すとその行から後だけ
 * （`logCount` が全部の行数。次はそれを渡す）
 */
export function fetchJobState(
  id: string,
  opts: { logs?: boolean; logsSince?: number } = {},
): Promise<{ state: string; processedOn?: number; logs?: string[]; logCount?: number }> {
  const q =
    opts.logs === false ? "?logs=0" : opts.logsSince ? `?logsSince=${opts.logsSince}` : "";
  return request(`/api/jobs/${encodeURIComponent(id)}${q}`, { cache: "no-store" });
}

/** プロジェクトの中を見る（開いていないプロジェクトも） */
export function fetchProjectFiles(project: string, path: string): Promise<{ path: string; entries: FileEntry[] }> {
  return request(`/api/browser/project-files?project=${encodeURIComponent(project)}&path=${encodeURIComponent(path)}`, {
    cache: "no-store",
  });
}

export function deleteDownload(path: string): Promise<{ ok: boolean }> {
  return request("/api/browser/files/delete", { method: "POST", body: JSON.stringify({ path }) });
}

/**
 * ブラウザの絵を押し出しで受け取る（`GET /api/browser/stream`）。受け取ったら ack を返すこと
 * （backend は受け取りが追いついていない枚数が溜まると送るのを待つ）。
 *
 * `sink` を渡すと動画（H.264）で頼む（Scene と同じ。スマホの回線で JPEG では詰まった）。動画のとき、
 * 絵は sink に描かれ、返る1枚の `image` は null になる。backend が動画にできなければ JPEG が来る
 */
export async function openBrowserStream(
  signal: AbortSignal,
  sink: VideoSink | null = null,
  tab?: string,
): Promise<{
  sid: string;
  next: () => Promise<{
    seq: number;
    width: number;
    height: number;
    url: string;
    title: string;
    image: Blob | null;
    /** backend が送ってから届くまで（時計のずれを含む。ack と一緒に返す） */
    delay: number | null;
  } | null>;
}> {
  const params = new URLSearchParams();
  if (sink) {
    params.set("codec", "h264");
    params.set("sink", sink.kind);
  }
  if (tab && tab !== "main") params.set("tab", tab);
  const url = `/api/browser/stream${params.size ? `?${params}` : ""}`;
  // 届いた時刻を測るので Worker で読む（framed-stream.ts）。作れなければここで読む
  let readMessage: () => Promise<{ header: Record<string, unknown>; body: Uint8Array<ArrayBuffer>; receivedAt?: number } | null>;
  const inWorker = await readFramedStreamInWorker(url, signal).catch(() => null);
  if (inWorker) {
    if (!inWorker.next) throw new ApiError(inWorker.status, `Could not open the browser stream (${inWorker.status})`, null);
    readMessage = inWorker.next;
  } else {
    const res = await fetch(url, { signal, cache: "no-store" });
    if (!res.ok || !res.body) throw new ApiError(res.status, `Could not open the browser stream (${res.status})`, null);
    readMessage = readFramedStream(res.body);
  }
  const hello = await readMessage();
  if (!hello || hello.header.type !== "hello") throw new ApiError(0, "The browser stream did not start", null);
  return {
    sid: String(hello.header.sid),
    next: async () => {
      let m = await readMessage();
      for (;;) {
        if (!m) return null;
        if (sink?.error) {
          // 映せなかった。このページでは以後 JPEG で頼む（呼ぶ側が開き直す）。描かれずに止まっただけなら
          // 映し方は壊れていないので、動画のまま開き直す
          if (!(sink.error instanceof VideoStallError)) markVideoBroken();
          throw new ApiError(0, sink.error.message, sink.error);
        }
        if (m.header.type !== "config") break;
        sink?.configure(m.body, Number(m.header.width), Number(m.header.height));
        m = await readMessage();
      }
      const video = m.header.codec === "h264" && sink !== null;
      if (video) {
        const seq = Number(m.header.seq);
        sink.stats?.onReceived(seq, undefined);
        sink.push(m.body, m.header.key === true, {
          seq,
          capturedAt: typeof m.header.capturedAt === "number" ? m.header.capturedAt : undefined,
        });
      }
      return {
        seq: Number(m.header.seq),
        width: Number(m.header.width),
        height: Number(m.header.height),
        url: String(m.header.url ?? ""),
        title: String(m.header.title ?? ""),
        image: video ? null : new Blob([m.body], { type: "image/jpeg" }),
        delay: typeof m.header.sentAt === "number" ? (m.receivedAt ?? Date.now()) - m.header.sentAt : null,
      };
    },
  };
}

export async function ackBrowserStream(sid: string, ack: number, delay: number | null = null): Promise<void> {
  await fetch(`/api/browser/stream/${sid}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(delay === null ? { ack } : { ack, delay }),
    cache: "no-store",
  });
}

// ---------------------------------------------------------------------------
// 裏の仕事（右上の Unity の状態から開く一覧）
// ---------------------------------------------------------------------------

export type BackgroundJob = {
  id: string;
  /** 仕事の種類（package-import・upload-execute など） */
  name: string;
  state: "active" | "waiting" | "completed" | "failed";
  /** 画面が自分で読みに行く短い仕事（Hierarchy の読み込みなど） */
  quiet: boolean;
  /** 何についての仕事か（包みの名前・メニューのパスなど） */
  detail: string | null;
  queuedAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  error: string | null;
  /** 走っているものだけ。Unity のログの最後の行 */
  lastLog: string | null;
  /** 取り込みの件数（分かれば） */
  importing: number | null;
  /** アップロード（下調べ）なら、段階を組み立てる行と概要 */
  upload?: {
    lines: string[];
    buildTargets: string[];
    thumbnail: boolean;
    overwrite: boolean;
    avatarName: string | null;
    scene: string | null;
    /** 写しを揃えた時刻（この時点の内容で上げている） */
    snapshotAt?: number | null;
    /** 揃えた後に元で変わった数（今回のアップロードには入らない） */
    changedSince?: number;
  } | null;
};

/** 返答中の Claude の様子 */
export type BackgroundAssistant = {
  sessionId: string;
  title: string;
  startedAt: number | null;
  /** この返答で使った道具の数 */
  toolCount: number;
  /** いま動いている道具（無ければ考えている・書いている） */
  current: string | null;
  /** 今動いている道具の名前 */
  currentTool?: string | null;
  waitingPermission: boolean;
};

export type BackgroundOperation = {
  id: string;
  kind: "vpm" | "project-create" | "git" | "migration";
  label: string;
  startedAt: number;
  finishedAt: number | null;
  ok: boolean | null;
  error: string | null;
  /** 走っている間の進み（overall は 0〜1。分かるときだけ）。Git の push など */
  progress?: { step: string; overall: number | null; phase: string | null; line: string | null } | null;
};

export type BackgroundTask = {
  id: string;
  kind: "extract" | "libraryScan" | "boothMeta";
  label: string;
  state: "running" | "completed" | "failed";
  progress: number | null;
  done?: number;
  total?: number;
  startedAt: number;
  finishedAt: number | null;
  error?: string;
  result?: string;
};

/** 起動している Unity（プロジェクトの常駐・アップロード用の写し）1つ分 */
export type BackgroundUnity = {
  key: string;
  projectId: string;
  /** アップロード用の写し（元のプロジェクトを止めずに上げるための別の Unity） */
  mirror: boolean;
  /** 送り先ごとの写しの送り先（android など。1つ目の写しは null） */
  mirrorTarget: string | null;
  /** このタブのプロジェクト */
  current: boolean;
  state: "stopped" | "starting" | "stopping" | "running";
  mode: "batch" | "gui" | null;
  pid: number | null;
  lastUsedAt: number | null;
  jobs: {
    id: string;
    name: string;
    state: "active" | "waiting";
    quiet: boolean;
    detail: string | null;
    startedAt: number | null;
    queuedAt: number;
    lastLog: string | null;
  }[];
};

export type BackgroundTasks = {
  /** 起動している Unity ごとの様子（古い backend には無い） */
  unities?: BackgroundUnity[];
  jobs: BackgroundJob[];
  recentJobs: BackgroundJob[];
  operations: BackgroundOperation[];
  tasks: BackgroundTask[];
  downloads: BrowserDownload[];
  assistant: BackgroundAssistant | null;
};

export function fetchBackgroundTasks(): Promise<BackgroundTasks> {
  return request("/api/tasks", { cache: "no-store" });
}

/** 待っている仕事を取り消す（走り始めたものは止められない） */
export function cancelWaitingJob(id: string): Promise<{ id: string; removed: boolean }> {
  return request(`/api/jobs/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function cancelBrowserDownload(id: string): Promise<{ cancelled: boolean }> {
  return request(`/api/browser/downloads/${encodeURIComponent(id)}/cancel`, { method: "POST" });
}

/** 常駐の Unity を終了させる（未保存のシーンは保存してから。仕事が走っている間は断られる） */
export function stopUnity(): Promise<{ ok: boolean }> {
  return request("/api/unity/stop", { method: "POST" });
}

export type BrowserSettings = { autoExtractZip: boolean };

export function fetchBrowserSettings(): Promise<BrowserSettings> {
  return request("/api/browser/settings", { cache: "no-store" });
}

export function saveBrowserSettings(patch: Partial<BrowserSettings>): Promise<BrowserSettings> {
  return request("/api/browser/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

// ---------------------------------------------------------------------------
// Animator・Animation・Timeline（読むだけ。lib/animation.ts）
// ---------------------------------------------------------------------------

function animationQuery(target: { targetId?: string; assetPath?: string }, extra?: Record<string, string>): string {
  const q = new URLSearchParams();
  if (target.assetPath) q.set("assetPath", target.assetPath);
  else if (target.targetId) q.set("targetId", target.targetId);
  for (const [k, v] of Object.entries(extra ?? {})) if (v) q.set(k, v);
  return q.toString();
}

export function fetchAnimatorController(
  target: { targetId?: string; assetPath?: string },
  controller?: string,
): Promise<import("./animation").AnimatorDump> {
  return request(`/api/animation/controller?${animationQuery(target, { controller: controller ?? "" })}`, {
    cache: "no-store",
  });
}

export function fetchAnimationClip(assetPath: string): Promise<import("./animation").AnimClipDump> {
  return request(`/api/animation/clip?${animationQuery({ assetPath })}`, { cache: "no-store" });
}

export function fetchTimeline(target: { targetId?: string; assetPath?: string }): Promise<import("./animation").TimelineDump> {
  return request(`/api/animation/timeline?${animationQuery(target)}`, { cache: "no-store" });
}


/** Animation パネルで時間をなぞっている間、Scene にその時刻の値を当てる（null でやめる） */
export async function setAnimationScrub(v: { clipPath: string; rootId: string; time: number } | null): Promise<void> {
  await request<{ ok: true }>("/api/animation/scrub", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(v ?? { clear: true }),
  });
}


/** そのアセット・その物を参照しているシーンの物（Unity の Find References In Scene） */
export async function findSceneReferences(by: { assetPath: string } | { targetId: string }): Promise<string[]> {
  const q = "assetPath" in by ? `assetPath=${encodeURIComponent(by.assetPath)}` : `targetId=${encodeURIComponent(by.targetId)}`;
  return (await request<{ ids?: string[] }>(`/api/hierarchy/references?${q}`)).ids ?? [];
}

/** そのアセット・その物が使っているアセット（Unity の Select Dependencies） */
export async function listDependencies(by: { assetPath: string } | { targetId: string }): Promise<string[]> {
  const q = "assetPath" in by ? `assetPath=${encodeURIComponent(by.assetPath)}` : `targetId=${encodeURIComponent(by.targetId)}`;
  return (await request<{ paths?: string[] }>(`/api/hierarchy/dependencies?${q}`)).paths ?? [];
}


/** テキストのファイルを読む（hash は保存のときに渡す） */
export async function fetchTextFile(path: string): Promise<{ path: string; content: string; hash: string }> {
  return await request<{ path: string; content: string; hash: string }>(`/api/files/content?path=${encodeURIComponent(path)}`, {
    cache: "no-store",
  });
}

/** テキストのファイルを保存する（読んだあとでほかから書き換わっていたら 409 file_changed_on_disk） */
export async function saveTextFile(path: string, content: string, baseHash: string): Promise<{ hash: string }> {
  return await request<{ hash: string }>("/api/files/content", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path, content, baseHash }),
  });
}


/** シーンを重ねて開く・閉じる・アクティブにする（閉じるときは、変わっていれば保存してから） */
export async function additiveSceneOp(op: "add" | "close" | "activate", scenePath: string, activeScenePath?: string): Promise<void> {
  await request<{ ok: true }>("/api/scenes/additive", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ op, scenePath, activeScenePath }),
  });
}

/** ライト・オクルージョンのベイクを始める（長い仕事。進み具合は裏の仕事の一覧の最後の行に出る） */
export function submitBakeJob(kind: "lighting" | "occlusion", scenePath: string, label?: string): Promise<SubmitJobResponse> {
  return request<SubmitJobResponse>("/api/jobs", { method: "POST", body: JSON.stringify({ name: "bake", kind, scenePath, label }) });
}

/** 動いているベイクをやめる・ベイクした結果を消す */
export async function bakeControl(op: "cancel" | "clear", kind: "lighting" | "occlusion", scenePath?: string): Promise<void> {
  await request<{ ok: true }>(`/api/scenes/bake/${op}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind, scenePath }),
  });
}


/** Play 中のゲームへの入力（Input System に入れる）。keys は今押しているキーの全部 */
export async function sendGameInput(body: {
  keys: string[];
  dx: number;
  dy: number;
  x: number;
  y: number;
  /** x・y を測ったパネルの大きさ（Unity 側で画面の大きさに直す） */
  vw?: number;
  vh?: number;
  left: boolean;
  right: boolean;
  middle: boolean;
  scroll: number;
}): Promise<{ ok: boolean; reason?: string; pressed?: string[] }> {
  return await request<{ ok: boolean; reason?: string; pressed?: string[] }>("/api/preview/game-input", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// ---------------------------------------------------------------------------
// BOOTH（Claude の返答の商品カード）
// ---------------------------------------------------------------------------

export type BoothCardItem = {
  id: number;
  name: string;
  price: number;
  shop: string;
  category: string;
  url: string;
  thumbnail: string;
  /** 品の絵（最大 8 枚）。マウスの位置で切り替えて見せる */
  images: string[];
  wishes?: number;
  /** 買った物の一覧で見た品 */
  owned?: boolean;
};

export function fetchBoothCards(ids: number[]): Promise<{ items: BoothCardItem[] }> {
  return request(`/api/booth/cards?ids=${ids.join(",")}`, { cache: "no-store" });
}

/** BOOTH の絵は backend が取って控えたものを出す（外の画像を直接読み込まない） */
export function boothImageUrl(u: string): string {
  return `/api/booth/image?u=${encodeURIComponent(u)}`;
}

// ---------------------------------------------------------------------------
// ライブラリ（BOOTH で買った物の管理。backend の booth/library*.ts）
// ---------------------------------------------------------------------------

export type LibraryFileState = {
  downloadableId: number | null;
  name: string;
  /** recorded はライブラリから落として記録したもの、guessed は名前が一致しただけ */
  downloads: { path: string; size: number; how: "recorded" | "guessed"; dir?: boolean }[];
  installedIn: { project: string; at: number; how: "import" | "scan" }[];
  /** blm: BOOTH Library Manager のフォルダの中のファイル（読み取り専用の外の置き場） */
  source?: "blm";
};

export type LibraryItemState = {
  id: number | null;
  key: string;
  name: string;
  shop: string;
  url: string;
  thumbnail: string;
  gift?: boolean;
  tags: string[];
  memo: string;
  fileStates: LibraryFileState[];
  /** プロジェクトの中を調べて見つけた導入先（推定。取り込みの記録に無いもの） */
  scannedIn?: { project: string; at: number }[];
  /** BOOTH の公開の商品情報（本人が渡した ID の分。名前・カテゴリ・タグだけ） */
  booth?: LibraryBoothMeta;
  /** 本人が ID を渡して足した品 */
  added?: boolean;
  /** BLM だけにある品 */
  fromBlm?: boolean;
  /** BLM が持っている品（BLM のリスト・BLM で付け直した名前やタグの有無） */
  blm?: { lists: string[]; renamed: boolean; tagsOverridden: boolean };
};

export type LibraryBoothMeta = {
  at: number;
  status: "pending" | "ok" | "gone";
  added?: boolean;
  name?: string;
  shop?: { name: string; url: string } | null;
  thumbnail?: string;
  category?: { id: number | null; name: string; parent: string | null } | null;
  tags?: string[];
  adult?: boolean;
};

export type LibraryStateResult = {
  at: number | null;
  items: LibraryItemState[];
  tags: { name: string; count: number }[];
  categories: { name: string; parent: string | null; count: number }[];
  boothTags: { name: string; count: number }[];
  blm?: BlmStatus;
  /** BOOTH の情報がまだ無い品（「次の 20 件を取る」を待っている） */
  pendingCount: number;
  /** 過去の控えにあって、「待ち」にまだ足していない品 */
  legacyCount: number;
};

/** BOOTH Library Manager（BLM）の同期の状態。BLM が無い環境では available=false */
export type BlmStatus = {
  available: boolean;
  at: number | null;
  count: number;
  directory: string | null;
  error?: string;
  unknownVersion?: number;
};

export function fetchBlmStatus(): Promise<BlmStatus> {
  return request("/api/booth/library/blm");
}

export function syncBlm(): Promise<BlmStatus & { synced: number }> {
  return request("/api/booth/library/blm/sync", { method: "POST" });
}

/** 連携の前の確認: BLM が動いているか・BLM へ移すファイル（unibridge 側にあるもの） */
export function fetchBlmIntegratePlan(id: number): Promise<{ id: number; blmRunning: boolean; files: string[] }> {
  return request(`/api/booth/library/blm/integrate/${id}`, { cache: "no-store" });
}

/** この品を BLM へ引き渡す（BLM の DB へ足し、ファイルを BLM の保存先へ移す）。stopBlm: 動いている BLM を止めてよい */
export function integrateBlmItem(id: number, stopBlm: boolean): Promise<{ id: number; moved: string[] }> {
  return request("/api/booth/library/blm/integrate", { method: "POST", body: JSON.stringify({ id, stopBlm }) });
}

export function allowBlmVersion(version: number): Promise<BlmStatus> {
  return request("/api/booth/library/blm/allow", { method: "POST", body: JSON.stringify({ version }) });
}

export function fetchLibraryState(): Promise<LibraryStateResult> {
  return request("/api/booth/library/state", { cache: "no-store" });
}

export function saveLibraryItem(key: string, v: { tags?: string[]; memo?: string }): Promise<{ tags?: string[]; memo?: string }> {
  return request(`/api/booth/library/items/${encodeURIComponent(key)}`, { method: "PUT", body: JSON.stringify(v) });
}

/** 本人が渡した URL／ID の品を「待ち」に足し、先頭の 20 件の BOOTH の公開情報を取る（裏の仕事） */
export function addLibraryItems(inputs: string[]): Promise<{ added: number; invalid: string[]; invalidCount: number; taskId: string | null; pending: number }> {
  return request("/api/booth/library/items", { method: "POST", body: JSON.stringify({ inputs }) });
}

/** 待ちの次の 20 件の情報を取る（本人が押したときだけ） */
export function nextLibraryMeta(): Promise<{ taskId: string | null; count: number; pending: number }> {
  return request("/api/booth/library/meta/next", { method: "POST" });
}

/** 過去の控えの品を「待ち」に足す（BOOTH には行かない） */
export function registerLegacyLibraryItems(): Promise<{ registered: number; pending: number }> {
  return request("/api/booth/library/legacy", { method: "POST" });
}

export function refreshLibraryMeta(keys: string[], force = true): Promise<{ taskId: string | null; count: number }> {
  return request("/api/booth/library/meta", { method: "POST", body: JSON.stringify({ keys, force }) });
}

export function removeAddedLibraryItem(id: number): Promise<{ ok: boolean }> {
  return request(`/api/booth/library/added/${id}`, { method: "DELETE" });
}


// プロジェクトの中を品ごとに整理して見せる（段階2a。読むだけ・ファイルは動かさない）
export type LibraryScanGroup = {
  /** 品の鍵（kind=item）か、品と結べなかった落としたファイルの名前（kind=file） */
  key: string;
  kind: "item" | "file";
  present: number;
  total: number;
  ratio: number;
  status: "installed" | "partial";
  bestPackage: string;
  missing: number;
  shared: number;
  moved: number;
};
export type LibraryScanSummary = { at: number | null; project?: string; groups?: LibraryScanGroup[]; packageCount?: number };
export type LibraryScanAsset = { guid: string; path: string; packagePath: string; moved: boolean; shared: boolean };
export type LibraryScanGroupDetail = { assets: LibraryScanAsset[]; missing: { guid: string; packagePath: string }[] };

export function fetchLibraryScan(project: string): Promise<LibraryScanSummary> {
  return request(`/api/booth/library/scan?project=${encodeURIComponent(project)}`, { cache: "no-store" });
}

export function startLibraryScan(project: string): Promise<{ taskId: string }> {
  return request("/api/booth/library/scan", { method: "POST", body: JSON.stringify({ project }) });
}

export function fetchLibraryScanGroup(project: string, key: string): Promise<LibraryScanGroupDetail> {
  return request(`/api/booth/library/scan/group?project=${encodeURIComponent(project)}&key=${encodeURIComponent(key)}`, { cache: "no-store" });
}

// ---------------------------------------------------------------------------
// X（Claude の返答の投稿カード）
// ---------------------------------------------------------------------------

export type XCardItem = {
  id: string;
  url: string;
  author: string;
  authorName: string;
  text: string;
  createdAt: string;
  likes: number;
  photos: string[];
  videoThumbs: string[];
};

export function fetchXCards(ids: string[]): Promise<{ items: XCardItem[] }> {
  return request(`/api/x/cards?ids=${ids.join(",")}`, { cache: "no-store" });
}

/** X の絵も backend が取って控えたものを出す */
export function xImageUrl(u: string): string {
  return `/api/x/image?u=${encodeURIComponent(u)}`;
}

/** ビルドの送り先を切り替える（保存して常駐を止め、次に起こすときにその送り先で起こす） */
export function switchBuildTarget(target: "Win64" | "Android" | "iOS"): Promise<{ target: string; sdkDefinesAdded: string[] }> {
  return request("/api/unity/build-target", { method: "POST", body: JSON.stringify({ target }) });
}

/** 調べるための数を backend のログへ送る（?ubdebug=1 のときだけ。失敗しても何もしない） */
export async function postClientDiagnostics(data: Record<string, unknown>): Promise<void> {
  try {
    await request("/api/preview/client-diagnostics", { method: "POST", body: JSON.stringify(data) });
  } catch {
    // 調べるための送りなので、届かなくてよい
  }
}

// ---------------------------------------------------------------------------
// Git のアカウント（GitHub・Gitea）。トークンは返ってこない
// ---------------------------------------------------------------------------

export type GitAccount = { id: string; kind: "github" | "gitea"; baseUrl: string; username: string; source: "settings" | "env" };
export type GitRepo = { fullName: string; cloneUrl: string; private: boolean; description: string; updatedAt: string; defaultBranch: string };

export async function fetchGitAccounts(): Promise<GitAccount[]> {
  return (await request<{ accounts: GitAccount[] }>("/api/git/accounts", { cache: "no-store" })).accounts;
}

export async function addGitAccount(body: { kind: "github" | "gitea"; baseUrl?: string; token: string }): Promise<GitAccount> {
  return (await request<{ account: GitAccount }>("/api/git/accounts", { method: "POST", body: JSON.stringify(body) })).account;
}

export function removeGitAccount(id: string): Promise<{ ok: boolean }> {
  return request(`/api/git/accounts/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** リポジトリの中身から見た種類（アバター・ワールド・SDK の無い Unity・Unity ではない・読めなかった） */
export type GitRepoKind = { kind: "avatar" | "world" | "unity" | "other" | "unknown"; unityVersion: string | null };

export async function fetchGitRepoKinds(id: string, repos: Pick<GitRepo, "fullName" | "updatedAt">[]): Promise<Record<string, GitRepoKind>> {
  return (
    await request<{ kinds: Record<string, GitRepoKind> }>(`/api/git/accounts/${encodeURIComponent(id)}/repo-kinds`, {
      method: "POST",
      body: JSON.stringify({ repos: repos.map((r) => ({ fullName: r.fullName, updatedAt: r.updatedAt })) }),
    })
  ).kinds;
}

export async function fetchGitRepos(id: string, q?: string): Promise<GitRepo[]> {
  const qs = q ? `?q=${encodeURIComponent(q)}` : "";
  return (await request<{ repos: GitRepo[] }>(`/api/git/accounts/${encodeURIComponent(id)}/repos${qs}`, { cache: "no-store" })).repos;
}

// ---------------------------------------------------------------------------
// ブラウザへのプッシュ通知（backend の routes/push.ts）
// ---------------------------------------------------------------------------

export type PushEventName = "permission" | "upload_confirm" | "upload_result" | "assistant_done" | "assistant_error";

export type PushInfo = {
  publicKey: string;
  events: PushEventName[];
  defaults: PushEventName[];
  subscriptions: { endpoint: string; events: PushEventName[]; label?: string; createdAt: number; lastSentAt?: number }[];
};

export async function fetchPushInfo(): Promise<PushInfo> {
  return await request<PushInfo>("/api/push", { cache: "no-store" });
}

export async function lookupPushSubscription(endpoint: string): Promise<{ subscription: { events: PushEventName[]; label?: string; skipWhenViewing?: boolean } | null }> {
  return await request("/api/push/lookup", { method: "POST", body: JSON.stringify({ endpoint }) });
}

export async function savePushSubscription(
  subscription: PushSubscriptionJSON,
  events: PushEventName[],
  label: string,
  lang: string,
  skipWhenViewing?: boolean,
): Promise<{ ok: boolean; events: PushEventName[]; skipWhenViewing?: boolean }> {
  return await request("/api/push/subscribe", { method: "POST", body: JSON.stringify({ subscription, events, label, lang, skipWhenViewing }) });
}

/** この画面を見ている（ViewingBeacon が数十秒おきに送る） */
export async function notePushViewing(): Promise<void> {
  await request("/api/push/presence", { method: "POST" });
}

export async function deletePushSubscription(endpoint: string): Promise<{ ok: boolean }> {
  return await request("/api/push/unsubscribe", { method: "POST", body: JSON.stringify({ endpoint }) });
}

export async function testPush(endpoint: string, title: string, body: string): Promise<{ ok: boolean; status: number }> {
  return await request("/api/push/test", { method: "POST", body: JSON.stringify({ endpoint, title, body }) });
}

// ---------------------------------------------------------------------------
// 環境移行・移行前の安全チェック（backend の routes/migration.ts）
// ---------------------------------------------------------------------------

export async function fetchMigrationSafety(): Promise<SafetyReport> {
  return await request<SafetyReport>("/api/migration/safety", { cache: "no-store" });
}

export async function verifyMigrationRemote(
  projectId: string,
  remote?: string,
): Promise<SafetyRemoteVerifyResult> {
  return await request<SafetyRemoteVerifyResult>("/api/migration/safety/verify-remote", {
    method: "POST",
    body: JSON.stringify({ projectId, ...(remote ? { remote } : {}) }),
  });
}

export async function fetchMigrationInventory(): Promise<MigrationInventory> {
  return await request<MigrationInventory>("/api/migration/export/inventory", { cache: "no-store" });
}

export async function exportMigrationBundle(sections: MigrationSectionId[]): Promise<MigrationBundleV1> {
  return await request<MigrationBundleV1>("/api/migration/export", {
    method: "POST",
    body: JSON.stringify({ sections }),
  });
}

export async function previewMigrationImport(payload: {
  bundle: unknown;
  mode: MigrationMergeMode;
  sections?: MigrationSectionId[];
}): Promise<MigrationPreview> {
  return await request<MigrationPreview>("/api/migration/import/preview", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}
