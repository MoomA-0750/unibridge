"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import {
  fetchHierarchy,
  fetchInspector,
  fetchPrefabs,
  fetchScenes,
  submitApplyEditJob,
  submitHierarchyDumpJob,
  submitInspectorDumpJob,
} from "@/lib/api";
import type {
  ComponentDetail,
  GameObjectNode,
  InspectorResponse,
  PrefabEntry,
  PropertyEdit,
  PropertyEntry,
  SceneEntry,
} from "@/lib/types";
import { useAutoPreview } from "../context/AutoPreviewContext";
import { ErrorNotice } from "./ErrorNotice";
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
        <button
          type="button"
          className={
            node.active ? styles.hierarchyName : styles.hierarchyNameInactive
          }
          title={node.components.join(", ")}
          onClick={() => onSelect(node)}
        >
          {node.name}
        </button>
        <span className={styles.hierarchyComponentCount}>
          {node.components.length}
        </span>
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
): string | null {
  /** 内部名（m_LocalScale）ではなく画面に出ている表示名（Local Scale）で伝える */
  const displayName = (edit: PropertyEdit) =>
    detail?.components[edit.componentIndex]?.properties.find(
      (p) => p.path === edit.path,
    )?.name ?? edit.path;

  for (const edit of edits) {
    const axes = AXIS_LABELS[edit.type];
    const isScalar = SCALAR_NUMBER_TYPES.includes(edit.type);
    if (!axes && !isScalar) continue;

    const labels = axes ?? [""];
    const parts = splitAxes(edit.value, labels.length);
    for (let i = 0; i < labels.length; i++) {
      const raw = parts[i];
      const n = Number(raw);
      const name = displayName(edit);
      const where = axes ? `${name} の ${labels[i]}` : name;
      if (raw === "" || !Number.isFinite(n)) {
        return `${where} が数値になっていません（"${raw}"）`;
      }
      if (
        (edit.type === "Integer" || edit.type === "LayerMask") &&
        !Number.isInteger(n)
      ) {
        return `${where} は整数で指定してください（"${raw}"）`;
      }
    }
  }
  return null;
}

function PropertyInput({
  prop,
  componentIndex,
  pendingValue,
  onChange,
  disabled,
}: {
  prop: PropertyEntry;
  componentIndex: number;
  pendingValue: string | undefined;
  onChange: (componentIndex: number, path: string, type: string, value: string) => void;
  disabled: boolean;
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

  // 列挙型は選択肢から選ばせる。値はoptionsの添字（Unity側の enumValueIndex）
  if (type === "Enum" && prop.options && prop.options.length > 0) {
    return (
      <select
        className={styles.inspectorEditInput}
        value={current}
        disabled={disabled}
        onChange={(e) => emit(e.target.value)}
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
  // 開いている配列のキー（`${componentIndex}:${path}`）。
  // 既定は閉じた状態。BlendShapeWeightは数百件あるため開きっぱなしだと実用にならない
  const [openArrays, setOpenArrays] = useState<Set<string>>(new Set());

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
      />
    ) : (
      prop.value
    );

  /** 未保存の変更がある行かどうか（保存前に「どこを触ったか」が分かるようにする） */
  const isEdited = (prop: PropertyEntry, componentIndex: number) =>
    pendingEdits.has(editKey(componentIndex, prop.path));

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

                    {open &&
                      group.children.map((child) => (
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
  const [log, setLog] = useState<string[]>([]);

  const [selectedNode, setSelectedNode] = useState<GameObjectNode | null>(null);
  const [inspectorDetail, setInspectorDetail] = useState<InspectorResponse | null>(null);
  const [inspectorRunning, setInspectorRunning] = useState(false);
  const [inspectorError, setInspectorError] = useState<unknown>(null);
  const [pendingEdits, setPendingEdits] = useState<Map<string, PropertyEdit>>(new Map());
  const [saving, setSaving] = useState(false);
  // 保存前の入力チェックに引っかかった理由。APIエラーとは別物なので
  // ErrorNoticeではなく保存ボタンの近くに出す
  const [validationError, setValidationError] = useState<string | null>(null);

  const { requestRecapture } = useAutoPreview();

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

  const loadHierarchy = useCallback(async () => {
    try {
      const res = await fetchHierarchy();
      setRoots(res.roots);
      setDumpedScenePath(res.scenePath || null);
      setDumpedPrefabPath(res.prefabPath || null);
    } catch {
      // まだダンプされていない場合は404。エラー扱いにはしない（初回は当然未生成）
      setRoots(null);
    }
  }, []);

  useEffect(() => {
    // マウント時のデータ取得。eslint-config-nextの`set-state-in-effect`は
    // 標準的なfetch-on-mountパターンも一律で検知するため無効化する
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadScenes();
    void loadPrefabs();
    void loadHierarchy();
  }, [loadScenes, loadPrefabs, loadHierarchy]);

  const refresh = async () => {
    setRunning(true);
    setError(null);
    setLog([
      "Hierarchyを取得します（常駐中のUnityが応答すれば1秒以内。常駐が落ちている場合は起動に20秒ほどかかります）…",
    ]);

    try {
      const job =
        assetType === "prefab"
          ? await submitHierarchyDumpJob(undefined, selectedPrefab || undefined)
          : await submitHierarchyDumpJob(selectedScene || undefined);
      const es = new EventSource(`/api/jobs/${job.id}/logs/stream`);

      await new Promise<void>((resolve, reject) => {
        es.addEventListener("log", (ev) => {
          const data = JSON.parse((ev as MessageEvent).data) as { line: string };
          setLog((prev) => [...prev, data.line]);
        });
        es.addEventListener("done", (ev) => {
          const data = JSON.parse((ev as MessageEvent).data) as {
            state: "completed" | "failed";
            reason?: string;
          };
          es.close();
          if (data.state === "completed") {
            resolve();
          } else {
            reject(new Error(data.reason ?? "Hierarchy取得ジョブが失敗しました"));
          }
        });
        es.addEventListener("error", () => {
          es.close();
          reject(new Error("ジョブの進捗ストリームが切断されました"));
        });
      });
      await loadHierarchy();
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
        else reject(new Error(data.reason ?? "Inspector取得ジョブが失敗しました"));
      });
      es.addEventListener("error", () => {
        es.close();
        reject(new Error("ジョブの進捗ストリームが切断されました"));
      });
    });
    setInspectorDetail(await fetchInspector());
  };

  const selectNode = async (node: GameObjectNode) => {
    setSelectedNode(node);
    setInspectorDetail(null);
    setInspectorError(null);
    setPendingEdits(new Map());
    setValidationError(null);
    setInspectorRunning(true);
    try {
      await runInspectorDump(node.id);
    } catch (e) {
      setInspectorError(e);
    } finally {
      setInspectorRunning(false);
    }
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
    const invalid = validateEdits(edits, inspectorDetail);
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
          else reject(new Error(data.reason ?? "保存ジョブが失敗しました"));
        });
        es.addEventListener("error", () => {
          es.close();
          reject(new Error("ジョブの進捗ストリームが切断されました"));
        });
      });
      // 保存できたことをUnity側の実際の値で確認する（楽観的更新はしない）
      await runInspectorDump(selectedNode.id);
      setPendingEdits(new Map());
      // 自動再撮影。トグルの判定・デバウンス・重複排除はprovider側に任せる。
      // 撮影が失敗しても編集は成功しているので、ここでは待たないしthrowもさせない
      requestRecapture(dumpedScenePath ?? undefined);
    } catch (e) {
      // 失敗時はpendingEditsを保持したまま（入力済みの値を失わせない）。
      // シーン側は保存前にthrowしているため変更前の値のまま保たれている
      setInspectorError(e);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={styles.fileBrowser}>
      <div className={styles.fileBrowserToolbar}>
        <select
          value={assetType}
          onChange={(e) => setAssetType(e.target.value as "scene" | "prefab")}
          disabled={running}
        >
          <option value="scene">シーン</option>
          <option value="prefab">Prefab</option>
        </select>
        {assetType === "scene" ? (
          <select
            value={selectedScene}
            onChange={(e) => setSelectedScene(e.target.value)}
            disabled={running || scenes.length === 0}
          >
            {scenes.length === 0 && <option value="">シーンが見つかりません</option>}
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
            {prefabs.length === 0 && <option value="">Prefabが見つかりません</option>}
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
          {running ? "取得中…" : "更新"}
        </button>
      </div>

      {error ? <ErrorNotice error={error} onRetry={() => void refresh()} /> : null}

      {(running || log.length > 0) && (
        <div className={styles.vpmLog}>
          {log.map((line, i) => (
            <div key={i}>{line}</div>
          ))}
        </div>
      )}

      {dumpedScenePath && (
        <p className={styles.muted}>シーン: {dumpedScenePath}</p>
      )}
      {dumpedPrefabPath && (
        <p className={styles.muted}>Prefab: {dumpedPrefabPath}</p>
      )}

      {roots === null && !running && !error && (
        <p className={styles.muted}>
          まだHierarchyが取得されていません。「更新」を押してください。
        </p>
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

      {selectedNode && (
        <div className={styles.inspectorSection}>
          {inspectorRunning && (
            <p className={styles.muted}>
              {selectedNode.name} を取得中…（常駐Unityが落ちている場合は起動に20秒ほどかかります）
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
                        ? "保存中…（常駐Unityが落ちている場合は起動に20秒ほどかかります）"
                        : `変更した${pendingEdits.size}件を保存`}
                    </button>
                    <button
                      type="button"
                      className={styles.inspectorDiscardButton}
                      onClick={() => {
                        setPendingEdits(new Map());
                        setValidationError(null);
                      }}
                      disabled={saving}
                    >
                      破棄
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
