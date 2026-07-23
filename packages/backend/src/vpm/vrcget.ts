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

/** vrc-get outdated --project <path> の出力型 */
export type VrcgetOutdatedEntry = {
  name: string;
  installed_version: string;
  latest_version: string;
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
      ["outdated", "--project", projectPath, "--format", "json"],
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

  const pkgArg = version ? `${packageId}@${version}` : packageId;
  const args = ["install", pkgArg, "--project", projectPath];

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

  const args = ["remove", packageId, "--project", projectPath];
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

/** 全パッケージを更新する */
export async function vrcgetUpdate(
  projectPath: string,
  onLog?: (line: string) => void
): Promise<void> {
  const bin = await findVrcget();
  if (!bin) throw new Error("vrc-get が見つかりません");

  const args = ["update", "--project", projectPath];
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

/** vrc-get repo update — 全レジストリのキャッシュを更新する */
export async function vrcgetRepoUpdate(
  onLog?: (line: string) => void
): Promise<void> {
  const bin = await findVrcget();
  if (!bin) throw new Error("vrc-get が見つかりません");

  return new Promise((resolve, reject) => {
    const proc = execFile(bin, ["repo", "update"], (err) => {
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
