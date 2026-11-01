import fs from "fs";
import path from "path";
import { config } from "../config.js";

// ---------------------------------------------------------------------------
// 画面の中のブラウザの設定（端末ごとではなく、サーバーに1つ）。
//
// **落としたあとに何をするかは backend が決める**（落とし終えるのは backend の中で、画面を
// 閉じていても進む）ので、端末の localStorage ではなくここに置く
// ---------------------------------------------------------------------------

export type BrowserSettings = {
  /** 落とした zip を、落とし終えたら同じ場所に展開する（Safari の「ダウンロード後、安全なファイルを開く」） */
  autoExtractZip: boolean;
};

const DEFAULTS: BrowserSettings = { autoExtractZip: false };

function settingsPath(): string {
  return path.join(config.configDir, "browser-settings.json");
}

export function readBrowserSettings(): BrowserSettings {
  try {
    const raw = JSON.parse(fs.readFileSync(settingsPath(), "utf-8")) as Partial<BrowserSettings>;
    return { ...DEFAULTS, autoExtractZip: raw.autoExtractZip === true };
  } catch {
    return { ...DEFAULTS };
  }
}

export function writeBrowserSettings(patch: Partial<BrowserSettings>): BrowserSettings {
  const next = { ...readBrowserSettings(), ...patch };
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(next, null, 2), "utf-8");
  return next;
}
