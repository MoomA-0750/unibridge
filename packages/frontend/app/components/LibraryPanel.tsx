"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  addLibraryItems,
  boothImageUrl,
  browserNavigate,
  downloadLibraryFile,
  fetchLibraryState,
  refreshLibraryMeta,
  removeAddedLibraryItem,
  allowBlmVersion,
  saveLibraryItem,
  syncBlm,
  type BrowserDownload,
  type LibraryItemState,
  type LibraryStateResult,
} from "@/lib/api";
import { useBackgroundTasksFeed } from "@/lib/background-tasks-feed";
import { formatBytes } from "@/lib/format";
import { toast } from "@/lib/toast";
import { usePanelHost } from "../context/PanelHostContext";
import { useProjectContext } from "../context/ProjectContext";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import { PackageImportDialog } from "./PackageImportDialog";
import ui from "../ui.module.css";
import styles from "./LibraryPanel.module.css";

// ---------------------------------------------------------------------------
// ライブラリ: BOOTH で買った物の一覧（docs/plans/booth-library.md）
//
// 一覧は backend の控え（最後に BOOTH から読めた版）を出し、「BOOTH から読み直す」で取り直す。
// 品ごとにタグ・メモ、ファイルごとに「落とした（ライブラリから落とした／名前が同じだけ＝推定）」と
// 「取り込んだプロジェクト」を出す。落とすのはサーバー（ブラウザの画面は動かさない）
// ---------------------------------------------------------------------------

type Filter = "all" | "downloaded" | "notDownloaded" | "installed";

const isImportable = (p: string) => /\.(zip|unitypackage)$/i.test(p);

export function LibraryPanel() {
  const t = useT();
  const host = usePanelHost();
  const { current } = useProjectContext();
  const [state, setState] = useState<LibraryStateResult | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  /** BOOTH のカテゴリ（"親/名前"）と BOOTH のタグでの絞り込み */
  const [category, setCategory] = useState("");
  const [boothTag, setBoothTag] = useState("");
  const [addText, setAddText] = useState("");
  const [adding, setAdding] = useState(false);
  /** BOOTH の情報を取る裏の仕事を始めた（終わったら一覧を読み直す） */
  const [metaPending, setMetaPending] = useState(false);
  const [blmSyncing, setBlmSyncing] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [importing, setImporting] = useState<{ path: string; name: string } | null>(null);
  /** ライブラリから落とし始めたファイルの名前（終わったら一覧を読み直す） */
  const [pending, setPending] = useState<Set<string>>(new Set());
  const [active, setActive] = useState<BrowserDownload[]>([]);

  const load = useCallback(async (refresh: boolean) => {
    setLoading(true);
    try {
      setState(await fetchLibraryState(refresh));
      setError(null);
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    fetchLibraryState(false)
      .then((s) => alive && setState(s))
      .catch((e) => alive && setError(e));
    return () => {
      alive = false;
    };
  }, []);

  // 落としている途中の様子。始めたものが途中の一覧から消えたら読み直す
  useBackgroundTasksFeed(
    (d) => {
      setActive(d.downloads);
      if (pending.size === 0) return;
      const still = new Set([...pending].filter((n) => d.downloads.some((x) => x.name === n && x.state === "inProgress")));
      if (still.size !== pending.size) {
        setPending(still);
        void load(false);
      }
    },
    { intervalMs: 2000, enabled: pending.size > 0 },
  );

  // BOOTH の情報を取る裏の仕事が終わったら読み直す
  useBackgroundTasksFeed(
    (d) => {
      if (d.tasks.some((x) => x.kind === "boothMeta" && x.state === "running")) return;
      setMetaPending(false);
      void load(false);
    },
    { intervalMs: 2000, enabled: metaPending },
  );

  const addItems = async () => {
    const inputs = addText.split(/[\s,、]+/).map((x) => x.trim()).filter(Boolean);
    if (inputs.length === 0) return;
    setAdding(true);
    try {
      const r = await addLibraryItems(inputs);
      if (r.added.length) toast(t("library.add_result", { n: r.added.length }));
      if (r.invalid.length) toast(t("library.add_invalid", { list: r.invalid.join(", ") }), "error");
      if (r.ignored) toast(t("library.add_ignored", { n: r.ignored }));
      setAddText(r.invalid.join("\n"));
      if (r.taskId) setMetaPending(true);
      await load(false);
    } catch (e) {
      toast(t("library.add_failed", { reason: e instanceof Error ? e.message : String(e) }), "error");
    } finally {
      setAdding(false);
    }
  };

  const syncWithBlm = async () => {
    setBlmSyncing(true);
    try {
      await syncBlm();
    } catch (e) {
      toast(t("library.blm.sync_failed", { reason: e instanceof Error ? e.message : String(e) }), "error");
    } finally {
      setBlmSyncing(false);
      await load(false);
    }
  };

  const allowVersion = async (version: number) => {
    await allowBlmVersion(version).catch(() => undefined);
    await syncWithBlm();
  };

  const refetch = (key: string) => {
    refreshLibraryMeta([key], true).then(
      (r) => r.taskId && setMetaPending(true),
      (e) => toast(t("library.add_failed", { reason: e instanceof Error ? e.message : String(e) }), "error"),
    );
  };

  const removeAdded = (id: number) => {
    removeAddedLibraryItem(id).then(
      () => void load(false),
      (e) => toast(t("library.add_failed", { reason: e instanceof Error ? e.message : String(e) }), "error"),
    );
  };

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (state?.items ?? []).filter((it) => {
      if (tag && !it.tags.includes(tag)) return false;
      if (category && `${it.booth?.category?.parent ?? ""}/${it.booth?.category?.name ?? ""}` !== category) return false;
      if (boothTag && !(it.booth?.tags ?? []).includes(boothTag)) return false;
      const dl = it.fileStates.some((f) => f.downloads.length > 0);
      const ins = it.fileStates.some((f) => f.installedIn.length > 0);
      if (filter === "downloaded" && !dl) return false;
      if (filter === "notDownloaded" && dl) return false;
      if (filter === "installed" && !ins) return false;
      if (!q) return true;
      return [it.name, it.shop, it.memo, it.booth?.category?.name ?? "", ...it.tags, ...(it.booth?.tags ?? []), ...it.fileStates.map((f) => f.name)].some((s) => s.toLowerCase().includes(q));
    });
  }, [state, query, tag, filter, category, boothTag]);

  const updateItem = (key: string, v: { tags?: string[]; memo?: string }) => {
    setState((s) => (s ? { ...s, items: s.items.map((it) => (it.key === key ? { ...it, ...v } : it)) } : s));
    saveLibraryItem(key, v)
      .then(() => {
        // タグの数を合わせる
        if (v.tags) void load(false);
      })
      .catch((e) => toast(t("library.save_failed", { reason: e instanceof Error ? e.message : String(e) }), "error"));
  };

  const download = async (did: number) => {
    try {
      const r = await downloadLibraryFile(did);
      setPending((p) => new Set(p).add(r.name));
    } catch (e) {
      toast(t("library.download_failed", { reason: e instanceof Error ? e.message : String(e) }), "error");
    }
  };

  const openInBrowser = (url: string) => {
    void browserNavigate({ url }).catch(() => {});
    host?.showPanel("browser");
  };

  const at = state?.at ? new Date(state.at).toLocaleString() : null;

  return (
    <div className={styles.root}>
      <div className={styles.toolbar}>
        <input
          type="search"
          className={`${ui.field} ${styles.search}`}
          placeholder={t("library.search")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select className={ui.field} value={filter} onChange={(e) => setFilter(e.target.value as Filter)} aria-label={t("library.filter")}>
          <option value="all">{t("library.filter.all")}</option>
          <option value="downloaded">{t("library.filter.downloaded")}</option>
          <option value="notDownloaded">{t("library.filter.not_downloaded")}</option>
          <option value="installed">{t("library.filter.installed")}</option>
        </select>
        {(state?.categories.length ?? 0) > 0 && (
          <select className={ui.field} value={category} onChange={(e) => setCategory(e.target.value)} aria-label={t("library.filter_category")}>
            <option value="">{t("library.filter_category_all")}</option>
            {state!.categories.map((c) => (
              <option key={`${c.parent}/${c.name}`} value={`${c.parent ?? ""}/${c.name}`}>
                {c.parent ? `${c.parent} › ${c.name}` : c.name} ({c.count})
              </option>
            ))}
          </select>
        )}
        {(state?.boothTags.length ?? 0) > 0 && (
          <select className={ui.field} value={boothTag} onChange={(e) => setBoothTag(e.target.value)} aria-label={t("library.filter_booth_tag")}>
            <option value="">{t("library.filter_booth_tag_all")}</option>
            {state!.boothTags.slice(0, 150).map((b) => (
              <option key={b.name} value={b.name}>
                {b.name} ({b.count})
              </option>
            ))}
          </select>
        )}
        <button type="button" className={ui.button} disabled={loading} onClick={() => void load(true)}>
          {loading ? t("library.reading") : t("library.refresh")}
        </button>
      </div>
      <details className={styles.addBox}>
        <summary>{t("library.add")}</summary>
        <form
          className={styles.addForm}
          onSubmit={(e) => {
            e.preventDefault();
            void addItems();
          }}
        >
          <textarea
            className={`${ui.field} ${styles.addText}`}
            rows={3}
            value={addText}
            placeholder={t("library.add_placeholder")}
            onChange={(e) => setAddText(e.target.value)}
          />
          <button type="submit" className={ui.button} disabled={adding || !addText.trim()}>
            {adding ? t("library.reading") : t("library.add_button")}
          </button>
        </form>
        <p className={ui.muted}>{t("library.add_hint")}</p>
      </details>
      {metaPending && <div className={styles.status}>{t("library.meta_fetching")}</div>}
      {state?.blm?.available && (
        <div className={styles.status} title={t("library.blm.hint")}>
          {state.blm.at ? t("library.blm.synced", { n: state.blm.count, at: new Date(state.blm.at).toLocaleString() }) : t("library.blm.hint")}{" "}
          <button type="button" className={`${ui.button} ${ui.buttonSm}`} disabled={blmSyncing} onClick={() => void syncWithBlm()}>
            {blmSyncing ? t("library.blm.syncing") : t("library.blm.sync")}
          </button>
          {state.blm.error && (
            <>
              {" "}
              <span>{t("library.blm.error", { reason: state.blm.error })}</span>{" "}
              {state.blm.unknownVersion != null && (
                <button type="button" className={`${ui.button} ${ui.buttonSm}`} onClick={() => void allowVersion(state.blm!.unknownVersion!)}>
                  {t("library.blm.allow", { version: state.blm.unknownVersion })}
                </button>
              )}
            </>
          )}
        </div>
      )}
      {state?.tags.length ? (
        <div className={styles.tagBar}>
          {state.tags.map((tg) => (
            <button
              key={tg.name}
              type="button"
              className={styles.tagChip}
              aria-pressed={tag === tg.name}
              onClick={() => setTag(tag === tg.name ? null : tg.name)}
            >
              {tg.name} <span className={styles.count}>{tg.count}</span>
            </button>
          ))}
        </div>
      ) : null}
      <div className={styles.status}>
        {state && (
          <span>
            {t("library.count", { shown: items.length, total: state.items.length })}
            {at && <> · {t("library.read_at", { at })}</>}
          </span>
        )}
      </div>
      {state?.loginRequired && (
        <div className={styles.notice}>
          {t("library.login_required")}{" "}
          <button type="button" className={`${ui.button} ${ui.buttonSm}`} onClick={() => openInBrowser("https://accounts.booth.pm/library")}>
            {t("library.open_login")}
          </button>
        </div>
      )}
      {state?.error && <div className={styles.notice}>{t("library.read_failed", { reason: state.error })}</div>}
      {error != null && <ErrorNotice error={error} />}
      {!state && !error && <p className={ui.muted}>{t("library.loading")}</p>}
      {state && state.items.length === 0 && !state.loginRequired && <p className={ui.muted}>{t("library.empty")}</p>}

      <ul className={styles.list}>
        {items.map((it) => (
          <LibraryRow
            key={it.key}
            item={it}
            open={open === it.key}
            onToggle={() => setOpen(open === it.key ? null : it.key)}
            onUpdate={(v) => updateItem(it.key, v)}
            onDownload={download}
            onImport={(path, name) => setImporting({ path, name })}
            onRefetch={() => refetch(it.key)}
            onRemoveAdded={() => it.id != null && removeAdded(it.id)}
            active={active}
            pending={pending}
            currentProject={current?.id ?? null}
          />
        ))}
      </ul>

      {importing && (
        <PackageImportDialog
          source="download"
          path={importing.path}
          name={importing.name}
          onClose={() => setImporting(null)}
          onImported={() => void load(false)}
        />
      )}
    </div>
  );
}

function LibraryRow({
  item,
  open,
  onToggle,
  onUpdate,
  onDownload,
  onImport,
  onRefetch,
  onRemoveAdded,
  active,
  pending,
  currentProject,
}: {
  item: LibraryItemState;
  open: boolean;
  onToggle: () => void;
  onUpdate: (v: { tags?: string[]; memo?: string }) => void;
  onDownload: (did: number) => void;
  onImport: (path: string, name: string) => void;
  onRefetch: () => void;
  onRemoveAdded: () => void;
  active: BrowserDownload[];
  pending: Set<string>;
  currentProject: string | null;
}) {
  const t = useT();
  const files = item.fileStates;
  const downloaded = files.filter((f) => f.downloads.length > 0).length;
  const projects = [...new Set(files.flatMap((f) => f.installedIn.map((i) => i.project)))];

  return (
    <li className={styles.row}>
      <button type="button" className={styles.rowHead} aria-expanded={open} onClick={onToggle}>
        {item.thumbnail ? (
          <img className={styles.thumb} src={boothImageUrl(item.thumbnail)} alt="" loading="lazy" decoding="async" />
        ) : (
          <span className={styles.thumb} />
        )}
        <span className={styles.main}>
          <span className={styles.name}>{item.name || t("library.no_name")}</span>
          <span className={styles.sub}>
            {item.shop}
            {item.booth?.category && <span className={styles.badge}>{item.booth.category.parent ? `${item.booth.category.parent} › ${item.booth.category.name}` : item.booth.category.name}</span>}
            {item.added && <span className={styles.badge}>{t("library.added")}</span>}
            {item.blm && <span className={styles.badge} title={item.blm.lists.length ? t("library.blm.lists", { lists: item.blm.lists.join(", ") }) : undefined}>{t("library.blm.badge")}</span>}
            {item.blm?.lists.map((l) => (
              <span key={l} className={styles.badge}>{l}</span>
            ))}
            {item.gift && <span className={styles.badge}>{t("library.gift")}</span>}
          </span>
          {item.tags.length > 0 && (
            <span className={styles.tags}>
              {item.tags.map((tg) => (
                <span key={tg} className={styles.tag}>
                  {tg}
                </span>
              ))}
            </span>
          )}
        </span>
        <span className={styles.state}>
          <span className={downloaded ? styles.ok : styles.dim}>
            {t("library.files_downloaded", { n: downloaded, total: files.length })}
          </span>
          {projects.length > 0 && <span className={styles.installed}>{t("library.installed_in", { projects: projects.join(", ") })}</span>}
          {(item.scannedIn?.length ?? 0) > 0 && <span className={styles.installed}>{t("library.scan_in", { projects: item.scannedIn!.map((x) => x.project).join(", ") })}</span>}
        </span>
      </button>
      {open && (
        <div className={styles.detail}>
          <table className={styles.files}>
            <tbody>
              {files.map((f, i) => {
                const going = active.find((d) => d.state === "inProgress" && d.name === f.name);
                const waiting = going || pending.has(f.name);
                return (
                  <tr key={`${f.downloadableId ?? i}`}>
                    <td className={styles.fileName}>
                      {f.source === "blm" && <span className={styles.badge}>{t("library.blm.file")}</span>} {f.name || `#${f.downloadableId}`}
                    </td>
                    <td>
                      {f.downloads.length === 0 ? (
                        <span className={styles.dim}>{t("library.not_downloaded")}</span>
                      ) : (
                        f.downloads.map((d) => (
                          <div key={d.path}>
                            {d.dir ? t("library.downloaded_dir") : d.how === "guessed" ? t("library.downloaded_guess") : t("library.downloaded")}{" "}
                            {!d.dir && <span className={styles.dim}>{formatBytes(d.size)}</span>}
                          </div>
                        ))
                      )}
                      {f.installedIn.map((ins) => (
                        <div key={ins.project} className={styles.installed}>
                          {t(ins.how === "scan" ? "library.installed_guess" : "library.installed_at", {
                            project: ins.project,
                            at: new Date(ins.at).toLocaleDateString(),
                          })}
                        </div>
                      ))}
                    </td>
                    <td>
                      <div className={styles.actions}>
                      {waiting ? (
                        <span className={styles.dim}>
                          {going && going.totalBytes > 0
                            ? t("library.downloading_pct", { pct: Math.floor((going.receivedBytes / going.totalBytes) * 100) })
                            : t("library.downloading")}
                        </span>
                      ) : (
                        f.downloadableId != null && (
                          <button type="button" className={`${ui.button} ${ui.buttonSm}`} onClick={() => onDownload(f.downloadableId!)}>
                            {f.downloads.length ? t("library.download_again") : t("library.download")}
                          </button>
                        )
                      )}
                      {f.downloads.filter((d) => isImportable(d.path)).slice(0, 1).map((d) => (
                        <button
                          key={d.path}
                          type="button"
                          className={`${ui.button} ${ui.buttonSm}`}
                          disabled={!currentProject}
                          title={currentProject ? t("library.import_into", { project: currentProject }) : t("library.import_no_project")}
                          onClick={() => onImport(d.path, f.name)}
                        >
                          {t("library.import")}
                        </button>
                      ))}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {item.booth?.status === "pending" && <div className={styles.dim}>{t("library.booth_pending")}</div>}
          {item.booth?.status === "gone" && <div className={styles.dim}>{t("library.booth_gone")}</div>}
          {(item.booth?.tags?.length ?? 0) > 0 && (
            <div className={styles.tags} aria-label={t("library.booth_tags")}>
              {item.booth!.tags!.map((tg) => (
                <span key={tg} className={styles.boothTag} title={t("library.booth_tags")}>
                  {tg}
                </span>
              ))}
            </div>
          )}
          <TagEditor tags={item.tags} onChange={(tags) => onUpdate({ tags })} />
          <MemoEditor key={item.memo} memo={item.memo} onSave={(memo) => onUpdate({ memo })} />
          <div className={styles.actions}>
            {/* 本人自身のブラウザで開く（BOOTH のページの「その他のDL方法」から BLM で落とすのも、本人が自分で押す） */}
            <a className={`${ui.button} ${ui.buttonSm}`} href={item.url} target="_blank" rel="noopener noreferrer">
              {t("library.open_booth")}
            </a>
            {item.id != null && (
              <button type="button" className={`${ui.button} ${ui.buttonSm}`} onClick={onRefetch}>
                {t("library.refetch")}
              </button>
            )}
            {item.added && (
              <button type="button" className={`${ui.button} ${ui.buttonSm}`} onClick={onRemoveAdded}>
                {t("library.remove_added")}
              </button>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

function TagEditor({ tags, onChange }: { tags: string[]; onChange: (tags: string[]) => void }) {
  const t = useT();
  const [text, setText] = useState("");
  const add = () => {
    const v = text.trim();
    setText("");
    if (v && !tags.includes(v)) onChange([...tags, v]);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    // 変換を確定する Enter では足さない
    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      add();
    }
  };
  return (
    <div className={styles.tagEdit}>
      {tags.map((tg) => (
        <span key={tg} className={styles.tag}>
          {tg}
          <button type="button" className={styles.tagRemove} aria-label={t("library.remove_tag", { tag: tg })} onClick={() => onChange(tags.filter((x) => x !== tg))}>
            ×
          </button>
        </span>
      ))}
      <input
        className={`${ui.field} ${styles.tagInput}`}
        placeholder={t("library.add_tag")}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKey}
        onBlur={add}
      />
    </div>
  );
}

function MemoEditor({ memo, onSave }: { memo: string; onSave: (memo: string) => void }) {
  const t = useT();
  // 外から memo が変わったら作り直す（呼ぶ側が key に memo を入れる）
  const [text, setText] = useState(memo);
  const saved = useRef(memo);
  return (
    <textarea
      className={`${ui.field} ${styles.memo}`}
      placeholder={t("library.memo")}
      value={text}
      rows={2}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        if (text !== saved.current) {
          saved.current = text;
          onSave(text);
        }
      }}
    />
  );
}
