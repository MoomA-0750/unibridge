"use client";

import { usePanelHost } from "../context/PanelHostContext";
import { openUnityInspectorFor } from "@/lib/unity-windows";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type {
  AssetCandidateGroup,
  ComponentDetail,
  GameObjectNode,
  InspectorResponse,
  PropertyEdit,
  PropertyEntry,
} from "@/lib/types";
import { ARRAY_DELETE, ARRAY_INSERT, NONE_REFERENCE } from "@/lib/types";
import type { ComponentTypeEntry } from "@unibridge/shared";
import {
  AXIS_LABELS,
  SCALAR_NUMBER_TYPES,
  arrayLabel,
  editKey,
  groupProperties,
  normalizeForSearch,
  splitAxes,
  stopEnterPropagation,
  swatchColor,
} from "@/lib/inspector";
import { isSaveKey } from "@/lib/shortcuts";
import { useSearchShortcut } from "./useSearchShortcut";
import { useHierarchyPick } from "../context/HierarchyContext";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";
import { Icon } from "./Icon";

// ---------------------------------------------------------------------------
// 選択中のGameObjectのプロパティ（値の編集）。
//
// **`HierarchyPanel` から切り出した独立のパネル。** 元は1枚のパネルの中で
// ツリーの下に続けて描いていたが、プロパティは数百行になるので、
// 目的のものに辿り着くまでツリー全体をスクロールで通り過ぎる必要があった。
//
// 状態は `HierarchyContext`。**このパネルに持たせてはいけない**
// （タブを切り替えるとアンマウントされ、未保存の編集が黙って消える）。
// ---------------------------------------------------------------------------

/**
 * 参照（マテリアル等）の差し替え。
 *
 * 値は`GUID:localFileId`。GUIDだけではFBX内のサブアセットを指せないため
 * （実測済み）、識別子はこの組で扱う。
 *
 * **参照を外す操作（(None)にする）は今回のスコープ外。** 現在値がnullの場合は
 * `(None)`を選択中の状態としてだけ出し、選べる選択肢としては出さない。
 */
function ObjectReferenceInput({
  prop,
  current,
  emit,
  disabled,
  group,
}: {
  prop: PropertyEntry;
  current: string;
  emit: (value: string) => void;
  disabled: boolean;
  group: AssetCandidateGroup | undefined;
}) {
  const t = useT();
  const [filter, setFilter] = useState("");

  const entries = group?.entries ?? [];
  const query = filter.trim().toLowerCase();
  const filtered = query
    ? entries.filter(
        (e) =>
          e.label.toLowerCase().includes(query) ||
          e.assetPath.toLowerCase().includes(query),
      )
    : entries;

  // 現在値は候補一覧に無くても必ず選択肢として残す。絞り込みで消えたり、
  // 候補の打ち切りで載っていなかったりしたときに、開いた瞬間に別の値へ
  // 化けてしまうのを防ぐ
  const currentMissing = current !== "" && !filtered.some((e) => e.value === current);

  return (
    <span className={styles.inspectorRefRow}>
      <input
        type="text"
        data-search
        className={styles.inspectorRefFilter}
        placeholder={t("inspector.filter")}
        value={filter}
        disabled={disabled}
        onChange={(e) => setFilter(e.target.value)}
        // 絞り込み中のEnterで保存が走らないようにする
        // （絞り込みはまだ値を決めていない段階）
        onKeyDown={stopEnterPropagation}
      />
      <select
        className={styles.inspectorEditInput}
        value={current}
        disabled={disabled}
        onChange={(e) => emit(e.target.value)}
        onKeyDown={stopEnterPropagation}
      >
        {current === "" && (
          // 参照が無い状態。選べる選択肢としては出さない（参照を外す操作は
          // スコープ外だが、いま参照が無いことは見えている必要がある）
          <option value="" disabled>
            (None)
          </option>
        )}
        {currentMissing && (
          <option value={current}>
            {t("inspector.current_value", { value: prop.value })}
          </option>
        )}
        {filtered.map((e) => (
          <option key={e.value} value={e.value} title={e.assetPath}>
            {e.label}
          </option>
        ))}
      </select>
      {entries.length === 0 && (
        <span className={styles.inspectorRefNote}>
          {t("inspector.no_candidates")}
        </span>
      )}
      {group != null && group.notListed > 0 && (
        // 静かに切り捨てない（配列要素の表示上限と同じ方針）
        <span className={styles.inspectorRefNote}>
          {t("inspector.not_listed", { count: group.notListed })}
        </span>
      )}
    </span>
  );
}

/**
 * Hierarchyのツリーを平坦にして、シーン内参照の候補にする（D16）。
 *
 * `path` を `Plum/Armature/Hips` の形にするのは、**同名のGameObjectが
 * いくらでもある**ため（`Skirt_1_L` のようなボーンは左右・階層で重複する）。
 * 名前だけの一覧では選び分けられない。
 */
function flattenNodes(
  roots: GameObjectNode[],
): { id: string; name: string; path: string }[] {
  const out: { id: string; name: string; path: string }[] = [];
  const walk = (nodes: GameObjectNode[], prefix: string) => {
    for (const n of nodes) {
      const path = prefix ? `${prefix}/${n.name}` : n.name;
      out.push({ id: n.id, name: n.name, path });
      if (n.children.length > 0) walk(n.children, path);
    }
  };
  walk(roots, "");
  return out;
}

/**
 * `m_objects.Array.data[3]` から `3` を取る。
 * 取れない場合は 0（**呼び出し側は要素の行にだけ出しているので、
 * ここに来る path は必ず添字を持っている**）。
 */
function arrayElementIndex(path: string): number {
  const m = /\[(\d+)\]$/.exec(path);
  return m ? Number(m[1]) : 0;
}

/**
 * 取り外しは**2段階**。
 *
 * 削除と同じ扱いにしてある——押し間違えたときに戻す手段が
 * 「履歴からファイルごと巻き戻す」しかないため。
 * 構えた状態は他の場所へ移ると消える（`key` の付け替え）。
 */
function RemoveComponentButton({
  disabled,
  onRemove,
}: {
  disabled: boolean;
  onRemove: () => void;
}) {
  const t = useT();
  const [armed, setArmed] = useState(false);

  return (
    <button
      type="button"
      className={armed ? styles.inspectorMinorButtonArmed : styles.inspectorMinorButton}
      disabled={disabled}
      onClick={() => {
        if (armed) {
          setArmed(false);
          onRemove();
        } else {
          setArmed(true);
        }
      }}
      onBlur={() => setArmed(false)}
    >
      {armed ? t("inspector.remove_component_confirm") : t("inspector.remove_component")}
    </button>
  );
}

/**
 * Add Component。**平坦なリスト＋絞り込み**（D1）。
 *
 * ツリーにしないのは、`[AddComponentMenu]` のパスで木を組むと
 * Unity本体のフォールバック規則を再実装することになるから。実測では
 * 一覧に出る388件のうち285件がそもそも属性を持っていなかった。
 *
 * 一覧はUnityを1往復して作るので、**開いた時点では作らない**。
 * 「追加」を開いたときに初めて用意する。
 */
export function AddComponentBox({
  disabled,
  onAdd,
  startOpen = false,
}: {
  disabled: boolean;
  onAdd: (entry: ComponentTypeEntry) => void;
  /** 最初から一覧を開く（Unity の Inspector の「Add Component」から出す小窓） */
  startOpen?: boolean;
}) {
  const t = useT();
  const { componentCatalog, catalogLoading, catalogError, ensureComponentCatalog } = useHierarchyPick("componentCatalog", "catalogLoading", "catalogError", "ensureComponentCatalog");
  const [open, setOpen] = useState(startOpen);
  const [filter, setFilter] = useState("");
  useEffect(() => {
    if (startOpen) void ensureComponentCatalog();
    // 開いたときの1回だけ
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openBox = () => {
    setOpen(true);
    void ensureComponentCatalog();
  };

  if (!open) {
    return (
      <div className={styles.addComponentBox}>
        <button
          type="button"
          className={styles.uploadButton}
          disabled={disabled}
          onClick={openBox}
        >
          {t("inspector.add_component")}
        </button>
      </div>
    );
  }

  const all = componentCatalog?.types ?? [];
  const q = normalizeForSearch(filter.trim());
  // 絞り込みは**表示名だけでなく型IDまで**見る。同名のコンポーネントが
  // 別パッケージにあるとき、どちらなのかは名前空間でしか区別できない
  // 名前の頭が一致するものを先に（Enter はいちばん上を足す）
  const rank = (e: ComponentTypeEntry) => {
    const label = normalizeForSearch(e.label);
    return label === q ? 0 : label.startsWith(q) ? 1 : label.includes(q) ? 2 : 3;
  };
  const filtered = q
    ? all
        .filter(
          (e) =>
            normalizeForSearch(e.label).includes(q) ||
            normalizeForSearch(e.group).includes(q) ||
            normalizeForSearch(e.fullName).includes(q),
        )
        .sort((a, b) => rank(a) - rank(b))
    : all;
  const pick = (entry: ComponentTypeEntry) => {
    setOpen(false);
    setFilter("");
    onAdd(entry);
  };
  // ↑↓で候補を移る（Unity の Add Component と同じ）
  const moveByKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const input = e.currentTarget.querySelector<HTMLInputElement>("input");
    const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("[data-component-item]")];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = at + (e.key === "ArrowDown" ? 1 : -1);
    (next < 0 ? input : items[Math.min(next, items.length - 1)])?.focus();
  };

  return (
    <div className={styles.addComponentBox} onKeyDown={moveByKey}>
      <input
        type="text"
        data-search
        className={styles.inspectorRefFilter}
        placeholder={t("inspector.add_component_search")}
        value={filter}
        disabled={disabled}
        autoFocus
        onChange={(e) => setFilter(e.target.value)}
        onKeyDown={(e) => {
          stopEnterPropagation(e);
          if (e.key === "Enter" && !e.nativeEvent.isComposing && q && filtered[0]) pick(filtered[0]);
        }}
      />

      {catalogLoading && (
        <span className={styles.inspectorRefNote}>
          {t("inspector.add_component_loading")}
        </span>
      )}
      {catalogError ? (
        <ErrorNotice error={catalogError} onRetry={() => void ensureComponentCatalog(true)} />
      ) : null}

      {componentCatalog && (
        <>
          <span className={styles.inspectorRefNote}>
            {t("inspector.add_component_count", {
              shown: filtered.length,
              total: all.length,
            })}
          </span>
          {componentCatalog.excluded.length > 0 && (
            // **落としたものの件数を必ず出す**（D23）。
            // 「なぜあれが出ないのか」を後から調べられないと、
            // パッケージ更新で静かに消えたときに気づけない。
            // 件数（388 / 388）と同じ行に続けると1つの数列に見えるので行を分ける
            <span className={styles.inspectorRefNote}>
              {t("inspector.add_component_excluded", {
                count: componentCatalog.excluded.length,
              })}
            </span>
          )}

          <div className={styles.addComponentList}>
            {filtered.length === 0 && (
              <span className={styles.inspectorRefNote}>
                {t("inspector.add_component_none")}
              </span>
            )}
            {filtered.map((entry) => (
              <button
                key={entry.id}
                type="button"
                data-component-item
                className={styles.addComponentItem}
                disabled={disabled}
                title={entry.id}
                onClick={() => pick(entry)}
              >
                <span>
                  {entry.label}
                  {entry.requires.some((r) => r !== "Transform") && (
                    // 頼んでいないものが一緒に生えることを**押す前に**出す
                    <span className={styles.addComponentGroup}>
                      {" "}
                      {t("inspector.add_component_requires", {
                        // Transform はどの物にもあるので言わない
                        list: entry.requires.filter((r) => r !== "Transform").join(", "),
                      })}
                    </span>
                  )}
                </span>
                <span className={styles.addComponentGroup}>{entry.group}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/**
 * シーンの中のオブジェクトへの参照（D16）。
 *
 * **アセットの差し替えとは選び方が違う。** 候補はダンプに同梱されておらず、
 * frontendが既に持っているHierarchyのツリーそのものが候補になる
 * （同じものを2つ持たない）。
 *
 * 「参照を外す」は `(None)` という**明示的な値**で送る。空文字を「外す」に
 * 割り当てると、値の組み立てを間違えた経路が黙って参照を消していき、
 * 外したのかバグなのかを後から区別できない。
 */
function SceneReferenceInput({
  prop,
  current,
  emit,
  disabled,
  nodes,
}: {
  prop: PropertyEntry;
  current: string;
  emit: (value: string) => void;
  disabled: boolean;
  /** Hierarchyを平坦にしたもの（id と名前） */
  nodes: { id: string; name: string; path: string }[];
}) {
  const t = useT();
  const [filter, setFilter] = useState("");

  const q = normalizeForSearch(filter.trim());
  const filtered = q
    ? nodes.filter((n) => normalizeForSearch(n.path).includes(q))
    : nodes;

  // 現在値がツリーに見つからないことがある（参照先が別のシーンにある等）。
  // **選択肢から消さない**——開いた瞬間に別の値へ化けるのを防ぐ
  const currentMissing =
    current !== "" && current !== NONE_REFERENCE && !filtered.some((n) => n.id === current);

  return (
    <span className={styles.inspectorRefRow}>
      <input
        type="text"
        data-search
        className={styles.inspectorRefFilter}
        placeholder={t("inspector.scene_ref_pick")}
        value={filter}
        disabled={disabled}
        onChange={(e) => setFilter(e.target.value)}
        onKeyDown={stopEnterPropagation}
      />
      <select
        className={styles.inspectorEditInput}
        value={current}
        disabled={disabled}
        onChange={(e) => emit(e.target.value)}
        onKeyDown={stopEnterPropagation}
      >
        {current === "" && (
          <option value="" disabled>
            (None)
          </option>
        )}
        {currentMissing && (
          <option value={current}>
            {t("inspector.scene_ref_current", { name: prop.value })}
          </option>
        )}
        <option value={NONE_REFERENCE}>{t("inspector.scene_ref_none")}</option>
        {filtered.map((n) => (
          <option key={n.id} value={n.id} title={n.path}>
            {n.path}
          </option>
        ))}
      </select>
    </span>
  );
}

function PropertyInput({
  prop,
  componentIndex,
  pendingValue,
  onChange,
  disabled,
  candidates,
  sceneNodes,
}: {
  prop: PropertyEntry;
  componentIndex: number;
  pendingValue: string | undefined;
  onChange: (componentIndex: number, path: string, type: string, value: string) => void;
  disabled: boolean;
  /** 参照先の型名 → 差し替え候補（アセット側） */
  candidates: Map<string, AssetCandidateGroup>;
  /** Hierarchyを平坦にしたもの（シーン内参照の候補） */
  sceneNodes: { id: string; name: string; path: string }[];
}) {
  const { path, type } = prop;
  // 編集の初期値は必ずeditValue（フル精度）を使う。表示用のvalueは丸めてあるので、
  // それを初期値にすると1成分だけ直したつもりで他の成分が丸め値で書き戻される。
  // editValueが無いのはUnity側を更新する前の古いダンプJSONだけ
  const current = pendingValue ?? prop.editValue ?? prop.value;
  const emit = (value: string) => onChange(componentIndex, path, type, value);

  if (type === "Boolean") {
    return (
      <input
        type="checkbox"
        checked={current === "True"}
        disabled={disabled}
        onChange={(e) => emit(e.target.checked ? "True" : "False")}
      />
    );
  }

  if (type === "ObjectReference") {
    // 参照先がシーンの中かアセットかで選び方が変わる（D16）
    if (prop.refKind === "scene") {
      return (
        <SceneReferenceInput
          prop={prop}
          current={pendingValue ?? prop.editValue ?? ""}
          emit={emit}
          disabled={disabled}
          nodes={sceneNodes}
        />
      );
    }
    return (
      <ObjectReferenceInput
        prop={prop}
        // 参照だけは`value`（表示名）へのフォールバックをしない。
        // 表示名を選択値として扱うと、候補に無い値としてselectに出てしまう
        current={pendingValue ?? prop.editValue ?? ""}
        emit={emit}
        disabled={disabled}
        group={prop.objectType ? candidates.get(prop.objectType) : undefined}
      />
    );
  }

  // 列挙型は選択肢から選ばせる。値はoptionsの添字（Unity側の enumValueIndex）
  if (type === "Enum" && prop.options && prop.options.length > 0) {
    return (
      <select
        className={styles.inspectorEditInput}
        value={current}
        disabled={disabled}
        onChange={(e) => emit(e.target.value)}
        onKeyDown={stopEnterPropagation}
      >
        {prop.options.map((label, index) => (
          <option key={label} value={String(index)}>
            {label}
          </option>
        ))}
      </select>
    );
  }

  const axes = AXIS_LABELS[type];
  if (axes) {
    const parts = splitAxes(current, axes.length);
    return (
      <span className={styles.inspectorAxisRow}>
        {type === "Color" && (
          <span className={styles.inspectorColorSwatch}>
            <span
              className={styles.inspectorColorSwatchFill}
              style={{ background: swatchColor(parts) }}
            />
          </span>
        )}
        {axes.map((axis, index) => (
          <label key={axis} className={styles.inspectorAxis}>
            <span className={styles.inspectorAxisLabel}>{axis}</span>
            <input
              type="number"
              className={styles.inspectorAxisInput}
              value={parts[index]}
              disabled={disabled}
              step="any"
              onChange={(e) => {
                // 触った成分だけ差し替える。他の成分は元の値のまま保つ
                const next = [...parts];
                next[index] = e.target.value;
                emit(next.join(","));
              }}
            />
          </label>
        ))}
      </span>
    );
  }

  if (SCALAR_NUMBER_TYPES.includes(type)) {
    return (
      <input
        type="number"
        className={styles.inspectorEditInput}
        value={current}
        disabled={disabled}
        step={type === "Float" ? "any" : 1}
        onChange={(e) => emit(e.target.value)}
      />
    );
  }

  // String
  return (
    <input
      type="text"
      className={styles.inspectorEditInput}
      value={current}
      disabled={disabled}
      onChange={(e) => emit(e.target.value)}
    />
  );
}

/** 配列1つ分の絞り込み条件 */
type ArrayFilter = { query: string; changedOnly: boolean };

const EMPTY_FILTER: ArrayFilter = { query: "", changedOnly: false };

/**
 * 展開した配列の中を絞り込むツールバー。
 *
 * BlendShapeが756件あって目的のシェイプに辿り着けない、というのが出発点
 * （実測値は dev/done/blendshape-search/context.md）。
 * 検索欄と「変更ありのみ」は用途が違うので両方置く。
 */
function ArrayFilterBar({
  filter,
  onChange,
  total,
  shown,
  canFilterChanged,
  disabled,
}: {
  filter: ArrayFilter;
  onChange: (next: ArrayFilter) => void;
  total: number;
  shown: number;
  /** Prefabインスタンスでなければ`changed`は常にfalseなのでトグルを出さない */
  canFilterChanged: boolean;
  disabled: boolean;
}) {
  const t = useT();
  return (
    <div className={styles.arrayFilterBar}>
      <input
        type="text"
        data-search
        className={styles.arrayFilterInput}
        placeholder={t("inspector.search_by_name")}
        value={filter.query}
        disabled={disabled}
        onChange={(e) => onChange({ ...filter, query: e.target.value })}
        // 検索中のEnterで保存が走らないようにする（まだ値を決めていない段階）。
        // 参照編集タスクで、ドロップダウン内のEnterが「Enterで保存」まで届いて
        // 選んだ瞬間に保存される問題を踏んでいる
        onKeyDown={stopEnterPropagation}
      />
      {canFilterChanged && (
        <label className={styles.arrayFilterToggle}>
          <input
            type="checkbox"
            checked={filter.changedOnly}
            disabled={disabled}
            onChange={(e) => onChange({ ...filter, changedOnly: e.target.checked })}
          />
          {t("inspector.changed_only")}
        </label>
      )}
      {/* 表示件数は必ず出す。0件のときに「壊れている」のか「該当が無い」のかが
          分からなくならないようにするため */}
      <span className={styles.arrayFilterCount}>
        {shown === total
          ? t("inspector.count_all", { total })
          : t("inspector.count_shown", { total, shown })}
      </span>
    </div>
  );
}

function InspectorView({
  detail,
  pendingEdits,
  onChange,
  onSubmit,
  disabled,
  sceneNodes,
  onRemoveComponent,
  onArrayOp,
  openComponentIndex,
}: {
  detail: InspectorResponse;
  pendingEdits: Map<string, PropertyEdit>;
  onChange: (componentIndex: number, path: string, type: string, value: string) => void;
  /** 入力欄でEnterを押したときの保存 */
  onSubmit: () => void;
  disabled: boolean;
  /** Hierarchyを平坦にしたもの（シーン内参照の候補） */
  sceneNodes: { id: string; name: string; path: string }[];
  /** コンポーネントを取り外す（断られることがある） */
  onRemoveComponent: (componentIndex: number, expectedTypeId: string) => void;
  /** 配列・リストの要素を増減する。**溜めずにその場で保存される** */
  onArrayOp: (
    componentIndex: number,
    expectedTypeId: string,
    arrayPath: string,
    op: typeof ARRAY_INSERT | typeof ARRAY_DELETE,
    index?: number,
  ) => void;
  /** 追加直後に開いておく添字（Unityが実体から取ったもの） */
  openComponentIndex: number | null;
}) {
  const t = useT();
  const panelHost = usePanelHost();
  const [openingInUnity, setOpeningInUnity] = useState(false);
  const [openInUnityError, setOpenInUnityError] = useState<unknown>(null);
  /** Unity の Inspector を、窓の名前（Inspector）のタブで開く */
  const openInUnity = () => {
    setOpeningInUnity(true);
    setOpenInUnityError(null);
    void (async () => {
      try {
        const w = await openUnityInspectorFor(detail.id);
        panelHost?.openUnityWindow(w.id, w.title);
      } catch (e) {
        setOpenInUnityError(e);
      } finally {
        setOpeningInUnity(false);
      }
    })();
  };
  // 開いている配列のキー（`${componentIndex}:${path}`）。
  // 既定は閉じた状態。BlendShapeWeightは数百件あるため開きっぱなしだと実用にならない
  const [openArrays, setOpenArrays] = useState<Set<string>>(new Set());
  // 配列ごとの絞り込み条件（キーは openArrays と同じ）
  const [arrayFilters, setArrayFilters] = useState<Map<string, ArrayFilter>>(new Map());

  const setArrayFilter = (key: string, next: ArrayFilter) => {
    setArrayFilters((prev) => new Map(prev).set(key, next));
  };

  // 参照の差し替え候補は型名で引く。ダンプ全体で1つなので、
  // コンポーネント・プロパティを跨いで同じ一覧を使い回す
  const candidates = new Map<string, AssetCandidateGroup>(
    (detail.assetCandidates ?? []).map((g) => [g.typeName, g]),
  );

  const toggleArray = (key: string) => {
    setOpenArrays((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const renderValue = (prop: PropertyEntry, componentIndex: number) =>
    prop.editable ? (
      <PropertyInput
        prop={prop}
        componentIndex={componentIndex}
        pendingValue={pendingEdits.get(editKey(componentIndex, prop.path))?.value}
        onChange={onChange}
        disabled={disabled}
        candidates={candidates}
        sceneNodes={sceneNodes}
      />
    ) : (
      prop.value
    );

  /** 未保存の変更がある行かどうか（保存前に「どこを触ったか」が分かるようにする） */
  const isEdited = (prop: PropertyEntry, componentIndex: number) =>
    pendingEdits.has(editKey(componentIndex, prop.path));

  /**
   * 配列要素に絞り込みを適用する。
   *
   * **未保存の編集がある行は、条件に一致しなくても必ず残す。** 絞り込みで
   * 見えなくなった編集も保存されるので、隠したまま保存すると「何を保存したのか」が
   * 分からなくなる。参照編集タスクで「現在値は候補から消えても選択肢に残す」と
   * したのと同じ考え方。残した行には印を付ける（keptForEdit）。
   */
  const applyFilter = (
    children: PropertyEntry[],
    filter: ArrayFilter,
    componentIndex: number,
  ): { rows: { prop: PropertyEntry; keptForEdit: boolean }[]; matched: number } => {
    const q = normalizeForSearch(filter.query.trim());
    let matched = 0;
    const rows: { prop: PropertyEntry; keptForEdit: boolean }[] = [];

    for (const prop of children) {
      // **入れ子のフィールドは要素として数えない。** リストの要素1件が
      // `{対象, 有効/無効}` のような構造体だと、中のフィールドまで数に入って
      // 「1件のリストなのに5件表示」になる（実機で出た）
      const isElement = (prop.depth ?? 1) === 1;
      const hit =
        (!q || normalizeForSearch(prop.name).includes(q)) &&
        (!filter.changedOnly || prop.changed === true);
      if (hit) {
        if (isElement) matched++;
        rows.push({ prop, keptForEdit: false });
      } else if (isEdited(prop, componentIndex)) {
        rows.push({ prop, keptForEdit: true });
      }
    }
    return { rows, matched };
  };

  return (
    <div
      className={styles.inspectorView}
      // 入力欄でEnterを押したら保存する。プロパティが数百行あると保存ボタンまで
      // スクロールするのが現実的でないため、キーボードだけで完結できるようにする
      onKeyDown={(e) => {
        // ★日本語の変換を確定する Enter では保存しない。入力欄でないもの（ボタン）の Enter は、そのボタンに任せる
        if (e.key !== "Enter" || disabled || e.nativeEvent.isComposing) return;
        if (!(e.target instanceof HTMLInputElement)) return;
        e.preventDefault();
        onSubmit();
      }}
    >
      <div className={styles.inspectorComponentHead}>
        <p className={styles.inspectorTitle}>{detail.name}</p>
        {/* ツールが独自に描く画面（ボタンなど）は、ここでは出せない。Unity の Inspector へ案内する */}
        {panelHost?.ready && (
          <button type="button" className={styles.inspectorMinorButton} onClick={openInUnity} disabled={openingInUnity}>
            {t("inspector.open_in_unity")}
          </button>
        )}
      </div>
      {openInUnityError ? <ErrorNotice error={openInUnityError} /> : null}
      {/* GameObject自身の欄（有効/無効・名前）。元の服を隠すのに使う。
          コンポーネントではないので見出しも削除ボタンも付けない */}
      {detail.gameObject && detail.gameObject.properties.length > 0 && (
        <div className={styles.inspectorComponent}>
          <table className={styles.inspectorTable}>
            <tbody>
              {detail.gameObject.properties.map((prop) => (
                <tr
                  key={prop.path}
                  className={isEdited(prop, -1) ? styles.inspectorEditedRow : ""}
                >
                  <td className={styles.inspectorPropName}>{prop.name}</td>
                  <td className={styles.inspectorPropValue}>{renderValue(prop, -1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {detail.components.map((comp: ComponentDetail, componentIndex) => (
        <div
          key={componentIndex}
          className={styles.inspectorComponent}
          // 追加直後のコンポーネントへスクロールする。**末尾とは限らない**ので、
          // Unityが返した添字（実体をIndexOfで探したもの）で合わせる
          ref={
            componentIndex === openComponentIndex
              ? (el) => el?.scrollIntoView({ block: "nearest" })
              : undefined
          }
        >
          <div className={styles.inspectorComponentHead}>
            <span className={styles.inspectorComponentType}>{comp.type}</span>
            {comp.removable && comp.typeId && (
              <RemoveComponentButton
                disabled={disabled}
                onRemove={() => onRemoveComponent(componentIndex, comp.typeId!)}
              />
            )}
          </div>
          {comp.properties.length === 0 && panelHost?.ready && (
            <p className={styles.inspectorOwnScreen}>
              {t("inspector.own_screen")}{" "}
              <button type="button" className={styles.inspectorMinorButton} onClick={openInUnity} disabled={openingInUnity}>
                {t("inspector.open_in_unity")}
              </button>
            </p>
          )}
          <table className={styles.inspectorTable}>
            <tbody>
              {groupProperties(comp.properties).map((group) => {
                const key = `${componentIndex}:${group.parent.path}`;
                const hasChildren = group.children.length > 0;
                const open = openArrays.has(key);
                const filter = arrayFilters.get(key) ?? EMPTY_FILTER;
                const filtered =
                  hasChildren && open
                    ? applyFilter(group.children, filter, componentIndex)
                    : null;

                return (
                  <Fragment key={group.parent.path}>
                    <tr
                      className={[
                        hasChildren ? styles.inspectorArrayRow : "",
                        isEdited(group.parent, componentIndex)
                          ? styles.inspectorEditedRow
                          : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      onClick={hasChildren ? () => toggleArray(key) : undefined}
                    >
                      <td className={styles.inspectorPropName}>
                        {hasChildren && (
                          <span className={styles.inspectorArrayToggle}>
                            <Icon name={open ? "chevronDown" : "chevronRight"} size={12} />
                          </span>
                        )}
                        {group.parent.name}
                      </td>
                      <td className={styles.inspectorPropValue}>
                        {/* 配列の親行は件数表示。**Unityは数しか返さない**ので
                            文言はここで組み立てる（backendもUnityも日本語を持たない） */}
                        {group.parent.isArray
                          ? arrayLabel(group.parent, t)
                          : renderValue(group.parent, componentIndex)}
                        {group.parent.isArray && comp.typeId && (
                          <button
                            type="button"
                            className={styles.inspectorMinorButton}
                            disabled={disabled}
                            // 親行のクリックは開閉なので、ここで止める
                            onClick={(e) => {
                              e.stopPropagation();
                              onArrayOp(
                                componentIndex,
                                comp.typeId!,
                                group.parent.path,
                                ARRAY_INSERT,
                              );
                            }}
                          >
                            {t("inspector.array_insert")}
                          </button>
                        )}
                      </td>
                    </tr>

                    {open && filtered && (
                      <tr>
                        <td colSpan={2} className={styles.arrayFilterCell}>
                          <ArrayFilterBar
                            filter={filter}
                            onChange={(next) => setArrayFilter(key, next)}
                            // **要素の数**。入れ子のフィールドを混ぜない
                            // （Unityが返した arraySize があればそれが正）
                            total={
                              group.parent.arraySize ??
                              group.children.filter((c) => (c.depth ?? 1) === 1).length
                            }
                            shown={filtered.matched}
                            canFilterChanged={comp.isPrefabInstance === true}
                            disabled={disabled}
                          />
                        </td>
                      </tr>
                    )}

                    {open &&
                      filtered?.rows.map(({ prop: child, keptForEdit }) => (
                        <tr
                          key={child.path}
                          className={
                            isEdited(child, componentIndex)
                              ? styles.inspectorEditedRow
                              : undefined
                          }
                        >
                          <td
                            className={`${styles.inspectorPropName} ${styles.inspectorArrayElement}`}
                            // 入れ子の深さは**データとして持っている**（F16-1）。
                            // 字下げを名前の文字列に埋め込まない
                            style={{
                              paddingLeft: `${1.6 * (child.depth ?? 1)}em`,
                            }}
                          >
                            {child.name}
                            {keptForEdit && (
                              // 絞り込みに一致しないが未保存の編集があるので残した行。
                              // 黙って隠すと、保存したときに何が入ったのか分からなくなる
                              <span className={styles.arrayFilterKept}>
                                {t("inspector.kept_for_edit")}
                              </span>
                            )}
                          </td>
                          <td className={styles.inspectorPropValue}>
                            {renderValue(child, componentIndex)}
                            {/* 要素そのものの行にだけ「−」を出す（中の
                                フィールドには出さない）。添字は path の
                                `Array.data[n]` から取る */}
                            {group.parent.isArray &&
                              comp.typeId &&
                              (child.depth ?? 1) === 1 && (
                                <button
                                  type="button"
                                  className={styles.inspectorMinorButton}
                                  disabled={disabled}
                                  onClick={() =>
                                    onArrayOp(
                                      componentIndex,
                                      comp.typeId!,
                                      group.parent.path,
                                      ARRAY_DELETE,
                                      arrayElementIndex(child.path),
                                    )
                                  }
                                >
                                  {t("inspector.array_delete")}
                                </button>
                              )}
                          </td>
                        </tr>
                      ))}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}

export function InspectorPanel() {
  const t = useT();
  const {
    selectedNode,
    selectNode,
    inspectorDetail,
    inspectorRunning,
    inspectorError,
    pendingEdits,
    setPendingEdits,
    handlePropertyChange,
    saveEdits,
    saving,
    validationError,
    setValidationError,
    clearUnsavedEditBlocks,
    roots,
    addComponent,
    removeComponent,
    applyArrayOp,
    componentBusy,
    componentNotice,
    componentError,
    componentBlockReason,
    openComponentIndex,
    registerFullInspector,
    reloadFullInspector,
  } = useHierarchyPick("selectedNode", "selectNode", "inspectorDetail", "inspectorRunning", "inspectorError", "pendingEdits", "setPendingEdits", "handlePropertyChange", "saveEdits", "saving", "validationError", "setValidationError", "clearUnsavedEditBlocks", "roots", "addComponent", "removeComponent", "applyArrayOp", "componentBusy", "componentNotice", "componentError", "componentBlockReason", "openComponentIndex", "registerFullInspector", "reloadFullInspector");
  // ★このパネルは全部の中身を使う。開いている間は全部を取らせ、上の部分だけのものなら取り直す
  useEffect(() => registerFullInspector(), [registerFullInspector]);
  const needFull = !!inspectorDetail?.headerOnly && !inspectorRunning;
  useEffect(() => {
    if (needFull) void reloadFullInspector();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needFull]);

  /**
   * シーン内参照の候補。**Hierarchyのツリーを平坦にしたもの**で、
   * 候補を別に持たない（同じものを2つ持つと必ず食い違う）。
   * `path` は `Plum/Armature/Hips` のような読める形にして、
   * 同名のGameObjectが複数あっても選び分けられるようにする
   */
  const sceneNodes = useMemo(() => flattenNodes(roots ?? []), [roots]);

  const rootRef = useRef<HTMLDivElement>(null);
  useSearchShortcut(rootRef);

  /**
   * Escを1回押した時点の未保存の件数（押していなければ null）。
   *
   * **1回で破棄しない。** 打ち込んだ値を戻す手段が無いのに、Escは
   * 「今のを閉じる」つもりで押されるキーでもある。Undoの無い削除を
   * 2段階にしてあるのと同じ扱いにした（`hierarchy.delete` のコメント）。
   *
   * 真偽値ではなく**件数**を覚えているのは、構えたあとに状況が変わったら
   * 構え直させるため。保存・巻き戻し・追加の編集のどれでも件数が変わるので、
   * 「いつの間にか構えたままだった」状態が残らない（effectで消しに行かなくて済む）。
   */
  const [escArmedAt, setEscArmedAt] = useState<number | null>(null);
  const escArmed = escArmedAt !== null && escArmedAt === pendingEdits.size;

  const discard = () => {
    setPendingEdits(new Map());
    setValidationError(null);
    clearUnsavedEditBlocks();
    setEscArmedAt(null);
  };

  /**
   * Cmd/Ctrl+Sで保存、Escで破棄（p.11）。
   *
   * `document` に付けるが、**このパネルはタブを切り替えるとアンマウントされる**
   * ので、生きているのは「Inspectorが見えている間」だけ。見えていない場所で
   * 押した保存が黙って走ることはない。
   *
   * ドロップダウンや絞り込み欄の中では `stopEnterPropagation` が止めるので
   * ここまで届かない。
   */
  useEffect(() => {
    if (pendingEdits.size === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isSaveKey(e)) {
        // ブラウザの「ページを保存」を出さない
        e.preventDefault();
        if (saving) return;
        setEscArmedAt(null);
        void saveEdits();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        if (saving) return;
        if (escArmed) discard();
        else setEscArmedAt(pendingEdits.size);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
    // `discard` は毎レンダー作り直されるので依存に入れない（中身は状態を消すだけ）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingEdits.size, saving, escArmed, saveEdits]);

  // 「選択なし」は正式な状態（`clearSelection` のコメント）。
  // 異常ではないので、エラーではなく次にすることを出す
  if (!selectedNode) {
    return <p className={`${styles.muted} ${styles.panelPlaceholder}`}>{t("inspector.no_selection")}</p>;
  }

  return (
    <div ref={rootRef}>
          {inspectorRunning && (
            <p className={styles.muted}>
              {t("hierarchy.inspector_loading", { name: selectedNode.name })}
            </p>
          )}
          {inspectorError ? (
            <ErrorNotice
              error={inspectorError}
              onRetry={() => void selectNode(selectedNode)}
            />
          ) : null}
          {componentBlockReason && (
            <p className={styles.inspectorNotice}>{componentBlockReason}</p>
          )}
          {componentNotice && (
            <p className={styles.inspectorNotice}>{componentNotice}</p>
          )}
          {componentError ? <ErrorNotice error={componentError} /> : null}
          {inspectorDetail && !inspectorRunning && !inspectorDetail.headerOnly && (
            <>
              <InspectorView
                detail={inspectorDetail}
                pendingEdits={pendingEdits}
                onChange={handlePropertyChange}
                onSubmit={() => void saveEdits()}
                disabled={saving || componentBusy}
                sceneNodes={sceneNodes}
                onRemoveComponent={(i, typeId) => void removeComponent(i, typeId)}
                onArrayOp={(i, typeId, path, op, index) =>
                  void applyArrayOp(i, typeId, path, op, index)
                }
                openComponentIndex={openComponentIndex}
              />
              {/* Add Component は**プロパティの下**に置く。Unity本体と同じ位置で、
                  「このGameObjectに足す」という関係が見た目のまとまりで分かる */}
              <AddComponentBox
                disabled={saving || componentBusy}
                onAdd={(entry) => void addComponent(entry)}
              />
              {pendingEdits.size > 0 && (
                // プロパティは数百行になることがあり、末尾に置いた保存ボタンは
                // スクロールしないと見えない＝存在に気付けなかった（実機で判明）。
                // 未保存の変更がある間は下端に貼り付けて必ず見えるようにする
                <div className={styles.inspectorSaveBar}>
                  {validationError && (
                    <p className={styles.inspectorValidationError} role="alert">
                      {validationError}
                    </p>
                  )}
                  <div className={styles.inspectorSaveBarButtons}>
                    <button
                      type="button"
                      className={styles.uploadButton}
                      onClick={() => void saveEdits()}
                      disabled={saving}
                    >
                      {saving
                        ? t("hierarchy.save.saving")
                        : t("hierarchy.save.button", { count: pendingEdits.size })}
                    </button>
                    <button
                      type="button"
                      className={styles.inspectorDiscardButton}
                      onClick={discard}
                      disabled={saving}
                    >
                      {escArmed
                        ? t("hierarchy.save.discard_confirm")
                        : t("hierarchy.save.discard")}
                    </button>
                    <span className={styles.inspectorSaveHint}>
                      {escArmed
                        ? t("shortcut.hint.esc_again", {
                            count: pendingEdits.size,
                          })
                        : t("shortcut.hint.save")}
                    </span>
                  </div>
                </div>
              )}
            </>
          )}
    </div>
  );
}
