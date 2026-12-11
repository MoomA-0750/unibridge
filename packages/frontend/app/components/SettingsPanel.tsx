"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import { PushSettingsSection } from "./PushSettingsSection";
import { readStillLimit, writeStillLimit, type StillLimit } from "@/lib/still-limit";
import {
  fetchBrowserSettings,
  fetchSettings,
  fetchVpmRegistries,
  removeVpmRegistry,
  saveBrowserSettings,
  type BrowserSettings,
} from "@/lib/api";
import { streamSSE } from "@/lib/sse";
import { GitAccountsSettings } from "./GitAccountsSettings";
import {
  notifyPreviewControlsChanged,
  notifyRegistriesChanged,
  onRegistriesChanged,
  onSettingsGroupRequested,
  requestMigrationTab,
  takeSettingsGroupRequest,
} from "@/lib/events";
import { usePanelHost } from "../context/PanelHostContext";
import {
  readControlScheme,
  writeControlScheme,
  readPreviewMode,
  writePreviewMode,
  type PreviewMode,
  type PreviewControlScheme,
} from "@/lib/previewControls";
import { applyThemeChoice, readThemeChoice, type ThemeChoice } from "@/lib/theme";
import {
  PALETTES,
  PALETTE_SWATCHES,
  SHAPES,
  applyPalette,
  applyShape,
  readPalette,
  readShape,
  type Palette,
  type Shape,
} from "@/lib/palette";
import type { LocaleChoice } from "@/lib/i18n/locale";
import { hasKey, type MessageKey } from "@/lib/i18n";
import { useLocale } from "../context/LocaleContext";
import type {
  SettingsItem,
  SettingsResponse,
  VpmRegistriesResponse,
  VpmRegistry,
} from "@/lib/types";
import { ErrorNotice } from "./ErrorNotice";
import { PanelActivity } from "./PanelActivity";
import { VrcgetRequired } from "./VrcgetRequired";
import styles from "../ui.module.css";

const THEME_CHOICES: ThemeChoice[] = ["system", "light", "dark"];
/** 設定パネルに出すショートカット。並びは覚えやすさ順（編集 → 移動 → 画面） */
const SHORTCUTS = ["save", "discard", "tree", "search", "panels"] as const;

const CONTROL_SCHEMES: PreviewControlScheme[] = ["simple", "unity"];
const LOCALE_CHOICES: LocaleChoice[] = ["system", "ja", "en"];

/**
 * リポジトリがどこに登録されているか（登録先はvrc-get側だけ）。
 * `vrc-get` は製品名なので訳さない
 */
function sourceLabel(
  source: VpmRegistry["source"],
  t: (key: MessageKey) => string,
): string {
  return source === "builtin" ? t("settings.vpm.source.builtin") : "vrc-get";
}

/** 設定の大項目（広いときに左に並べる。iOS の設定と同じ） */
const SETTINGS_GROUPS = ["appearance", "view", "notify", "accounts", "packages", "browser", "unity", "migration"] as const;
type SettingsGroup = (typeof SETTINGS_GROUPS)[number];
const GROUP_KEY = "unibridge.settings.group";

export function SettingsPanel() {
  const { t, tReason, choice: locale, setChoice: setLocale } = useLocale();
  const panelHost = usePanelHost();
  /** 広いときに右に出す大項目（端末ごとに覚える） */
  const [group, setGroupState] = useState<SettingsGroup>(() => {
    const requested = takeSettingsGroupRequest();
    if (requested && SETTINGS_GROUPS.includes(requested)) return requested;
    try {
      const v = window.localStorage.getItem(GROUP_KEY);
      if (SETTINGS_GROUPS.includes(v as SettingsGroup)) return v as SettingsGroup;
    } catch {
      // 覚えていなくてもよい
    }
    return "appearance";
  });
  const setGroup = (g: SettingsGroup) => {
    setGroupState(g);
    try {
      window.localStorage.setItem(GROUP_KEY, g);
    } catch {
      // 覚えられなくても、この画面の間は効く
    }
  };
  const [settings, setSettings] = useState<SettingsResponse | null>(null);
  const [registries, setRegistries] = useState<VpmRegistriesResponse | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [newUrl, setNewUrl] = useState("");
  const [newName, setNewName] = useState("");
  const [theme, setTheme] = useState<ThemeChoice>("system");
  const [palette, setPalette] = useState<Palette>("linear");
  const [shape, setShape] = useState<Shape>("islands");
  const [controls, setControls] = useState<PreviewControlScheme>("simple");
  const [previewMode, setPreviewMode] = useState<PreviewMode>("stream");
  const [stillLimit, setStillLimit] = useState<StillLimit>("auto");
  /** 追加・解除が失敗した理由。ログ行はログパネルに寄せたが、これは残す */
  const [failure, setFailure] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [s, r] = await Promise.all([fetchSettings(), fetchVpmRegistries()]);
      setSettings(s);
      setRegistries(r);
    } catch (e) {
      setError(e);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  // 同じ合図をVPMパネルも聞いている。**vrc-getの導入の案内は両方に出る**ので、
  // どちらで「再確認」を押しても両方が直るようにする
  useEffect(() => onRegistriesChanged(() => void load()), [load]);

  useEffect(() => {
    const requested = takeSettingsGroupRequest();
    if (requested && SETTINGS_GROUPS.includes(requested)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setGroupState(requested);
    }
    return onSettingsGroupRequested(() => {
      const next = takeSettingsGroupRequest();
      if (next && SETTINGS_GROUPS.includes(next)) setGroupState(next);
    });
  }, []);

  useEffect(() => {
    // 保存されている選択はlocalStorageにしかない。サーバー側の描画とは必ず
    // 食い違うので、マウント後に読む
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTheme(readThemeChoice());
    setPalette(readPalette());
    setShape(readShape());
    setControls(readControlScheme());
    setPreviewMode(readPreviewMode());
    setStillLimit(readStillLimit());
  }, []);

  const chooseShape = (s: Shape) => {
    setShape(s);
    applyShape(s);
  };

  const choosePalette = (p: Palette) => {
    setPalette(p);
    applyPalette(p);
  };

  const chooseTheme = (choice: ThemeChoice) => {
    setTheme(choice);
    applyThemeChoice(choice);
  };

  const choosePreviewMode = (mode: PreviewMode) => {
    setPreviewMode(mode);
    writePreviewMode(mode);
    notifyPreviewControlsChanged();
  };

  const chooseControls = (choice: PreviewControlScheme) => {
    setControls(choice);
    writeControlScheme(choice);
    // プレビューは別のパネル。開きっぱなしのまま切り替えても効くようにする
    notifyPreviewControlsChanged();
  };

  /**
   * リポジトリを追加する。
   * backendは `vrc-get repo add` を実行する（レジストリJSONを取りに行くので
   * 数秒かかる）。その間の様子と失敗の理由をそのまま出したいのでSSEで受ける。
   */
  const addRegistry = async () => {
    const url = newUrl.trim();
    if (!url) return;
    setBusy(true);
    setFailure(null);
    setError(null);
    try {
      for await (const evt of streamSSE("/api/vpm/registries", {
        method: "POST",
        body: { url, name: newName.trim() || undefined },
      })) {
        // ログ行はbackendが集約バスへ流している。ここでは結果だけを見る
        if (evt.event === "done") {
          const result = JSON.parse(evt.data) as { success: boolean; error?: string };
          if (result.success) {
            setNewUrl("");
            setNewName("");
          } else {
            setFailure(result.error ? tReason(result.error) : t("settings.vpm.add_failed"));
          }
        }
      }
      // 登録が増えると「未照合◯件」がその場で嘘になる。VPMパネルに読み直させる
      notifyRegistriesChanged();
      await load();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const removeRegistry = async (registry: VpmRegistry) => {
    setBusy(true);
    setFailure(null);
    setError(null);
    try {
      setRegistries(await removeVpmRegistry(registry.url));
      // 減った側も同じ。解除した途端に照合できなくなるパッケージがある
      notifyRegistriesChanged();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    // ★広いときは iOS の設定と同じく、左に大項目・右にその項目の設定（パネルの幅で決める。2026-11-19、本人の頼み。
    //   11-18 は段組みの2列にしたが、本人の思っていたのはこちら）。狭いときは全部を縦に並べる。外の箱が幅を測る
    <div className={styles.settingsContainer}>
      <div className={styles.settingsSplit}>
      <nav className={styles.settingsNav} aria-label={t("settings.nav")}>
        {SETTINGS_GROUPS.map((g) => (
          <button
            key={g}
            type="button"
            className={styles.settingsNavItem}
            aria-current={group === g ? "page" : undefined}
            onClick={() => setGroup(g)}
          >
            {t(`settings.group.${g}`)}
          </button>
        ))}
      </nav>
      <div className={styles.settingsBody} data-active={group}>
      {error ? <ErrorNotice error={error} onRetry={() => void load()} /> : null}

      {/* Git のアカウント（GitHub・Gitea）。プロジェクトの一覧の「リポジトリから取り込む」と pull・push が使う */}
      <div data-group="accounts">
        <GitAccountsSettings />
      </div>

      {/* ------------------------------------------------------------------
          VPMリポジトリ。
          ここが**この画面を作った理由**。登録されていないリポジトリの
          パッケージは「更新できるか分からない」ままになる
      ------------------------------------------------------------------ */}
      <section className={styles.settingsSection} data-group="packages">
        <h2 className={styles.settingsHeading}>{t("settings.vpm.heading")}</h2>
        <p className={styles.settingsNote}>{t("settings.vpm.note")}</p>

        {/*
          **vrc-getが無い時は一覧も追加フォームも出さない。**
          登録先はvrc-get側にしかないので、ここに出せるのは
          「押しても登録できないフォーム」か「unibridgeからは使えない一覧」の
          どちらかになる。前提の揃え方だけを出す
        */}
        {registries && !registries.vrcgetAvailable && (
          <VrcgetRequired onFound={() => void load()} />
        )}

        {registries?.vrcgetAvailable && (
          <ul className={styles.settingsList}>
            {registries.registries.map((r) => (
              <li key={r.url} className={styles.settingsRow}>
                <span className={styles.settingsRowMain}>
                  <span className={styles.settingsRowName}>{r.name}</span>
                  <span className={styles.settingsPath}>{r.url}</span>
                </span>
                <span className={styles.fileRowMeta}>
                  <span className={styles.badge}>{sourceLabel(r.source, t)}</span>
                  {/* 組み込みは消せない（vrc-getにもunibridgeにも常にある） */}
                  {!r.builtin && (
                    <button
                      type="button"
                      className={styles.fileDownloadLink}
                      onClick={() => void removeRegistry(r)}
                      disabled={busy}
                    >
                      {t("settings.vpm.unregister")}
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}

        {registries?.vrcgetAvailable && (
          <div className={styles.settingsAddForm}>
            <input className={styles.field}
              type="url"
              placeholder={t("settings.vpm.url_placeholder")}
              value={newUrl}
              onChange={(e) => setNewUrl(e.target.value)}
              disabled={busy}
            />
            <input className={styles.field}
              type="text"
              placeholder={t("settings.vpm.name_placeholder")}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              disabled={busy}
            />
            <button
              type="button"
              className={styles.uploadButton}
              onClick={() => void addRegistry()}
              disabled={busy || !newUrl.trim()}
            >
              {t("settings.vpm.add")}
            </button>
          </div>
        )}

        <PanelActivity
          running={busy}
          runningLabel={t("settings.vpm.checking")}
          failure={failure}
        />
      </section>

      {/* ------------------------------------------------------------------
          テーマ。保存先は端末ごと（localStorage）
      ------------------------------------------------------------------ */}
      <section className={styles.settingsSection} data-group="appearance">
        <h2 className={styles.settingsHeading}>{t("settings.theme.heading")}</h2>
        <div className={styles.settingsChoices}>
          {THEME_CHOICES.map((c) => (
            <label key={c} className={styles.settingsChoice}>
              <input
                type="radio"
                name="theme"
                checked={theme === c}
                onChange={() => chooseTheme(c)}
              />
              {t(`theme.${c}` as MessageKey)}
            </label>
          ))}
        </div>
        <h3 className={styles.settingsSubheading}>{t("settings.palette.heading")}</h3>
        <div className={styles.paletteChoices}>
          {PALETTES.map((p) => (
            <label key={p} className={styles.paletteChoice}>
              <input type="radio" name="palette" checked={palette === p} onChange={() => choosePalette(p)} />
              <span className={styles.paletteSwatches} aria-hidden>
                {[...PALETTE_SWATCHES[p].dark, ...PALETTE_SWATCHES[p].light].map((c, i) => (
                  <span key={i} style={{ background: c }} />
                ))}
              </span>
              {t(`palette.${p}` as MessageKey)}
            </label>
          ))}
        </div>
        <h3 className={styles.settingsSubheading}>{t("settings.shape.heading")}</h3>
        <div className={styles.settingsChoices}>
          {SHAPES.map((s) => (
            <label key={s} className={styles.settingsChoice}>
              <input type="radio" name="shape" checked={shape === s} onChange={() => chooseShape(s)} />
              {t(`shape.${s}` as MessageKey)}
            </label>
          ))}
        </div>
        <p className={styles.settingsNote}>{t("settings.device_only")}</p>
      </section>

      {/* ------------------------------------------------------------------
          言語。**保存先はcookie**（テーマと違い、サーバーが読めないと
          最初の1描画が日本語になる。`lib/i18n/locale.ts` の頭）
      ------------------------------------------------------------------ */}
      <section className={styles.settingsSection} data-group="appearance">
        <h2 className={styles.settingsHeading}>{t("settings.language.heading")}</h2>
        <div className={styles.settingsChoices}>
          {LOCALE_CHOICES.map((c) => (
            <label key={c} className={styles.settingsChoice}>
              <input
                type="radio"
                name="locale"
                checked={locale === c}
                onChange={() => setLocale(c)}
              />
              {t(`language.${c}` as MessageKey)}
            </label>
          ))}
        </div>
        <p className={styles.settingsNote}>{t("settings.device_only")}</p>
      </section>

      {/* ------------------------------------------------------------------
          Scene の映し方（ストリーム / 1枚ずつ）。端末ごと
      ------------------------------------------------------------------ */}
      <section className={styles.settingsSection} data-group="view">
        <h2 className={styles.settingsHeading}>{t("settings.preview_mode.heading")}</h2>
        <div className={styles.settingsChoices}>
          {(["stream", "snapshot"] as const).map((m) => (
            <label key={m} className={styles.settingsChoice}>
              <input
                type="radio"
                name="preview-mode"
                checked={previewMode === m}
                onChange={() => choosePreviewMode(m)}
              />
              {t(`settings.preview_mode.${m}`)}
            </label>
          ))}
        </div>
        <p className={styles.settingsNote}>{t(`settings.preview_mode.note_${previewMode}`)}</p>
      </section>

      {/* ------------------------------------------------------------------
          止まったときの細かい1枚（と「1枚ずつ」）の上限。端末ごと。自動は回線に合わせる（lib/still-limit.ts）
      ------------------------------------------------------------------ */}
      <section className={styles.settingsSection} data-group="view">
        <h2 className={styles.settingsHeading}>{t("settings.still_limit.heading")}</h2>
        <div className={styles.settingsChoices}>
          {(["auto", "3840", "2560", "1920"] as const).map((m) => (
            <label key={m} className={styles.settingsChoice}>
              <input
                type="radio"
                name="still-limit"
                checked={stillLimit === m}
                onChange={() => {
                  setStillLimit(m);
                  writeStillLimit(m);
                }}
              />
              {t(`settings.still_limit.${m}`)}
            </label>
          ))}
        </div>
        <p className={styles.settingsNote}>{t("settings.still_limit.note")}</p>
      </section>

      {/* ------------------------------------------------------------------
          プレビューの視点操作。テーマと同じく端末ごと（localStorage）。
          **スマホでは修飾キーもWASDも押せない**ので、片方に揃えられない
      ------------------------------------------------------------------ */}
      <section className={styles.settingsSection} data-group="view">
        <h2 className={styles.settingsHeading}>{t("settings.controls.heading")}</h2>
        <div className={styles.settingsChoices}>
          {CONTROL_SCHEMES.map((c) => (
            <label key={c} className={styles.settingsChoice}>
              <input
                type="radio"
                name="preview-controls"
                checked={controls === c}
                onChange={() => chooseControls(c)}
              />
              {t(`controls.${c}` as MessageKey)}
            </label>
          ))}
        </div>
        <p className={styles.settingsNote}>
          {t(`controls.hint.${controls}` as MessageKey)}
        </p>
        <p className={styles.settingsNote}>{t("settings.controls.touch_note")}</p>
      </section>

      {/* ------------------------------------------------------------------
          画面の中のブラウザ。落としたあとの扱いは backend が行うので、端末ごと
          ではなくサーバーに1つ（`/api/browser/settings`）
      ------------------------------------------------------------------ */}
      <div data-group="browser">
        <BrowserSettingsSection />
      </div>

      {/* ------------------------------------------------------------------
          ブラウザへのプッシュ通知。端末（ブラウザ）ごとに登録し、知らせる出来事も端末ごと
      ------------------------------------------------------------------ */}
      <div data-group="notify">
        <PushSettingsSection />
      </div>

      {/* ------------------------------------------------------------------
          キーボードショートカットの一覧（p.11）。

          **押せることを画面のどこにも書かないと、無いのと同じ。**
          押した時に何かが出るわけでもないので、一覧はここに置く。
          設定できるものではないが、設定パネルは「この画面のことを
          知りたい時に開く場所」として既にそうなっている
      ------------------------------------------------------------------ */}
      <section className={styles.settingsSection} data-group="view">
        <h2 className={styles.settingsHeading}>
          {t("settings.shortcuts.heading")}
        </h2>
        <dl className={styles.shortcutList}>
          {SHORTCUTS.map((s) => (
            <Fragment key={s}>
              <dt className={styles.shortcutKeys}>
                {t(`shortcut.keys.${s}` as MessageKey)}
              </dt>
              <dd className={styles.shortcutWhat}>
                {t(`shortcut.${s}` as MessageKey)}
              </dd>
            </Fragment>
          ))}
        </dl>
        <p className={styles.settingsNote}>{t("settings.shortcuts.note")}</p>
      </section>

      {/* ------------------------------------------------------------------
          読み取り専用の設定。
          **画面から変えられるようには作っていない**（`.env`との二重管理を
          作らないため）。値だけでなく、どこで決まっているかを必ず添える
      ------------------------------------------------------------------ */}
      {settings && (
        <>
          <section className={styles.settingsSection} data-group="unity">
            <h2 className={styles.settingsHeading}>
              {t("settings.projects.heading")}
            </h2>
            <ReadOnlyItems items={settings.projects} />
          </section>

          <section className={styles.settingsSection} data-group="unity">
            <h2 className={styles.settingsHeading}>
              {t("settings.storage.heading")}
            </h2>
            <ReadOnlyItems items={settings.storage} />
          </section>

          <section className={styles.settingsSection} data-group="unity">
            <h2 className={styles.settingsHeading}>
              {t("settings.daemon.heading")}
            </h2>
            <p className={styles.settingsNote}>
              {settings.unityDaemon.enabled
                ? t("settings.daemon.enabled", {
                    minutes: Math.round(settings.unityDaemon.idleMs / 60000),
                  })
                : t("settings.daemon.disabled")}
              {settings.unityDaemon.origin === "default" &&
                t("settings.daemon.default_suffix")}
            </p>
          </section>

          <section className={styles.settingsSection} data-group="packages">
            <h2 className={styles.settingsHeading}>
              {t("settings.tools.heading")}
            </h2>
            <p className={styles.settingsNote}>
              {settings.tools.vrcget.available ? (
                <>
                  {settings.tools.vrcget.version ?? "vrc-get"}
                  <br />
                  <code className={styles.settingsPath}>
                    {settings.tools.vrcget.path}
                  </code>
                </>
              ) : (
                // 上の「VPMリポジトリ」に入れ方を出しているので、ここでは繰り返さない
                t("settings.tools.vrcget_missing")
              )}
            </p>
            {settings.tools.vccSettings.path && (
              <p className={styles.settingsNote}>
                {t("settings.tools.registry_location")}
                <br />
                <code className={styles.settingsPath}>
                  {settings.tools.vccSettings.path}
                </code>
              </p>
            )}
          </section>

          <p className={styles.settingsNote}>
            {t("settings.readonly_note.before")}{" "}
            <code className={styles.settingsPath}>{settings.envFile.path}</code>{" "}
            {t("settings.readonly_note.after")}
          </p>
        </>
      )}

      <section className={styles.settingsSection} data-group="migration">
        <h2 className={styles.settingsHeading}>{t("settings.migration.heading")}</h2>
        <p className={styles.settingsNote}>{t("settings.migration.note")}</p>
        <div className={styles.settingsChoices}>
          <button
            type="button"
            className={styles.uploadButton}
            onClick={() => {
              requestMigrationTab("safety");
              panelHost?.showPanel("migration");
            }}
          >
            {t("settings.migration.open_safety")}
          </button>
          <button
            type="button"
            className={styles.uploadButton}
            onClick={() => {
              requestMigrationTab("export");
              panelHost?.showPanel("migration");
            }}
          >
            {t("settings.migration.open_export")}
          </button>
          <button
            type="button"
            className={styles.uploadButton}
            onClick={() => {
              requestMigrationTab("import");
              panelHost?.showPanel("migration");
            }}
          >
            {t("settings.migration.open_import")}
          </button>
        </div>
      </section>

      {!settings && !error && <p className={styles.muted}>{t("common.loading")}</p>}
      </div>
      </div>
    </div>
  );
}

/**
 * 読み取り専用の値。**どこで決まっているかを必ず添える**
 *
 * 名前と補足は**backendの `key` で辞書を引く**（`settings.item.<key>`）。
 * backendが英語で送ってくる `label` は、辞書に無いキーが来た時の落ちどころ。
 */
function ReadOnlyItems({ items }: { items: SettingsItem[] }) {
  const { t } = useLocale();
  const label = (item: SettingsItem) =>
    hasKey(`settings.item.${item.key}`) ? t(`settings.item.${item.key}` as MessageKey) : item.label;
  const note = (item: SettingsItem) =>
    hasKey(`settings.item.${item.key}.note`)
      ? t(`settings.item.${item.key}.note` as MessageKey)
      : item.note;
  return (
    <ul className={styles.settingsList}>
      {items.map((item) => (
        <li key={item.key} className={styles.settingsRow}>
          <span className={styles.settingsRowMain}>
            <span className={styles.settingsRowName}>{label(item)}</span>
            <span className={styles.settingsPath}>{item.value}</span>
            {note(item) && <span className={styles.settingsNote}>{note(item)}</span>}
          </span>
          <span className={styles.fileRowMeta}>
            {/*
              「書いてある」ことと「そこに在る」ことは別。
              パスが実在しない時は黙って通さない
            */}
            {item.exists === false && (
              <span className={`${styles.badge} ${styles.badgeBroken}`}>
                {t("settings.readonly.not_found")}
              </span>
            )}
            <span className={styles.badge}>
              {item.origin === "env" ? ".env" : t("settings.readonly.origin_default")}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** 画面の中のブラウザの設定（落とした zip を自動で展開する） */
function BrowserSettingsSection() {
  const { t } = useLocale();
  const [settings, setSettings] = useState<BrowserSettings | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    fetchBrowserSettings().then(setSettings, setError);
  }, []);
  const change = async (patch: Partial<BrowserSettings>) => {
    setError(null);
    try {
      setSettings(await saveBrowserSettings(patch));
    } catch (e) {
      setError(e);
    }
  };
  return (
    <section className={styles.settingsSection}>
      <h2 className={styles.settingsHeading}>{t("settings.browser.heading")}</h2>
      <label className={styles.settingsChoice}>
        <input
          type="checkbox"
          checked={settings?.autoExtractZip ?? false}
          disabled={settings === null}
          onChange={(e) => void change({ autoExtractZip: e.target.checked })}
        />
        {t("settings.browser.auto_extract")}
      </label>
      <p className={styles.settingsNote}>{t("settings.browser.auto_extract_note")}</p>
      {error !== null && <ErrorNotice error={error} />}
    </section>
  );
}
