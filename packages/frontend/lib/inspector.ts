/**
 * Inspectorの値まわり（描画を含まない部分）。
 *
 * **Inspectorを独立したパネルに出したので、置き場が要る。**
 * `validateEdits` は保存する側（`HierarchyContext`）が呼び、
 * `AXIS_LABELS` や `splitAxes` は描く側（`InspectorPanel`）が呼ぶ。
 * 両方から引かれるものをどちらかのファイルに置くと、
 * パネルがcontextを、contextがパネルを、と互いに参照することになる。
 */

import type { KeyboardEvent } from "react";
import type {
  InspectorResponse,
  PropertyEdit,
  PropertyEntry,
} from "./types";
import type { MessageKey, MessageParams } from "./i18n";

/** キー生成: componentIndexとpropertyPathの組で一意になる */
export function editKey(componentIndex: number, path: string): string {
  return `${componentIndex}:${path}`;
}

/**
 * 複合型の成分ラベル。ここに載っている型はカンマ区切りの値としてやり取りし、
 * 成分ごとにnumber inputを並べる（Unity本体のInspectorと同じ形）。
 *
 * Quaternionが3成分なのは、回転を**オイラー角**で扱っているため
 * （クォータニオンの4成分をそのまま人間に触らせても意味がない）。
 */
export const AXIS_LABELS: Record<string, string[]> = {
  Vector2: ["X", "Y"],
  Vector3: ["X", "Y", "Z"],
  Vector4: ["X", "Y", "Z", "W"],
  Quaternion: ["X", "Y", "Z"],
  Color: ["R", "G", "B", "A"],
};

/** 1成分だけの数値として扱う型（LayerMaskは生のビットマスク値） */
export const SCALAR_NUMBER_TYPES = ["Integer", "Float", "LayerMask"];

/**
 * ドロップダウンや絞り込み欄の中でのEnter・Escapeを、外側のショートカットに
 * 伝えないためのハンドラ。
 *
 * `<select>` にとってEnterは「いま合わせている選択肢で確定する」という
 * ネイティブの意味を持つ。これをそのまま外へ通すと、**選択肢を選んだ瞬間に
 * 保存まで走ってしまい**、保存バーで見直す機会が無くなる（実機で確認した）。
 * マウスで選んだ場合は保存されないので、操作方法によって挙動も食い違っていた。
 *
 * Escapeも同じ理由で止める。開いているドロップダウンを閉じる／絞り込みを
 * やめる、というネイティブの意味があるのに、**外に通すと編集ごと破棄の
 * 確認が出る**。Reactは合成イベントの `stopPropagation` で
 * ネイティブ側の伝播も止めるので、`document` に付けたショートカットまで届かない。
 */
export function stopEnterPropagation(e: KeyboardEvent) {
  if (e.key === "Enter" || e.key === "Escape") e.stopPropagation();
}

/** カンマ区切りの値を成分ごとに分ける。足りない分は"0"で埋める */
export function splitAxes(value: string, count: number): string[] {
  const parts = value.split(",");
  return Array.from({ length: count }, (_, i) => parts[i]?.trim() ?? "0");
}

/** RGBA成分から色見本用のCSS色を作る。読めない値のときは指定なし扱いにする */
export function swatchColor(parts: string[]): string | undefined {
  const nums = parts.map(Number);
  if (nums.some((n) => !Number.isFinite(n))) return undefined;
  const ch = (n: number) => Math.round(Math.min(Math.max(n, 0), 1) * 255);
  return `rgba(${ch(nums[0])}, ${ch(nums[1])}, ${ch(nums[2])}, ${Math.min(Math.max(nums[3], 0), 1)})`;
}

/**
 * 保存前の入力チェック。
 *
 * 数値として読めない値はUnity側で例外になり保存ごと中断される（設計どおりで
 * 壊れはしないが、20秒待たされた末に失敗するだけになる）。送る前にここで止めて
 * 理由を出す。
 */
export function validateEdits(
  edits: PropertyEdit[],
  detail: InspectorResponse | null,
  t: (key: MessageKey, params?: MessageParams) => string,
): string | null {
  /** 内部名（m_LocalScale）ではなく画面に出ている表示名（Local Scale）で伝える */
  const displayName = (edit: PropertyEdit) =>
    detail?.components[edit.componentIndex]?.properties.find(
      (p) => p.path === edit.path,
    )?.name ?? edit.path;

  for (const edit of edits) {
    // 参照は「GUID:localFileId」の文字列。参照を外す操作は今回のスコープ外なので、
    // 空になっていたら送らずに止める（Unity側も空文字は例外にしている）
    if (edit.type === "ObjectReference") {
      if (!edit.value) {
        return t("inspector.ref_not_selected", { name: displayName(edit) });
      }
      continue;
    }

    const axes = AXIS_LABELS[edit.type];
    const isScalar = SCALAR_NUMBER_TYPES.includes(edit.type);
    if (!axes && !isScalar) continue;

    const labels = axes ?? [""];
    const parts = splitAxes(edit.value, labels.length);
    for (let i = 0; i < labels.length; i++) {
      const raw = parts[i];
      const n = Number(raw);
      const name = displayName(edit);
      const where = axes
        ? t("inspector.axis_of", { name, axis: labels[i] ?? "" })
        : name;
      if (raw === "" || !Number.isFinite(n)) {
        return t("inspector.not_a_number", { where, raw: raw ?? "" });
      }
      if (
        (edit.type === "Integer" || edit.type === "LayerMask") &&
        !Number.isInteger(n)
      ) {
        return t("inspector.not_an_integer", { where, raw: raw ?? "" });
      }
    }
  }
  return null;
}

/**
 * 検索の突き合わせ用に名前を正規化する。
 *
 * 実データ（VRChatアバターのBlendShape 756件）で必要と分かっているもの:
 * - **NFKC**: 半角カタカナ（`ｳｨﾝｸ２右`）と全角数字（`あ２`）がある。
 *   これが無いと `ウィンク` で `ｳｨﾝｸ２右` が引っかからない
 * - **小文字化**: 大文字を含む名前が338件（`vrc.Blink` 等）
 * - **ひらがな→カタカナ**: `まばたき` を `マバタキ` でも引けるようにする
 *   （`あ`が`ア`にマッチする副作用は承知のうえでユーザーが選択）
 */
export function normalizeForSearch(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ぁ-ゖ]/g, (c) =>
      String.fromCharCode(c.charCodeAt(0) + 0x60),
    );
}

/**
 * フラットなプロパティ配列を「トップレベル行 + その配下の配列要素」にまとめる。
 * Unity側が各要素に arrayOwnerPath（所属する配列プロパティのpath）を付けてくれるので、
 * それを見てグループ化するだけでよい。
 */
export type PropertyGroup = { parent: PropertyEntry; children: PropertyEntry[] };

export function groupProperties(properties: PropertyEntry[]): PropertyGroup[] {
  const groups: PropertyGroup[] = [];
  const byPath = new Map<string, PropertyGroup>();

  for (const prop of properties) {
    const owner = prop.arrayOwnerPath;
    if (owner) {
      // 親が見つからない場合（想定外だが）は取りこぼさずトップレベル扱いにする
      const group = byPath.get(owner);
      if (group) {
        group.children.push(prop);
        continue;
      }
    }
    const group: PropertyGroup = { parent: prop, children: [] };
    groups.push(group);
    byPath.set(prop.path, group);
  }

  return groups;
}

/**
 * 配列の親行に出す件数表示。
 *
 * **Unity側は数しか返さない**（以前はUnityが `"[3 件／変更あり 1件]"` という
 * 日本語を組み立てており、英語表示のときも日本語が出ていた）。
 *
 * 変更が1件も無い場合は内訳を出さない——「うち0件が…」は情報が無いうえに、
 * 以前の誤った「既定値以外」表示と同じく読み手に余計な意味を持たせてしまう。
 * 打ち切りが起きた場合は**必ず明示する**（静かに切り捨てない）。
 */
export function arrayLabel(
  prop: { arraySize?: number; arrayChangedCount?: number; arrayNotShown?: number; value: string },
  t: (key: MessageKey, params?: MessageParams) => string,
): string {
  // 古いダンプJSONにはこれらが無い。そのときはUnityが組み立てた文字列を出す
  if (prop.arraySize === undefined) return prop.value;

  const parts = [t("inspector.array_count", { count: prop.arraySize })];
  if ((prop.arrayChangedCount ?? 0) > 0) {
    parts.push(t("inspector.array_changed", { count: prop.arrayChangedCount! }));
  }
  if ((prop.arrayNotShown ?? 0) > 0) parts.push(t("inspector.array_truncated"));
  return `[${parts.join(" / ")}]`;
}
