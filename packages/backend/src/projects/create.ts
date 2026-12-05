import fs from "fs";
import os from "os";
import path from "path";
import { spawn } from "child_process";
import { CodedError } from "../api-errors.js";
import { config } from "../config.js";
import { graphicsApiArg } from "../unity/graphics.js";
import { stopUnityDaemonSaving } from "../unity/daemon.js";
import { vrcgetInstall } from "../vpm/vrcget.js";
import { describeSyncResult, syncEditorScripts } from "./editor-scripts.js";
import { forgetProjectScan } from "./manager.js";

// ---------------------------------------------------------------------------
// プロジェクトの新規作成（p.22-23）
//
// **雛形プロジェクトは抱えない。** Unityに空で作らせて、SDKは vrc-get で入れる。
// 雛形を置くとSDKのバージョンがそこに焼き付き、放っておくと古いまま配り続ける
// ことになる（ユーザーが2026-08-14に選択）。
//
// `vrc-get` にプロジェクトを作るコマンドは無い（install/resolve/repo系だけ）ので、
// 空を作るところはUnity本体の `-createProject` に頼るしかない。
// ---------------------------------------------------------------------------

/**
 * 何向けのプロジェクトか。**選択肢は2つ**（使用メモ23行目「アバター、
 * ワールド(U#/graph)の2つを選択肢とする」）。
 */
export type ProjectKind = "avatar" | "world";

/**
 * 入れるパッケージ。**それぞれ1つでいい。**
 *
 * メモの「ワールド(U#/graph)」は、ワールドの中身がU#とUdon Graphの2通り
 * あるという意味。**`com.vrchat.worlds` はその両方を含んでいる**
 * （3.10.4の `Integrations/UdonSharp/` を実機で確認。2026-08-14）。
 *
 * 単体の `com.vrchat.udonsharp`（1.1.9）は昔の配り方で、**足すと壊れる。**
 * `vrc-get install` は「追加します」と出したうえで
 * **終了コード0のまま何もせず**、`vpm-manifest.json` の `dependencies` にだけ
 * 書き足して `locked` には入れない。結果、作ったばかりのプロジェクトが
 * 「マニフェストは言っているのに `Packages/` に無い」＝VPMパネルが
 * 問題として拾う状態で出来上がる（実測して気づいた。`findings.md` 14章）。
 */
const SDK_PACKAGE: Record<ProjectKind, string> = {
  avatar: "com.vrchat.avatars",
  world: "com.vrchat.worlds",
};

/**
 * ディレクトリ名として受け付ける形。
 *
 * cloneの `name` と同じ規則にしてある。**ここを緩めないこと** —
 * この文字列はそのまま `PROJECTS_ROOT` の下のディレクトリ名になり、
 * プロジェクトIDにもURLにもなる。
 */
const SAFE_NAME = /^[a-zA-Z0-9._-]+$/;

/** 作った直後のプロジェクトに置くシーン。Unityの既定と同じ場所・同じ名前 */
const DEFAULT_SCENE_PATH = "Assets/Scenes/SampleScene.unity";

/**
 * `-createProject` に足りないUnityのパッケージ。
 *
 * **これが無いとVRChat SDKがコンパイルできない。** SDKには
 * `Packages/com.vrchat.base/Editor/VRCSDK/**\/Tests/*.cs` が入っていて、
 * NUnit（＝Test Framework）を参照している。`-createProject` で作った
 * プロジェクトは `com.unity.modules.*` しか持たないので、
 * **`Scripts have compiler errors.` でUnityが何もできなくなる**（実測）。
 *
 * **中身は推測せず、実機のVCC製プロジェクトに入っているものを写した**
 * （`.gitignore` の雛形をそうしたのと同じ。`dev/done/git-panel/`）。
 * `com.unity.collab-proxy`（Unity Version Control）だけは外してある。
 * unibridgeはgitを使うので、入れても使われないまま起動時間を延ばすだけ。
 */
const UNITY_PACKAGES: Record<string, string> = {
  "com.unity.feature.development": "1.0.1",
  "com.unity.textmeshpro": "3.0.6",
  "com.unity.timeline": "1.7.5",
  "com.unity.ugui": "1.0.0",
};

/**
 * `Packages/manifest.json` に足りないパッケージを足す。
 *
 * **既にある物は触らない**（Unityが書いたバージョンを上書きしない）。
 */
function addUnityPackages(dest: string, onLog?: (line: string) => void): void {
  const manifestPath = path.join(dest, "Packages", "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8")) as {
    dependencies: Record<string, string>;
  };

  const added: string[] = [];
  for (const [id, version] of Object.entries(UNITY_PACKAGES)) {
    if (manifest.dependencies[id]) continue;
    manifest.dependencies[id] = version;
    added.push(id);
  }
  if (added.length === 0) return;

  // Unityが書く形に合わせて依存を名前順にする（差分を読みやすくするため）
  manifest.dependencies = Object.fromEntries(
    Object.entries(manifest.dependencies).sort(([a], [b]) => a.localeCompare(b)),
  );
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  onLog?.(`[Create] Added Unity packages: ${added.join(", ")}`);
}

/**
 * Unityを1回だけ起動する（新しいプロジェクトに対して）。
 *
 * `unity/process.ts` の `runUnityJob` は使えない。あちらは**常駐と
 * 「今のプロジェクト」**を前提にしていて、ここで相手にするのは
 * まだ一覧にも載っていないディレクトリだから。
 *
 * @param what ログとエラー文に出す作業名
 * @param unityArgs `-batchmode` とグラフィックスAPIとログの指定を除いた部分
 */
function runUnityOnce(
  what: string,
  unityArgs: string[],
  onLog?: (line: string) => void,
): Promise<void> {
  const logPath = path.join(config.screenshotDir, `unity-${what}.log`);
  fs.mkdirSync(path.dirname(logPath), { recursive: true });

  const args = [
    "-batchmode",
    // ウィンドウ復元のモーダルで止まらないようにする（`daemon.ts` の同じ指定を参照）
    "-ApplePersistenceIgnoreState",
    "YES",
    // macOSにVulkanもOpenGLも無い件と同じ分岐を通す（`unity/graphics.ts`）
    graphicsApiArg(false),
    ...unityArgs,
    "-logFile",
    logPath,
    "-quit",
  ];

  // Linuxだけ Xvfb で包む（`unity/process.ts` と同じ理由・同じ形）
  const [cmd, cmdArgs] =
    os.platform() === "linux"
      ? ["xvfb-run", ["-a", config.unityEditorPath, ...args]]
      : [config.unityEditorPath, args];

  onLog?.(`[Create] spawn: ${cmd} ${cmdArgs.join(" ")}`);

  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, cmdArgs, { stdio: "pipe" });

    const handleLine = (chunk: Buffer) => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        if (line.trim()) onLog?.(line.trim());
      }
    };
    proc.stdout?.on("data", handleLine);
    proc.stderr?.on("data", handleLine);

    proc.on("error", (e) => reject(new Error(`Could not start Unity: ${e.message}`)));
    proc.on("close", (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      // **Unityのログを添えて落とす。** 終了コードだけでは何も分からず、
      // ここは「初回だけ数分かかる」処理なので、待った末に理由が無いのが一番困る
      reject(
        new Error(
          `Unity exited with code ${code} (${what}; see ${logPath})`,
        ),
      );
    });
  });
}

export type CreateProjectOptions = {
  name: string;
  kind: ProjectKind;
};

/**
 * 新しいUnityプロジェクトを作り、VRChat SDKを入れる。
 *
 * **常駐Unityは先に落とす。** ライセンス上は同時に動かせるが、Unityは
 * 1本で2GB前後を抱えるので、作成中だけ2本立てる意味がない。
 * VPM操作やファイル書き換えが常駐を落とすのと同じ扱い。
 */
export async function createProject(
  opts: CreateProjectOptions,
  onLog?: (line: string) => void,
): Promise<{ id: string; path: string }> {
  const name = opts.name.trim();
  if (!SAFE_NAME.test(name)) {
    throw new CodedError("invalid_project_name", { name });
  }

  const dest = path.join(config.projectsRoot, name);
  if (fs.existsSync(dest)) {
    throw new CodedError("project_dir_exists", { name });
  }

  // 開いているプロジェクトの未保存のシーンは保存してから止める（黙って消えていた）
  await stopUnityDaemonSaving("プロジェクトを新規作成するため");

  onLog?.(`[Create] Creating an empty Unity project at ${dest} (the first time takes a few minutes)`);
  const startedAt = Date.now();
  await runUnityOnce("create", ["-createProject", dest], onLog);

  // `-createProject` が黙って何も作らずに終わる場合に備える。
  // ここで見ておかないと、次の vrc-get が「プロジェクトではない」で落ちて
  // 理由が1段ずれる
  if (!fs.existsSync(path.join(dest, "Assets"))) {
    throw new CodedError("project_create_no_assets", { path: dest });
  }
  onLog?.(
    `[Create] Empty project created (${((Date.now() - startedAt) / 1000).toFixed(1)}s)`,
  );

  // **VRChat SDKより先に足す。** SDKはTest Frameworkが無いとコンパイルできず、
  // コンパイルが通らないUnityはこの後の `-executeMethod` も実行しない
  addUnityPackages(dest, onLog);

  const packageId = SDK_PACKAGE[opts.kind];
  onLog?.(`[Create] Installing VRChat SDK: ${packageId}`);
  await vrcgetInstall(dest, packageId, undefined, onLog);

  // **入ったことを見てから成功と言う。**
  // `vrc-get install` は入れられなかった時でも終了コード0で終わることがある
  // （実測。単体の com.vrchat.udonsharp がそうだった）。見ずに成功を返すと、
  // 「作れました」と言った直後のプロジェクトをVPMパネルが問題として拾う
  if (!fs.existsSync(path.join(dest, "Packages", packageId))) {
    throw new CodedError("project_create_sdk_missing", { id: packageId });
  }

  // Unity側のスクリプトも置いておく。**置かないと、作った直後のプロジェクトが
  // 一覧に「準備が必要」と出る。** 選べばbackendが揃えるので壊れはしないが、
  // 作ったばかりのものが最初から不足を抱えて見えるのは筋が悪い
  const synced = syncEditorScripts(dest);
  onLog?.(`[Create] Unity scripts: ${describeSyncResult(synced)}`);

  // **シーンを1枚作る。** `-createProject` はUnity Hubのテンプレートを
  // 通らないので `Assets/` が空のまま出来上がり、シーンが1つも無い。
  // そのままだとHierarchyもプレビューもアップロードも使えず、
  // 「作れました」と言った先で何もできない
  //
  // Unityをもう一度起こす必要がある（1回目は `Assets/Editor` を置く前なので、
  // `UnibridgeTools` がまだコンパイルされていない）
  onLog?.(`[Create] Creating the default scene: ${DEFAULT_SCENE_PATH}`);
  await runUnityOnce(
    "scene",
    ["-projectPath", dest, "-executeMethod", "UnibridgeTools.CreateScene",
     "-scenePath", DEFAULT_SCENE_PATH],
    onLog,
  );
  if (!fs.existsSync(path.join(dest, DEFAULT_SCENE_PATH))) {
    throw new CodedError("project_create_no_scene", { path: DEFAULT_SCENE_PATH });
  }

  onLog?.(`[Create] Done: ${name}`);
  forgetProjectScan();
  return { id: name, path: dest };
}
