// ---------------------------------------------------------------------------
// 固まった adb から Unity を助け出す（Windows）
//
// ★Unity は起動の途中で Android の拡張が「ADB の機器を探す」（adb start-server / devices）を同期で
//   走らせる。adb の待ち受け（5037 番）が固まっていると、ここで返ってこず、Unity は CPU 0 のまま
//   止まる。ログは「Native extension for Android target not found」で止まり、次の
//   「Android Extension - Scanning For ADB Devices」が出ない（2026-11-14、tofu。04:07 に立った adb が
//   固まり、以後の常駐 Unity は5分ごとに起動し直しては同じ所で止まった。adb start-server が 20 個
//   積み上がっていた）。Android のビルド対象を持たないプロジェクトでも同じ所を通る。
//
// 見張って、その行のままログが伸びなくなったら、Unity 付属の adb と 5037 番の待ち受けを止める。
// Unity は adb を自分で立て直して先へ進む（手で止めて確かめた）
// ---------------------------------------------------------------------------

import { execFile } from "child_process";
import fs from "fs";

/** ADB の機器探しの直前に出る行 */
const BEFORE_ADB_SCAN = /Native extension for Android target not found/;
/** この行のまま、これより長く伸びなければ固まったとみなす（ふつうは 1〜3 秒で次へ進む） */
const STUCK_MS = 40_000;
const POLL_MS = 5_000;

function lastLine(logPath: string): { line: string; size: number } | null {
  try {
    const size = fs.statSync(logPath).size;
    const fd = fs.openSync(logPath, "r");
    try {
      const len = Math.min(size, 4096);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      const lines = buf.toString("utf8").split(/\r?\n/).filter((l) => l.trim());
      return { line: lines[lines.length - 1] ?? "", size };
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

/** 止める adb を選んで止める。止めた数を返す */
export function killHungAdb(): Promise<number> {
  if (process.platform !== "win32") return Promise.resolve(0);
  // Unity 付属の adb（AndroidPlayer の中）と、5037 番で待ち受けている adb。ほかの道具の adb（別の番号）は触らない
  const script = [
    "$ids = @()",
    "$ids += Get-CimInstance Win32_Process -Filter \"Name='adb.exe'\" | Where-Object { $_.CommandLine -match 'AndroidPlayer' -or $_.CommandLine -match 'tcp:5037' } | ForEach-Object ProcessId",
    "$ids += Get-NetTCPConnection -LocalPort 5037 -State Listen -ErrorAction SilentlyContinue | ForEach-Object OwningProcess",
    "$ids = $ids | Sort-Object -Unique",
    "foreach ($i in $ids) { Stop-Process -Id $i -Force -ErrorAction SilentlyContinue }",
    "$ids.Count",
  ].join("; ");
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
      { windowsHide: true, timeout: 30_000 },
      (_err, stdout) => resolve(Number.parseInt(String(stdout).trim(), 10) || 0),
    );
  });
}

/**
 * Unity のログを見張り、adb で固まったら adb を止める。止める関数を返す。
 * 同じ起動で何度も固まるなら（立て直した adb がまた固まる）、そのたびに止める（3回まで）
 */
export function watchAdbHang(logPath: string, onLog: (line: string) => void): () => void {
  if (process.platform !== "win32") return () => {};
  let lastSize = -1;
  let since = Date.now();
  let kills = 0;
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    const now = Date.now();
    const tail = lastLine(logPath);
    if (!tail) return;
    if (tail.size !== lastSize) {
      lastSize = tail.size;
      since = now;
      return;
    }
    if (!BEFORE_ADB_SCAN.test(tail.line) || now - since < STUCK_MS || kills >= 3) return;
    busy = true;
    kills++;
    void killHungAdb().then((n) => {
      onLog(`[UnityDaemon] Unity が Android の機器探し（adb）で止まっていたので、固まった adb を止めました（${n} 個）`);
      since = Date.now();
      busy = false;
    });
  }, POLL_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}
