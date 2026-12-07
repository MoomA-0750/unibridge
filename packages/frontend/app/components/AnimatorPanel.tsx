"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { fetchAnimatorController, submitAnimatorEdit, type AnimatorEditOp } from "@/lib/api";
import { awaitJobDone } from "@/lib/jobs";
import { useHistory } from "../context/HistoryContext";
import { PopupMenu } from "./PopupMenu";
import {
  requestOpenClip,
  type AnimLayer,
  type AnimMachine,
  type AnimParam,
  type AnimState,
  type AnimTransition,
  type AnimatorDump,
} from "@/lib/animation";
import { onUnityContentChanged } from "@/lib/events";
import { useHierarchyPick } from "../context/HierarchyContext";
import { usePanelHost } from "../context/PanelHostContext";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import { Icon } from "./Icon";
import { LockButton } from "./UnityInspectorPanel";
import { BehaviourEditor, BlendTreeEditor, LayerSettings } from "./AnimatorExtras";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Animator パネル（Unity の Animator の窓の代わり）。
//
// Unity の窓を映すと、ステートの図は画面なしの Unity では描かれない。VRChat のアバターは
// Avatar Descriptor の Base・Gesture・Action・FX などにコントローラーを持たせるので、
// それも上の切り替えで選べるようにする。中身は /api/animation/controller で読み、図はここで描く。
// パラメーター・ステート・遷移を直せる（.controller を書き換え、操作履歴に載る）。ブレンドツリー・
// レイヤー・ステートマシンの出入りの遷移は、まだ Unity の窓で直す
// ---------------------------------------------------------------------------

const STATE_W = 200;
/** 図を開いたときの倍率の下限（これより小さいと、ステートの名前が読めなかった）と、「全体を表示」の下限 */
const OPEN_MIN_SCALE = 0.65;
const FIT_MIN_SCALE = 0.15;
const STATE_H = 40;
const SPECIAL_W = 150;

type Target = { targetId?: string; assetPath?: string; label: string };

type Node = {
  key: string;
  kind: "state" | "machine" | "entry" | "any" | "exit" | "parent";
  id: string;
  name: string;
  x: number;
  y: number;
  w: number;
  isDefault?: boolean;
  state?: AnimState;
};

type Edge = { from: string; to: string; transitions: AnimTransition[]; kind: "normal" | "entry" | "default" };

/** 状態の id → それを持つステートマシンの id、ステートマシンの id → 親の id */
function indexLayer(layer: AnimLayer) {
  const stateMachine = new Map<string, string>();
  const parentOf = new Map<string, string>();
  for (const m of layer.machines) {
    parentOf.set(m.id, m.parentId);
    for (const s of m.states) stateMachine.set(s.id, m.id);
  }
  return { stateMachine, parentOf };
}

/** 今見ているステートマシンの中で、`machineId` の中にあるものを指す子ステートマシンの id（無ければ null） */
function childTowards(current: string, machineId: string, parentOf: Map<string, string>): string | null {
  let m = machineId;
  while (m) {
    const parent = parentOf.get(m) ?? "";
    if (parent === current) return m;
    m = parent;
  }
  return null;
}

function buildGraph(machine: AnimMachine, layer: AnimLayer, parentName: string | null) {
  const { stateMachine, parentOf } = indexLayer(layer);
  const nodes: Node[] = [
    { key: "entry", kind: "entry", id: "", name: "Entry", x: machine.entryX, y: machine.entryY, w: SPECIAL_W },
    { key: "any", kind: "any", id: "", name: "Any State", x: machine.anyX, y: machine.anyY, w: SPECIAL_W },
    { key: "exit", kind: "exit", id: "", name: "Exit", x: machine.exitX, y: machine.exitY, w: SPECIAL_W },
  ];
  if (parentName !== null) {
    nodes.push({
      key: "parent",
      kind: "parent",
      id: machine.parentId,
      name: `(Up) ${parentName}`,
      x: machine.parentX,
      y: machine.parentY,
      w: STATE_W,
    });
  }
  for (const s of machine.states) {
    nodes.push({ key: `s:${s.id}`, kind: "state", id: s.id, name: s.name, x: s.x, y: s.y, w: STATE_W, isDefault: s.isDefault, state: s });
  }
  for (const c of machine.machines) {
    nodes.push({ key: `m:${c.id}`, kind: "machine", id: c.id, name: c.name, x: c.x, y: c.y, w: STATE_W });
  }
  const keys = new Set(nodes.map((n) => n.key));

  /** 遷移の行き先を、この図の中のノードに当てる */
  const resolve = (t: AnimTransition): string | null => {
    if (t.toKind === "exit") return "exit";
    if (t.toKind === "state") {
      if (keys.has(`s:${t.toId}`)) return `s:${t.toId}`;
      const owner = stateMachine.get(t.toId);
      const child = owner ? childTowards(machine.id, owner, parentOf) : null;
      if (child && keys.has(`m:${child}`)) return `m:${child}`;
      return keys.has("parent") ? "parent" : null;
    }
    if (t.toKind === "machine") {
      if (keys.has(`m:${t.toId}`)) return `m:${t.toId}`;
      const child = childTowards(machine.id, t.toId, parentOf);
      if (child && keys.has(`m:${child}`)) return `m:${child}`;
      return keys.has("parent") ? "parent" : null;
    }
    return null;
  };

  const edges = new Map<string, Edge>();
  const add = (from: string, t: AnimTransition, kind: Edge["kind"] = "normal") => {
    const to = resolve(t);
    if (!to || to === from) return;
    const k = `${from}>${to}`;
    const e = edges.get(k) ?? { from, to, transitions: [], kind };
    e.transitions.push(t);
    edges.set(k, e);
  };
  for (const s of machine.states) for (const t of s.transitions) add(`s:${s.id}`, t);
  for (const t of machine.anyTransitions) add("any", t);
  for (const t of machine.entryTransitions) add("entry", t, "entry");
  for (const mt of machine.machineTransitions) add(`m:${mt.fromId}`, mt.transition);
  // Entry から既定のステートへ（Unity と同じくオレンジの線）
  const def = machine.states.find((s) => s.isDefault);
  if (def) {
    const k = `entry>s:${def.id}`;
    if (!edges.has(k)) edges.set(k, { from: "entry", to: `s:${def.id}`, transitions: [], kind: "default" });
  }
  return { nodes, edges: [...edges.values()] };
}

function conditionText(c: { parameter: string; mode: string; threshold: number }): string {
  switch (c.mode) {
    case "If":
      return `${c.parameter} = true`;
    case "IfNot":
      return `${c.parameter} = false`;
    case "Greater":
      return `${c.parameter} > ${c.threshold}`;
    case "Less":
      return `${c.parameter} < ${c.threshold}`;
    case "Equals":
      return `${c.parameter} = ${c.threshold}`;
    case "NotEqual":
      return `${c.parameter} ≠ ${c.threshold}`;
    default:
      return `${c.parameter} ${c.mode} ${c.threshold}`;
  }
}

export function AnimatorPanel() {
  const t = useT();
  const panelHost = usePanelHost();
  const { selectedNode, selectedAssetPath, selectionKind } = useHierarchyPick(
    "selectedNode",
    "selectedAssetPath",
    "selectionKind",
  );
  const [locked, setLocked] = useState(false);
  // ★選び直しても、コントローラーを持たない物（ボーンなど）を選んだだけなら前の表示を残す…ではなく、
  //   Unity と同じく選んだ物に合わせる。Project で .controller を選んだらそれを出す
  const following: Target | null =
    selectionKind === "asset" && selectedAssetPath
      ? selectedAssetPath.toLowerCase().endsWith(".controller")
        ? { assetPath: selectedAssetPath, label: selectedAssetPath.split("/").pop() ?? selectedAssetPath }
        : null
      : selectedNode
        ? { targetId: selectedNode.id, label: selectedNode.name }
        : null;
  const [target, setTarget] = useState<Target | null>(following);
  const followKey = following ? `${following.targetId ?? ""}|${following.assetPath ?? ""}` : "";
  const targetKey = target ? `${target.targetId ?? ""}|${target.assetPath ?? ""}` : "";
  if (!locked && following && followKey !== targetKey) setTarget(following);

  const [pick, setPick] = useState<string | undefined>(undefined);
  const [dump, setDump] = useState<AnimatorDump | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [reload, setReload] = useState(0);
  const [layerIndex, setLayerIndex] = useState(0);
  const [machineId, setMachineId] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [tab, setTab] = useState<"layers" | "parameters">("layers");
  const { bumpHistory } = useHistory();
  const [busy, setBusy] = useState(false);
  /** 編集の失敗。★読み込みの失敗（error）と分ける。失敗のあとの読み直しが成功すると error を消すので、理由が一瞬で消えていた */
  const [editError, setEditError] = useState<unknown>(null);
  /** 遷移を作っている途中（元のステートか Any State。次に押した物が行き先） */
  const [linkFrom, setLinkFrom] = useState<{ kind: "state" | "any"; id: string; name: string } | null>(null);
  /** 図の空いた所の右クリック（ステートを足す）。gx・gy は図の座標 */
  const [bgMenu, setBgMenu] = useState<{ x: number; y: number; gx: number; gy: number } | null>(null);
  const [newParam, setNewParam] = useState<{ name: string; type: "Float" | "Int" | "Bool" | "Trigger" }>({ name: "", type: "Bool" });

  /** .controller を書き換えて読み直す */
  const edit = async (ops: AnimatorEditOp[], label: string): Promise<boolean> => {
    const controllerPath = dump?.controllerPath;
    if (!controllerPath || busy) return false;
    setBusy(true);
    setEditError(null);
    try {
      const job = await submitAnimatorEdit({ controllerPath, ops, label });
      await awaitJobDone(job.id, "animator.edit_failed");
      bumpHistory();
      setReload((r) => r + 1);
      return true;
    } catch (e) {
      setEditError(e);
      setReload((r) => r + 1);
      return false;
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!linkFrom) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLinkFrom(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [linkFrom]);

  // 対象が変わったら、選んでいたコントローラーとレイヤーを戻す（描く途中で直す。effect で戻すと、
  // 古い pick のまま一度読みに行っていた）
  const [resetKey, setResetKey] = useState(targetKey);
  if (resetKey !== targetKey) {
    setResetKey(targetKey);
    setPick(undefined);
    setLayerIndex(0);
    setMachineId(null);
    setSelected(null);
    setEditError(null);
  }
  // 読み込みの印も、読み直すきっかけ（対象・選んだコントローラー・読み直し）が変わったときに描く途中で立てる
  const loadKey = target ? `${targetKey}|${pick ?? ""}|${reload}` : "";
  const [loadingKey, setLoadingKey] = useState("");
  if (loadKey && loadingKey !== loadKey) {
    setLoadingKey(loadKey);
    setLoading(true);
  }

  useEffect(() => {
    if (!target) return;
    let alive = true;
    fetchAnimatorController(target, pick).then(
      (d) => {
        if (!alive) return;
        setDump(d);
        setError(null);
        setLoading(false);
      },
      (e) => {
        if (!alive) return;
        setError(e);
        setLoading(false);
      },
    );
    return () => {
      alive = false;
    };
  }, [targetKey, pick, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  // シーンが変わった（編集・取り込み）ら読み直す。続けて来ても1回にまとめる
  useEffect(() => {
    let timer: number | undefined;
    const off = onUnityContentChanged(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setReload((r) => r + 1), 800);
    });
    return () => {
      off();
      window.clearTimeout(timer);
    };
  }, []);

  const layer = dump?.layers?.[Math.min(layerIndex, (dump.layers?.length ?? 1) - 1)] ?? null;
  const machine = layer
    ? (layer.machines.find((m) => m.id === (machineId ?? layer.rootMachineId)) ?? layer.machines[0] ?? null)
    : null;
  const breadcrumb = useMemo(() => {
    if (!layer || !machine) return [];
    const chain: AnimMachine[] = [];
    let m: AnimMachine | undefined = machine;
    while (m) {
      chain.unshift(m);
      const parentId: string = m.parentId;
      m = parentId ? layer.machines.find((x) => x.id === parentId) : undefined;
    }
    return chain;
  }, [layer, machine]);
  const parentName = breadcrumb.length > 1 ? breadcrumb[breadcrumb.length - 2].name : null;
  const graph = useMemo(
    () => (machine && layer ? buildGraph(machine, layer, parentName) : null),
    [machine, layer, parentName],
  );

  const enter = useCallback((id: string) => {
    setMachineId(id);
    setSelected(null);
  }, []);

  if (!target) {
    return (
      <div className={styles.dockPanelBody}>
        <p className={styles.animEmpty}>{t("animator.select_object")}</p>
      </div>
    );
  }

  const selectedNodeData = graph?.nodes.find((n) => n.key === selected) ?? null;
  const selectedEdge = selected?.startsWith("e:") ? (graph?.edges.find((e) => `e:${e.from}>${e.to}` === selected) ?? null) : null;
  const addParam = async () => {
    const name = newParam.name.trim();
    if (!name) return;
    if (await edit([{ op: "add-param", paramName: name, paramType: newParam.type }], t("animator.label.add_param", { name })))
      setNewParam((p) => ({ ...p, name: "" }));
  };
  const deleteState = async (state: { id: string; name: string }) => {
    if (!machine) return;
    if (await edit([{ op: "delete-state", machineId: machine.id, stateId: state.id }], t("animator.label.delete_state", { name: state.name })))
      setSelected(null);
  };

  return (
    <div className={styles.animPanel}>
      <div className={styles.animToolbar}>
        <span className={styles.animTarget} title={target.label}>
          {target.label}
        </span>
        {dump && dump.sources.length > 0 && (
          <select
            className={styles.field}
            aria-label={t("animator.controller")}
            value={dump.sources[dump.sourceIndex]?.assetPath ?? ""}
            onChange={(e) => setPick(e.target.value)}
          >
            {dump.sources.map((s) => (
              <option key={`${s.label}:${s.assetPath}`} value={s.assetPath}>
                {s.label === "Animator" || s.label === "Controller" ? s.name : `${s.label} — ${s.name}`}
              </option>
            ))}
          </select>
        )}
        <span className={styles.animSpacer} />
        {loading && <span className={styles.muted}>{t("common.loading")}</span>}
        <button
          type="button"
          className={styles.animIconButton}
          title={t("animator.reload")}
          aria-label={t("animator.reload")}
          onClick={() => setReload((r) => r + 1)}
        >
          <Icon name="reload" size={14} />
        </button>
        <LockButton locked={locked} onToggle={() => setLocked((l) => !l)} />
      </div>
      {editError ? <ErrorNotice error={editError} onDismiss={() => setEditError(null)} /> : null}
      {error ? (
        <div className={styles.dockPanelBody}>
          <ErrorNotice error={error} onRetry={() => setReload((r) => r + 1)} />
        </div>
      ) : !dump ? (
        <p className={styles.animEmpty}>{t("common.loading")}</p>
      ) : dump.sources.length === 0 || !dump.layers ? (
        <p className={styles.animEmpty}>{t("animator.no_controller", { name: target.label })}</p>
      ) : dump.layers.length === 0 ? (
        // 中身が読めないコントローラー。何も出さないと、読み込み中か壊れたのか分からなかった
        <p className={styles.animEmpty}>
          {(dump.sources[dump.sourceIndex]?.assetPath ?? "").toLowerCase().endsWith(".overridecontroller")
            ? t("animator.override_controller", { name: dump.sources[dump.sourceIndex].name })
            : t("animator.no_layers")}
        </p>
      ) : (
        <div className={styles.animBody}>
          <div className={styles.animSide}>
            <div className={styles.animTabs} role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={tab === "layers"}
                className={tab === "layers" ? styles.animTabActive : styles.animTab}
                onClick={() => setTab("layers")}
              >
                {t("animator.layers")}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "parameters"}
                className={tab === "parameters" ? styles.animTabActive : styles.animTab}
                onClick={() => setTab("parameters")}
              >
                {t("animator.parameters")}
              </button>
            </div>
            {tab === "layers" ? (
              <ul className={styles.animList}>
                {dump.layers.map((l, i) => (
                  <li key={`${i}:${l.name}`}>
                    <button
                      type="button"
                      className={i === layerIndex ? styles.animListItemActive : styles.animListItem}
                      onClick={() => {
                        setLayerIndex(i);
                        setMachineId(null);
                        setSelected(null);
                      }}
                    >
                      <span className={styles.animListName}>{l.name}</span>
                      <span className={styles.animListMeta}>
                        {i === 0 ? "" : `${t("animator.weight")} ${l.defaultWeight}`}
                        {l.blendingMode === "Additive" ? ` · ${t("animator.additive")}` : ""}
                        {l.avatarMask ? ` · ${l.avatarMask}` : ""}
                        {l.syncedLayerIndex >= 0 ? ` · ${t("animator.synced")}` : ""}
                      </span>
                    </button>
                  </li>
                ))}
                {dump.controllerPath && (
                  <li>
                    <button
                      type="button"
                      className={styles.inspectorMinorButton}
                      disabled={busy}
                      onClick={() => void edit([{ op: "add-layer", name: t("animator.new_layer") }], t("animator.label.add_layer"))}
                    >
                      {t("animator.add_layer")}
                    </button>
                  </li>
                )}
                {dump.controllerPath && layer && (
                  <li>
                    <LayerSettings
                      key={`${layerIndex}:${layer.name}:${layer.defaultWeight}:${layer.blendingMode}:${layer.avatarMaskPath ?? ""}:${layer.ikPass}`}
                      layer={layer}
                      index={Math.min(layerIndex, dump.layers.length - 1)}
                      count={dump.layers.length}
                      busy={busy}
                      onEdit={(ops, label) => void edit(ops, label)}
                      onRemoved={async () => {
                        const i = Math.min(layerIndex, dump.layers!.length - 1);
                        if (await edit([{ op: "remove-layer", index: i }], t("animator.label.delete_layer", { name: layer.name }))) {
                          setLayerIndex(Math.max(0, i - 1));
                          setMachineId(null);
                          setSelected(null);
                        }
                      }}
                      onMoved={async (to) => {
                        const i = Math.min(layerIndex, dump.layers!.length - 1);
                        if (await edit([{ op: "move-layer", index: i, toIndex: to }], t("animator.label.layer", { name: layer.name }))) {
                          setLayerIndex(to);
                          setMachineId(null);
                          setSelected(null);
                        }
                      }}
                    />
                  </li>
                )}
              </ul>
            ) : (
              <ul className={styles.animList}>
                <li className={styles.animParamAdd}>
                  <select
                    className={styles.field}
                    aria-label="type"
                    value={newParam.type}
                    onChange={(e) => setNewParam((p) => ({ ...p, type: e.target.value as typeof p.type }))}
                  >
                    {(["Float", "Int", "Bool", "Trigger"] as const).map((x) => (
                      <option key={x} value={x}>
                        {x}
                      </option>
                    ))}
                  </select>
                  <input
                    className={styles.field}
                    placeholder={t("animator.param_name")}
                    value={newParam.name}
                    onChange={(e) => setNewParam((p) => ({ ...p, name: e.target.value }))}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      // 変換を確定する Enter では足さない
                      if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) void addParam();
                    }}
                  />
                  <button
                    type="button"
                    className={styles.animIconButton}
                    disabled={busy || !newParam.name.trim() || !dump.controllerPath}
                    title={t("animator.add_param")}
                    aria-label={t("animator.add_param")}
                    onClick={() => void addParam()}
                  >
                    <Icon name="plus" size={14} />
                  </button>
                </li>
                {(dump.parameters ?? []).length === 0 && <li className={styles.animEmptySmall}>{t("animator.no_parameters")}</li>}
                {(dump.parameters ?? []).map((p) => (
                  <li key={p.name} className={styles.animParam}>
                    <span className={styles.animParamType}>{p.type}</span>
                    <span className={styles.animListName}>{p.name}</span>
                    <span className={styles.animParamValue}>
                      {p.type === "Bool" || p.type === "Trigger" ? (
                        <input
                          type="checkbox"
                          checked={p.defaultBool}
                          disabled={busy || p.type === "Trigger"}
                          aria-label={p.name}
                          onChange={(e) =>
                            void edit(
                              [{ op: "set-param-default", paramName: p.name, value: e.target.checked ? 1 : 0 }],
                              t("animator.label.param_default", { name: p.name }),
                            )
                          }
                        />
                      ) : (
                        <input
                          key={`${p.name}:${p.defaultInt}:${p.defaultFloat}`}
                          type="number"
                          className={`${styles.field} ${styles.animParamNumber}`}
                          defaultValue={p.type === "Int" ? p.defaultInt : Number(p.defaultFloat.toFixed(3))}
                          step={p.type === "Int" ? 1 : "any"}
                          disabled={busy}
                          aria-label={p.name}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) (e.target as HTMLInputElement).blur();
                          }}
                          onBlur={(e) => {
                            const n = Number(e.target.value);
                            const now = p.type === "Int" ? p.defaultInt : Number(p.defaultFloat.toFixed(3));
                            if (e.target.value.trim() === "" || !Number.isFinite(n) || n === now) return;
                            void edit(
                              [{ op: "set-param-default", paramName: p.name, value: p.type === "Int" ? Math.round(n) : n }],
                              t("animator.label.param_default", { name: p.name }),
                            );
                          }}
                        />
                      )}
                    </span>
                    <button
                      type="button"
                      className={styles.animParamRemove}
                      disabled={busy}
                      title={t("animator.remove_param", { name: p.name })}
                      aria-label={t("animator.remove_param", { name: p.name })}
                      onClick={() =>
                        void edit([{ op: "remove-param", paramName: p.name }], t("animator.label.remove_param", { name: p.name }))
                      }
                    >
                      <Icon name="close" size={11} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className={styles.animMain}>
            <div className={styles.animCrumbs}>
              {breadcrumb.map((m, i) => (
                <button
                  key={m.id}
                  type="button"
                  className={i === breadcrumb.length - 1 ? styles.animCrumbActive : styles.animCrumb}
                  onClick={() => enter(m.id)}
                >
                  {i === 0 ? layer?.name : m.name}
                </button>
              ))}
              {dump.controllerPath && <span className={styles.animCrumbPath}>{dump.controllerPath}</span>}
            </div>
            {graph && (
              <AnimatorGraph
                key={`${layerIndex}:${machine?.id}`}
                nodes={graph.nodes}
                edges={graph.edges}
                selected={selected}
                linking={!!linkFrom}
                onSelect={(k) => {
                  // 遷移を作っている途中に空いた所を押したら、作るのをやめる（指には Esc が無い）
                  if (linkFrom && !k) {
                    setLinkFrom(null);
                    return;
                  }
                  // 遷移を作っている途中なら、押した物が行き先
                  if (linkFrom && k && machine) {
                    const n = graph.nodes.find((x) => x.key === k);
                    if (n && (n.kind === "state" || n.kind === "exit")) {
                      const from = linkFrom;
                      setLinkFrom(null);
                      void edit(
                        [
                          {
                            op: "add-transition",
                            fromKind: from.kind,
                            fromId: from.id,
                            toKind: n.kind === "exit" ? "exit" : "state",
                            toId: n.kind === "exit" ? "" : n.id,
                          },
                        ],
                        t("animator.label.add_transition", { from: from.name, to: n.name }),
                      );
                      return;
                    }
                  }
                  setSelected(k);
                }}
                onEnter={(n) => {
                  if (n.kind === "machine") enter(n.id);
                  else if (n.kind === "parent" && n.id) enter(n.id);
                }}
                onMoveNode={(n, x, y) => {
                  if (n.kind !== "state" || !machine) return;
                  void edit(
                    [{ op: "move-state", machineId: machine.id, stateId: n.id, x, y }],
                    t("animator.label.move_state", { name: n.name }),
                  );
                }}
                onBackgroundMenu={(x, y, gx, gy) => setBgMenu({ x, y, gx, gy })}
                onDeleteKey={() => selectedNodeData?.state && void deleteState(selectedNodeData.state)}
              />
            )}
            {linkFrom && <p className={styles.animLinkNote}>{t("animator.pick_destination")}</p>}
            {/* 消した物の選びが残っていても、案内は戻す */}
            {!linkFrom && !selectedNodeData && !selectedEdge && dump.controllerPath && <p className={styles.animEmptySmall}>{t("animator.edit_hint")}</p>}
            {bgMenu && machine && (
              <PopupMenu
                x={bgMenu.x}
                y={bgMenu.y}
                onClose={() => setBgMenu(null)}
                items={[
                  {
                    key: "add-state",
                    label: t("animator.add_state"),
                    onSelect: () =>
                      void edit(
                        [{ op: "add-state", machineId: machine.id, name: t("animator.new_state"), x: Math.round(bgMenu.gx), y: Math.round(bgMenu.gy) }],
                        t("animator.label.add_state"),
                      ),
                  },
                  {
                    key: "add-blendtree",
                    label: t("animator.add_blendtree"),
                    onSelect: () =>
                      void edit(
                        [
                          {
                            op: "add-blendtree-state",
                            machineId: machine.id,
                            name: "Blend Tree",
                            x: Math.round(bgMenu.gx),
                            y: Math.round(bgMenu.gy),
                            paramType: "Simple1D",
                            paramName: (dump.parameters ?? []).find((p) => p.type === "Float")?.name ?? "",
                          },
                        ],
                        t("animator.label.add_state"),
                      ),
                  },
                ]}
              />
            )}
            {selectedNodeData?.kind === "any" && machine && !linkFrom && (
              <div className={styles.animDetail} data-anim-detail="">
                <button
                  type="button"
                  className={styles.inspectorMinorButton}
                  disabled={busy}
                  onClick={() => setLinkFrom({ kind: "any", id: machine.id, name: "Any State" })}
                >
                  {t("animator.make_transition")}
                </button>
              </div>
            )}
            {/* 行き先を選んでいる間は詳細の欄を出さない（案内と行き先のステートが下に隠れる） */}
            {(selectedNodeData?.state || selectedEdge) && !linkFrom && (
              <div className={styles.animDetail} data-anim-detail="">
                {selectedNodeData?.state && machine && (
                  <StateDetail
                    key={`${selectedNodeData.state.id}:${selectedNodeData.state.name}:${selectedNodeData.state.motionPath}:${selectedNodeData.state.speed}`}
                    state={selectedNodeData.state}
                    clips={dump.clips ?? []}
                    busy={busy}
                    onOpenClip={(path) => {
                      requestOpenClip(path);
                      panelHost?.showPanel("animation");
                    }}
                    onEdit={(ops) => void edit(ops, t("animator.label.state", { name: selectedNodeData.state!.name }))}
                    onDefault={() =>
                      void edit(
                        [{ op: "set-default-state", machineId: machine.id, stateId: selectedNodeData.state!.id }],
                        t("animator.label.default_state", { name: selectedNodeData.state!.name }),
                      )
                    }
                    onLink={() => setLinkFrom({ kind: "state", id: selectedNodeData.state!.id, name: selectedNodeData.state!.name })}
                    onDelete={() => void deleteState(selectedNodeData.state!)}
                  />
                )}
                {selectedNodeData?.state && selectedNodeData.state.blendTreeId && (
                  <BlendTreeEditor
                    treeId={selectedNodeData.state.blendTreeId}
                    trees={dump.blendTrees ?? []}
                    parameters={dump.parameters ?? []}
                    clips={dump.clips ?? []}
                    busy={busy}
                    onEdit={(ops, label) => void edit(ops, label)}
                  />
                )}
                {selectedNodeData?.state && dump.controllerPath && (
                  <BehaviourEditor
                    owner={{ stateId: selectedNodeData.state.id, name: selectedNodeData.state.name }}
                    behaviours={selectedNodeData.state.behaviourDetails ?? []}
                    types={dump.behaviourTypes ?? []}
                    busy={busy}
                    onEdit={(ops, label) => void edit(ops, label)}
                  />
                )}
                {selectedEdge && machine && (
                  <EdgeDetail
                    edge={selectedEdge}
                    nodes={graph?.nodes ?? []}
                    machine={machine}
                    parameters={dump.parameters ?? []}
                    busy={busy}
                    onEdit={(ops, label) => void edit(ops, label)}
                  />
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function StateDetail({
  state,
  clips,
  busy,
  onOpenClip,
  onEdit,
  onDefault,
  onLink,
  onDelete,
}: {
  state: AnimState;
  clips: { name: string; assetPath: string }[];
  busy: boolean;
  onOpenClip: (path: string) => void;
  onEdit: (ops: AnimatorEditOp[]) => void;
  onDefault: () => void;
  onLink: () => void;
  onDelete: () => void;
}) {
  const t = useT();
  const blend = state.motionKind === "BlendTree";
  // モーションの候補: コントローラーの中のクリップ（今のものが無ければ足す）
  const options = clips.some((c) => c.assetPath === state.motionPath) || !state.motionPath
    ? clips
    : [{ name: state.motion, assetPath: state.motionPath }, ...clips];
  return (
    <div>
      <p className={styles.animDetailTitle}>
        <input
          className={`${styles.field} ${styles.animNameInput}`}
          defaultValue={state.name}
          aria-label={t("animator.rename")}
          disabled={busy}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) (e.target as HTMLInputElement).blur();
          }}
          onBlur={(e) => {
            const v = e.target.value.trim();
            if (v && v !== state.name) onEdit([{ op: "rename-state", stateId: state.id, name: v }]);
            else e.target.value = state.name;
          }}
        />
        {state.isDefault && <span className={styles.animBadge}>{t("animator.default_state")}</span>}
      </p>
      <dl className={styles.animDl}>
        <dt>{t("animator.motion")}</dt>
        <dd>
          {blend ? (
            `${state.motion} (Blend Tree)`
          ) : (
            <span className={styles.animInline}>
              <select
                className={styles.field}
                value={state.motionPath ?? ""}
                disabled={busy}
                aria-label={t("animator.motion")}
                onChange={(e) => onEdit([{ op: "set-motion", stateId: state.id, motionPath: e.target.value }])}
              >
                <option value="">{t("animator.none_motion")}</option>
                {options.map((c) => (
                  <option key={c.assetPath + c.name} value={c.assetPath}>
                    {c.name}
                  </option>
                ))}
              </select>
              {state.motionKind === "AnimationClip" && state.motionPath && (
                <button type="button" className={styles.animLink} onClick={() => onOpenClip(state.motionPath)}>
                  {t("animator.open_clip")}
                </button>
              )}
            </span>
          )}
        </dd>
        <dt>{t("animator.speed")}</dt>
        <dd>
          <input
            type="number"
            className={`${styles.field} ${styles.animParamNumber}`}
            defaultValue={state.speed}
            step="any"
            disabled={busy}
            aria-label={t("animator.speed")}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) (e.target as HTMLInputElement).blur();
            }}
            onBlur={(e) => {
              const n = Number(e.target.value);
              if (e.target.value.trim() !== "" && Number.isFinite(n) && n !== state.speed)
                onEdit([{ op: "set-speed", stateId: state.id, value: n }]);
            }}
          />
          {state.speedParameter ? ` × ${state.speedParameter}` : ""}
        </dd>
        {state.tag && (
          <>
            <dt>Tag</dt>
            <dd>{state.tag}</dd>
          </>
        )}
        <dt>Write Defaults</dt>
        <dd>
          <input
            type="checkbox"
            checked={state.writeDefaults}
            disabled={busy}
            aria-label="Write Defaults"
            onChange={(e) => onEdit([{ op: "set-write-defaults", stateId: state.id, flag: e.target.checked }])}
          />
        </dd>
        {state.behaviours.length > 0 && !state.behaviourDetails && (
          <>
            <dt>{t("animator.behaviours")}</dt>
            <dd>{state.behaviours.join(", ")}</dd>
          </>
        )}
      </dl>
      <div className={styles.animDetailButtons}>
        {!state.isDefault && (
          <button type="button" className={styles.inspectorMinorButton} disabled={busy} onClick={onDefault}>
            {t("animator.set_default")}
          </button>
        )}
        <button type="button" className={styles.inspectorMinorButton} disabled={busy} onClick={onLink}>
          {t("animator.make_transition")}
        </button>
        <button type="button" className={styles.inspectorMinorButton} disabled={busy} onClick={onDelete}>
          {t("animator.delete_state")}
        </button>
      </div>
      {state.transitions.length > 0 && (
        <>
          <p className={styles.animDetailSub}>{t("animator.transitions")}</p>
          <ul className={styles.animTransList}>
            {state.transitions.map((tr, i) => (
              <li key={i}>
                <TransitionLine tr={tr} from={state.name} />
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function TransitionLine({ tr, from }: { tr: AnimTransition; from: string }) {
  const t = useT();
  return (
    <span className={tr.mute ? styles.animTransMuted : undefined}>
      {from} → {tr.toName || "?"}
      {tr.conditions.length > 0 && <span className={styles.animCond}> [{tr.conditions.map(conditionText).join(" && ")}]</span>}
      {tr.hasExitTime && <span className={styles.animCond}> {t("animator.exit_time", { v: Number(tr.exitTime.toFixed(2)) })}</span>}
      {tr.duration > 0 && (
        <span className={styles.animCond}>
          {" "}
          {t("animator.duration", { v: Number(tr.duration.toFixed(3)), unit: tr.fixedDuration ? "s" : "%" })}
        </span>
      )}
      {tr.mute && <span className={styles.animCond}> (Mute)</span>}
      {tr.solo && <span className={styles.animCond}> (Solo)</span>}
    </span>
  );
}

/** 条件の選び方（パラメーターの型で変わる。Unity と同じ） */
function modesFor(type: string | undefined): string[] {
  if (type === "Bool") return ["If", "IfNot"];
  if (type === "Trigger") return ["If"];
  if (type === "Int") return ["Greater", "Less", "Equals", "NotEqual"];
  return ["Greater", "Less"];
}

function EdgeDetail({
  edge,
  nodes,
  machine,
  parameters,
  busy,
  onEdit,
}: {
  edge: Edge;
  nodes: Node[];
  machine: AnimMachine;
  parameters: AnimParam[];
  busy: boolean;
  onEdit: (ops: AnimatorEditOp[], label: string) => void;
}) {
  const t = useT();
  const fromNode = nodes.find((n) => n.key === edge.from);
  const from = fromNode?.name ?? "";
  const to = nodes.find((n) => n.key === edge.to)?.name ?? "";
  /** 直せる遷移の、元の種類・id・番号（ステートと Any State から出るものだけ） */
  const sourceOf = (tr: AnimTransition): { fromKind: "state" | "any"; fromId: string; index: number } | null => {
    if (fromNode?.kind === "state" && fromNode.state) {
      const index = fromNode.state.transitions.indexOf(tr);
      return index >= 0 ? { fromKind: "state", fromId: fromNode.id, index } : null;
    }
    if (fromNode?.kind === "any") {
      const index = machine.anyTransitions.indexOf(tr);
      return index >= 0 ? { fromKind: "any", fromId: machine.id, index } : null;
    }
    return null;
  };
  return (
    <div>
      <p className={styles.animDetailTitle}>
        {from} → {to}
      </p>
      {edge.kind === "default" ? (
        <p className={styles.muted}>{t("animator.default_transition")}</p>
      ) : (
        <ul className={styles.animTransList}>
          {edge.transitions.map((tr, i) => {
            const src = sourceOf(tr);
            return (
              <li key={i}>
                {src ? (
                  <TransitionEditor
                    key={JSON.stringify(tr)}
                    tr={tr}
                    parameters={parameters}
                    busy={busy}
                    onApply={(v) =>
                      onEdit([{ op: "set-transition", ...src, ...v }], t("animator.label.transition", { from, to }))
                    }
                    onDelete={() =>
                      onEdit([{ op: "delete-transition", ...src }], t("animator.label.delete_transition", { from, to }))
                    }
                  />
                ) : (
                  <>
                    <TransitionLine tr={tr} from={from} />
                    <p className={styles.animEmptySmall}>{t("animator.not_editable")}</p>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** 遷移1本を直す（条件・Exit Time・Duration。「反映」でまとめて書く） */
function TransitionEditor({
  tr,
  parameters,
  busy,
  onApply,
  onDelete,
}: {
  tr: AnimTransition;
  parameters: AnimParam[];
  busy: boolean;
  onApply: (v: {
    hasExitTime: boolean;
    exitTime: number;
    duration: number;
    conditions: { parameter: string; mode: string; threshold: number }[];
  }) => void;
  onDelete: () => void;
}) {
  const t = useT();
  const [hasExitTime, setHasExitTime] = useState(tr.hasExitTime);
  const [exitTime, setExitTime] = useState(String(Number(tr.exitTime.toFixed(3))));
  const [duration, setDuration] = useState(String(Number(tr.duration.toFixed(3))));
  const [conds, setConds] = useState(tr.conditions.map((c) => ({ ...c, threshold: String(c.threshold) })));
  const typeOf = (name: string) => parameters.find((p) => p.name === name)?.type;
  const num = (v: string, d: number) => (Number.isFinite(Number(v)) && v.trim() !== "" ? Number(v) : d);
  // 開いたときの値と違うか。「反映」を押す前に別の所を押すと捨てられるので、直したことを見せる
  const [initial] = useState(() => JSON.stringify([hasExitTime, exitTime, duration, conds]));
  const dirty = JSON.stringify([hasExitTime, exitTime, duration, conds]) !== initial;
  return (
    <div className={styles.animTransEdit}>
      <label className={styles.animInline}>
        <input type="checkbox" checked={hasExitTime} disabled={busy} onChange={(e) => setHasExitTime(e.target.checked)} />
        {t("animator.has_exit_time")}
      </label>
      <label className={styles.animInline}>
        {t("animator.exit_time_label")}
        <input
          type="number"
          step="any"
          className={`${styles.field} ${styles.animParamNumber}`}
          value={exitTime}
          disabled={busy || !hasExitTime}
          onChange={(e) => setExitTime(e.target.value)}
          onKeyDown={(e) => e.stopPropagation()}
        />
      </label>
      <label className={styles.animInline}>
        {t("animator.duration_label")}
        <input
          type="number"
          step="any"
          min={0}
          className={`${styles.field} ${styles.animParamNumber}`}
          value={duration}
          disabled={busy}
          onChange={(e) => setDuration(e.target.value)}
          onKeyDown={(e) => e.stopPropagation()}
        />
      </label>
      <p className={styles.animDetailSub}>{t("animator.conditions")}</p>
      {conds.map((c, i) => {
        const type = typeOf(c.parameter);
        const modes = modesFor(type);
        return (
          <div key={i} className={styles.animInline}>
            <select
              className={styles.field}
              value={c.parameter}
              disabled={busy}
              aria-label={t("animator.parameters")}
              onChange={(e) => {
                const m = modesFor(typeOf(e.target.value));
                setConds((list) => list.map((x, j) => (j === i ? { ...x, parameter: e.target.value, mode: m.includes(x.mode) ? x.mode : m[0] } : x)));
              }}
            >
              {!parameters.some((p) => p.name === c.parameter) && <option value={c.parameter}>{c.parameter}</option>}
              {parameters.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name}
                </option>
              ))}
            </select>
            <select
              className={styles.field}
              value={c.mode}
              disabled={busy}
              aria-label="mode"
              onChange={(e) => setConds((list) => list.map((x, j) => (j === i ? { ...x, mode: e.target.value } : x)))}
            >
              {(modes.includes(c.mode) ? modes : [c.mode, ...modes]).map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            {type !== "Bool" && type !== "Trigger" && (
              <input
                type="number"
                step="any"
                className={`${styles.field} ${styles.animParamNumber}`}
                value={c.threshold}
                disabled={busy}
                onChange={(e) => setConds((list) => list.map((x, j) => (j === i ? { ...x, threshold: e.target.value } : x)))}
                onKeyDown={(e) => e.stopPropagation()}
              />
            )}
            <button
              type="button"
              className={styles.animParamRemove}
              disabled={busy}
              aria-label={t("animator.remove_condition")}
              onClick={() => setConds((list) => list.filter((_, j) => j !== i))}
            >
              <Icon name="close" size={11} />
            </button>
          </div>
        );
      })}
      <div className={styles.animDetailButtons}>
        <button
          type="button"
          className={styles.inspectorMinorButton}
          disabled={busy || parameters.length === 0}
          onClick={() => {
            const p = parameters[0];
            setConds((list) => [...list, { parameter: p.name, mode: modesFor(p.type)[0], threshold: "0" }]);
          }}
        >
          {t("animator.add_condition")}
        </button>
        <button
          type="button"
          className={dirty ? `${styles.uploadButton} ${styles.animApplyPending}` : styles.uploadButton}
          disabled={busy || !dirty}
          onClick={() =>
            onApply({
              hasExitTime,
              exitTime: num(exitTime, tr.exitTime),
              duration: Math.max(0, num(duration, tr.duration)),
              conditions: conds.map((c) => ({ parameter: c.parameter, mode: c.mode, threshold: num(c.threshold, 0) })),
            })
          }
        >
          {t("animator.apply")}
        </button>
        <button type="button" className={styles.inspectorMinorButton} disabled={busy} onClick={onDelete}>
          {t("animator.delete_transition")}
        </button>
        {dirty && (
          <span className={`${styles.muted} ${styles.animApplyNote}`} role="status">
            {t("animator.not_applied")}
          </span>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 図（SVG）。ドラッグで動かし、ホイール・2本指で拡大縮小。ダブルクリックで子のステートマシンへ入る
// ---------------------------------------------------------------------------

const NODE_FILL: Record<Node["kind"], string> = {
  state: "#5b5b5b",
  machine: "#5b5b5b",
  entry: "#3b7f3b",
  any: "#4f9a9f",
  exit: "#a63b3b",
  parent: "#4a4a4a",
};
const DEFAULT_FILL = "#c77b2c";

function AnimatorGraph({
  nodes,
  edges,
  selected,
  linking,
  onSelect,
  onEnter,
  onMoveNode,
  onBackgroundMenu,
  onDeleteKey,
}: {
  nodes: Node[];
  edges: Edge[];
  selected: string | null;
  /** 遷移の行き先を選んでいる（押せる物を目立たせる） */
  linking?: boolean;
  onSelect: (key: string | null) => void;
  onEnter: (n: Node) => void;
  /** ステートを引いて離した（図の座標） */
  onMoveNode?: (n: Node, x: number, y: number) => void;
  /** 空いた所の右クリック・長押し（画面の座標と図の座標） */
  onBackgroundMenu?: (x: number, y: number, gx: number, gy: number) => void;
  /** 図で Delete（Mac は ⌘⌫）を押した */
  onDeleteKey?: () => void;
}) {
  const t = useT();
  const hostRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean; bg: boolean } | null>(null);
  const pinch = useRef<{ d: number; k: number; cx: number; cy: number; vx: number; vy: number } | null>(null);
  /** 引いているステート（図の座標でずらした量） */
  const [moving, setMoving] = useState<{ key: string; dx: number; dy: number } | null>(null);
  const viewRef = useRef(view);
  useEffect(() => {
    viewRef.current = view;
  }, [view]);
  /** 空いた所の長押し（指。マウスは右クリック） */
  const longPress = useRef<number | undefined>(undefined);
  const toGraph = (clientX: number, clientY: number) => {
    const r = hostRef.current!.getBoundingClientRect();
    const v = viewRef.current;
    return { gx: (clientX - r.left - v.x) / v.k, gy: (clientY - r.top - v.y) / v.k };
  };

  const fit = useCallback((minK: number) => {
    const host = hostRef.current;
    if (!host || nodes.length === 0) return;
    const minX = Math.min(...nodes.map((n) => n.x));
    const minY = Math.min(...nodes.map((n) => n.y));
    const maxX = Math.max(...nodes.map((n) => n.x + n.w));
    const maxY = Math.max(...nodes.map((n) => n.y + STATE_H));
    const pad = 40;
    const w = host.clientWidth || 600;
    const h = host.clientHeight || 400;
    const all = Math.min((w - pad * 2) / (maxX - minX || 1), (h - pad * 2) / (maxY - minY || 1));
    const k = Math.min(1.5, Math.max(minK, all));
    // 字の読める倍率では全部が入らないときは、既定のステート（無ければ入口）を真ん中にする
    const focus = k > all ? (nodes.find((n) => n.isDefault) ?? nodes.find((n) => n.kind === "entry")) : undefined;
    if (focus) {
      setView({ k, x: w / 2 - (focus.x + focus.w / 2) * k, y: h / 2 - (focus.y + STATE_H / 2) * k });
      return;
    }
    setView({ k, x: (w - (maxX - minX) * k) / 2 - minX * k, y: (h - (maxY - minY) * k) / 2 - minY * k });
  }, [nodes]);
  // ★図を開いたとき（レイヤー・ステートマシンを選び直すと作り直される）だけ合わせる。中身が変わるたびに
  //   合わせると、ステートを動かす・足すたびに表示が飛んだ
  useLayoutEffect(() => {
    fit(OPEN_MIN_SCALE);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 遷移の行き先を選び始めたら詳細の欄は消えるので、欄をよけてずらした図を全体の表示にする
  //（ずれたままだと行き先のステートが画面の外に残る）
  useEffect(() => {
    if (linking) fit(FIT_MIN_SCALE);
    // 選び始めたときだけ
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linking]);

  // 選んだ物が下に出る詳細の欄に隠れるなら、図を上へずらす（引いて置いた直後に、置いたステートが見えなくなった）
  useEffect(() => {
    if (!selected) return;
    const id = requestAnimationFrame(() => {
      const host = hostRef.current;
      const detail = host?.parentElement?.querySelector("[data-anim-detail]");
      const picked = host?.querySelector("[data-picked]");
      if (!detail || !picked) return;
      const over = picked.getBoundingClientRect().bottom - (detail.getBoundingClientRect().top - 12);
      if (over > 0) setView((v) => ({ ...v, y: v.y - over }));
    });
    return () => cancelAnimationFrame(id);
    // 直して欄の背が伸びたときも合わせ直す
  }, [selected, nodes, edges]);

  const center = new Map(nodes.map((n) => [n.key, { x: n.x + n.w / 2, y: n.y + STATE_H / 2 }]));
  const pairs = new Set(edges.map((e) => `${e.from}>${e.to}`));

  const onWheel = (e: React.WheelEvent) => {
    const host = hostRef.current;
    if (!host) return;
    const r = host.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const k = Math.min(3, Math.max(0.1, view.k * Math.exp(-e.deltaY * 0.0015)));
    setView({ k, x: px - ((px - view.x) * k) / view.k, y: py - ((py - view.y) * k) / view.k });
  };

  const onPointerDown = (e: React.PointerEvent) => {
    // ★右ボタンは捕まえない。捕まえると contextmenu の相手がこの枠になり、「ステートを追加」が出なかった
    if (e.button === 2) return;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    window.clearTimeout(longPress.current);
    if (e.pointerType !== "mouse" && onBackgroundMenu && (e.target as SVGElement).dataset?.bg === "1") {
      const { clientX, clientY } = e;
      longPress.current = window.setTimeout(() => {
        if (drag.current?.moved || pointers.current.size !== 1) return;
        const g = toGraph(clientX, clientY);
        onBackgroundMenu(clientX, clientY, g.gx, g.gy);
      }, 500);
    }
    if (pointers.current.size === 1) {
      drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false, bg: (e.target as SVGElement).dataset?.bg === "1" };
    } else if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const r = hostRef.current!.getBoundingClientRect();
      pinch.current = {
        d: Math.hypot(a.x - b.x, a.y - b.y),
        k: view.k,
        cx: (a.x + b.x) / 2 - r.left,
        cy: (a.y + b.y) / 2 - r.top,
        vx: view.x,
        vy: view.y,
      };
      drag.current = null;
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.current && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      const p = pinch.current;
      const k = Math.min(3, Math.max(0.1, (p.k * Math.hypot(a.x - b.x, a.y - b.y)) / (p.d || 1)));
      setView({ k, x: p.cx - ((p.cx - p.vx) * k) / p.k, y: p.cy - ((p.cy - p.vy) * k) / p.k });
      return;
    }
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) {
      d.moved = true;
      window.clearTimeout(longPress.current);
    }
    if (d.moved) setView((v) => ({ ...v, x: d.vx + dx, y: d.vy + dy }));
  };
  const onPointerUp = (e: React.PointerEvent) => {
    window.clearTimeout(longPress.current);
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    const d = drag.current;
    if (pointers.current.size === 0) {
      drag.current = null;
      // 動かさずに離した＝何も無い所を押した（ノード・線の押下はそちらで止める）
      // 捕まえた後の pointerup の相手はこの枠なので、背景かどうかは押したときに覚える
      if (d && !d.moved && d.bg) onSelect(null);
    }
  };

  return (
    <div
      ref={hostRef}
      className={styles.animGraph}
      // 押すと焦点が来て、Unity の Animator と同じく Delete で選んだステートを消せる
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key !== "Delete" && !(e.key === "Backspace" && e.metaKey)) return;
        e.preventDefault();
        e.stopPropagation();
        onDeleteKey?.();
      }}
      onWheel={onWheel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onContextMenu={(e) => {
        e.preventDefault();
        if (!onBackgroundMenu || (e.target as SVGElement).dataset?.bg !== "1") return;
        const g = toGraph(e.clientX, e.clientY);
        onBackgroundMenu(e.clientX, e.clientY, g.gx, g.gy);
      }}
    >
      <svg width="100%" height="100%" className={styles.animGraphSvg} role="img" aria-label={t("animator.graph")}>
        <defs>
          <pattern
            id="anim-grid"
            width={20 * view.k}
            height={20 * view.k}
            patternUnits="userSpaceOnUse"
            x={view.x}
            y={view.y}
          >
            <path d={`M ${20 * view.k} 0 L 0 0 0 ${20 * view.k}`} className={styles.animGridLine} />
          </pattern>
          <marker id="anim-arrow" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M0,0 L10,5 L0,10 z" className={styles.animArrowHead} />
          </marker>
        </defs>
        <rect width="100%" height="100%" fill="url(#anim-grid)" data-bg="1" />
        <g transform={`translate(${view.x},${view.y}) scale(${view.k})`}>
          {edges.map((e) => {
            const a = center.get(e.from);
            const b = center.get(e.to);
            if (!a || !b) return null;
            // 行き来がある組は、互いに少しずらして2本に見せる
            const both = pairs.has(`${e.to}>${e.from}`);
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const len = Math.hypot(dx, dy) || 1;
            const off = both ? 6 : 0;
            const ox = (-dy / len) * off;
            const oy = (dx / len) * off;
            const x1 = a.x + ox;
            const y1 = a.y + oy;
            const x2 = b.x + ox;
            const y2 = b.y + oy;
            const mx = (x1 + x2) / 2;
            const my = (y1 + y2) / 2;
            const key = `e:${e.from}>${e.to}`;
            const muted = e.transitions.length > 0 && e.transitions.every((tr) => tr.mute);
            const cls =
              selected === key
                ? styles.animEdgeSelected
                : e.kind === "default"
                  ? styles.animEdgeDefault
                  : muted
                    ? styles.animEdgeMuted
                    : styles.animEdge;
            return (
              <g
                key={key}
                data-picked={selected === key ? "" : undefined}
                onPointerDown={(ev) => ev.stopPropagation()}
                onClick={() => onSelect(key)}
                style={{ cursor: "pointer" }}
              >
                <line x1={x1} y1={y1} x2={x2} y2={y2} className={styles.animEdgeHit} />
                <line x1={x1} y1={y1} x2={x2} y2={y2} className={cls} />
                {/* 向きの印は線の真ん中（Unity と同じ）。遷移が複数あれば3つ */}
                {(e.transitions.length > 1 ? [-10, 0, 10] : [0]).map((s) => (
                  <line
                    key={s}
                    x1={mx + (dx / len) * (s - 1)}
                    y1={my + (dy / len) * (s - 1)}
                    x2={mx + (dx / len) * (s + 1)}
                    y2={my + (dy / len) * (s + 1)}
                    className={cls}
                    markerEnd="url(#anim-arrow)"
                  />
                ))}
              </g>
            );
          })}
          {nodes.map((n) => {
            const fill = n.isDefault ? DEFAULT_FILL : NODE_FILL[n.kind];
            const isSel = selected === n.key;
            return (
              <g
                key={n.key}
                data-picked={isSel ? "" : undefined}
                transform={`translate(${n.x + (moving?.key === n.key ? moving.dx : 0)},${n.y + (moving?.key === n.key ? moving.dy : 0)})`}
                onPointerDown={(ev) => {
                  ev.stopPropagation();
                  // ステートは引いて動かせる（離した所に置く。Unity と同じ）。図の拡大に合わせて量を割る
                  if (n.kind !== "state" || !onMoveNode || ev.button !== 0) return;
                  const sx = ev.clientX;
                  const sy = ev.clientY;
                  let moved = false;
                  const move = (pe: PointerEvent) => {
                    const k = viewRef.current.k;
                    const dx = (pe.clientX - sx) / k;
                    const dy = (pe.clientY - sy) / k;
                    if (!moved && Math.abs(pe.clientX - sx) + Math.abs(pe.clientY - sy) < 4) return;
                    moved = true;
                    setMoving({ key: n.key, dx, dy });
                  };
                  const up = (pe: PointerEvent) => {
                    window.removeEventListener("pointermove", move);
                    window.removeEventListener("pointerup", up);
                    window.removeEventListener("pointercancel", up);
                    setMoving(null);
                    if (!moved || pe.type === "pointercancel") return;
                    const k = viewRef.current.k;
                    onMoveNode(n, Math.round(n.x + (pe.clientX - sx) / k), Math.round(n.y + (pe.clientY - sy) / k));
                  };
                  window.addEventListener("pointermove", move);
                  window.addEventListener("pointerup", up);
                  window.addEventListener("pointercancel", up);
                }}
                onClick={() => onSelect(n.key)}
                onDoubleClick={() => onEnter(n)}
                style={{ cursor: "pointer" }}
              >
                {n.kind === "machine" || n.kind === "parent" ? (
                  <path
                    d={`M 12 0 H ${n.w - 12} L ${n.w} ${STATE_H / 2} L ${n.w - 12} ${STATE_H} H 12 L 0 ${STATE_H / 2} Z`}
                    fill={fill}
                    className={isSel ? styles.animNodeSelected : styles.animNode}
                  />
                ) : (
                  <rect
                    width={n.w}
                    height={STATE_H}
                    rx={6}
                    fill={fill}
                    className={
                      isSel ? styles.animNodeSelected : linking && (n.kind === "state" || n.kind === "exit") ? styles.animNodeTarget : styles.animNode
                    }
                  />
                )}
                <text x={n.w / 2} y={STATE_H / 2} className={styles.animNodeText} dominantBaseline="central" textAnchor="middle">
                  {n.name.length > 26 ? `${n.name.slice(0, 25)}…` : n.name}
                </text>
                {n.state?.motionKind === "BlendTree" && (
                  <text x={n.w - 8} y={11} className={styles.animNodeMark} textAnchor="end">
                    BT
                  </text>
                )}
              </g>
            );
          })}
        </g>
      </svg>
      <button type="button" className={styles.animFit} onClick={() => fit(FIT_MIN_SCALE)} title={t("animator.fit")} aria-label={t("animator.fit")}>
        <Icon name="frame" size={14} />
      </button>
    </div>
  );
}
