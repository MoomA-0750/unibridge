"use client";

import { useCallback, useEffect, useState } from "react";
import { fetchSettings, fetchVpmRegistries, removeVpmRegistry } from "@/lib/api";
import { streamSSE } from "@/lib/sse";
import {
  notifyPreviewControlsChanged,
  notifyRegistriesChanged,
  onRegistriesChanged,
} from "@/lib/events";
import {
  CONTROL_HINT,
  CONTROL_LABEL,
  readControlScheme,
  writeControlScheme,
  type PreviewControlScheme,
} from "@/lib/previewControls";
import {
  THEME_LABEL,
  applyThemeChoice,
  readThemeChoice,
  type ThemeChoice,
} from "@/lib/theme";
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
const CONTROL_SCHEMES: PreviewControlScheme[] = ["simple", "unity"];

/** リポジトリがどこに登録されているか（登録先はvrc-get側だけ） */
const SOURCE_LABEL: Record<VpmRegistry["source"], string> = {
  builtin: "組み込み",
  "vrc-get": "vrc-get",
};

export function SettingsPanel() {
  const [settings, setSettings] = useState<SettingsResponse | null>(null);
  const [registries, setRegistries] = useState<VpmRegistriesResponse | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [newUrl, setNewUrl] = useState("");
  const [newName, setNewName] = useState("");
  const [theme, setTheme] = useState<ThemeChoice>("system");
  const [controls, setControls] = useState<PreviewControlScheme>("simple");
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
    // 保存されている選択はlocalStorageにしかない。サーバー側の描画とは必ず
    // 食い違うので、マウント後に読む
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTheme(readThemeChoice());
    setControls(readControlScheme());
  }, []);

  const chooseTheme = (choice: ThemeChoice) => {
    setTheme(choice);
    applyThemeChoice(choice);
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
            setFailure(result.error ?? "リポジトリを追加できませんでした");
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
    <div className={styles.fileBrowser}>
      {error ? <ErrorNotice error={error} onRetry={() => void load()} /> : null}

      {/* ------------------------------------------------------------------
          VPMリポジトリ。
          ここが**この画面を作った理由**。登録されていないリポジトリの
          パッケージは「更新できるか分からない」ままになる
      ------------------------------------------------------------------ */}
      <section className={styles.settingsSection}>
        <h2 className={styles.settingsHeading}>VPMリポジトリ</h2>
        <p className={styles.settingsNote}>
          パッケージの配布元。ここに登録されていないリポジトリのパッケージは、
          最新版と比べられないため「更新を確認できない」と出ます。
          ALCOM／VCCに登録済みのリポジトリはそのまま出ます（設定ファイルを共有しています）。
        </p>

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
                  <span className={styles.badge}>{SOURCE_LABEL[r.source]}</span>
                  {/* 組み込みは消せない（vrc-getにもunibridgeにも常にある） */}
                  {!r.builtin && (
                    <button
                      type="button"
                      className={styles.fileDownloadLink}
                      onClick={() => void removeRegistry(r)}
                      disabled={busy}
                    >
                      登録解除
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}

        {registries?.vrcgetAvailable && (
          <div className={styles.settingsAddForm}>
            <input
              type="url"
              placeholder="リポジトリのURL (例: https://vpm.anatawa12.com/vpm.json)"
              value={newUrl}
              onChange={(e) => setNewUrl(e.target.value)}
              disabled={busy}
            />
            <input
              type="text"
              placeholder="表示名（省略可）"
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
              追加
            </button>
          </div>
        )}

        <PanelActivity
          running={busy}
          runningLabel="リポジトリを確認しています（配布元のJSONを取得します）…"
          failure={failure}
        />
      </section>

      {/* ------------------------------------------------------------------
          テーマ。保存先は端末ごと（localStorage）
      ------------------------------------------------------------------ */}
      <section className={styles.settingsSection}>
        <h2 className={styles.settingsHeading}>テーマ</h2>
        <div className={styles.settingsChoices}>
          {THEME_CHOICES.map((c) => (
            <label key={c} className={styles.settingsChoice}>
              <input
                type="radio"
                name="theme"
                checked={theme === c}
                onChange={() => chooseTheme(c)}
              />
              {THEME_LABEL[c]}
            </label>
          ))}
        </div>
        <p className={styles.settingsNote}>
          この端末（このブラウザ）にだけ保存されます。スマホとPCで別々に選べます。
        </p>
      </section>

      {/* ------------------------------------------------------------------
          プレビューの視点操作。テーマと同じく端末ごと（localStorage）。
          **スマホでは修飾キーもWASDも押せない**ので、片方に揃えられない
      ------------------------------------------------------------------ */}
      <section className={styles.settingsSection}>
        <h2 className={styles.settingsHeading}>プレビューの視点操作</h2>
        <div className={styles.settingsChoices}>
          {CONTROL_SCHEMES.map((c) => (
            <label key={c} className={styles.settingsChoice}>
              <input
                type="radio"
                name="preview-controls"
                checked={controls === c}
                onChange={() => chooseControls(c)}
              />
              {CONTROL_LABEL[c]}
            </label>
          ))}
        </div>
        <p className={styles.settingsNote}>{CONTROL_HINT[controls]}</p>
        <p className={styles.settingsNote}>
          タッチ操作では、どちらを選んでも指1本で回転・2本指で拡縮と平行移動になります
          （修飾キーとWASDが押せないため）。
        </p>
      </section>

      {/* ------------------------------------------------------------------
          読み取り専用の設定。
          **画面から変えられるようには作っていない**（`.env`との二重管理を
          作らないため）。値だけでなく、どこで決まっているかを必ず添える
      ------------------------------------------------------------------ */}
      {settings && (
        <>
          <section className={styles.settingsSection}>
            <h2 className={styles.settingsHeading}>プロジェクトとUnity</h2>
            <ReadOnlyItems items={settings.projects} />
          </section>

          <section className={styles.settingsSection}>
            <h2 className={styles.settingsHeading}>unibridgeのデータの置き場</h2>
            <ReadOnlyItems items={settings.storage} />
          </section>

          <section className={styles.settingsSection}>
            <h2 className={styles.settingsHeading}>常駐Unity</h2>
            <p className={styles.settingsNote}>
              {settings.unityDaemon.enabled
                ? `操作が${Math.round(settings.unityDaemon.idleMs / 60000)}分間なければ自動で終了し、メモリを解放します。` +
                  "パッケージの更新やプロジェクトの切り替えでも終了します。"
                : "常駐は無効です。操作のたびにUnityを起動し直します（1操作あたり25秒ほどかかります）。"}
              {settings.unityDaemon.origin === "default" && "（既定値）"}
            </p>
          </section>

          <section className={styles.settingsSection}>
            <h2 className={styles.settingsHeading}>パッケージ管理ツール</h2>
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
                "vrc-getが見つかりません。パッケージの一覧・更新・インストールと、" +
                "VPMリポジトリの登録は、vrc-getを入れるまで動きません（入れ方は上に出しています）。"
              )}
            </p>
            {settings.tools.vccSettings.path && (
              <p className={styles.settingsNote}>
                リポジトリの登録先（ALCOM／VCCと共有）:
                <br />
                <code className={styles.settingsPath}>
                  {settings.tools.vccSettings.path}
                </code>
              </p>
            )}
          </section>

          <p className={styles.settingsNote}>
            上の値はこの画面からは変えられません。変えるにはbackendの
            <code className={styles.settingsPath}>{settings.envFile.path}</code>
            を編集してbackendを起動し直してください。
          </p>
        </>
      )}

      {!settings && !error && <p className={styles.muted}>読み込み中…</p>}
    </div>
  );
}

/** 読み取り専用の値。**どこで決まっているかを必ず添える** */
function ReadOnlyItems({ items }: { items: SettingsItem[] }) {
  return (
    <ul className={styles.settingsList}>
      {items.map((item) => (
        <li key={item.key} className={styles.settingsRow}>
          <span className={styles.settingsRowMain}>
            <span className={styles.settingsRowName}>{item.label}</span>
            <span className={styles.settingsPath}>{item.value}</span>
            {item.note && <span className={styles.settingsNote}>{item.note}</span>}
          </span>
          <span className={styles.fileRowMeta}>
            {/*
              「書いてある」ことと「そこに在る」ことは別。
              パスが実在しない時は黙って通さない
            */}
            {item.exists === false && (
              <span className={`${styles.badge} ${styles.badgeBroken}`}>
                見つかりません
              </span>
            )}
            <span className={styles.badge}>
              {item.origin === "env" ? ".env" : "既定値"}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}
