import fs from "fs";
import { Hono } from "hono";
import { execFile } from "child_process";
import { promisify } from "util";
import { config } from "../config.js";
import { findVrcget } from "../vpm/vrcget.js";
import { vccSettingsPath } from "../vpm/registry.js";

const execFileAsync = promisify(execFile);

export const settingsRouter = new Hono();

// ---------------------------------------------------------------------------
// 設定パネルに出す「今の値」。
//
// **ここから書き換えられるものは無い。** 2026-08-12の決定（Q5-a）で、
// `.env` と画面の二重管理を作らないために読み取り専用にした。
// 代わりに **どこで決まっているか**（`.env`で明示されたのか既定値なのか、
// その`.env`はどこにあるのか）を必ず添える。値だけ出して出どころを出さないと、
// 「画面に出ているのに変えられない」だけの表示になる。
// ---------------------------------------------------------------------------

/**
 * 環境変数で明示されているか、既定値のままか。
 *
 * `.env` は `dotenv` が `process.env` に載せるので、ここに残っていれば
 * 「ファイルかシェルで明示された」ことになる（既定値は `config.ts` の `??` 側）。
 */
function origin(...envKeys: string[]): "env" | "default" {
  return envKeys.some((k) => process.env[k] !== undefined && process.env[k] !== "")
    ? "env"
    : "default";
}

type Item = {
  key: string;
  label: string;
  value: string;
  origin: "env" | "default";
  /** その場所が実在するか。書いてあっても無いことがある */
  exists?: boolean;
  note?: string;
};

function pathItem(
  key: string,
  label: string,
  value: string,
  envKeys: string[],
  note?: string
): Item {
  return {
    key,
    label,
    value,
    origin: origin(...envKeys),
    exists: fs.existsSync(value),
    note,
  };
}

settingsRouter.get("/", async (c) => {
  const vrcgetPath = await findVrcget();
  let vrcgetVersion: string | null = null;
  if (vrcgetPath) {
    try {
      const { stdout } = await execFileAsync(vrcgetPath, ["--version"]);
      vrcgetVersion = stdout.trim();
    } catch {
      // バージョンが取れないだけで、使えないと決めつけない
    }
  }

  return c.json({
    /** `.env` の場所。値を変えたいユーザーが開く先 */
    envFile: { path: config.envFile, exists: fs.existsSync(config.envFile) },

    /** プロジェクトの置き場（読み取り専用） */
    projects: [
      pathItem(
        "projectsRoot",
        "プロジェクトを探す場所",
        config.projectsRoot,
        ["PROJECTS_ROOT", "UNITY_PROJECT_PATH"],
        "ここの直下にあるUnityプロジェクトが一覧に出ます。" +
          "変えるとプロジェクト一覧が丸ごと入れ替わり、履歴やサムネイルとの結び付きも切れます。",
      ),
      pathItem(
        "unityEditorPath",
        "Unity Editor",
        config.unityEditorPath,
        ["UNITY_EDITOR_PATH"],
      ),
    ],

    /** unibridge自身のデータの置き場（読み取り専用） */
    storage: [
      pathItem("configDir", "設定・データの置き場", config.configDir, ["UNIBRIDGE_CONFIG_DIR"]),
      pathItem("stateFile", "選択中のプロジェクト等", config.stateFile, ["STATE_FILE"]),
      pathItem(
        "vpmRegistriesFile",
        "unibridge独自のリポジトリ一覧",
        config.vpmRegistriesFile,
        ["VPM_REGISTRIES_FILE"],
        "vrc-getが使える環境では使われません（リポジトリの登録先はvrc-get側です）。",
      ),
      pathItem("historyDir", "操作履歴", config.historyDir, ["HISTORY_DIR"]),
      pathItem("thumbnailsDir", "サムネイル", config.thumbnailsDir, ["THUMBNAIL_DIR"]),
    ],

    /** 常駐Unityの挙動（読み取り専用） */
    unityDaemon: {
      enabled: config.unityDaemon.enabled,
      idleMs: config.unityDaemon.idleMs,
      origin: origin("UNITY_DAEMON_IDLE_MS"),
    },

    /** パッケージ管理に使っているツール */
    tools: {
      vrcget: {
        available: vrcgetPath !== null,
        path: vrcgetPath,
        version: vrcgetVersion,
      },
      /**
       * ALCOM/VCC と共有している設定ファイル。
       * **リポジトリの登録先はここ**なので、場所を出しておく
       */
      vccSettings: (() => {
        const p = vccSettingsPath();
        return { path: p, exists: p !== null };
      })(),
    },
  });
});
