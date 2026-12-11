import fs from "fs";
import { CodedError } from "../api-errors.js";
import path from "path";
import os from "os";
import {
  VrcgetMissingError,
  isVrcgetAvailable,
  vrcgetRepoAdd,
  vrcgetRepoRemove,
  vrcgetRepoUrls,
} from "./vrcget.js";
import type {
  VpmRegistry,
  RegistryConfig,
  RegistryEntry,
} from "./types.js";

// ---------------------------------------------------------------------------
// 組み込みレジストリ
// ---------------------------------------------------------------------------

export const BUILTIN_REGISTRIES: RegistryConfig[] = [
  {
    name: "VRChat Official",
    url: "https://packages.vrchat.com/official?download",
    builtin: true,
  },
  {
    name: "VRChat Curated",
    url: "https://packages.vrchat.com/curated?download",
    builtin: true,
  },
];

// ---------------------------------------------------------------------------
// 全レジストリ（組み込み + vrc-get/ALCOM の userRepos）
//
// **unibridge独自の写し（`~/.unibridge/vpm-registries.json`）は廃止した。**
// vrc-getが無い環境用のフォールバックとして残していたが、そこに書いても
// パッケージの解決には一切使われないので、「登録できたように見えて効かない」
// 表示を作るだけだった（2026-08-12にユーザーが決定。vrc-getは前提条件とし、
// 無ければ導入を促す）。
// ---------------------------------------------------------------------------

export function allRegistries(): RegistryConfig[] {
  return registryEntries().map(({ source: _source, ...rest }) => rest);
}

/**
 * 組み込みリポジトリの、vrc-getが持っているキャッシュファイル。
 *
 * `Repos/` には組み込み分（公式・Curated）も置いてあるが、
 * `settings.json` の `userRepos` には載っていないので `localPath` が付かない。
 * 付けないままだと unibridge だけがHTTPで取りに行くことになり、
 * **入れるのはvrc-getなのに、画面に出す中身だけ別経路**になる。
 *
 * ファイル名（`vrc-official.json`）はvrc-get側の都合なので、
 * **中の `repo.id` を読んで一致した時だけ**使う。合わなければ今までどおりHTTP。
 */
const BUILTIN_CACHE_FILES: Record<string, { file: string; repoId: string }> = {
  "https://packages.vrchat.com/official?download": {
    file: "vrc-official.json",
    repoId: "com.vrchat.repos.official",
  },
  "https://packages.vrchat.com/curated?download": {
    file: "vrc-curated.json",
    repoId: "com.vrchat.repos.curated",
  },
};

function builtinLocalPath(url: string): string | undefined {
  const hint = BUILTIN_CACHE_FILES[url];
  const settingsPath = findAlcomSettingsPath();
  if (!hint || !settingsPath) return undefined;

  const p = path.join(path.dirname(settingsPath), "Repos", hint.file);
  try {
    const raw = JSON.parse(fs.readFileSync(p, "utf-8")) as {
      repo?: { id?: string };
      id?: string;
    };
    const id = raw.repo?.id ?? raw.id;
    return id === hint.repoId ? p : undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// ALCOM/VCC のユーザーレポを取得する
//
// 設定ファイルの場所:
//   Windows ALCOM: %LocalAppData%\VRChatCreatorCompanion\settings.json
//   Windows VCC:   %AppData%\VRChatCreatorCompanion\settings.json  （旧）
//   Linux   ALCOM: .NETの SpecialFolder.LocalApplicationData は
//                  Linux では $XDG_DATA_HOME（既定 ~/.local/share）に解決される
//                  ため、そちら配下に設定ファイルが置かれる想定
//                  （gco実機での実在確認はまだできていない。無ければ
//                  syncAlcomRepos()は単に0件で返り、ユーザーレジストリ手動
//                  追加にフォールバックする）
//
// localPath があれば ALCOM がローカルにキャッシュしたファイルを使えるので
// ネットワーク取得より優先する
// ---------------------------------------------------------------------------

function findAlcomSettingsPath(): string | null {
  const candidates =
    os.platform() === "win32"
      ? [
          // ALCOM (Local)
          path.join(os.homedir(), "AppData", "Local", "VRChatCreatorCompanion", "settings.json"),
          // VCC 旧バージョン (Roaming)
          path.join(os.homedir(), "AppData", "Roaming", "VRChatCreatorCompanion", "settings.json"),
        ]
      : [
          path.join(
            process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share"),
            "VRChatCreatorCompanion",
            "settings.json",
          ),
          path.join(
            process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"),
            "VRChatCreatorCompanion",
            "settings.json",
          ),
        ];
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

type AlcomSettings = {
  userRepos?: Array<{
    name?: string;
    localPath?: string;
    url?: string;
    id?: string;
  }>;
};

export function loadVccUserRepos(): RegistryConfig[] {
  const settingsPath = findAlcomSettingsPath();
  if (!settingsPath) return [];

  try {
    const raw = JSON.parse(fs.readFileSync(settingsPath, "utf-8")) as AlcomSettings;

    return (raw.userRepos ?? [])
      .filter((r) => r.url)
      .map((r) => ({
        name: r.name ?? r.url!,
        url: r.url!,
        builtin: false,
        localPath: r.localPath,
      }));
  } catch {
    return [];
  }
}

/** ALCOM/VCC の settings.json の場所（設定パネルにそのまま出す） */
export function vccSettingsPath(): string | null {
  return findAlcomSettingsPath();
}

// ---------------------------------------------------------------------------
// 登録済みリポジトリの一覧と追加・削除
//
// **登録先は vrc-get 側（＝ALCOM/VCCと共有の settings.json）だけ。**
// 以前は `syncAlcomRepos()` で settings.json → `vpm-registries.json` に
// 一方向コピーし、追加は写しにしか書いていなかった。逆向きが無いので、
// **画面から足したリポジトリが vrc-get に伝わらず「未照合」が解消しない。**
// ---------------------------------------------------------------------------

/**
 * 全レジストリを、どこに登録されているかを添えて返す。
 *
 * 一覧の出どころは settings.json（`vrc-get repo export` ではなく直読み）。
 * localPath を持っているのはこちらなので、表示にもキャッシュ利用にも都合が良い。
 */
export function registryEntries(): RegistryEntry[] {
  const entries: RegistryEntry[] = BUILTIN_REGISTRIES.map((r) => ({
    ...r,
    localPath: builtinLocalPath(r.url),
    source: "builtin" as const,
  }));
  const seen = new Set(entries.map((r) => r.url));

  for (const repo of loadVccUserRepos()) {
    if (seen.has(repo.url)) continue;
    seen.add(repo.url);
    entries.push({ ...repo, source: "vrc-get" });
  }

  return entries;
}

/**
 * リポジトリを登録する（vrc-get 必須）。
 *
 * **vrc-getが無い時に自前の一覧へ足さない。** 足しても解決には使われないので、
 * 「登録できた」と見える表示を作るだけになる。前提が無いことをそのまま返す。
 */
export async function addRegistry(
  url: string,
  name: string | undefined,
  onLog?: (line: string) => void
): Promise<void> {
  if (!(await isVrcgetAvailable())) throw new VrcgetMissingError();

  if (registryEntries().some((r) => r.url === url)) {
    onLog?.("このリポジトリはすでに登録されています。");
    return;
  }

  await vrcgetRepoAdd(url, name, onLog);
  // 追加直後は新しいレジストリの中身をまだ読んでいない
  clearCache(url);
}

/** リポジトリの登録を解除する（vrc-get 必須） */
export async function removeRegistry(
  url: string,
  onLog?: (line: string) => void
): Promise<void> {
  if (!(await isVrcgetAvailable())) throw new VrcgetMissingError();

  const urls = await vrcgetRepoUrls();
  if (urls.includes(url)) await vrcgetRepoRemove(url, onLog);

  clearCache(url);
}

// ---------------------------------------------------------------------------
// レジストリ JSON の取得
//
// 優先順位:
//   1. localPath が存在する → ファイルから読む（即時・ネット不要）
//   2. インメモリキャッシュが有効 → キャッシュを返す
//   3. URL から fetch する
// ---------------------------------------------------------------------------

type CacheEntry = { data: VpmRegistry; fetchedAt: number; from: "cache" | "network" };
const cache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 分
/** ALCOM・vrc-get のキャッシュファイルを読んだ結果（ファイルの更新時刻と大きさが同じ間は使う） */
const fileCache = new Map<string, { mtimeMs: number; size: number; data: VpmRegistry }>();

export async function fetchRegistry(
  url: string,
  localPath?: string
): Promise<VpmRegistry> {
  return (await fetchRegistryDetailed(url, localPath)).data;
}

/**
 * 中身と一緒に**どこから読んだか**を返す。
 *
 * カタログはこれを画面に出す。`cache` は vrc-get が解決に使っているファイルなので、
 * 「入れることになるものと同じ中身を見ている」と言える。`network` はそうではない
 */
export async function fetchRegistryDetailed(
  url: string,
  localPath?: string
): Promise<{ data: VpmRegistry; from: "cache" | "network" }> {
  // 1. ALCOM ローカルキャッシュ
  // ALCOMのキャッシュファイルは生のレジストリJSON（HTTPで直接取得した時と同じ
  // { packages, name, ... } という平坦な形）を `{ repo: {...}, "vrc-get": {...} }`
  // でラップして保存している。ここを見落とすと`packages`が常にundefinedになり、
  // displayName等が一切引けなくなる（実機で発見したバグ）
  if (localPath && fs.existsSync(localPath)) {
    try {
      // ★ファイルが変わっていなければ、前に読んだものを使う（要求のたびに数MBになりうる
      //   JSON を同期で読んで解析していた）。vrc-get が更新すれば更新時刻が変わる
      const st = await fs.promises.stat(localPath);
      const seen = fileCache.get(localPath);
      if (seen && seen.mtimeMs === st.mtimeMs && seen.size === st.size) {
        return { data: seen.data, from: "cache" };
      }
      const raw = JSON.parse(await fs.promises.readFile(localPath, "utf-8")) as
        | VpmRegistry
        | { repo: VpmRegistry };
      const data = "repo" in raw ? raw.repo : raw;
      fileCache.set(localPath, { mtimeMs: st.mtimeMs, size: st.size, data });
      // インメモリキャッシュにも乗せておく
      cache.set(url, { data, fetchedAt: Date.now(), from: "cache" });
      return { data, from: "cache" };
    } catch {
      // 読み込み失敗は無視して URL フェッチへ
    }
  }

  // 2. インメモリキャッシュ
  const cached = cache.get(url);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return { data: cached.data, from: cached.from };
  }

  // 3. URL から fetch
  // packages.vrchat.com はUser-Agent無しのリクエストを403で拒否する
  // （実機で確認。curlでも再現した）。ブラウザ的なUser-Agentを付けると
  // 302リダイレクト経由で200が返る
  const res = await fetch(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": "unibridge/0.1 (+https://github.com/MoomA-0750/unibridge)",
    },
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    throw new CodedError("registry_fetch_failed", { status: res.status, url });
  }

  const data = (await res.json()) as VpmRegistry;
  cache.set(url, { data, fetchedAt: Date.now(), from: "network" });
  return { data, from: "network" };
}

export function clearCache(url?: string): void {
  if (url) cache.delete(url);
  else cache.clear();
}

/** メモリ上のレジストリキャッシュとファイルキャッシュの両方を消去する（インポート後など） */
export function clearAllCaches(): void {
  cache.clear();
  fileCache.clear();
}

// ---------------------------------------------------------------------------
// パッケージ一覧の正規化（最新バージョンを先頭に）
//
// **プレリリースは「最新」にしない。** `vrc-get install` は `--prerelease` を
// 付けない限り安定版を入れるので、プレリリースを最新として出すと
// **画面に出した版と実際に入る版が違う**ことになる。
//
// しかも `compareSemver` は数字以外を落とすので、`1.9.17-beta.1` と `1.9.17` は
// 同じ [1,9,17] になり、どちらが先に来るかは並びの運だった
// （実測: com.anatawa12.avatar-optimizer が 1.9.17-beta.1 と出ていた）。
// ---------------------------------------------------------------------------

/** プレリリース（`1.2.0-beta.1`）と、配布取り下げ（yanked）を除いた版 */
function stableVersions(pkg: VpmRegistry["packages"][string]): string[] {
  return Object.entries(pkg.versions)
    .filter(([version, info]) => !version.includes("-") && !info.yanked)
    .map(([version]) => version)
    .sort((a, b) => compareSemver(b, a));
}

/**
 * 安定版の最新。**1つも無ければ `null`。**
 *
 * 「0.0.0」のような作り物を返すと、そのまま画面に出て嘘になる
 * （安定版が無いパッケージは実在する: dev.hai-vr.lightbox-viewer-urp ほか）。
 */
export function latestStableVersion(
  pkg: VpmRegistry["packages"][string]
): string | null {
  return stableVersions(pkg)[0] ?? null;
}

/**
 * 表示名などを引くための代表バージョン。
 * 安定版があればそれ、無ければ持っている中でいちばん新しいもの。
 */
export function latestVersion(pkg: VpmRegistry["packages"][string]): string {
  const stable = latestStableVersion(pkg);
  if (stable) return stable;
  const all = Object.keys(pkg.versions).sort((a, b) => compareSemver(b, a));
  return all[0] ?? "0.0.0";
}

/** 簡易 semver 比較（major.minor.patch のみ対応）。a が新しければ正 */
export function compareSemver(a: string, b: string): number {
  const parse = (v: string) =>
    v.replace(/[^0-9.]/g, "").split(".").map(Number);
  const [aMaj = 0, aMin = 0, aPat = 0] = parse(a);
  const [bMaj = 0, bMin = 0, bPat = 0] = parse(b);
  return aMaj !== bMaj
    ? aMaj - bMaj
    : aMin !== bMin
    ? aMin - bMin
    : aPat - bPat;
}
