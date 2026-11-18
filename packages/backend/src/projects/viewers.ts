// ---------------------------------------------------------------------------
// どのプロジェクトを、いくつの作業画面（`/project/[id]` のタブ）が開いているか。
//
// 作業画面は 30 秒おきに名乗る（POST /api/projects/viewing）。裏に回ったタブはブラウザが
// タイマーを 1 分に 1 回まで間引くので、最後に名乗ってから 150 秒は開いているとみなす。
// 閉じたタブは pagehide で「離れる」を送る（届かなければ 150 秒で消える）。
// ★様子の問い合わせ（/api/unity/status）は見えているタブしか出さないので、それでは
//   裏に回したタブが「開いていない」になり、上限で閉じる常駐を選ぶときに見落とす
// ---------------------------------------------------------------------------

const ALIVE_MS = 150_000;

/** プロジェクト → タブの id → 最後に名乗った時刻 */
const views = new Map<string, Map<string, number>>();

export function noteView(projectId: string, tabId: string, now = Date.now()): void {
  let tabs = views.get(projectId);
  if (!tabs) {
    tabs = new Map();
    views.set(projectId, tabs);
  }
  // 同じタブが別のプロジェクトへ移ったら、前のプロジェクトからは外す
  for (const [id, other] of views) if (id !== projectId) other.delete(tabId);
  tabs.set(tabId, now);
}

export function dropView(tabId: string): void {
  for (const tabs of views.values()) tabs.delete(tabId);
}

/** そのプロジェクトを開いている作業画面の数 */
export function viewerCount(projectId: string, now = Date.now()): number {
  const tabs = views.get(projectId);
  if (!tabs) return 0;
  let n = 0;
  for (const [tab, at] of tabs) {
    if (now - at <= ALIVE_MS) n += 1;
    else tabs.delete(tab);
  }
  return n;
}

/** 作業画面が開いているプロジェクトの一覧 */
export function viewedProjects(now = Date.now()): string[] {
  return [...views.keys()].filter((id) => viewerCount(id, now) > 0);
}

/** 試験用 */
export function resetViewsForTest(): void {
  views.clear();
}
