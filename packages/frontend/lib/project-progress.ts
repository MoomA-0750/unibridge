import type { MessageKey, MessageParams } from "./i18n";

/**
 * プロジェクトの作成・クローンの進み具合の一行（backend の projects/create.ts・manager.ts の
 * `[Create] …`・`[Clone] …`。英語で書く取り決め）を画面の言葉にする。当てはまらない行は前置きを外してそのまま
 */
const STEPS: [RegExp, MessageKey, string[]][] = [
  [/^\[Create\] Added Unity packages: (.*)$/, "project.progress.packages_added", ["names"]],
  [/^\[Create\] Creating an empty Unity project at (.*) \(the first time takes a few minutes\)$/, "project.progress.empty_project", ["path"]],
  [/^\[Create\] Empty project created \(([\d.]+)s\)$/, "project.progress.empty_project_done", ["seconds"]],
  [/^\[Create\] Installing VRChat SDK: (.*)$/, "project.progress.sdk", ["id"]],
  [/^\[Create\] Unity scripts: (.*)$/, "project.progress.scripts", ["detail"]],
  [/^\[Create\] Creating the default scene: (.*)$/, "project.progress.default_scene", ["path"]],
  [/^\[Create\] Done: (.*)$/, "project.progress.done", ["name"]],
  [/^\[Clone\] Cloning with the (.*) account$/, "project.progress.clone_account", ["account"]],
  [/^\[Clone\] Warning: Assets\/ not found \(this may not be a Unity project\)$/, "project.progress.clone_no_assets", []],
  [/^\[Clone\] Done: (.*)$/, "project.progress.done", ["name"]],
];

export function projectProgressText(line: string, t: (key: MessageKey, params?: MessageParams) => string): string {
  for (const [re, key, names] of STEPS) {
    const m = re.exec(line);
    if (m) return t(key, Object.fromEntries(names.map((n, i) => [n, m[i + 1]])));
  }
  return line.replace(/^\[(Create|Clone)\] /, "");
}
