import { execFile } from "child_process";
import fs from "fs";
import path from "path";

// ---------------------------------------------------------------------------
// Linux で、窓ありの Unity（Xvfb の中）が起動の途中に出す確認の窓に答える（Windows の
// scripts/windows-hidden-desktop.ps1 の AnswerKnownDialogs と同じ役目）。
//
// 答えるのは Input System の「native platform backends を有効にして再起動しますか（Yes/No）」だけで、
// 「No」（設定を変えずに続ける）を押す。Xvfb の中の窓は誰にも見えず、押されないまま Unity が止まっていた。
//
// ★Linux の Unity の窓は GTK が自分で文字を描くので、Windows のように窓の文を外から読めない。代わりに
//   次の全部がそろったときだけ押す:
//   - Unity の確認の窓（WM_CLASS が Unity、種類が DIALOG）で、題が「Warning」
//   - プロジェクトに Input System のパッケージが入っていて、Player Settings の入力が古いまま（activeInputHandler: 0）
//     （この窓が出るのはこの組み合わせのときだけ。VRChat の SDK で作ったプロジェクトは Both（2）なので出ない）
//   窓のボタンは下の帯の左が Yes・右が No。右半分の真ん中を押す。
// xdotool・xprop が無ければ何もしない（起動を待つ側が時間切れで知らせる）
// ---------------------------------------------------------------------------

/** この確認の窓が出うるプロジェクトか（Input System のパッケージあり・入力の設定が古いまま） */
export function mayAskInputBackends(projectPath: string): boolean {
  try {
    const settings = fs.readFileSync(path.join(projectPath, "ProjectSettings", "ProjectSettings.asset"), "utf8");
    if (!/^\s*activeInputHandler:\s*0\s*$/m.test(settings)) return false;
    for (const f of ["packages-lock.json", "manifest.json"]) {
      const p = path.join(projectPath, "Packages", f);
      if (fs.existsSync(p) && fs.readFileSync(p, "utf8").includes("com.unity.inputsystem")) return true;
    }
    // VPM のパッケージ（com.vrchat.worlds など）が Input System を連れてくる場合は Library に入っている
    return fs.existsSync(path.join(projectPath, "Library", "PackageCache")) &&
      fs.readdirSync(path.join(projectPath, "Library", "PackageCache")).some((d) => d.startsWith("com.unity.inputsystem"));
  } catch {
    return false;
  }
}

function run(cmd: string, args: string[], display: string): Promise<string> {
  return new Promise((resolve) => {
    execFile(cmd, args, { env: { ...process.env, DISPLAY: display }, timeout: 5000 }, (err, stdout) => {
      resolve(err ? "" : String(stdout));
    });
  });
}

/** root の子孫のどれかが持つ DISPLAY（xvfb-run -a が選んだ番号） */
function displayOf(rootPid: number): string | null {
  const children = new Map<number, number[]>();
  for (const d of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${d}/stat`, "utf8");
      const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      const list = children.get(ppid) ?? [];
      list.push(Number(d));
      children.set(ppid, list);
    } catch {
      /* 消えた */
    }
  }
  const queue = [...(children.get(rootPid) ?? [])];
  while (queue.length) {
    const pid = queue.shift()!;
    try {
      const env = fs.readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
      const d = env.find((e) => e.startsWith("DISPLAY="));
      if (d) return d.slice("DISPLAY=".length);
    } catch {
      /* 読めない・消えた */
    }
    queue.push(...(children.get(pid) ?? []));
  }
  return null;
}

/** 1回見て、当てはまる窓があれば No を押す。押した数を返す */
async function answerOnce(display: string, answered: Set<string>): Promise<number> {
  const ids = (await run("xdotool", ["search", "--onlyvisible", "--class", "^Unity$"], display)).split(/\s+/).filter(Boolean);
  let count = 0;
  for (const id of ids) {
    // 押した窓は閉じるまで少し残るので、同じ窓を2回押さない
    if (answered.has(id)) continue;
    if ((await run("xdotool", ["getwindowname", id], display)).trim() !== "Warning") continue;
    if (!(await run("xprop", ["-id", id, "_NET_WM_WINDOW_TYPE"], display)).includes("_NET_WM_WINDOW_TYPE_DIALOG")) continue;
    const geo = await run("xdotool", ["getwindowgeometry", "--shell", id], display);
    const w = Number(/WIDTH=(\d+)/.exec(geo)?.[1] ?? 0);
    const h = Number(/HEIGHT=(\d+)/.exec(geo)?.[1] ?? 0);
    if (w < 100 || h < 60) continue;
    // 下の帯（高さ 34px 前後）の右半分の真ん中が「No」
    await run("xdotool", ["mousemove", "--window", id, String(Math.round(w * 0.75)), String(h - 17), "click", "1"], display);
    answered.add(id);
    count++;
  }
  return count;
}

/**
 * 窓ありの Unity（xvfb-run で起動したもの）を見張り、Input System の確認の窓に No と答える。
 * 当てはまらないプロジェクト・Linux 以外では何もしない。戻り値で見張りをやめる
 */
export function watchLinuxStartupDialogs(
  launcherPid: number,
  projectPath: string,
  onAnswered: (line: string) => void,
): () => void {
  if (process.platform !== "linux" || !mayAskInputBackends(projectPath)) return () => {};
  let stopped = false;
  let busy = false;
  const answered = new Set<string>();
  const timer = setInterval(() => {
    if (stopped || busy) return;
    busy = true;
    void (async () => {
      try {
        const display = displayOf(launcherPid);
        if (!display) return;
        if ((await answerOnce(display, answered)) > 0) {
          onAnswered("[UnityDaemon] Input System の確認の窓（native backends を有効にして再起動するか）に No と答えました");
        }
      } catch {
        /* 次の回にまた見る */
      } finally {
        busy = false;
      }
    })();
  }, 2000);
  timer.unref();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
