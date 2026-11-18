// ---------------------------------------------------------------------------
// 常駐の Unity を閉じてはいけない事情（無操作の自動終了・立てておける数の上限の両方が見る）。
//
// ★Claude が返答している間は、誰も画面を開いていなくても閉じない（2026-11-18、本人の要望）。
//   返答の途中で道具を使わずに考える時間が 10 分を超えると無操作で閉じ、上限では「開いている
//   画面が無い」ので知らせずに閉じていた。上限で閉じたあとは「もう一度開く」まで起こさないので、
//   Claude の道具が断られて作業が止まる。
// assistant/claude.ts が登録する（daemon.ts から claude.ts を読むと循環するので、ここで受ける）
// ---------------------------------------------------------------------------

type Check = (projectKey: string) => boolean;
const checks: Check[] = [];

export function registerKeepAlive(check: Check): void {
  checks.push(check);
}

/** そのプロジェクトの常駐を閉じてはいけないか */
export function mustKeepAlive(projectKey: string): boolean {
  return checks.some((c) => {
    try {
      return c(projectKey);
    } catch {
      return false;
    }
  });
}
