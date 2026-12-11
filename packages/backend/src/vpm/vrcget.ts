import { execFile } from "child_process";
import { CodedError } from "../api-errors.js";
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
// **vrc-get は前提条件（必須）。** パッケージの解決（更新可否の判定・
// インストール・更新）も、リポジトリの登録先も vrc-get 側にしかない。
// 無い時に unibridge が自前で代わりを務めると、
//   - リポジトリを足しても解決には効かない（自前ファイルにしか書けない）
//   - 「更新可能◯件」がHTTP比較の別物になる（依存解決をしていない）
// という、**画面の表示が嘘になる**状態しか作れない（2026-08-12にユーザーが決定）。
// 見つからない時は代わりを務めず、導入を促す。
//
// インストール方法:
//   cargo install vrc-get
//   または GitHub Releases からバイナリを取得して PATH に置く
// ---------------------------------------------------------------------------

/**
 * 導入の案内。
 *
 * **画面に出るのはfrontendが持つ案内**（`VrcgetRequired.tsx`）で、これはAPIの
 * 応答に載るだけ（S9で英語にした。backendは日本語を持たない）。
 */
export const VRCGET_INSTALL_HINT =
  "Install it with `cargo install vrc-get`, or put a binary from " +
  "https://github.com/vrc-get/vrc-get/releases on your PATH (or in ~/.cargo/bin/).";

/**
 * vrc-get が見つからないこと。
 *
 * ルータ側でこれを見て 409 を返す。「操作に失敗した」ではなく
 * 「前提が揃っていない」なので、失敗の理由としてではなく導入の案内として出す。
 */
export class VrcgetMissingError extends CodedError {
  constructor() {
    super("vrcget_missing", { hint: VRCGET_INSTALL_HINT });
    this.name = "VrcgetMissingError";
  }
}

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

/**
 * 探索結果を捨てて、次の呼び出しで探し直させる。
 *
 * **導入を促す以上、入れた直後に効くようにする。** 結果を握ったままだと
 * 「入れたのに見つからない」ままbackendの再起動を強いることになる
 * （画面の「再確認」ボタンがここを叩く）。
 */
export function resetVrcgetCache(): void {
  _vrcgetPath = undefined;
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
  if (!bin) throw new VrcgetMissingError();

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

/** VPM のパッケージ名（com.vrchat.avatars など）と版（1.2.3・1.2.3-beta.1・>=1.0 など） */
export const VPM_PACKAGE_ID = /^[a-z0-9][a-z0-9._-]*$/i;
export const VPM_VERSION = /^[0-9A-Za-z.+<>=^~*| -]+$/;

/**
 * ★ 2026-11-15: 名前・版を確かめずに vrc-get の引数に入れていた。`-` で始まる値がオプションとして読まれる
 */
function assertPackageArgs(packageId: string, version?: string): void {
  if (!VPM_PACKAGE_ID.test(packageId)) throw new Error(`Invalid package id: ${JSON.stringify(packageId)}`);
  if (version !== undefined && (!VPM_VERSION.test(version) || version.trimStart().startsWith("-"))) {
    throw new Error(`Invalid version: ${JSON.stringify(version)}`);
  }
}

/** パッケージをインストールする */
export async function vrcgetInstall(
  projectPath: string,
  packageId: string,
  version?: string,
  onLog?: (line: string) => void
): Promise<void> {
  assertPackageArgs(packageId, version);
  const bin = await findVrcget();
  if (!bin) throw new VrcgetMissingError();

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
  assertPackageArgs(packageId);
  const bin = await findVrcget();
  if (!bin) throw new VrcgetMissingError();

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
  assertPackageArgs(packageId, version);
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
  if (!bin) throw new VrcgetMissingError();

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

  // **1件更新すると、その依存として他のパッケージも一緒に上がる。**
  // 上がりきったものを名指しで更新しようとすると vrc-get は「nothing to do」と
  // 言って非ゼロで終わるため、素直にループすると**成功したものを失敗と報告する**
  // （実測: modular-avatar 1.18.1 の更新で ndmf 1.14.4 も上がり、その後の
  // ndmf の名指し更新が失敗扱いになった）。1件終わるごとに残りを引き直す。
  const remaining = new Map(
    entries.map((e) => [e.package_name, e.newer_version] as const)
  );

  while (remaining.size > 0) {
    const [packageId, version] = remaining.entries().next().value!;
    remaining.delete(packageId);

    try {
      await vrcgetUpgradeOne(bin, projectPath, packageId, version, onLog);
      updated.push({ id: packageId, version });
    } catch (e) {
      // 1件失敗しても残りは試す（どれが失敗したかは呼び出し元が画面に出す）
      const message = e instanceof Error ? e.message : String(e);
      onLog?.(`[失敗] ${packageId}: ${message}`);
      failed.push({ id: packageId, error: message });
      continue;
    }

    if (remaining.size === 0) break;

    // 依存として一緒に上がったものを残りから外す。
    // 判定はメッセージの文面ではなく outdated の引き直しで行う（文面は変わりうる）
    const { entries: stillOutdated } = await vrcgetOutdated(projectPath);
    const stillOutdatedIds = new Set(stillOutdated.map((e) => e.package_name));
    for (const [id, ver] of [...remaining]) {
      if (!stillOutdatedIds.has(id)) {
        remaining.delete(id);
        updated.push({ id, version: ver });
        onLog?.(`${id} も ${packageId} の依存パッケージとして更新されました`);
      }
    }
  }

  return { updated, failed, unresolved };
}

// ---------------------------------------------------------------------------
// リポジトリ（レジストリ）の登録
//
// **ここがunibridgeの「登録済みリポジトリ」の正。**
// パッケージの解決（outdated / install / upgrade）をしているのは vrc-get で、
// vrc-get は自分の設定（ALCOM/VCCと共有の settings.json）しか見ない。
// かつてunibridgeが持っていた自前の一覧（`~/.unibridge/vpm-registries.json`）は、
// そこに足しても**「未照合」が解消しない**ので廃止した（登録先はここだけ）。
// ---------------------------------------------------------------------------

/** `vrc-get repo add` がタイムアウトした（適用されたか不明として報告するため区別する） */
export class VrcgetTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`vrc-get repo add timed out after ${Math.round(timeoutMs / 1000)}s`);
    this.name = "VrcgetTimeoutError";
  }
}

/**
 * `vrc-get repo <args>` を実行し、出力を1行ずつ流す。
 * timeoutMs を指定した場合、超過時にプロセスを終了して VrcgetTimeoutError を投げる
 */
function runRepoCommand(
  bin: string,
  args: string[],
  onLog?: (line: string) => void,
  timeoutMs?: number,
): Promise<void> {
  onLog?.(`[vrc-get] ${bin} ${args.join(" ")}`);
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const proc = execFile(bin, args, (err) => {
      if (timer) clearTimeout(timer);
      if (settled) return;
      settled = true;
      if (err) reject(new Error(err.message));
      else resolve();
    });
    if (timeoutMs && timeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          proc.kill("SIGKILL");
        } catch {
          // 既に終了している
        }
        reject(new VrcgetTimeoutError(timeoutMs));
      }, timeoutMs);
    }
    for (const s of [proc.stdout, proc.stderr]) {
      s?.on("data", (chunk: Buffer) => {
        for (const line of chunk.toString().split(/\r?\n/)) {
          if (line.trim()) onLog?.(line);
        }
      });
    }
  });
}

/** VPM リポジトリの URL・名前を CLI 引数として安全な形に絞る（先頭 `-` や制御文字、file: 等を拒否） */
export function assertSafeRepoArgs(url: string, name?: string): void {
  const trimmedUrl = url.trim();
  if (!trimmedUrl || trimmedUrl.startsWith("-") || /[\s\x00-\x1f\x7f]/.test(trimmedUrl)) {
    throw new CodedError("migration_invalid_repo_url", { url });
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmedUrl);
  } catch {
    throw new CodedError("migration_invalid_repo_url", { url });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new CodedError("migration_invalid_repo_url", { url });
  }
  if (name !== undefined) {
    const trimmedName = name.trim();
    if (trimmedName.startsWith("-") || /[\x00-\x1f\x7f]/.test(trimmedName)) {
      throw new CodedError("migration_invalid_repo_url", { url: trimmedName });
    }
  }
}

/**
 * リポジトリを登録する。
 * **ネットワーク取得を伴う**（vrc-getがレジストリJSONを取りに行って検証する）ので、
 * URLが間違っていればここで失敗する＝画面に出せる。
 */
export async function vrcgetRepoAdd(
  url: string,
  name: string | undefined,
  onLog?: (line: string) => void,
  timeoutMs = 30_000,
): Promise<void> {
  assertSafeRepoArgs(url, name);
  const bin = await findVrcget();
  if (!bin) throw new VrcgetMissingError();
  const args = ["repo", "add", url.trim()];
  if (name?.trim()) args.push(name.trim());
  await runRepoCommand(bin, args, onLog, timeoutMs);
}

/** リポジトリの登録を解除する（URLで指定。名前やidと違って一意） */
export async function vrcgetRepoRemove(
  url: string,
  onLog?: (line: string) => void
): Promise<void> {
  const bin = await findVrcget();
  if (!bin) throw new VrcgetMissingError();
  await runRepoCommand(bin, ["repo", "remove", "--url", url], onLog);
}

/**
 * vrc-get が知っているユーザーリポジトリのURL一覧。
 *
 * `repo list` の `<id>: <name> (from <url>)` ではなく `repo export` を読む。
 * **exportはURLを1行ずつ出すだけ**なので、表示文面が変わっても壊れない。
 * `--offline` を付けるのは、一覧を見るだけでネットワークを待たされないため。
 */
export async function vrcgetRepoUrls(): Promise<string[]> {
  const bin = await findVrcget();
  if (!bin) return [];
  try {
    const { stdout } = await execFileAsync(bin, ["repo", "export", "--offline"]);
    return stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
  } catch {
    // 一覧が取れないことと「1件も登録が無い」ことは違う。
    // ここで空配列を返すと後者に化けるので、呼び出し元が区別できるよう投げる
    throw new CodedError("vrcget_repo_list_failed");
  }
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
  if (!bin) throw new VrcgetMissingError();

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
