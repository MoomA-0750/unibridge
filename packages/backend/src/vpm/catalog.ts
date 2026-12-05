import {
  registryEntries,
  fetchRegistryDetailed,
  latestStableVersion,
  compareSemver,
} from "./registry.js";
import { installedPackages } from "./manifest.js";
import type { CatalogPackage, CatalogRegistryStatus } from "./types.js";

// ---------------------------------------------------------------------------
// カタログ = 登録済みリポジトリの中にある「入れられるもの」の一覧。
//
// 材料は **vrc-getが解決に使っているレジストリJSON**（`Repos/*.json`）。
// 入れるのはvrc-getなので、vrc-getが持っている中身をそのまま出す。
// unibridgeが別経路（HTTP）で取り直した中身を並べると、
// **画面に出したものと実際に入るものが食い違う**（S4aで廃止したHTTP比較と同じ形）。
//
// ここでは**更新可否を言わない。** 版の比較は `vrc-get outdated` の仕事で、
// カタログはJSONを読んでいるだけ。入っているかどうか（manifest）と、
// 入れることになる版（安定版の最新）だけを返す。
// ---------------------------------------------------------------------------

export type Catalog = {
  packages: CatalogPackage[];
  registries: CatalogRegistryStatus[];
};

export async function buildCatalog(projectPath: string): Promise<Catalog> {
  const installed = installedPackages(projectPath);
  const entries = registryEntries();

  const results = await Promise.all(
    entries.map(async (reg): Promise<{ status: CatalogRegistryStatus; packages: CatalogPackage[] }> => {
      try {
        const { data, from } = await fetchRegistryDetailed(reg.url, reg.localPath);
        const packages = Object.entries(data.packages ?? {}).map(([id, pkg]) =>
          toCatalogPackage(id, pkg, reg.name, reg.url, installed)
        );
        return {
          status: {
            url: reg.url,
            name: reg.name,
            source: reg.source,
            packageCount: packages.length,
            from,
          },
          packages,
        };
      } catch (e) {
        // **読めなかったリポジトリを0件にしない。**
        // 「そのリポジトリには何も無い」と「中身が分からない」は別物で、
        // 混ぜると探しているものが見つからない理由が画面から消える
        return {
          status: {
            url: reg.url,
            name: reg.name,
            source: reg.source,
            packageCount: null,
            from: "network",
            // undiciの `fetch failed` だけを画面に出しても何も分からない。
            // 生の理由は残しつつ、何ができなかったのかを足す
            error: describeFetchError(e, reg.url),
            ...(isFetchFailed(e) ? { errorCode: "fetch_failed" as const } : {}),
          },
          packages: [],
        };
      }
    })
  );

  // 同じパッケージが複数のリポジトリに載っていることがある
  // （実機: nadena.dev.ndmf が bd_ と anatawa12 の両方にある）。
  // **版が高い方を残す。** VPMの解決は全リポジトリを合わせた中から
  // いちばん高い版を選ぶので、低い方の版を出すと入る版と食い違う。
  // 行を2つ並べても「どちらが入るのか」には画面から答えられない
  const byId = new Map<string, CatalogPackage>();
  for (const { packages: pkgs } of results) {
    for (const pkg of pkgs) {
      const seen = byId.get(pkg.id);
      if (!seen || isNewer(pkg.version, seen.version)) byId.set(pkg.id, pkg);
    }
  }

  const packages = [...byId.values()].sort((a, b) =>
    a.displayName.localeCompare(b.displayName, "ja")
  );

  return { packages, registries: results.map((r) => r.status) };
}

function toCatalogPackage(
  id: string,
  pkg: Parameters<typeof latestStableVersion>[0],
  registryName: string,
  registryUrl: string,
  installed: Map<string, string>
): CatalogPackage {
  // 安定版が無いパッケージは実在する（dev.hai-vr.lightbox-viewer-urp ほか）。
  // `vrc-get install` は `--prerelease` を付けない限り入れられないので、
  // **入れられないことを理由付きで出す**（一覧から消すと、リポジトリに
  // 存在しないのと見分けが付かなくなる）
  const version = latestStableVersion(pkg);
  const info = pkg.versions[version ?? ""] ?? newestAny(pkg);
  const installedVersion = installed.get(id);

  return {
    id,
    displayName: info?.displayName ?? id,
    description: info?.description,
    version,
    unity: info?.unity,
    registryUrl,
    registryName,
    installed: installedVersion !== undefined,
    ...(installedVersion !== undefined ? { installedVersion } : {}),
    installable: version !== null,
    ...(version === null
      ? { reason: "This package only has pre-release versions, so it can't be installed from here.", reasonCode: "prerelease_only" as const }
      : {}),
  };
}

function isFetchFailed(e: unknown): boolean {
  return (e instanceof Error ? e.message : String(e)) === "fetch failed";
}

/** 英語の本文（画面は errorCode があれば訳す） */
function describeFetchError(e: unknown, url: string): string {
  return isFetchFailed(e)
    ? `Could not fetch ${url} (check your network connection and the URL)`
    : e instanceof Error ? e.message : String(e);
}

/** 安定版を持っている方を優先し、どちらも持っていれば高い方 */
function isNewer(a: string | null, b: string | null): boolean {
  if (a === null) return false;
  if (b === null) return true;
  return compareSemver(a, b) > 0;
}

/** 表示名や説明だけでも出すための、版を問わないいちばん新しい情報 */
function newestAny(pkg: Parameters<typeof latestStableVersion>[0]) {
  const versions = Object.values(pkg.versions);
  return versions[versions.length - 1];
}
