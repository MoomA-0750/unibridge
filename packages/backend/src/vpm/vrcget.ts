import { execFile } from "child_process";
import { promisify } from "util";
import path from "path";
import os from "os";

const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------------------
// vrc-get CLI ラッパー
//
// vrc-get は ALCOM のバックエンド CLI。ALCOM と同じ設定ディレクトリを共有する。
// https://github.com/vrc-get/vrc-get
//
// インストール方法:
//   cargo install vrc-get
//   または GitHub Releases からバイナリを取得して PATH に置く
// ---------------------------------------------------------------------------

/** vrc-get の実行ファイルパス（見つからなければ null） */
let _vrcgetPath: string | null | undefined = undefined; // undefined = 未確認

export async function findVrcget(): Promise<string | null> {
  if (_vrcgetPath !== undefined) return _vrcgetPath;

  // 1. PATH 上の vrc-get
  for (const cmd of ["vrc-get", "vrc-get.exe"]) {
    try {
      await execFileAsync(cmd, ["--version"]);
      _vrcgetPath = cmd;
      return cmd;
    } catch {
      // fallthrough
    }
  }

  // 2. cargo install でインストールした場合の一般的なパス
  const cargoPath = path.join(os.homedir(), ".cargo", "bin", "vrc-get");
  try {
    await execFileAsync(cargoPath, ["--version"]);
    _vrcgetPath = cargoPath;
    return cargoPath;
  } catch {
    // fallthrough
  }

  _vrcgetPath = null;
  return null;
}

/** vrc-get が使えるか */
export async function isVrcgetAvailable(): Promise<boolean> {
  return (await findVrcget()) !== null;
}

// ---------------------------------------------------------------------------
// プロジェクト操作
// ---------------------------------------------------------------------------

/**
 * `vrc-get outdated --json-format 1` の出力型。
 * 実機で確認した実際のフィールド名（`vrc-get --help`が示す`--format json`は
 * 存在しないフラグで、正しくは`--json-format <N>`。フィールド名も
 * `name`/`latest_version`ではなく`package_name`/`newer_version`）。
 */
export type VrcgetOutdatedEntry = {
  package_name: string;
  installed_version: string;
  newer_version: string;
};

/** アップデート可能なパッケージを返す */
export async function vrcgetOutdated(
  projectPath: string
): Promise<VrcgetOutdatedEntry[]> {
  const bin = await findVrcget();
  if (!bin) throw new Error("vrc-get が見つかりません");

  try {
    const { stdout } = await execFileAsync(
      bin,
      // --offline: レジストリキャッシュの更新は/api/vpm/registries/update-cache側で
      // 明示的に行う設計にしているため、状態確認のたびにネットワークへ行かせない
      ["outdated", "--project", projectPath, "--json-format", "1", "--offline"],
      { cwd: projectPath }
    );
    return JSON.parse(stdout) as VrcgetOutdatedEntry[];
  } catch (e: unknown) {
    const err = e as { stdout?: string; stderr?: string; message?: string };
    // 更新なしの場合は空配列を返す（exit code 0 以外もあり得る）
    try {
      return JSON.parse(err.stdout ?? "[]") as VrcgetOutdatedEntry[];
    } catch {
      throw new Error(err.stderr ?? err.message ?? String(e));
    }
  }
}

/** パッケージをインストールする */
export async function vrcgetInstall(
  projectPath: string,
  packageId: string,
  version?: string,
  onLog?: (line: string) => void
): Promise<void> {
  const bin = await findVrcget();
  if (!bin) throw new Error("vrc-get が見つかりません");

  // vrc-getのCLIは `install [ID] [VERSION]` と別々の位置引数を取る（`id@version`ではない）。
  // `--yes`は対話確認をスキップするために必須（無いと非対話プロセスから
  // 確認待ちのままハングする）
  const args = ["install", packageId];
  if (version) args.push(version);
  args.push("--project", projectPath, "--yes");

  onLog?.(`[vrc-get] ${bin} ${args.join(" ")}`);

  return new Promise((resolve, reject) => {
    const proc = execFile(bin, args, { cwd: projectPath }, (err) => {
      if (err) reject(new Error(err.message));
      else resolve();
    });
    proc.stdout?.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        if (line.trim()) onLog?.(line);
      }
    });
    proc.stderr?.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        if (line.trim()) onLog?.(line);
      }
    });
  });
}

/** パッケージを削除する */
export async function vrcgetRemove(
  projectPath: string,
  packageId: string,
  onLog?: (line: string) => void
): Promise<void> {
  const bin = await findVrcget();
  if (!bin) throw new Error("vrc-get が見つかりません");

  const args = ["remove", packageId, "--project", projectPath, "--yes"];
  onLog?.(`[vrc-get] ${bin} ${args.join(" ")}`);

  return new Promise((resolve, reject) => {
    const proc = execFile(bin, args, { cwd: projectPath }, (err) => {
      if (err) reject(new Error(err.message));
      else resolve();
    });
    proc.stdout?.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        if (line.trim()) onLog?.(line);
      }
    });
  });
}

/**
 * 全パッケージを更新する。
 * `vrc-get update`（引数無し）はリポジトリキャッシュの更新であり`--project`を
 * 受け付けない別コマンド。プロジェクト内パッケージの更新は`upgrade`
 * （NAME省略で全パッケージ対象）が正しい。
 */
export async function vrcgetUpdate(
  projectPath: string,
  onLog?: (line: string) => void
): Promise<void> {
  const bin = await findVrcget();
  if (!bin) throw new Error("vrc-get が見つかりません");

  const args = ["upgrade", "--project", projectPath, "--yes"];
  onLog?.(`[vrc-get] ${bin} ${args.join(" ")}`);

  return new Promise((resolve, reject) => {
    const proc = execFile(bin, args, { cwd: projectPath }, (err) => {
      if (err) reject(new Error(err.message));
      else resolve();
    });
    proc.stdout?.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        if (line.trim()) onLog?.(line);
      }
    });
  });
}

// ---------------------------------------------------------------------------
// レジストリキャッシュ更新
// ---------------------------------------------------------------------------

/**
 * 全レジストリのキャッシュを更新する。
 * `repo update`というサブコマンドは存在しない（`repo`配下は
 * list/add/remove/cleanup/packages/import/exportのみ）。正しくは
 * トップレベルの`vrc-get update`（引数無し）。
 */
export async function vrcgetRepoUpdate(
  onLog?: (line: string) => void
): Promise<void> {
  const bin = await findVrcget();
  if (!bin) throw new Error("vrc-get が見つかりません");

  return new Promise((resolve, reject) => {
    const proc = execFile(bin, ["update"], (err) => {
      if (err) reject(new Error(err.message));
      else resolve();
    });
    proc.stdout?.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        if (line.trim()) onLog?.(line);
      }
    });
    proc.stderr?.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        if (line.trim()) onLog?.(line);
      }
    });
  });
}
