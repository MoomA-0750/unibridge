import fs from "fs";
import { CodedError, type ApiErrorCode, type ApiErrorParams } from "../api-errors.js";
import path from "path";
import { config } from "../config.js";
import { reportLog } from "../logs/bus.js";

// ---------------------------------------------------------------------------
// 保存したレイアウト（パネルの並び）の置き場。
//
// **中身（`grid`）はbackendでは解釈しない。** dockviewの `toJSON()` を
// そのまま預かって、そのまま返すだけ。並びの意味を知っているのはfrontendだけで、
// backendが形を解釈し始めると、dockviewの版が上がるたびに両方を直す羽目になる。
//
// 置き場は `~/.unibridge/layouts.json`（2026-08-12のQ14）。
// テーマは端末ごと（localStorage）にしたが、あれは端末の好み。
// レイアウトは**ユーザーが手で組んだもの**なので、ブラウザのデータを消したら
// 消える場所には置かない。
// ---------------------------------------------------------------------------

/** どの画面のレイアウトか。管理画面とUnity画面ではパネルの種類が違う（Q6） */
export type LayoutScope = "manage" | "editor";

export const LAYOUT_SCOPES: LayoutScope[] = ["manage", "editor"];

export type SavedLayout = {
  id: string;
  name: string;
  scope: LayoutScope;
  /** 保存した時刻（ISO文字列） */
  savedAt: string;
  /**
   * 保存した時の画面幅。**表示用**（スマホで保存したものをPCで呼ぶ時の判断材料）で、
   * 動作は変えない。取れなかった場合は null（0件と分からないを混ぜないのと同じ）
   */
  savedWidth: number | null;
  /** dockviewの `toJSON()` そのまま */
  grid: unknown;
};

type Store = { layouts: SavedLayout[] };

/** 1つのレイアウトの上限。dockviewの`toJSON`は実測で数KBなので、事故の歯止め */
const MAX_GRID_BYTES = 512 * 1024;
/** 保存できる数（画面ごと） */
const MAX_PER_SCOPE = 50;
/** 名前の長さ */
const MAX_NAME_LENGTH = 60;

/** 呼び出し側がHTTPステータスに直せるように、理由を型で持つ */
export class LayoutStoreError extends CodedError {
  constructor(
    readonly kind: "invalid" | "notFound" | "conflict",
    code: ApiErrorCode,
    params?: ApiErrorParams
  ) {
    super(code, params);
    this.name = "LayoutStoreError";
  }
}

function storePath(): string {
  return path.join(config.configDir, "layouts.json");
}

export function layoutsFilePath(): string {
  return storePath();
}

export function isLayoutScope(v: unknown): v is LayoutScope {
  return v === "manage" || v === "editor";
}

/**
 * 読み込む。
 *
 * **壊れていても空として扱い、ファイルは消さない。** 手で直せる可能性を
 * 残すため（消してしまうと、ユーザーが組んだ並びが黙って消える）。
 */
function load(): Store {
  let raw: string;
  try {
    raw = fs.readFileSync(storePath(), "utf-8");
  } catch {
    // 無いのが普通の状態（まだ1つも保存していない）
    return { layouts: [] };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<Store>;
    const layouts = Array.isArray(parsed.layouts) ? parsed.layouts : [];
    return { layouts: layouts.filter(isUsable) };
  } catch (e) {
    reportLog(
      "system",
      `[Layouts] ${storePath()} を読めませんでした（保存したレイアウトは一覧に出ません）: ${e}`,
      "error"
    );
    return { layouts: [] };
  }
}

/** 一覧に出してよい形かどうか。当てられないものを画面に並べない */
function isUsable(v: unknown): v is SavedLayout {
  if (typeof v !== "object" || v === null) return false;
  const l = v as Partial<SavedLayout>;
  return (
    typeof l.id === "string" &&
    typeof l.name === "string" &&
    isLayoutScope(l.scope) &&
    typeof l.grid === "object" &&
    l.grid !== null
  );
}

/**
 * 書き込む。**失敗したら投げる。**
 * 呼び出し側が「保存しました」と言えるのは、これが返ってきた時だけ。
 */
function save(store: Store): void {
  const file = storePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // 書きかけのファイルを残さない（途中で落ちても前の内容が生きている）
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), "utf-8");
  fs.renameSync(tmp, file);
}

function newId(existing: SavedLayout[]): string {
  for (;;) {
    const id = `l-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    if (!existing.some((l) => l.id === id)) return id;
  }
}

function normalizeName(raw: unknown): string {
  const name = typeof raw === "string" ? raw.trim() : "";
  if (name === "") {
    throw new LayoutStoreError("invalid", "layout_name_required");
  }
  if (name.length > MAX_NAME_LENGTH) {
    throw new LayoutStoreError("invalid", "layout_name_too_long", {
      max: MAX_NAME_LENGTH,
    });
  }
  return name;
}

function checkGrid(grid: unknown): void {
  if (typeof grid !== "object" || grid === null) {
    throw new LayoutStoreError("invalid", "layout_empty");
  }
  const size = Buffer.byteLength(JSON.stringify(grid), "utf-8");
  if (size > MAX_GRID_BYTES) {
    throw new LayoutStoreError("invalid", "layout_too_large", {
      kb: Math.round(size / 1024),
    });
  }
}

function normalizeWidth(raw: unknown): number | null {
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0
    ? Math.round(raw)
    : null;
}

/** その画面で保存したものだけを、新しい順で返す */
export function listLayouts(scope: LayoutScope): SavedLayout[] {
  return load()
    .layouts.filter((l) => l.scope === scope)
    .sort((a, b) => (a.savedAt < b.savedAt ? 1 : -1));
}

export function createLayout(input: {
  name: unknown;
  scope: LayoutScope;
  savedWidth: unknown;
  grid: unknown;
}): SavedLayout {
  const name = normalizeName(input.name);
  checkGrid(input.grid);

  const store = load();
  const sameScope = store.layouts.filter((l) => l.scope === input.scope);
  if (sameScope.some((l) => l.name === name)) {
    throw new LayoutStoreError("conflict", "layout_duplicate_advice", { name });
  }
  if (sameScope.length >= MAX_PER_SCOPE) {
    throw new LayoutStoreError("invalid", "layout_limit", { max: MAX_PER_SCOPE });
  }

  const layout: SavedLayout = {
    id: newId(store.layouts),
    name,
    scope: input.scope,
    savedAt: new Date().toISOString(),
    savedWidth: normalizeWidth(input.savedWidth),
    grid: input.grid,
  };
  store.layouts.push(layout);
  save(store);
  return layout;
}

/**
 * 上書き保存。**ユーザーが押した時だけ呼ばれる**（2026-08-12のQ15 / 元メモp.18）。
 * 呼び出し中のレイアウトを勝手に書き換える経路は作らない。
 */
export function updateLayout(
  id: string,
  input: { name?: unknown; savedWidth: unknown; grid: unknown }
): SavedLayout {
  checkGrid(input.grid);

  const store = load();
  const target = store.layouts.find((l) => l.id === id);
  if (!target) {
    throw new LayoutStoreError("notFound", "layout_not_found");
  }

  if (input.name !== undefined) {
    const name = normalizeName(input.name);
    if (
      store.layouts.some(
        (l) => l.id !== id && l.scope === target.scope && l.name === name
      )
    ) {
      throw new LayoutStoreError("conflict", "layout_duplicate", { name });
    }
    target.name = name;
  }
  target.grid = input.grid;
  target.savedWidth = normalizeWidth(input.savedWidth);
  target.savedAt = new Date().toISOString();
  save(store);
  return target;
}

export function deleteLayout(id: string): void {
  const store = load();
  const rest = store.layouts.filter((l) => l.id !== id);
  if (rest.length === store.layouts.length) {
    throw new LayoutStoreError("notFound", "layout_not_found");
  }
  save({ layouts: rest });
}
