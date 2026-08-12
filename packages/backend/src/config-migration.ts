import fs from "fs";
import path from "path";
import { config } from "./config.js";
import { reportLog } from "./logs/bus.js";

// ---------------------------------------------------------------------------
// 旧い置き場（PROJECTS_ROOT 直下の .unibridge-*）から ~/.unibridge/ への移行
//
// 2026-08-12まで、設定・履歴・サムネイルは PROJECTS_ROOT 直下に
// `.unibridge-*` という名前で4つ置かれていた。リポジトリを並べているだけの
// ディレクトリが散らかるため、ホーム直下（`~/.unibridge/`）へ集約した。
//
// **移動ではなくコピーしてから消す。** 途中で落ちても元が残っている方を選ぶ。
// 履歴は「戻せる」ことが売りなので、移行で失うと機能そのものが嘘になる。
// ---------------------------------------------------------------------------

type Entry = {
  /** 旧い場所（PROJECTS_ROOT 直下） */
  from: string;
  /** 新しい場所（config が指す先） */
  to: string;
  kind: "dir" | "file";
  label: string;
};

function entries(): Entry[] {
  const root = config.projectsRoot;
  return [
    {
      from: path.join(root, ".unibridge-history"),
      to: config.historyDir,
      kind: "dir",
      label: "操作履歴",
    },
    {
      from: path.join(root, ".unibridge-thumbnails"),
      to: config.thumbnailsDir,
      kind: "dir",
      label: "サムネイル",
    },
    {
      from: path.join(root, ".unibridge-state.json"),
      to: config.stateFile,
      kind: "file",
      label: "状態",
    },
    // `.unibridge-vpm-registries.json` は移行しない。
    // 自前のレジストリ一覧そのものを廃止した（登録先はvrc-get側だけ）ので、
    // 移す先が無い。**旧い場所のファイルは消さずに残す**（ユーザーのファイルで、
    // 消しても得るものが無い）
  ];
}

/** ディレクトリ配下のファイル数（コピーできたかの確認に使う） */
function countFiles(dir: string): number {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (e.isFile()) n++;
  }
  return n;
}

/**
 * コピーが成立したかを確かめる。
 * ここを省いて消すと、コピーに失敗していた場合に**黙って消えた**ことになる。
 */
function copiedIntact(entry: Entry): boolean {
  if (entry.kind === "file") {
    return fs.statSync(entry.from).size === fs.statSync(entry.to).size;
  }
  return countFiles(entry.from) === countFiles(entry.to);
}

/**
 * 起動時に一度だけ呼ぶ。移行するものが無ければ何もしない（ログも出さない）。
 */
export function migrateLegacyConfigLocations(): void {
  for (const entry of entries()) {
    try {
      if (!fs.existsSync(entry.from)) continue;

      // 環境変数で旧い場所そのものを指している場合は移行しない
      if (path.resolve(entry.from) === path.resolve(entry.to)) continue;

      // 移行先に既にあるなら触らない。**混ぜると、どちらが正か分からなくなる**
      if (fs.existsSync(entry.to)) {
        reportLog(
          "system",
          `[Migration] ${entry.label}: 移行先に既にあるため旧い方を残しました（${entry.from}）`,
          "warn"
        );
        continue;
      }

      fs.mkdirSync(path.dirname(entry.to), { recursive: true });
      fs.cpSync(entry.from, entry.to, { recursive: true });

      if (!copiedIntact(entry)) {
        reportLog(
          "system",
          `[Migration] ${entry.label}: コピー結果が一致しないため旧い方を残しました（${entry.from}）`,
          "error"
        );
        continue;
      }

      fs.rmSync(entry.from, { recursive: true, force: true });
      reportLog("system", `[Migration] ${entry.label}: ${entry.from} → ${entry.to}`);
    } catch (e) {
      // 移行に失敗しても起動は続ける（旧い方は消していないので次回また試す）
      reportLog("system", `[Migration] ${entry.label}: 移行に失敗しました: ${e}`, "error");
    }
  }
}
