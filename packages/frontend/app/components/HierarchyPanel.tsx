"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import {
  fetchHierarchy,
  fetchInspector,
  fetchPrefabs,
  fetchScenes,
  fetchStructuralEditResult,
  submitAddPrefabJob,
  submitApplyEditJob,
  submitDeleteGameObjectJob,
  submitHierarchyDumpJob,
  submitInspectorDumpJob,
  submitRevertRemovedComponentJob,
  submitRevertRemovedGameObjectJob,
} from "@/lib/api";
import type {
  AssetCandidateGroup,
  ComponentDetail,
  GameObjectNode,
  HierarchyResponse,
  InspectorResponse,
  PrefabEntry,
  PropertyEdit,
  PropertyEntry,
  RemovedComponentEntry,
  RemovedGameObjectEntry,
  SceneEntry,
  StructuralEditResult,
} from "@/lib/types";
import { useAutoPreview } from "../context/AutoPreviewContext";
import { useHistory } from "../context/HistoryContext";
import { ErrorNotice } from "./ErrorNotice";
import { useT } from "../context/LocaleContext";
import { UiError, type MessageKey, type MessageParams } from "@/lib/i18n";
import { PanelActivity } from "./PanelActivity";
import styles from "../ui.module.css";

function TreeNode({
  node,
  depth,
  selectedId,
  onSelect,
}: {
  node: GameObjectNode;
  depth: number;
  selectedId: string | null;
  onSelect: (node: GameObjectNode) => void;
}) {
  // 深い階層（ボーン構造等）はデフォルトで畳んでおく。上位2階層だけ開いておけば
  // アバターのルートや主要なGameObjectはひと目で見える
  const [expanded, setExpanded] = useState(depth < 2);
  const hasChildren = node.children.length > 0;

  return (
    <li>
      <div
        className={`${styles.hierarchyRow} ${node.id === selectedId ? styles.hierarchyRowSelected : ""}`}
        style={{ paddingLeft: depth * 16 }}
      >
        {hasChildren ? (
          <button
            type="button"
            className={styles.hierarchyToggle}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? "▾" : "▸"}
          </button>
        ) : (
          <span className={styles.hierarchyToggle} />
        )}
        {/* 名前だけでなく行の右端まで押せるようにする（スマホで名前の短い
            GameObjectが極端に選びにくかった）。コンポーネント数もボタンの中に
            入れて、行の中に押せない場所を残さない */}
        <button
          type="button"
          className={
            node.active ? styles.hierarchyName : styles.hierarchyNameInactive
          }
          title={node.components.join(", ")}
          onClick={() => onSelect(node)}
        >
          <span className={styles.hierarchyNameText}>{node.name}</span>
          <span className={styles.hierarchyComponentCount}>
            {node.components.length}
          </span>
        </button>
      </div>
      {hasChildren && expanded && (
        <ul className={styles.hierarchyChildren}>
          {node.children.map((child) => (
            <TreeNode
              key={child.id}
              node={child}
              depth={depth + 1}
              selectedId={selectedId}
              onSelect={onSelect}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

/**
 * ジョブの完了を待つ（SSEのdoneイベント）。
 * 進捗ログを使わない短い操作向けの最小版。
 */
function awaitJobDone(jobId: string, failKey: MessageKey): Promise<void> {
  const es = new EventSource(`/api/jobs/${jobId}/logs/stream`);
  return new Promise<void>((resolve, reject) => {
    es.addEventListener("done", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as {
        state: "completed" | "failed";
        reason?: string;
      };
      es.close();
      if (data.state === "completed") resolve();
      else reject(data.reason ? new Error(data.reason) : new UiError(failKey));
    });
    es.addEventListener("error", () => {
      es.close();
      reject(new UiError("job.stream_disconnected"));
    });
  });
}

/** idの一致するノードを木から探す。構造変更で追加されたGameObjectを選ぶのに使う */
function findNodeById(nodes: GameObjectNode[], id: string): GameObjectNode | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    const hit = findNodeById(node.children, id);
    if (hit) return hit;
  }
  return null;
}

/**
 * 「Prefabで隠しているもの」の一覧の1行。
 *
 * GameObjectとコンポーネントは**同じ列に並べる**（どちらも「Prefabに実体は残って
 * いるのに、ここでは出さないと指定してあるもの」で、ユーザーから見れば同じ困りごと）。
 * ただし**戻したあとに何が起きるかが違う**ので、行には種別を必ず出す。
 */
type RemovedRow =
  | { kind: "gameobject"; entry: RemovedGameObjectEntry }
  | { kind: "component"; entry: RemovedComponentEntry };

/** キー生成: componentIndexとpropertyPathの組で一意になる */
function editKey(componentIndex: number, path: string): string {
  return `${componentIndex}:${path}`;
}

/**
 * 複合型の成分ラベル。ここに載っている型はカンマ区切りの値としてやり取りし、
 * 成分ごとにnumber inputを並べる（Unity本体のInspectorと同じ形）。
 *
 * Quaternionが3成分なのは、回転を**オイラー角**で扱っているため
 * （クォータニオンの4成分をそのまま人間に触らせても意味がない）。
 */
const AXIS_LABELS: Record<string, string[]> = {
  Vector2: ["X", "Y"],
  Vector3: ["X", "Y", "Z"],
  Vector4: ["X", "Y", "Z", "W"],
  Quaternion: ["X", "Y", "Z"],
  Color: ["R", "G", "B", "A"],
};

/** 1成分だけの数値として扱う型（LayerMaskは生のビットマスク値） */
const SCALAR_NUMBER_TYPES = ["Integer", "Float", "LayerMask"];

/**
 * ドロップダウン内でのEnterを、外側の「Enterで保存」に伝えないためのハンドラ。
 *
 * `<select>` にとってEnterは「いま合わせている選択肢で確定する」という
 * ネイティブの意味を持つ。これをそのまま外へ通すと、**選択肢を選んだ瞬間に
 * 保存まで走ってしまい**、保存バーで見直す機会が無くなる（実機で確認した）。
 * マウスで選んだ場合は保存されないので、操作方法によって挙動も食い違っていた。
 */
function stopEnterPropagation(e: React.KeyboardEvent) {
  if (e.key === "Enter") e.stopPropagation();
}

/** カンマ区切りの値を成分ごとに分ける。足りない分は"0"で埋める */
function splitAxes(value: string, count: number): string[] {
  const parts = value.split(",");
  return Array.from({ length: count }, (_, i) => parts[i]?.trim() ?? "0");
}

/** RGBA成分から色見本用のCSS色を作る。読めない値のときは指定なし扱いにする */
function swatchColor(parts: string[]): string | undefined {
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
function validateEdits(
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
function normalizeForSearch(s: string): string {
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
type PropertyGroup = { parent: PropertyEntry; children: PropertyEntry[] };

function groupProperties(properties: PropertyEntry[]): PropertyGroup[] {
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

export function HierarchyPanel() {
  const t = useT();
  const [assetType, setAssetType] = useState<"scene" | "prefab">("scene");
  const [scenes, setScenes] = useState<SceneEntry[]>([]);
  const [selectedScene, setSelectedScene] = useState("");
  const [prefabs, setPrefabs] = useState<PrefabEntry[]>([]);
  const [selectedPrefab, setSelectedPrefab] = useState("");
  const [roots, setRoots] = useState<GameObjectNode[] | null>(null);
  // 実際にダンプされた対象（ドロップダウンの現在値と食い違うことがあるため
  // 別管理にしている。タスク2で発見したバグ: dumpedScenePathを使わず
  // ドロップダウンの値をそのまま使うと、ページ再読み込み直後などに
  // 別シーン/Prefabを対象にしてしまいGameObjectが見つからなくなる）
  const [dumpedScenePath, setDumpedScenePath] = useState<string | null>(null);
  const [dumpedPrefabPath, setDumpedPrefabPath] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [running, setRunning] = useState(false);

  const [selectedNode, setSelectedNode] = useState<GameObjectNode | null>(null);
  const [inspectorDetail, setInspectorDetail] = useState<InspectorResponse | null>(null);
  const [inspectorRunning, setInspectorRunning] = useState(false);
  const [inspectorError, setInspectorError] = useState<unknown>(null);
  const [pendingEdits, setPendingEdits] = useState<Map<string, PropertyEdit>>(new Map());
  const [saving, setSaving] = useState(false);
  // 保存前の入力チェックに引っかかった理由。APIエラーとは別物なので
  // ErrorNoticeではなく保存ボタンの近くに出す
  const [validationError, setValidationError] = useState<string | null>(null);

  // 構造的な変更（選択中のGameObjectの配下にPrefabを追加する）
  const [addPrefabPath, setAddPrefabPath] = useState("");
  const [addPrefabFilter, setAddPrefabFilter] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<unknown>(null);
  /**
   * 追加を実行しなかった理由（先に片付けてほしい前提条件）。
   * APIや実行の失敗とは別物なので、ErrorNoticeの「予期しないエラー」には流さない
   */
  const [addBlockReason, setAddBlockReason] = useState<string | null>(null);
  /** 追加の結果。「追加したが選択できなかった」も含めてそのまま出す */
  const [addNotice, setAddNotice] = useState<string | null>(null);

  // 構造的な変更（選択中のGameObjectを削除する）
  /**
   * 削除の確認待ちかどうか。**Undoが無い**（戻す手段はGitパネルだけ）ので、
   * ボタン一発では実行せず、対象名を出したうえでもう一度押させる
   */
  const [deleteConfirming, setDeleteConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<unknown>(null);
  /** 削除を実行しなかった理由（addBlockReasonと同じ扱い。異常ではない） */
  const [deleteBlockReason, setDeleteBlockReason] = useState<string | null>(null);
  /** 削除の結果。**何が起きたのか**（removalKind）まで含めて出す */
  const [deleteNotice, setDeleteNotice] = useState<string | null>(null);

  // 隠しているもの（Prefabの削除オーバーライド。GameObjectとコンポーネントの両方）の
  // 一覧と、1件だけ戻す操作。**ツリーには出てこないものを扱う**ので、
  // 選択の有無に関係なくツリーの下に常設する
  const [removedGameObjects, setRemovedGameObjects] = useState<RemovedGameObjectEntry[]>([]);
  const [removedComponents, setRemovedComponents] = useState<RemovedComponentEntry[]>([]);
  /** いま戻しているものの assetId（行ごとにボタンの表示を変えるため） */
  const [restoringAssetId, setRestoringAssetId] = useState<string | null>(null);
  const [restoreNotice, setRestoreNotice] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState<unknown>(null);
  /** 戻す操作を実行しなかった理由（addBlockReason / deleteBlockReason と同じ扱い） */
  const [restoreBlockReason, setRestoreBlockReason] = useState<string | null>(null);

  /** 巻き戻したあとの取り直しの状態（成功・失敗とも履歴パネルではなくここに出す） */
  const [revertReloading, setRevertReloading] = useState(false);
  const [revertNotice, setRevertNotice] = useState<string | null>(null);
  const [revertError, setRevertError] = useState<unknown>(null);
  /**
   * すでに取り直した巻き戻しの連番（同じ合図で二度ダンプしない）。
   * 描画には関わらないのでstateではなくrefで持つ
   */
  const handledRevertSeq = useRef(0);

  const { requestRecapture } = useAutoPreview();
  // 書き込む操作のたびに履歴が1件増えるので、履歴パネルに取り直させる。
  // 巻き戻し（履歴パネルから実行される）のあとは、ここでツリーを取り直す
  const { bumpHistory, lastRevert } = useHistory();

  const loadScenes = useCallback(async () => {
    try {
      const res = await fetchScenes();
      setScenes(res.scenes);
      setSelectedScene((prev) => prev || res.scenes[0]?.assetPath || "");
    } catch (e) {
      setError(e);
    }
  }, []);

  const loadPrefabs = useCallback(async () => {
    try {
      const res = await fetchPrefabs();
      setPrefabs(res.prefabs);
      setSelectedPrefab((prev) => prev || res.prefabs[0]?.assetPath || "");
    } catch (e) {
      setError(e);
    }
  }, []);

  /**
   * ダンプの結果を画面に反映する。
   *
   * **「隠しているものの一覧」もここで必ず一緒に更新する。** ツリーと別々に
   * 更新すると、追加・削除・巻き戻しのあとに一覧だけ古いまま残り、
   * すでに戻したものが並んでいる（＝画面が嘘をつく）ことになる。
   * 一覧はUnityのダンプに相乗りしているので、同じ瞬間の状態が必ず入っている
   */
  const applyHierarchy = useCallback((tree: HierarchyResponse) => {
    setRoots(tree.roots);
    setDumpedScenePath(tree.scenePath || null);
    setDumpedPrefabPath(tree.prefabPath || null);
    setRemovedGameObjects(tree.removedGameObjects ?? []);
    setRemovedComponents(tree.removedComponents ?? []);
  }, []);

  /** 取得できたら、そのツリーがどこ由来かを返す（呼び出し側が取得元の変化を見るため） */
  const loadHierarchy = useCallback(async (): Promise<{
    scenePath: string | null;
    prefabPath: string | null;
  } | null> => {
    try {
      const res = await fetchHierarchy();
      applyHierarchy(res);
      return { scenePath: res.scenePath || null, prefabPath: res.prefabPath || null };
    } catch {
      // まだダンプされていない場合は404。エラー扱いにはしない（初回は当然未生成）
      setRoots(null);
      setRemovedGameObjects([]);
      setRemovedComponents([]);
      return null;
    }
  }, [applyHierarchy]);

  useEffect(() => {
    // マウント時のデータ取得。eslint-config-nextの`set-state-in-effect`は
    // 標準的なfetch-on-mountパターンも一律で検知するため無効化する
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadScenes();
    void loadPrefabs();
    void loadHierarchy();
  }, [loadScenes, loadPrefabs, loadHierarchy]);

  const refresh = async () => {
    // 取得元が変わったかを見るために、取り直す前の値を控えておく
    const prevScene = dumpedScenePath;
    const prevPrefab = dumpedPrefabPath;

    setRunning(true);
    setError(null);

    try {
      const job =
        assetType === "prefab"
          ? await submitHierarchyDumpJob(undefined, selectedPrefab || undefined)
          : await submitHierarchyDumpJob(selectedScene || undefined);
      const es = new EventSource(`/api/jobs/${job.id}/logs/stream`);

      await new Promise<void>((resolve, reject) => {
        // ログ行はbackendが集約バスへ流している（ログパネルで読める）。
        // **ここで購読していなかったのがS5の発端**で、Unityの起動に失敗すると
        // 「詳細は…を参照」とだけ出て抜粋がどこにも出なかった
        es.addEventListener("done", (ev) => {
          const data = JSON.parse((ev as MessageEvent).data) as {
            state: "completed" | "failed";
            reason?: string;
          };
          es.close();
          if (data.state === "completed") {
            resolve();
          } else {
            reject(
              data.reason
                ? new Error(data.reason)
                : new UiError("hierarchy.job.hierarchy_dump_failed"),
            );
          }
        });
        es.addEventListener("error", () => {
          es.close();
          reject(new UiError("job.stream_disconnected"));
        });
      });
      const loaded = await loadHierarchy();

      // **取得元が変わったら選択を解除する。**
      // シーンで選んだままPrefabに切り替えると、Inspectorには表示中のツリーに
      // 存在しないGameObjectが残り、その存在しない対象に対して追加・削除の
      // ボタンが出てしまう（識別子の形式が違うので実行すれば必ず失敗する）
      if (
        loaded &&
        (loaded.scenePath !== prevScene || loaded.prefabPath !== prevPrefab)
      ) {
        clearSelection();
      }
    } catch (e) {
      setError(e);
    } finally {
      setRunning(false);
    }
  };

  /** targetIdのInspectorをUnity経由で取得しなおす（選択時・保存後の両方で使う） */
  const runInspectorDump = async (targetId: string) => {
    const job = await submitInspectorDumpJob(
      targetId,
      dumpedScenePath ?? undefined,
      dumpedPrefabPath ?? undefined,
    );
    const es = new EventSource(`/api/jobs/${job.id}/logs/stream`);

    await new Promise<void>((resolve, reject) => {
      es.addEventListener("done", (ev) => {
        const data = JSON.parse((ev as MessageEvent).data) as {
          state: "completed" | "failed";
          reason?: string;
        };
        es.close();
        if (data.state === "completed") resolve();
        else
          reject(
            data.reason
              ? new Error(data.reason)
              : new UiError("hierarchy.job.inspector_failed"),
          );
      });
      es.addEventListener("error", () => {
        es.close();
        reject(new UiError("job.stream_disconnected"));
      });
    });
    setInspectorDetail(await fetchInspector());
  };

  /**
   * 選択中のGameObjectの配下にPrefabを追加する（構造的な変更）。
   *
   * 値の編集と決定的に違うのは、**追加されたGameObjectは操作前には
   * 指しようがない**こと。idは結果として受け取り、Hierarchyを取り直してから
   * そのidでノードを探して選択する（楽観的更新はしない）。
   */
  const addPrefabUnderSelected = async () => {
    if (!selectedNode || !addPrefabPath || adding) return;

    // 未保存の編集を黙って捨てない。追加すると選択が移りInspectorを取り直すため、
    // ここで残っている変更は失われる
    if (pendingEdits.size > 0) {
      setAddNotice(null);
      setAddError(null);
      setAddBlockReason(
        t("hierarchy.unsaved.add", { count: pendingEdits.size }),
      );
      return;
    }

    setAdding(true);
    setAddError(null);
    setAddNotice(null);
    setAddBlockReason(null);
    try {
      const job = await submitAddPrefabJob(
        selectedNode.id,
        addPrefabPath,
        dumpedScenePath ?? undefined,
        dumpedPrefabPath ?? undefined,
        t("hierarchy.add.job_label", {
          parent: selectedNode.name,
          prefab: addPrefabPath.split("/").pop() ?? addPrefabPath,
        }),
      );
      await awaitJobDone(job.id, "hierarchy.job.add_prefab_failed");

      const result = await fetchStructuralEditResult();

      // 構造が変わっているので、表示中のツリーは必ず作り直す。
      // **Unityにダンプし直させるところまでやる**（`GET /api/hierarchy` は
      // 最後にダンプされたJSONを読むだけなので、これが無いと追加前のツリーが
      // 返り、追加したGameObjectが「見つからない」ことになる）
      const dumpJob = await submitHierarchyDumpJob(
        dumpedScenePath ?? undefined,
        dumpedPrefabPath ?? undefined,
      );
      await awaitJobDone(dumpJob.id, "hierarchy.job.hierarchy_dump_failed");
      const tree = await fetchHierarchy();
      applyHierarchy(tree);

      const added = findNodeById(tree.roots, result.newId);
      if (added) {
        setAddNotice(t("hierarchy.add.done", { name: result.newName ?? "" }));
        await selectNode(added);
      } else {
        // **別のものを選ばない。** 選択は追加先のまま残し、選べなかったことを出す
        setAddNotice(
          t("hierarchy.add.done_not_found", { name: result.newName ?? "" }),
        );
      }

      // 自動再撮影（保存と同じ扱い）。撮影の失敗は追加の成否と関係ないので待たない
      requestRecapture(tree.scenePath || undefined);
    } catch (e) {
      setAddError(e);
    } finally {
      setAdding(false);
      // 失敗した操作も履歴に残る（何も書かれていないことの記録になる）ので、
      // 成否にかかわらず取り直しの合図を出す
      bumpHistory();
    }
  };

  /**
   * 削除の結果を人間が読める1行にする。
   *
   * **「削除しました」だけでは画面が嘘をつく。** Prefab由来のGameObjectを消しても
   * Prefabアセットからは消えておらず、増えたのは「ここでは出さない」という
   * オーバーライドだけなので、同じPrefabを使う他の場所には影響しない。
   */
  const describeDeletion = (result: StructuralEditResult): string => {
    switch (result.removalKind) {
      case "added-override-removed":
        return t("hierarchy.delete.done_added_override", {
          name: result.deletedName ?? "",
        });
      case "removed-override":
        return t("hierarchy.delete.done_removed_override", {
          name: result.deletedName ?? "",
          path: result.sourcePrefabPath ?? "",
        });
      default:
        return t("hierarchy.delete.done", { name: result.deletedName ?? "" });
    }
  };

  /**
   * 選択中のGameObjectを削除する（構造的な変更）。
   *
   * 追加と対称に見えるが、**Undoが無い**のと、**消した対象は操作後には
   * 指せない**のが違う。削除後は親を選び直す（親は必ず存在する。ルートは
   * Unity側とbackendの入口の両方で断っている）。
   */
  const deleteSelected = async () => {
    if (!selectedNode || deleting) return;

    // 未保存の編集を黙って捨てない（追加と同じガード）。
    // 削除すると選択が親に移りInspectorを取り直すため、残っている変更は失われる
    if (pendingEdits.size > 0) {
      setDeleteNotice(null);
      setDeleteError(null);
      setDeleteConfirming(false);
      setDeleteBlockReason(
        t("hierarchy.unsaved.delete", { count: pendingEdits.size }),
      );
      return;
    }

    setDeleting(true);
    setDeleteConfirming(false);
    setDeleteError(null);
    setDeleteNotice(null);
    setDeleteBlockReason(null);
    try {
      const job = await submitDeleteGameObjectJob(
        selectedNode.id,
        dumpedScenePath ?? undefined,
        dumpedPrefabPath ?? undefined,
        t("hierarchy.delete.job_label", { name: selectedNode.name }),
      );
      await awaitJobDone(job.id, "hierarchy.job.delete_failed");

      const result = await fetchStructuralEditResult();

      // 構造が変わっているので、Unityにダンプし直させてからツリーを作り直す
      // （`GET /api/hierarchy` は最後にダンプされたJSONを読むだけ）
      const dumpJob = await submitHierarchyDumpJob(
        dumpedScenePath ?? undefined,
        dumpedPrefabPath ?? undefined,
      );
      await awaitJobDone(dumpJob.id, "hierarchy.job.hierarchy_dump_failed");
      const tree = await fetchHierarchy();
      applyHierarchy(tree);

      setDeleteNotice(describeDeletion(result));

      if (!result.hadParent) {
        // シーンのルート直下を消した場合。選ぶ先が無いのは**異常ではない**ので、
        // 「見つからなかった」とは書かずに選択なしへ戻す
        clearSelection();
      } else {
        // 消した対象はもう選べないので親へ移る。
        // **見つからなければ別のものを選ばない**（追加のときと同じ方針）
        const parent = findNodeById(tree.roots, result.parentId);
        if (parent) {
          await selectNode(parent);
        } else {
          clearSelection();
          setDeleteNotice(
            t("hierarchy.delete.done_no_parent", {
              message: describeDeletion(result),
            }),
          );
        }
      }

      // 自動再撮影（保存・追加と同じ扱い）。撮影の失敗は削除の成否と関係ないので待たない
      requestRecapture(tree.scenePath || undefined);
    } catch (e) {
      setDeleteError(e);
    } finally {
      setDeleting(false);
      bumpHistory();
    }
  };

  /**
   * 隠していたもの（GameObject／コンポーネント）を**1件だけ**戻す。
   *
   * 履歴からの巻き戻しと違って、**後の変更を巻き込まない**（あちらはファイル1本の
   * 時間を戻す）。戻せるのはPrefabに実体が残っているものだけで、一覧に出ているのも
   * それだけ。
   *
   * 一覧は前回のダンプの内容なので古いことがある。**Unity側が `assetId` で
   * 現物と突き合わせてから戻す**ので、古い一覧から押しても別のものは復活しない
   * （突き合わせに失敗したらファイルを1バイトも書かずに失敗する）。
   *
   * 戻したあとに選ぶ先は、GameObjectなら**戻ったもの自身**、コンポーネントなら
   * **それが付いたGameObject**（Inspectorに戻ってきたコンポーネントが出る）。
   * どちらも結果の `newId` として返ってくるので、ここでは区別しない。
   */
  const restoreRemoved = async (row: RemovedRow) => {
    if (restoringAssetId) return;

    // 未保存の編集を黙って捨てない（追加・削除と同じガード）。
    // 戻したものを選ぶためにInspectorを取り直すので、残っている変更は失われる
    if (pendingEdits.size > 0) {
      setRestoreNotice(null);
      setRestoreError(null);
      setRestoreBlockReason(
        t("hierarchy.unsaved.restore", { count: pendingEdits.size }),
      );
      return;
    }

    const assetId = row.entry.assetId;
    const isComponent = row.kind === "component";
    /** 戻す先の呼び名（コンポーネントは付いていたGameObject、GameObjectはインスタンス） */
    const restoreTo = isComponent
      ? (row.entry.gameObjectPath.split("/").pop() ?? row.entry.gameObjectPath)
      : row.entry.instanceName;
    const what = isComponent ? row.entry.typeName : row.entry.name;

    setRestoringAssetId(assetId);
    setRestoreNotice(null);
    setRestoreError(null);
    setRestoreBlockReason(null);
    try {
      const submit = isComponent
        ? submitRevertRemovedComponentJob
        : submitRevertRemovedGameObjectJob;
      const job = await submit(
        row.entry.instanceId,
        assetId,
        dumpedScenePath ?? undefined,
        dumpedPrefabPath ?? undefined,
        t("hierarchy.restore.job_label", { what, where: restoreTo }),
      );
      await awaitJobDone(
        job.id,
        isComponent
          ? "hierarchy.job.restore_component_failed"
          : "hierarchy.job.restore_gameobject_failed",
      );

      const result = await fetchStructuralEditResult();

      // 構造が変わっているので、Unityにダンプし直させてからツリーと一覧を作り直す
      // （`GET /api/hierarchy` は最後にダンプされたJSONを読むだけ）
      const dumpJob = await submitHierarchyDumpJob(
        dumpedScenePath ?? undefined,
        dumpedPrefabPath ?? undefined,
      );
      await awaitJobDone(dumpJob.id, "hierarchy.job.hierarchy_dump_failed");
      const tree = await fetchHierarchy();
      applyHierarchy(tree);

      const restored = result.newId ? findNodeById(tree.roots, result.newId) : null;
      const where = isComponent ? (result.restoredOnName || restoreTo) : restoreTo;
      if (restored) {
        setRestoreNotice(
          t("hierarchy.restore.done", {
            name: result.restoredName ?? "",
            where,
          }),
        );
        await selectNode(restored);
      } else {
        // **別のものを選ばない**（追加・削除と同じ方針）。
        // 戻す操作自体は成功しているので、そう読める文言にする
        setRestoreNotice(
          t("hierarchy.restore.done_not_found", {
            name: result.restoredName ?? "",
            where,
          }),
        );
      }

      // 自動再撮影（編集・追加・削除と同じ扱い）。撮影の失敗は戻す操作の成否と関係ない
      requestRecapture(tree.scenePath || undefined);
    } catch (e) {
      setRestoreError(e);
    } finally {
      setRestoringAssetId(null);
      // 失敗した操作も履歴に残る（何も書かれていないことの記録になる）
      bumpHistory();
    }
  };

  const selectNode = async (node: GameObjectNode) => {
    setSelectedNode(node);
    setInspectorDetail(null);
    setInspectorError(null);
    setPendingEdits(new Map());
    setValidationError(null);
    // 別のGameObjectに移ったら削除の確認は取り消す
    // （前の対象で構えた「本当に削除する」が新しい対象に効いてはいけない）
    setDeleteConfirming(false);
    setDeleteBlockReason(null);
    setInspectorRunning(true);
    try {
      await runInspectorDump(node.id);
    } catch (e) {
      setInspectorError(e);
    } finally {
      setInspectorRunning(false);
    }
  };

  /**
   * 「未保存の変更があるので実行しなかった」という表示を消す。
   *
   * **保存・破棄で前提条件が解消したら消さないと画面が嘘をつく**
   * （もう変更は残っていないのに「先に保存するか破棄してください」が出たままになる）。
   */
  const clearUnsavedEditBlocks = () => {
    setAddBlockReason(null);
    setDeleteBlockReason(null);
    setRestoreBlockReason(null);
  };

  /**
   * 選択を解除する（Inspectorも追加・削除の入り口も消える）。
   *
   * **「選択なし」は正式な状態**。シーンのルート直下を消したときは選ぶ先が無いし、
   * Hierarchyの取得元がシーン⇄Prefabで変わったときは、前の選択はもう
   * 表示中のツリーに存在しない
   */
  const clearSelection = () => {
    setSelectedNode(null);
    setInspectorDetail(null);
    setInspectorError(null);
    setPendingEdits(new Map());
    setValidationError(null);
    setDeleteConfirming(false);
    clearUnsavedEditBlocks();
  };

  const handlePropertyChange = (
    componentIndex: number,
    path: string,
    type: string,
    value: string,
  ) => {
    setPendingEdits((prev) => {
      const next = new Map(prev);
      next.set(editKey(componentIndex, path), { componentIndex, path, type, value });
      return next;
    });
  };

  const saveEdits = async () => {
    if (!selectedNode || pendingEdits.size === 0) return;

    // 数値として読めない値はUnity側で保存ごと中断される。送る前に止めて理由を出す
    const edits = [...pendingEdits.values()];
    const invalid = validateEdits(edits, inspectorDetail, t);
    setValidationError(invalid);
    if (invalid) return;

    setSaving(true);
    setInspectorError(null);
    try {
      const job = await submitApplyEditJob(
        selectedNode.id,
        edits,
        dumpedScenePath ?? undefined,
        dumpedPrefabPath ?? undefined,
        t("hierarchy.save.job_label", {
          name: selectedNode.name,
          count: edits.length,
        }),
      );
      const es = new EventSource(`/api/jobs/${job.id}/logs/stream`);

      await new Promise<void>((resolve, reject) => {
        es.addEventListener("done", (ev) => {
          const data = JSON.parse((ev as MessageEvent).data) as {
            state: "completed" | "failed";
            reason?: string;
          };
          es.close();
          if (data.state === "completed") resolve();
          else
            reject(
              data.reason
                ? new Error(data.reason)
                : new UiError("hierarchy.job.save_failed"),
            );
        });
        es.addEventListener("error", () => {
          es.close();
          reject(new UiError("job.stream_disconnected"));
        });
      });
      // 保存できたことをUnity側の実際の値で確認する（楽観的更新はしない）
      await runInspectorDump(selectedNode.id);
      setPendingEdits(new Map());
      clearUnsavedEditBlocks();
      // 自動再撮影。トグルの判定・デバウンス・重複排除はprovider側に任せる。
      // 撮影が失敗しても編集は成功しているので、ここでは待たないしthrowもさせない
      requestRecapture(dumpedScenePath ?? undefined);
    } catch (e) {
      // 失敗時はpendingEditsを保持したまま（入力済みの値を失わせない）。
      // シーン側は保存前にthrowしているため変更前の値のまま保たれている
      setInspectorError(e);
    } finally {
      setSaving(false);
      bumpHistory();
    }
  };

  /**
   * 巻き戻しのあとにHierarchyを取り直す（巻き戻し自体は履歴パネルが実行する）。
   *
   * **巻き戻したのが表示中と別のファイルでも取り直す。** Prefabを戻すと、
   * そのPrefabを使っているシーンのツリーも変わるため。
   * `GET /api/hierarchy` は最後にダンプされたJSONを読むだけなので、
   * **Unityにダンプし直させるところまでやる**（追加・削除と同じ）。
   */
  useEffect(() => {
    if (!lastRevert || lastRevert.seq === handledRevertSeq.current) return;
    // 同じ合図で二度走らせない（React Strict Modeの二重実行も含む）
    handledRevertSeq.current = lastRevert.seq;
    // まだ一度もダンプしていなければ取り直す対象が無い（開いた時に取る）
    if (!dumpedScenePath && !dumpedPrefabPath) return;

    const revertedPath = lastRevert.assetPath;
    void (async () => {
      setRevertReloading(true);
      setRevertError(null);
      setRevertNotice(null);
      try {
        const dumpJob = await submitHierarchyDumpJob(
          dumpedScenePath ?? undefined,
          dumpedPrefabPath ?? undefined,
        );
        await awaitJobDone(dumpJob.id, "hierarchy.job.hierarchy_dump_failed");
        const tree = await fetchHierarchy();
        applyHierarchy(tree);

        // 未保存の変更は巻き戻し前の値に対するもの。黙って残すと
        // 「保存したら古い値が書かれる」ことになるので捨てて、捨てたと言う
        const dropped = pendingEdits.size;
        setPendingEdits(new Map());
        setValidationError(null);
        const droppedNote =
          dropped > 0 ? t("hierarchy.revert.dropped", { count: dropped }) : "";

        const kept = selectedNode ? findNodeById(tree.roots, selectedNode.id) : null;
        if (selectedNode && !kept) {
          // **別のものを勝手に選ばない**（追加・削除と同じ方針）
          clearSelection();
          setRevertNotice(
            t("hierarchy.revert.done_deselected", {
              path: revertedPath,
              dropped: droppedNote,
            }),
          );
        } else {
          setRevertNotice(
            t("hierarchy.revert.done", {
              path: revertedPath,
              dropped: droppedNote,
            }),
          );
          // 選択が残っているなら、Inspectorの値も巻き戻し後のもので取り直す
          // （古い値が出たままだと画面が嘘をつく）
          if (kept) {
            try {
              await runInspectorDump(kept.id);
            } catch (e) {
              setInspectorError(e);
            }
          }
        }
      } catch (e) {
        setRevertError(e);
      } finally {
        setRevertReloading(false);
      }
    })();
    // 巻き戻しの合図だけをきっかけにする（他の値は実行時の状態を読むだけ）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastRevert, handledRevertSeq]);

  // GameObjectとコンポーネントを1つの列にまとめる（表示の順はダンプの順のまま）
  const removedRows: RemovedRow[] = [
    ...removedGameObjects.map((entry) => ({ kind: "gameobject" as const, entry })),
    ...removedComponents.map((entry) => ({ kind: "component" as const, entry })),
  ];

  return (
    <div className={styles.fileBrowser}>
      <div className={styles.fileBrowserToolbar}>
        <select
          value={assetType}
          onChange={(e) => setAssetType(e.target.value as "scene" | "prefab")}
          disabled={running}
        >
          <option value="scene">{t("hierarchy.type.scene")}</option>
          <option value="prefab">Prefab</option>
        </select>
        {assetType === "scene" ? (
          <select
            value={selectedScene}
            onChange={(e) => setSelectedScene(e.target.value)}
            disabled={running || scenes.length === 0}
          >
            {scenes.length === 0 && (
              <option value="">{t("hierarchy.no_scenes")}</option>
            )}
            {scenes.map((s) => (
              <option key={s.assetPath} value={s.assetPath}>
                {s.name}
              </option>
            ))}
          </select>
        ) : (
          <select
            value={selectedPrefab}
            onChange={(e) => setSelectedPrefab(e.target.value)}
            disabled={running || prefabs.length === 0}
          >
            {prefabs.length === 0 && (
              <option value="">{t("hierarchy.no_prefabs")}</option>
            )}
            {prefabs.map((p) => (
              <option key={p.assetPath} value={p.assetPath}>
                {p.name}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          className={styles.uploadButton}
          onClick={() => void refresh()}
          disabled={running}
        >
          {running ? t("hierarchy.loading") : t("hierarchy.refresh")}
        </button>
      </div>

      {error ? <ErrorNotice error={error} onRetry={() => void refresh()} /> : null}

      <PanelActivity
        running={running}
        runningLabel={t("hierarchy.fetching")}
      />

      {/*
        削除の結果は**選択の外に出す**。ルート直下を消すと選択が無くなるので、
        選択中のブロックの中に置くと「消えたことを伝える文言ごと消える」
        （操作は成功しているのに画面が何も言わない状態になる）
      */}
      {deleteNotice && <p className={styles.structuralAddNotice}>{deleteNotice}</p>}
      {deleteError ? <ErrorNotice error={deleteError} /> : null}

      {/*
        戻した結果も**一覧の外**に出す。最後の1件を戻すとセクションごと消えるので、
        中に置くと「戻したという文言ごと消える」（削除の通知で踏んだのと同じ形）
      */}
      {restoreNotice && <p className={styles.structuralAddNotice}>{restoreNotice}</p>}
      {restoreError ? <ErrorNotice error={restoreError} /> : null}

      {/* 巻き戻しは履歴パネルから実行されるが、**ツリーを取り直したのはこちら**なので
          結果もここに出す（選択が解除されることがあるので選択の外に置く） */}
      {revertReloading && (
        <p className={styles.muted}>{t("hierarchy.revert_reloading")}</p>
      )}
      {revertNotice && <p className={styles.structuralAddNotice}>{revertNotice}</p>}
      {revertError ? <ErrorNotice error={revertError} /> : null}

      {dumpedScenePath && (
        <p className={styles.muted}>
          {t("hierarchy.scene_label", { path: dumpedScenePath })}
        </p>
      )}
      {dumpedPrefabPath && (
        <p className={styles.muted}>
          {t("hierarchy.prefab_label", { path: dumpedPrefabPath })}
        </p>
      )}

      {roots === null && !running && !error && (
        <p className={styles.muted}>{t("hierarchy.not_dumped")}</p>
      )}

      {roots !== null && roots.length > 0 && (
        <ul className={styles.hierarchyRoot}>
          {roots.map((node) => (
            <TreeNode
              key={node.id}
              node={node}
              depth={0}
              selectedId={selectedNode?.id ?? null}
              onSelect={(n) => void selectNode(n)}
            />
          ))}
        </ul>
      )}

      {/*
        隠しているもの（Prefabの削除オーバーライド）の一覧。GameObjectとコンポーネントを
        同じ列に並べ、行に種別を出す。

        **ツリーには原理的に出てこないものを扱う**ので、選択に関係なくここに常設する。
        出るのは「Prefabに実体が残っていて、ここでは出さないと指定してあるもの」だけ。
        実体ごと消したもの・追加を取り消したものは出ない（履歴からの巻き戻しの領分）
        ——**「消したものは何でもここから戻せる」と読めてはいけない**ので、
        対象の範囲と、履歴との違い（後の変更を巻き込むかどうか）を説明文に書いている
      */}
      {removedRows.length > 0 && (
        <div className={styles.removedSection}>
          <p className={styles.removedTitle}>
            {t("hierarchy.removed.title", { count: removedRows.length })}
          </p>
          <p className={styles.removedNote}>
            {t("hierarchy.removed.note_before")}
            <br />
            {t("hierarchy.removed.note_after_before")}
            <strong>{t("hierarchy.removed.note_strong")}</strong>
            {t("hierarchy.removed.note_after")}
          </p>
          <ul className={styles.removedList}>
            {removedRows.map((row) => (
              <li
                key={`${row.entry.instanceId} ${row.entry.assetId}`}
                className={styles.removedItem}
              >
                <span className={styles.removedItemBody}>
                  <span className={styles.removedName}>
                    <span className={styles.removedKind}>
                      {row.kind === "component"
                        ? t("hierarchy.removed.kind_component")
                        : t("hierarchy.removed.kind_gameobject")}
                    </span>
                    {row.kind === "component" ? row.entry.typeName : row.entry.name}
                  </span>
                  <span className={styles.removedMeta}>
                    {row.kind === "component"
                      ? t("hierarchy.removed.attached_to", {
                          path:
                            row.entry.gameObjectPath ||
                            t("hierarchy.removed.unknown"),
                        })
                      : t("hierarchy.removed.parent_was", {
                          path:
                            row.entry.parentPath || t("hierarchy.removed.unknown"),
                        })}
                  </span>
                  <span className={styles.removedMeta}>
                    {t("hierarchy.removed.source", {
                      path:
                        row.entry.sourcePrefabPath ||
                        t("hierarchy.removed.unknown"),
                    })}
                  </span>
                </span>
                <button
                  type="button"
                  className={styles.uploadButton}
                  onClick={() => void restoreRemoved(row)}
                  disabled={restoringAssetId !== null}
                >
                  {restoringAssetId === row.entry.assetId
                    ? t("hierarchy.removed.restoring")
                    : t("hierarchy.removed.restore")}
                </button>
              </li>
            ))}
          </ul>
          {restoreBlockReason && (
            <p className={styles.inspectorValidationError} role="alert">
              {restoreBlockReason}
            </p>
          )}
        </div>
      )}

      {selectedNode && (
        <div className={styles.inspectorSection}>
          {/*
            構造的な変更の入り口。**右クリックメニューにしていない**のは、
            主要な利用端末がスマホ・タブレットで右クリックが無いため。
            選択中のGameObjectの直下に置いて、どこに追加されるのかを明示する
          */}
          <div className={styles.structuralAddBar}>
            <label className={styles.structuralAddLabel}>
              {t("hierarchy.add.label", { name: selectedNode.name })}
            </label>
            <div className={styles.structuralAddRow}>
              <input
                type="text"
                className={styles.inspectorRefFilter}
                placeholder={t("inspector.filter")}
                value={addPrefabFilter}
                disabled={adding}
                onChange={(e) => setAddPrefabFilter(e.target.value)}
                onKeyDown={stopEnterPropagation}
              />
              <select
                className={styles.inspectorEditInput}
                value={addPrefabPath}
                disabled={adding || prefabs.length === 0}
                onChange={(e) => setAddPrefabPath(e.target.value)}
                onKeyDown={stopEnterPropagation}
              >
                <option value="" disabled>
                  {prefabs.length === 0
                    ? t("hierarchy.no_prefabs")
                    : t("hierarchy.add.select_prefab")}
                </option>
                {prefabs
                  .filter((p) => {
                    const q = addPrefabFilter.trim().toLowerCase();
                    return (
                      !q ||
                      p.name.toLowerCase().includes(q) ||
                      p.assetPath.toLowerCase().includes(q)
                    );
                  })
                  .map((p) => (
                    <option key={p.assetPath} value={p.assetPath} title={p.assetPath}>
                      {p.name}
                    </option>
                  ))}
              </select>
              <button
                type="button"
                className={styles.uploadButton}
                onClick={() => void addPrefabUnderSelected()}
                disabled={adding || !addPrefabPath}
              >
                {adding ? t("hierarchy.add.adding") : t("hierarchy.add.add")}
              </button>
            </div>
            {addBlockReason && (
              <p className={styles.inspectorValidationError} role="alert">
                {addBlockReason}
              </p>
            )}
            {addNotice && <p className={styles.structuralAddNotice}>{addNotice}</p>}
            {addError ? <ErrorNotice error={addError} /> : null}
          </div>

          {/*
            削除。**Undoが無い**（戻す手段はGitパネルだけ）ので2段階にしてある。
            構えた状態で対象名と「子ごと消える」ことを出してから実行する
          */}
          <div className={styles.structuralAddBar}>
            <label className={styles.structuralAddLabel}>
              {t("hierarchy.delete.label", { name: selectedNode.name })}
            </label>
            {deleteConfirming ? (
              <>
                <p className={styles.inspectorValidationError} role="alert">
                  {t("hierarchy.delete.confirm", { name: selectedNode.name })}
                </p>
                <div className={styles.structuralAddRow}>
                  <button
                    type="button"
                    className={styles.uploadButton}
                    onClick={() => void deleteSelected()}
                    disabled={deleting}
                  >
                    {deleting
                      ? t("hierarchy.delete.deleting")
                      : t("hierarchy.delete.confirm_button")}
                  </button>
                  <button
                    type="button"
                    className={styles.uploadButton}
                    onClick={() => setDeleteConfirming(false)}
                    disabled={deleting}
                  >
                    {t("common.cancel")}
                  </button>
                </div>
              </>
            ) : (
              <div className={styles.structuralAddRow}>
                <button
                  type="button"
                  className={styles.uploadButton}
                  onClick={() => {
                    setDeleteNotice(null);
                    setDeleteError(null);
                    setDeleteBlockReason(null);
                    setDeleteConfirming(true);
                  }}
                  disabled={deleting}
                >
                  {t("hierarchy.delete.button")}
                </button>
              </div>
            )}
            {deleteBlockReason && (
              <p className={styles.inspectorValidationError} role="alert">
                {deleteBlockReason}
              </p>
            )}
            {/* 削除の結果（deleteNotice / deleteError）はツリーの上に出している */}
          </div>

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
                      onClick={() => {
                        setPendingEdits(new Map());
                        setValidationError(null);
                        clearUnsavedEditBlocks();
                      }}
                      disabled={saving}
                    >
                      {t("hierarchy.save.discard")}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
