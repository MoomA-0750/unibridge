"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import type {
  AssetCandidateGroup,
  ComponentDetail,
  InspectorResponse,
  PropertyEdit,
  PropertyEntry,
} from "@/lib/types";
import {
  AXIS_LABELS,
  SCALAR_NUMBER_TYPES,
  editKey,
  groupProperties,
  normalizeForSearch,
  splitAxes,
  stopEnterPropagation,
  swatchColor,
} from "@/lib/inspector";
import { isSaveKey } from "@/lib/shortcuts";
import { useSearchShortcut } from "./useSearchShortcut";
import { useHierarchy } from "../context/HierarchyContext";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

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

function PropertyInput({
  prop,
  componentIndex,
  pendingValue,
  onChange,
  disabled,
  candidates,
}: {
  prop: PropertyEntry;
  componentIndex: number;
  pendingValue: string | undefined;
  onChange: (componentIndex: number, path: string, type: string, value: string) => void;
  disabled: boolean;
  /** 参照先の型名 → 差し替え候補 */
  candidates: Map<string, AssetCandidateGroup>;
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
 * （実測値は dev/active/blendshape-search/context.md）。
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
}: {
  detail: InspectorResponse;
  pendingEdits: Map<string, PropertyEdit>;
  onChange: (componentIndex: number, path: string, type: string, value: string) => void;
  /** 入力欄でEnterを押したときの保存 */
  onSubmit: () => void;
  disabled: boolean;
}) {
  const t = useT();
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
      const hit =
        (!q || normalizeForSearch(prop.name).includes(q)) &&
        (!filter.changedOnly || prop.changed === true);
      if (hit) {
        matched++;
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
        if (e.key !== "Enter" || disabled) return;
        e.preventDefault();
        onSubmit();
      }}
    >
      <p className={styles.inspectorTitle}>{detail.name}</p>
      {detail.components.map((comp: ComponentDetail, componentIndex) => (
        <div key={componentIndex} className={styles.inspectorComponent}>
          <p className={styles.inspectorComponentType}>{comp.type}</p>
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
                            {open ? "▼" : "▶"}
                          </span>
                        )}
                        {group.parent.name}
                      </td>
                      <td className={styles.inspectorPropValue}>
                        {renderValue(group.parent, componentIndex)}
                      </td>
                    </tr>

                    {open && filtered && (
                      <tr>
                        <td colSpan={2} className={styles.arrayFilterCell}>
                          <ArrayFilterBar
                            filter={filter}
                            onChange={(next) => setArrayFilter(key, next)}
                            total={group.children.length}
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
  } = useHierarchy();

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
    return <p className={styles.muted}>{t("inspector.no_selection")}</p>;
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
          {inspectorDetail && !inspectorRunning && (
            <>
              <InspectorView
                detail={inspectorDetail}
                pendingEdits={pendingEdits}
                onChange={handlePropertyChange}
                onSubmit={() => void saveEdits()}
                disabled={saving}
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
