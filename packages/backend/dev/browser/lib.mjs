// 画面確認の下請け。**puppeteer-core を、別プロファイルで立てたChromeにCDPで繋ぐ**。
//
// ★**`puppeteer`（ブラウザ同梱の方）は入れない。** Chromiumを588MB落として
//   ディスクを使い切ったことがある（findings F37）。ここが読むのは
//   `puppeteer-core` だけで、**リポジトリの依存には入れていない**——
//   使うときに使い捨てのディレクトリへ入れて、NODE_PATH で見せる:
//
//     mkdir -p /tmp/ub-browser && cd /tmp/ub-browser && npm i puppeteer-core
//     "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary" \
//       --remote-debugging-port=9222 --user-data-dir=/tmp/ub-browser/profile \
//       --no-first-run --no-default-browser-check --window-size=1600,1000 about:blank &
//     NODE_PATH=/tmp/ub-browser/node_modules node packages/backend/dev/browser/01-open.mjs
//
//   **ユーザーが普段使っているChromeには繋がない**（別プロファイルで立てる）。
import puppeteer from "puppeteer-core";
import fs from "fs";

/** 撮った絵の置き場。**リポジトリの中には吐かない**（生成物なので） */
export const SHOT_DIR = process.env.UB_SHOT_DIR ?? "/tmp/unibridge-shots/";
fs.mkdirSync(SHOT_DIR, { recursive: true });

export async function connect() {
  const browser = await puppeteer.connect({
    browserURL: "http://127.0.0.1:9222",
    defaultViewport: null,
  });
  const pages = await browser.pages();
  const page = pages.find((p) => p.url().startsWith("http://localhost:3000")) ?? pages[0];
  return { browser, page };
}

export async function shot(page, name) {
  const file = `${SHOT_DIR}${name}.png`;
  await page.screenshot({ path: file });
  console.log(`  [shot] ${file}`);
  return file;
}

/** 見えているテキストで要素を探す（完全一致 or 含む） */
export async function findByText(page, selector, text, exact = false) {
  const handles = await page.$$(selector);
  for (const h of handles) {
    const t = (await h.evaluate((el) => el.textContent))?.trim() ?? "";
    if (exact ? t === text : t.includes(text)) return h;
  }
  return null;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
