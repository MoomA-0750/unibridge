import { reportLog } from "../logs/bus.js";

// ---------------------------------------------------------------------------
// Windows のタイマーの細かさを 1ms にする。
//
// ★Windows の既定のタイマーは 15.6ms 刻みで、Node の setTimeout(5) は 15.6ms 後に起きる
//   （tofu で実測、2026-11-13）。Scene の配信は 16.67ms（60Hz）の刻みで1枚ずつ頼むので、
//   刻みが 13〜30ms にばらつき、画面の描く間隔もばらついた。Windows 10 2004 からタイマーの細かさは
//   プロセスごとなので、backend のプロセスの中で winmm の timeBeginPeriod(1) を呼ぶ。
//   呼べなければ（koffi が無い・Windows でない）何もしない
// ---------------------------------------------------------------------------

export async function raiseTimerResolution(): Promise<void> {
  if (process.platform !== "win32") return;
  try {
    const { default: koffi } = await import("koffi");
    const winmm = koffi.load("winmm.dll");
    const timeBeginPeriod = winmm.func("uint32 __stdcall timeBeginPeriod(uint32)");
    const r = timeBeginPeriod(1);
    if (r !== 0) reportLog("system", `[Timer] timeBeginPeriod(1) failed: ${r}`, "warn");
  } catch (e) {
    reportLog("system", `[Timer] could not raise the timer resolution: ${e instanceof Error ? e.message : String(e)}`, "warn");
  }
}
