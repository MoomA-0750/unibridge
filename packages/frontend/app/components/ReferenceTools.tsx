"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { findSceneReferences, listDependencies } from "@/lib/api";
import { notifyUnityPing } from "@/lib/events";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// 参照をたどる（Unity の Project・Hierarchy の右クリックの Find References In Scene・Select Dependencies）。
//   - シーンで参照を探す: 見つかった物を Hierarchy で選ぶ（何も無ければそう知らせる）
//   - 依存しているもの: 使っているアセットを一覧で出し、押すと Project でその場所を光らせる
// Hierarchy・Project の両方の右クリックから使う
// ---------------------------------------------------------------------------

export type ReferenceTarget = { assetPath: string } | { targetId: string };

export function useReferenceTools(selectIds: (ids: string[]) => void) {
  const t = useT();
  const [state, setState] = useState<
    | { kind: "busy"; title: string }
    | { kind: "deps"; title: string; paths: string[] }
    | { kind: "none"; title: string }
    | { kind: "error"; title: string; error: unknown }
    | null
  >(null);

  const findReferences = async (target: ReferenceTarget, name: string) => {
    const title = t("refs.find_title", { name });
    setState({ kind: "busy", title });
    try {
      const ids = await findSceneReferences(target);
      if (ids.length === 0) setState({ kind: "none", title });
      else {
        setState(null);
        selectIds(ids);
      }
    } catch (e) {
      setState({ kind: "error", title, error: e });
    }
  };

  const showDependencies = async (target: ReferenceTarget, name: string) => {
    const title = t("refs.deps_title", { name });
    setState({ kind: "busy", title });
    try {
      setState({ kind: "deps", title, paths: await listDependencies(target) });
    } catch (e) {
      setState({ kind: "error", title, error: e });
    }
  };

  const dialog =
    state && typeof document !== "undefined"
      ? createPortal(
          <div className={styles.modalOverlay} onClick={() => setState(null)}>
            <div className={styles.modal} role="dialog" aria-label={state.title} onClick={(e) => e.stopPropagation()}>
              <p className={styles.modalTitle}>{state.title}</p>
              {state.kind === "busy" && <p className={styles.muted}>{t("common.loading")}</p>}
              {state.kind === "none" && <p>{t("refs.none")}</p>}
              {state.kind === "error" && <ErrorNotice error={state.error} />}
              {state.kind === "deps" &&
                (state.paths.length === 0 ? (
                  <p>{t("refs.no_deps")}</p>
                ) : (
                  <ul className={styles.refsList}>
                    {state.paths.map((p) => (
                      <li key={p}>
                        <button
                          type="button"
                          className={styles.refsItem}
                          title={p}
                          onClick={() => {
                            notifyUnityPing({ assetPath: p });
                            setState(null);
                          }}
                        >
                          <span>{p.split("/").pop()}</span>
                          <span className={styles.muted}>{p.split("/").slice(0, -1).join("/")}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ))}
              <div className={styles.modalActions}>
                <button type="button" className={styles.button} onClick={() => setState(null)}>
                  {t("common.close")}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )
      : null;

  return { findReferences, showDependencies, dialog };
}
