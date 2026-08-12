import fs from "fs";
import path from "path";
import os from "os";
import { config } from "../config.js";
import {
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
// ユーザー設定レジストリ（~/.unibridge/vpm-registries.json）
// ---------------------------------------------------------------------------

function registriesFilePath(): string {
  return config.vpmRegistriesFile;
}

export function loadUserRegistries(): RegistryConfig[] {
  try {
    const raw = fs.readFileSync(registriesFilePath(), "utf-8");
    return JSON.parse(raw) as RegistryConfig[];
  } catch {
    return [];
  }
}

export function saveUserRegistries(registries: RegistryConfig[]): void {
  // 置き場が ~/.unibridge に移ったので、親が無いことがある
  fs.mkdirSync(path.dirname(registriesFilePath()), { recursive: true });
  fs.writeFileSync(registriesFilePath(), JSON.stringify(registries, null, 2));
}

/** 全レジストリ（組み込み + vrc-get/ALCOM の userRepos + unibridge独自の写し） */
export function allRegistries(): RegistryConfig[] {
  return registryEntries().map(({ source: _source, ...rest }) => rest);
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
// **正は vrc-get 側（＝ALCOM/VCCと共有の settings.json）。**
// 以前は `syncAlcomRepos()` で settings.json → `vpm-registries.json` に
// 一方向コピーし、追加は写しにしか書いていなかった。逆向きが無いので、
// **画面から足したリポジトリが vrc-get に伝わらず「未照合」が解消しない。**
// 写しは vrc-get が無い環境のフォールバックとしてのみ残す。
// ---------------------------------------------------------------------------

/**
 * 全レジストリを、どこに登録されているかを添えて返す。
 *
 * 同じURLが両方にある場合は settings.json 側（`vrc-get`）を採る。
 * localPath を持っているのはそちらなので、表示にもキャッシュ利用にも都合が良い。
 */
export function registryEntries(): RegistryEntry[] {
  const entries: RegistryEntry[] = BUILTIN_REGISTRIES.map((r) => ({
    ...r,
    source: "builtin" as const,
  }));
  const seen = new Set(entries.map((r) => r.url));

  for (const repo of loadVccUserRepos()) {
    if (seen.has(repo.url)) continue;
    seen.add(repo.url);
    entries.push({ ...repo, source: "vrc-get" });
  }

  for (const repo of loadUserRegistries()) {
    if (seen.has(repo.url)) continue;
    seen.add(repo.url);
    entries.push({ ...repo, source: "unibridge-only" });
  }

  return entries;
}

/**
 * リポジトリを登録する。
 *
 * vrc-get があれば vrc-get に登録する（**解決に使われるのはこちらだけ**）。
 * 無い環境では写しに書いて、HTTP比較のフォールバック経路で使えるようにする。
 */
export async function addRegistry(
  url: string,
  name: string | undefined,
  onLog?: (line: string) => void
): Promise<void> {
  if (registryEntries().some((r) => r.url === url)) {
    onLog?.("このリポジトリはすでに登録されています。");
    return;
  }

  if (await isVrcgetAvailable()) {
    await vrcgetRepoAdd(url, name, onLog);
    // 追加直後は新しいレジストリの中身をまだ読んでいない
    clearCache(url);
    return;
  }

  onLog?.(
    "vrc-get が見つからないため、unibridge の一覧にのみ追加します" +
      "（この状態ではパッケージの更新可否の判定には使われません）。"
  );
  saveUserRegistries([
    ...loadUserRegistries(),
    { name: name ?? url, url, builtin: false },
  ]);
}

/**
 * リポジトリの登録を解除する。
 * **両方から消す。** 片方に残っていると、一覧から消えたのに解決には使われ続ける
 * （またはその逆）という説明のつかない状態になる。
 */
export async function removeRegistry(
  url: string,
  onLog?: (line: string) => void
): Promise<void> {
  if (await isVrcgetAvailable()) {
    const urls = await vrcgetRepoUrls();
    if (urls.includes(url)) await vrcgetRepoRemove(url, onLog);
  }

  const kept = loadUserRegistries().filter((r) => r.url !== url);
  if (kept.length !== loadUserRegistries().length) saveUserRegistries(kept);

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

type CacheEntry = { data: VpmRegistry; fetchedAt: number };
const cache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 分

export async function fetchRegistry(
  url: string,
  localPath?: string
): Promise<VpmRegistry> {
  // 1. ALCOM ローカルキャッシュ
  // ALCOMのキャッシュファイルは生のレジストリJSON（HTTPで直接取得した時と同じ
  // { packages, name, ... } という平坦な形）を `{ repo: {...}, "vrc-get": {...} }`
  // でラップして保存している。ここを見落とすと`packages`が常にundefinedになり、
  // displayName等が一切引けなくなる（実機で発見したバグ）
  if (localPath && fs.existsSync(localPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(localPath, "utf-8")) as
        | VpmRegistry
        | { repo: VpmRegistry };
      const data = "repo" in raw ? raw.repo : raw;
      // インメモリキャッシュにも乗せておく
      cache.set(url, { data, fetchedAt: Date.now() });
      return data;
    } catch {
      // 読み込み失敗は無視して URL フェッチへ
    }
  }

  // 2. インメモリキャッシュ
  const cached = cache.get(url);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.data;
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
    throw new Error(`レジストリ取得失敗 (${res.status}): ${url}`);
  }

  const data = (await res.json()) as VpmRegistry;
  cache.set(url, { data, fetchedAt: Date.now() });
  return data;
}

export function clearCache(url?: string): void {
  if (url) cache.delete(url);
  else cache.clear();
}

// ---------------------------------------------------------------------------
// パッケージ一覧の正規化（最新バージョンを先頭に）
// ---------------------------------------------------------------------------

export function latestVersion(pkg: VpmRegistry["packages"][string]): string {
  const versions = Object.keys(pkg.versions).sort((a, b) =>
    compareSemver(b, a)
  );
  return versions[0] ?? "0.0.0";
}

/** 簡易 semver 比較（major.minor.patch のみ対応） */
function compareSemver(a: string, b: string): number {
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
