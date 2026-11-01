import { UiError, type MessageKey, type MessageParams } from "./i18n";
/**
 * 保存したレイアウトを当てる前の確認と、「今どれを使っているか」の記録。
 *
 * **どれを使っているかは端末ごと（localStorage）。** レイアウトそのものは
 * backendに置く（誰の端末から見ても同じものが呼べる）が、
 * 「このスマホでは畳んだ方を使っている」は端末の話なので混ぜない（Q14 / Q16）。
 */

import type { LayoutScope } from "./types";

const APPLIED_KEY_PREFIX = "unibridge-layout-";

function appliedKey(scope: LayoutScope): string {
  return `${APPLIED_KEY_PREFIX}${scope}`;
}

/** 最後に当てたレイアウトのID（無ければ null） */
export function readAppliedLayoutId(scope: LayoutScope): string | null {
  try {
    return localStorage.getItem(appliedKey(scope));
  } catch {
    // プライベートモード等では読むだけで例外になる。既定のレイアウトで続ける
    return null;
  }
}

/** `null` で「初期レイアウトに戻した」を記録する */
export function writeAppliedLayoutId(scope: LayoutScope, id: string | null): void {
  try {
    if (id === null) localStorage.removeItem(appliedKey(scope));
    else localStorage.setItem(appliedKey(scope), id);
  } catch {
    // 覚えられなくても今の表示は変わっている。次のリロードで既定に戻るだけ
  }
}

/**
 * そのレイアウトに含まれるパネルの種類を返す。**形が読めなければ null。**
 *
 * dockviewの `fromJSON` は知らない `contentComponent` で例外を投げうる
 * （dockview自身のコメントにも "may fail due to corrupted external state" とある）。
 * 当ててから壊れるより、当てる前に断る。
 */
/** 並びの木に、パネルが1枚も無い枠（leaf）があるか */
function hasEmptyGroup(node: unknown): boolean {
  if (typeof node !== "object" || node === null) return false;
  const n = node as { type?: unknown; data?: unknown };
  if (n.type === "leaf") {
    const views = (n.data as { views?: unknown } | undefined)?.views;
    return Array.isArray(views) && views.length === 0;
  }
  return Array.isArray(n.data) && n.data.some(hasEmptyGroup);
}

export function layoutPanelTypes(grid: unknown): string[] | null {
  if (typeof grid !== "object" || grid === null) return null;
  const panels = (grid as { panels?: unknown }).panels;
  if (typeof panels !== "object" || panels === null) return null;

  const types: string[] = [];
  for (const panel of Object.values(panels as Record<string, unknown>)) {
    if (typeof panel !== "object" || panel === null) return null;
    const component = (panel as { contentComponent?: unknown }).contentComponent;
    if (typeof component !== "string") return null;
    if (!types.includes(component)) types.push(component);
  }
  return types;
}

/**
 * この画面で当てられるか。**当てられない理由をそのまま画面に出す**ための文字列を返す
 * （当てられるなら null）。
 */
/**
 * 断る理由。**文言ではなくキーと値で返す。**
 *
 * ここは表示する場所から遠い（dockviewのコールバックの中）ので、
 * 文字列にしてしまうと訳せる場所が無くなる。
 */
/**
 * 当てられなかったこと。**訳す前のキーのまま運ぶ。**
 * 投げる場所（dockviewのコールバック）と出す場所（メニュー）が離れている
 */
export class LayoutApplyError extends UiError {
  constructor(key: MessageKey, params?: MessageParams) {
    super(key, params);
    this.name = "LayoutApplyError";
  }
}

export type LayoutReject = {
  key: MessageKey;
  params?: MessageParams;
};

export function layoutRejectReason(
  grid: unknown,
  known: readonly string[],
): LayoutReject | null {
  const types = layoutPanelTypes(grid);
  if (types === null) return { key: "layout.reject.unreadable" };
  if (types.length === 0) return { key: "layout.reject.empty" };
  // 中身の無い枠が残っている並び（片付けの途中で覚えたもの）は当てない。当てると枠だけが出る
  if (hasEmptyGroup((grid as { grid?: { root?: unknown } }).grid?.root)) return { key: "layout.reject.empty" };

  const unknownTypes = types.filter((t) => !known.includes(t));
  if (unknownTypes.length > 0) {
    return {
      key: "layout.reject.unknown_panels",
      params: { types: unknownTypes.join(", ") },
    };
  }
  return null;
}

/**
 * 今の並びを自動で覚えておく（Unity と同じく、読み直しても前の並びのまま）。
 *
 * **端末ごと・幅の区分ごと（PC の幅とスマホの幅）。** 区分をまたぐと別の並びを使う
 * （スマホの縦並びを PC に持ち込まない）。保存したレイアウト（backend）とは別物で、
 * 名前を付けて残したいときは今までどおり「レイアウト」から保存する
 */
function autoKey(scope: LayoutScope, narrow: boolean): string {
  return `${APPLIED_KEY_PREFIX}${scope}-auto-${narrow ? "narrow" : "wide"}`;
}

export function readAutoLayout(scope: LayoutScope, narrow: boolean): unknown | null {
  try {
    const raw = localStorage.getItem(autoKey(scope, narrow));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function writeAutoLayout(scope: LayoutScope, narrow: boolean, grid: unknown | null): void {
  try {
    if (grid === null) localStorage.removeItem(autoKey(scope, narrow));
    else localStorage.setItem(autoKey(scope, narrow), JSON.stringify(grid));
  } catch {
    // 覚えられなくても今の表示は変わらない。次の読み直しで既定に戻るだけ
  }
}
