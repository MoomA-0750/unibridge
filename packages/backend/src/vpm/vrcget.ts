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

export type VrcgetOutdatedResult = {
  entries: VrcgetOutdatedEntry[];
  /**
   * どのリポジトリにも見つからず、最新版と突き合わせられなかったパッケージID。
   *
   * vrc-getはこれを **stderr に出したうえで exit code 0 で終わる**。stdoutだけを
   * 読むと「更新可能◯件」が、実際には比較すらできていないパッケージを黙って
   * 除外した数になる（実機: 10件中7件が照合不能なのに「更新可能2件」と表示）。
   */
  unresolved: string[];
};

/** stderr の `e: latest version for package <id> not found.` を拾う */
function parseUnresolved(stderr: string | undefined): string[] {
  if (!stderr) return [];
  const ids: string[] = [];
  for (const line of stderr.split(/\r?\n/)) {
    const m = /latest version for package (\S+?)\.? not found/.exec(line);
    if (m) ids.push(m[1]);
  }
  return ids;
}

/** アップデート可能なパッケージと、照合できなかったパッケージを返す */
export async function vrcgetOutdated(
  projectPath: string
): Promise<VrcgetOutdatedResult> {
  const bin = await findVrcget();
  if (!bin) throw new Error("vrc-get が見つかりません");

  try {
    const { stdout, stderr } = await execFileAsync(
      bin,
      // --offline: レジストリキャッシュの更新は/api/vpm/registries/update-cache側で
      // 明示的に行う設計にしているため、状態確認のたびにネットワークへ行かせない
      ["outdated", "--project", projectPath, "--json-format", "1", "--offline"],
      { cwd: projectPath }
    );
    return {
      entries: JSON.parse(stdout) as VrcgetOutdatedEntry[],
      unresolved: parseUnresolved(stderr),
    };
  } catch (e: unknown) {
    const err = e as { stdout?: string; stderr?: string; message?: string };
    // 更新なしの場合は空配列を返す（exit code 0 以外もあり得る）
    try {
      return {
        entries: JSON.parse(err.stdout ?? "[]") as VrcgetOutdatedEntry[],
        unresolved: parseUnresolved(err.stderr),
      };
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

/** 1パッケージを更新する（NAME指定の `vrc-get upgrade`） */
function vrcgetUpgradeOne(
  bin: string,
  projectPath: string,
  packageId: string,
  version: string | undefined,
  onLog?: (line: string) => void
): Promise<void> {
  const args = ["upgrade", packageId];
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

export type VrcgetUpdateAllResult = {
  updated: { id: string; version: string }[];
  failed: { id: string; error: string }[];
  /** リポジトリ未登録などで最新版が引けず、更新対象にできなかったもの */
  unresolved: string[];
};

/**
 * 更新可能なパッケージをすべて更新する。
 *
 * NAMEを省いた `vrc-get upgrade` は**依存の1つでもリポジトリに無いと
 * 「no matching package not found」で全体が中断する**（実機で発生: リポジトリを
 * 登録していないlilToon等が入っていたため、更新可能な2件も更新されなかった）。
 * outdatedで確定した「実際に新版があるもの」だけを名指しで更新し、
 * 照合できなかったものは結果として返して画面に出す。
 */
export async function vrcgetUpdate(
  projectPath: string,
  onLog?: (line: string) => void
): Promise<VrcgetUpdateAllResult> {
  const bin = await findVrcget();
  if (!bin) throw new Error("vrc-get が見つかりません");

  const { entries, unresolved } = await vrcgetOutdated(projectPath);
  if (unresolved.length > 0) {
    onLog?.(
      `[注意] 次のパッケージはどのリポジトリにも見つからず、更新できるか確認できません: ${unresolved.join(", ")}`
    );
  }
  if (entries.length === 0) {
    onLog?.("更新可能なパッケージはありません。");
    return { updated: [], failed: [], unresolved };
  }

  const updated: VrcgetUpdateAllResult["updated"] = [];
  const failed: VrcgetUpdateAllResult["failed"] = [];
  for (const entry of entries) {
    try {
      await vrcgetUpgradeOne(
        bin,
        projectPath,
        entry.package_name,
        entry.newer_version,
        onLog
      );
      updated.push({ id: entry.package_name, version: entry.newer_version });
    } catch (e) {
      // 1件失敗しても残りは試す（どれが失敗したかは呼び出し元が画面に出す）
      const message = e instanceof Error ? e.message : String(e);
      onLog?.(`[失敗] ${entry.package_name}: ${message}`);
      failed.push({ id: entry.package_name, error: message });
    }
  }
  return { updated, failed, unresolved };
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
