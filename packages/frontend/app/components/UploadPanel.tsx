"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  fetchHierarchy,
  fetchPreviewMeta,
  fetchScenes,
  fileDownloadUrl,
  previewImageUrl,
  submitHierarchyDumpJob,
} from "@/lib/api";
import type {
  GameObjectNode,
  SceneEntry,
  UploadBuildTarget,
  UploadInfo,
  UploadTargetOutcome,
} from "@/lib/types";
import { useAutoPreview } from "../context/AutoPreviewContext";
import {
  sortBuildTargets,
  UPLOAD_BUILD_TARGET_LABEL,
  UPLOAD_BUILD_TARGET_ORDER,
  useUpload,
} from "../context/UploadContext";
import { ErrorNotice } from "./ErrorNotice";
import { UploadErrorNotice } from "./UploadErrorNotice";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// VRChatアバターのアップロード（Phase 3 タスク5）
//
// 状態と実行はUploadProviderにある（executeは3分近くかかり、dockviewの
// タブを切り替えるとこのパネルはアンマウントされるため）。ここは
// **「何を・どこへ・どんな情報で上げるか」を決める入力欄**だけを持つ。
//
// 守っていること:
//   - **送る内容は prepare の時点で確定させる。** 確認ダイアログが出ている間は
//     入力欄をロックする（確認した内容と送る内容がずれないように）
//   - **公開範囲は勝手に埋めない。** 既定は「指定しない」で、上書きのときは
//     リモートの現在値がそのまま保たれる（backendが埋めると公開中のアバターが
//     上書きした瞬間に非公開になる）
//   - 同じ理由で**名前・説明・タグの入力欄の初期値も空のまま**にしてある。
//     空欄＝「変更しない」で、現在値を編集したい場合だけ明示的に取り込ませる
// ---------------------------------------------------------------------------

/** アバターの目印。Hierarchyダンプのcomponents[]に入る型名 */
const AVATAR_COMPONENT = "VRCAvatarDescriptor";

/**
 * 対象GameObjectの指定。
 *
 * `""`（自動）／`id:<GlobalObjectId>`／`path:<シーンルートからのパス>` の3種。
 * GlobalObjectIdはHierarchyダンプから取れるので入れ子のアバターでも正確に指せる。
 * `path:` は `ambiguous_target` が返す候補（**名前だけ**）から作る。
 */
type TargetChoice = { key: string; label: string; note?: string };

type ScannedAvatar = { path: string; id: string };

function collectAvatars(nodes: GameObjectNode[], prefix: string): ScannedAvatar[] {
  const found: ScannedAvatar[] = [];
  for (const node of nodes) {
    const path = prefix ? `${prefix}/${node.name}` : node.name;
    if (node.components.includes(AVATAR_COMPONENT)) {
      found.push({ path, id: node.id });
    }
    found.push(...collectAvatars(node.children, path));
  }
  return found;
}

/** カンマ・空白・改行区切りのどれでも受ける。空要素と重複は落とす */
function parseTags(raw: string): string[] {
  const tags = raw
    .split(/[,\s]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  return [...new Set(tags)];
}

/**
 * 入力欄の内容。**dockviewのタブを切り替えるとこのパネルはアンマウントされる**ので、
 * 変更のたびにlocalStorageへ書いて復帰時に戻す（プレビューを撮りに行って戻ったら
 * 説明が消えていた、という壊れ方をさせないため）。プロジェクトを跨いで単一キー
 * なのは自動プレビューのトグルと同じ扱い。
 */
type UploadForm = {
  scenePath: string;
  targetKey: string;
  /**
   * アップロード先。**既定はPCだけ**（Questを足す前と同じ挙動）。
   * 0件だと何も上げられないので「アップロードの確認」を押せなくする
   */
  targets: UploadBuildTarget[];
  /** 一度選んだ対象。候補は失敗にぶら下がっていて消えるので取っておく */
  picked: TargetChoice[];
  /** 「シーンから探す」で見つけたアバター */
  scanned: ScannedAvatar[];
  name: string;
  description: string;
  tags: string;
  /** `""` は「指定しない」。**既定でprivateを送ってはいけない** */
  releaseStatus: "" | "private" | "public";
  /** `keep` は上書き専用（新規作成は確認ダイアログで止まる） */
  thumbnailMode: "preview" | "custom" | "keep";
  thumbnailInput: string;
};

const STORAGE_KEY = "unibridge.upload.form";

const EMPTY_FORM: UploadForm = {
  scenePath: "",
  targetKey: "",
  targets: ["Win64"],
  picked: [],
  scanned: [],
  name: "",
  description: "",
  tags: "",
  releaseStatus: "",
  thumbnailMode: "preview",
  thumbnailInput: "",
};

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}秒`;
}

function megabytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function UploadPanel() {
  const [scenes, setScenes] = useState<SceneEntry[]>([]);
  /** ホスト上の絶対パス。サムネイルの相対パスを絶対パスに直すのに要る */
  const [projectPath, setProjectPath] = useState("");
  const [loadError, setLoadError] = useState<unknown>(null);

  const [form, setForm] = useState<UploadForm>(EMPTY_FORM);
  /**
   * ユーザーが入力欄を触ったか。
   *
   * **これが無いと復元した内容を空で上書きしてしまう**（実際に踏んだ）:
   * マウント時の「復元」と「保存」はどちらもeffectで、保存の側は
   * 復元前の（＝空の）stateを見て走るため。`update()` を通った時だけ
   * 保存する形にすると、復元の経路と保存の経路が交差しない。
   */
  const dirtyRef = useRef(false);

  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<unknown>(null);
  /** プレビュー画像のキャッシュ回避。マウント時刻＋撮影のたびに変わる番号 */
  const [previewBust, setPreviewBust] = useState<number | null>(null);
  const [previewAvailable, setPreviewAvailable] = useState(true);
  /** 指定した画像の実寸（`<img>` が読めた場合だけ分かる） */
  const [thumbnailSize, setThumbnailSize] = useState<{ w: number; h: number } | null>(
    null,
  );

  const logEndRef = useRef<HTMLDivElement>(null);

  const {
    stage,
    prepared,
    prepare,
    log,
    progress,
    executed,
    failure,
    error,
    reset,
  } = useUpload();
  // 自動プレビューが撮り直すたびにサムネイルの見た目も追随させる
  // （既定のサムネイルは「直近のプレビュー撮影の画像」そのものなので）
  const { captureVersion } = useAutoPreview();

  const busy = stage === "preparing" || stage === "executing";
  // 確認ダイアログが出ている間も入力を止める。開いてから内容を変えられると
  // 「確認した内容」と「送られる内容」がずれるため（送る内容はprepare時に確定済み）
  const locked = busy || stage === "confirming";

  const update = useCallback((patch: Partial<UploadForm>) => {
    dirtyRef.current = true;
    setForm((prev) => ({ ...prev, ...patch }));
  }, []);

  // 復元した値が壊れていても知らないターゲットを送らないようにする
  const selectedTargets = sortBuildTargets(form.targets);
  const noTargetSelected = selectedTargets.length === 0;

  const toggleTarget = (target: UploadBuildTarget, checked: boolean) => {
    update({
      targets: checked
        ? sortBuildTargets([...selectedTargets, target])
        : selectedTargets.filter((t) => t !== target),
    });
  };

  const loadScenes = useCallback(async () => {
    setLoadError(null);
    try {
      const res = await fetchScenes();
      setScenes(res.scenes);
      setProjectPath(res.projectPath);
      setForm((prev) => ({
        ...prev,
        // 復元した選択が今のプロジェクトに無ければ先頭のシーンに落とす
        scenePath: res.scenes.some((s) => s.assetPath === prev.scenePath)
          ? prev.scenePath
          : (res.scenes[0]?.assetPath ?? ""),
      }));
      // 画像のURLはサーバ側レンダリングでは決められない（時刻を含むため）ので、
      // ここで初めて確定させる
      setPreviewBust(Date.now());
      // 撮影が1枚も無いと新規作成が missing_thumbnail で失敗する。
      // 3分待たされた末に気づくより先に画面で言う
      const meta = await fetchPreviewMeta();
      setPreviewAvailable(meta.available);
    } catch (e) {
      setLoadError(e);
    }
  }, []);

  useEffect(() => {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored) {
      try {
        // localStorageからの復元。eslint-config-nextの`set-state-in-effect`は
        // クライアント専用APIの読み出しも一律で検知するため無効化する
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setForm({ ...EMPTY_FORM, ...(JSON.parse(stored) as Partial<UploadForm>) });
      } catch {
        // 壊れていたら黙って初期値のまま進む（入力欄の下書きなので実害がない）
      }
    }
    // マウント時のデータ取得（非同期なのでこちらは検知されない）
    void loadScenes();
  }, [loadScenes]);

  useEffect(() => {
    if (!dirtyRef.current) return;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(form));
  }, [form]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ block: "nearest" });
  }, [log]);

  /**
   * シーンからアバターを探す（Hierarchyダンプ）。
   *
   * `ambiguous_target` の候補は**名前だけ**なので、入れ子のアバターは
   * `-targetPath`（シーンルートからのパス）では指せない。Hierarchyダンプなら
   * GlobalObjectIdが取れるので、そちらを `-targetId` に渡せば確実に指せる。
   */
  const scanAvatars = async () => {
    setScanning(true);
    setScanError(null);
    try {
      const job = await submitHierarchyDumpJob(form.scenePath || undefined);
      const es = new EventSource(`/api/jobs/${job.id}/logs/stream`);
      await new Promise<void>((resolve, reject) => {
        es.addEventListener("done", (ev) => {
          const data = JSON.parse((ev as MessageEvent).data) as {
            state: "completed" | "failed";
            reason?: string;
          };
          es.close();
          if (data.state === "completed") resolve();
          else reject(new Error(data.reason ?? "Hierarchyの取得に失敗しました"));
        });
        es.addEventListener("error", () => {
          es.close();
          reject(new Error("ジョブの進捗ストリームが切断されました"));
        });
      });

      const hierarchy = await fetchHierarchy();
      const avatars = collectAvatars(hierarchy.roots, "");
      update({
        scanned: avatars,
        // 1体しか無いなら選ぶ余地がないので入れておく
        ...(avatars.length === 1 ? { targetKey: `id:${avatars[0].id}` } : {}),
      });
    } catch (e) {
      setScanError(e);
    } finally {
      setScanning(false);
    }
  };

  /** 選べる対象の一覧。3つの出どころを重複なく並べる */
  const targetChoices: TargetChoice[] = useMemo(() => {
    const choices: TargetChoice[] = [
      { key: "", label: "自動（シーンにアバターが1体だけなら自動で選ばれます）" },
    ];
    const push = (choice: TargetChoice) => {
      if (!choices.some((c) => c.key === choice.key)) choices.push(choice);
    };

    for (const a of form.scanned) {
      push({ key: `id:${a.id}`, label: a.path, note: "シーンから検出" });
    }
    // 一度選んだものは残す。候補は「直前の失敗」に付いてくるもので、
    // やり直しでprepareが走ると消えるため、これが無いと**実行中に選択が
    // 一覧から消えて「自動」に見える**（実際に踏んだ）
    for (const c of form.picked) push(c);
    // ambiguous_target が返す候補は名前だけ。入れ子だと -targetPath では
    // 解決できない（Unity側はシーンルートからのパスとして扱う）ので、
    // その場合は「シーンから探す」でGlobalObjectIdを拾い直してもらう
    const candidates =
      failure?.result?.errorCode === "ambiguous_target"
        ? failure.result.candidates
        : [];
    for (const c of candidates) {
      push({ key: `path:${c}`, label: c, note: "Unityが返した候補" });
    }
    return choices;
  }, [form.scanned, form.picked, failure]);

  // 選択が一覧から消えた場合（シーンを変えた等）は自動に落とす
  const effectiveTargetKey = targetChoices.some((c) => c.key === form.targetKey)
    ? form.targetKey
    : "";

  const onTargetChange = (key: string) => {
    const choice = targetChoices.find((c) => c.key === key);
    update({
      targetKey: key,
      ...(choice && choice.key !== "" && !form.picked.some((p) => p.key === key)
        ? { picked: [...form.picked, choice] }
        : {}),
    });
  };

  const onSceneChange = (assetPath: string) => {
    // 対象はシーンに紐づく（GlobalObjectIdも名前も別シーンでは意味を持たない）
    update({ scenePath: assetPath, scanned: [], picked: [], targetKey: "" });
    setScanError(null);
  };

  // --- サムネイル -----------------------------------------------------------
  const customThumbnail = form.thumbnailInput.trim();
  const customIsAbsolute = customThumbnail.startsWith("/");
  /** Unityに渡す絶対パス。相対パスはプロジェクトルート起点として組み立てる */
  const thumbnailPath =
    form.thumbnailMode === "custom" && customThumbnail
      ? customIsAbsolute
        ? customThumbnail
        : projectPath
          ? `${projectPath}/${customThumbnail.replace(/^\.?\//, "")}`
          : ""
      : "";
  const thumbnailUnresolved = form.thumbnailMode === "custom" && !thumbnailPath;
  /**
   * VRChatが受け取らない大きさか。
   * **実測で踏んだ**（4096×4096 のテクスチャを指定したら、ビルドが終わって
   * バンドルも上がったあと、サムネイルの送信で `upload_failed` になった）。
   * 上限そのものは公開されていないので、プレビュー撮影（1280×720）が
   * 通っていることを根拠に 2048 を境にして注意を出すだけにしてある。
   */
  const oversizedThumbnail =
    thumbnailSize != null && (thumbnailSize.w > 2048 || thumbnailSize.h > 2048);

  const overwriteRemote =
    prepared && prepared.mode === "overwrite" && prepared.scenePath === form.scenePath
      ? prepared.remote
      : null;

  const buildInfo = (): UploadInfo => {
    const info: UploadInfo = {};
    const trimmedName = form.name.trim();
    const trimmedDescription = form.description.trim();
    const parsedTags = parseTags(form.tags);
    if (trimmedName) info.name = trimmedName;
    if (trimmedDescription) info.description = trimmedDescription;
    if (parsedTags.length > 0) info.tags = parsedTags;
    // 空欄は送らない。Unity側が「新規はprivate / 上書きはリモートの現在値」に倒す
    if (form.releaseStatus) info.releaseStatus = form.releaseStatus;
    // 「変更しない」はbackendの既定値埋め（直近のプレビュー画像）まで止める必要がある。
    // 指定が無いこととは別なので、専用のフラグで伝える
    if (form.thumbnailMode === "keep") info.keepThumbnail = true;
    else if (thumbnailPath) info.thumbnailPath = thumbnailPath;
    return info;
  };

  const startPrepare = () => {
    if (thumbnailUnresolved || noTargetSelected) return;
    const sep = effectiveTargetKey.indexOf(":");
    const kind = sep < 0 ? "" : effectiveTargetKey.slice(0, sep);
    const value = sep < 0 ? "" : effectiveTargetKey.slice(sep + 1);
    prepare({
      scenePath: form.scenePath || undefined,
      targetId: kind === "id" ? value : undefined,
      targetPath: kind === "path" ? value : undefined,
      info: buildInfo(),
      buildTargets: selectedTargets,
    });
  };

  return (
    <div className={styles.uploadPanel}>
      <div className={styles.fileBrowserToolbar}>
        <select
          value={form.scenePath}
          onChange={(e) => onSceneChange(e.target.value)}
          disabled={locked || scenes.length === 0}
        >
          {scenes.length === 0 && <option value="">シーンが見つかりません</option>}
          {scenes.map((s) => (
            <option key={s.assetPath} value={s.assetPath}>
              {s.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={styles.uploadButton}
          onClick={startPrepare}
          disabled={locked || thumbnailUnresolved || noTargetSelected}
        >
          {stage === "preparing" ? "下調べ中…" : "アップロードの確認"}
        </button>
      </div>

      {/* --- アップロード先 --------------------------------------------------
          対象アバターより先に置いてある。ここが空だと何も始められないため
          （視界の一番上に来るようにしてある） */}
      <div className={styles.uploadField}>
        アップロード先
        <div className={styles.uploadRow}>
          {UPLOAD_BUILD_TARGET_ORDER.map((target) => (
            <label key={target} className={styles.uploadRadio}>
              <input
                type="checkbox"
                checked={selectedTargets.includes(target)}
                disabled={locked}
                onChange={(e) => toggleTarget(target, e.target.checked)}
              />
              {UPLOAD_BUILD_TARGET_LABEL[target]}
            </label>
          ))}
        </div>
        {noTargetSelected && (
          <span className={styles.modalMissing}>
            アップロード先を1つ以上選んでください。
          </span>
        )}
        {selectedTargets.length > 1 && (
          <span className={styles.uploadPathHint}>
            {selectedTargets.map((t) => UPLOAD_BUILD_TARGET_LABEL[t]).join(" → ")}
            の順に1つずつ上げます（Unityをプラットフォームごとに起動し直すため、
            所要時間もその分だけ増えます）。
            <strong>先に失敗したら、そこで止めて残りは実行しません。</strong>
          </span>
        )}
        {selectedTargets.includes("Android") && (
          <span className={styles.uploadPathHint}>
            Questはマテリアルのシェーダーが <code>VRChat/Mobile/*</code> 系でないと
            バリデーションで止まります（lilToon等は不可）。
            またAndroid向けのビルドがこのプロジェクトで初めての場合だけ、
            アセットの再インポートで余計に時間がかかります
            （実測: 検証用アバターで約66秒。2回目以降は追加コストなし）。
          </span>
        )}
      </div>

      {/* --- 対象のアバター --------------------------------------------------- */}
      <label className={styles.uploadField}>
        対象のアバター
        <div className={styles.uploadRow}>
          <select
            value={effectiveTargetKey}
            onChange={(e) => onTargetChange(e.target.value)}
            disabled={locked}
          >
            {targetChoices.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
                {c.note ? `（${c.note}）` : ""}
              </option>
            ))}
          </select>
          <button
            type="button"
            className={styles.uploadButton}
            onClick={() => void scanAvatars()}
            disabled={locked || scanning || !form.scenePath}
          >
            {scanning ? "検出中…" : "シーンから探す"}
          </button>
        </div>
      </label>
      <p className={styles.muted}>
        シーンにアバターが複数ある場合はここで選びます（1体だけなら自動で選ばれます）。
        「シーンから探す」はUnityにHierarchyを出させて
        VRCAvatarDescriptorを持つGameObjectを拾います（常駐中なら1秒ほど）。
      </p>
      {scanError ? <ErrorNotice error={scanError} onRetry={() => void scanAvatars()} /> : null}
      {form.scanned.length === 0 && !scanning && !scanError ? null : (
        <p className={styles.muted}>
          {scanning
            ? "Hierarchyを取得しています…"
            : `このシーンで見つかったアバター: ${form.scanned.length}体`}
        </p>
      )}

      {/* --- 送る内容 --------------------------------------------------------- */}
      <label className={styles.uploadField}>
        アバター名
        <input
          type="text"
          value={form.name}
          disabled={locked}
          placeholder="新規作成には必須（上書きなら空欄で現在の名前のまま）"
          onChange={(e) => update({ name: e.target.value })}
        />
      </label>

      <label className={styles.uploadField}>
        説明
        <textarea
          value={form.description}
          disabled={locked}
          rows={2}
          placeholder="空欄なら、新規は説明なし・上書きは現在の説明のまま"
          onChange={(e) => update({ description: e.target.value })}
        />
      </label>

      <label className={styles.uploadField}>
        公開範囲
        <select
          value={form.releaseStatus}
          onChange={(e) =>
            update({ releaseStatus: e.target.value as "" | "private" | "public" })
          }
          disabled={locked}
        >
          {/* 既定は「指定しない」。ここでprivateを既定にすると、
              公開中のアバターを上書きした瞬間に非公開になる */}
          <option value="">指定しない（新規は非公開 / 上書きは現在のまま）</option>
          <option value="private">非公開 (private)</option>
          <option value="public">公開 (public)</option>
        </select>
      </label>

      <label className={styles.uploadField}>
        タグ
        <input
          type="text"
          value={form.tags}
          disabled={locked}
          placeholder="カンマまたは空白区切り（空欄なら上書き時は現在のタグのまま）"
          onChange={(e) => update({ tags: e.target.value })}
        />
      </label>

      {/* --- サムネイル ------------------------------------------------------- */}
      <div className={styles.uploadField}>
        サムネイル
        <label className={styles.uploadRadio}>
          <input
            type="radio"
            name="upload-thumbnail"
            checked={form.thumbnailMode === "preview"}
            disabled={locked}
            onChange={() => update({ thumbnailMode: "preview" })}
          />
          直近のプレビュー撮影の画像を使う
        </label>
        {form.thumbnailMode === "preview" && !previewAvailable && (
          <span className={styles.uploadPathHint}>
            プレビュー画像がまだありません。新規作成にはサムネイルが必要なので、
            プレビューパネルで一度撮影するか、画像ファイルを指定してください。
          </span>
        )}
        <label className={styles.uploadRadio}>
          <input
            type="radio"
            name="upload-thumbnail"
            checked={form.thumbnailMode === "custom"}
            disabled={locked}
            onChange={() => update({ thumbnailMode: "custom" })}
          />
          画像ファイルを指定する
        </label>
        {/* 上書き専用。新規作成のまま選ばれていると確認ダイアログで止まる
            （Unityに投げると missing_thumbnail まで3分待たされるため） */}
        <label className={styles.uploadRadio}>
          <input
            type="radio"
            name="upload-thumbnail"
            checked={form.thumbnailMode === "keep"}
            disabled={locked}
            onChange={() => update({ thumbnailMode: "keep" })}
          />
          変更しない（上書きのみ）
        </label>
        {form.thumbnailMode === "keep" && (
          <span className={styles.uploadPathHint}>
            サムネイルを送りません。VRChat側の現在の画像がそのまま残ります。
            <strong>
              同じ画像を送り直すとVRChatが拒否する（This file was already
              uploaded）ので、画像を変えない上書きではこれを選んでください。
            </strong>
            新規作成には使えません（サムネイルが必須です）。
          </span>
        )}
        {form.thumbnailMode === "custom" && (
          <>
            <input
              type="text"
              value={form.thumbnailInput}
              disabled={locked}
              placeholder="Assets/Thumbnails/avatar.png（/で始めるとホスト上の絶対パス）"
              onChange={(e) => update({ thumbnailInput: e.target.value })}
            />
            <span className={styles.uploadPathHint}>
              {thumbnailPath
                ? `Unityに渡すパス: ${thumbnailPath}`
                : customThumbnail
                  ? "プロジェクトのパスがまだ取れていません"
                  : "パスを入れてください"}
            </span>
            {thumbnailSize && (
              <span className={styles.uploadPathHint}>
                画像のサイズ: {thumbnailSize.w}×{thumbnailSize.h}
                {oversizedThumbnail && (
                  // 実測: 4096×4096 のテクスチャを指定したらVRChat側が受け取らず、
                  // アップロードの最後（サムネイル送信）で upload_failed になった。
                  // ビルドまで済んでから3分後に落ちるので、押す前に言う
                  <>
                    {" — "}
                    <strong>
                      大きすぎます。VRChat側が受け取らずアップロードの最後で失敗します
                      （実測: 4096×4096 で失敗）。1200×900 程度に縮めるか、
                      プレビュー撮影の画像（1280×720）を使ってください。
                    </strong>
                  </>
                )}
              </span>
            )}
          </>
        )}
        {/* 送るなら既存の画像は必ず置き換わるので、何が送られるのかを実物で見せる
            （「変更しない」を選んだときだけ、送るものが無いので文言にする） */}
        <div className={styles.uploadThumbnail}>
          {form.thumbnailMode === "keep" ? (
            <span className={styles.muted}>
              サムネイルは送りません（現在の画像のまま）
            </span>
          ) : form.thumbnailMode === "preview" ? (
            previewBust == null ? (
              <span className={styles.muted}>読み込み中…</span>
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={previewImageUrl(`${previewBust}-${captureVersion}`)}
                alt="送るサムネイル"
              />
            )
          ) : thumbnailPath && !customIsAbsolute ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={fileDownloadUrl(customThumbnail.replace(/^\.?\//, ""))}
              alt="送るサムネイル"
              onLoad={(e) =>
                setThumbnailSize({
                  w: e.currentTarget.naturalWidth,
                  h: e.currentTarget.naturalHeight,
                })
              }
              onError={() => setThumbnailSize(null)}
            />
          ) : (
            <span className={styles.muted}>
              {customIsAbsolute
                ? "プロジェクト外の画像はここには出せません（Unityには渡されます）"
                : "画像を指定するとここに出ます"}
            </span>
          )}
        </div>
      </div>

      {/* --- リモートの現在値（上書きのときだけ） ------------------------------ */}
      {overwriteRemote && stage !== "confirming" && (
        <div className={styles.uploadRemote}>
          <p className={styles.muted}>
            下調べで分かった「{overwriteRemote.name || "（名前なし）"}」の現在の値
            （ver {overwriteRemote.version}）。
            <strong>入力欄が空ならこの値がそのまま保たれます。</strong>
            変えたい場合だけ取り込んで編集してください。
          </p>
          <dl className={styles.modalFacts}>
            <dt>名前</dt>
            <dd>{overwriteRemote.name || "（なし）"}</dd>
            <dt>説明</dt>
            <dd>{overwriteRemote.description || "（なし）"}</dd>
            <dt>公開範囲</dt>
            <dd>{overwriteRemote.releaseStatus || "（不明）"}</dd>
          </dl>
          <button
            type="button"
            className={styles.retry}
            disabled={locked}
            onClick={() =>
              update({
                name: overwriteRemote.name,
                description: overwriteRemote.description,
              })
            }
          >
            名前と説明を入力欄に取り込む
          </button>
          <p className={styles.muted}>
            公開範囲は取り込みません（指定しない＝現在のまま。
            変えるときだけ選んでください）。
          </p>
        </div>
      )}

      <p className={styles.muted}>
        「アップロードの確認」を押すと、対象のアバターとログイン状態を調べて
        確認画面を出します（読み取りだけで、VRChat側には何も作られません。30秒ほど）。
        実際のアップロードは確認画面で同意してから始まります。
      </p>

      {loadError ? (
        <ErrorNotice error={loadError} onRetry={() => void loadScenes()} />
      ) : null}
      {error ? <ErrorNotice error={error} /> : null}
      {/* executeの失敗はプラットフォームごとのカードの中に出す（下）。
          ここに出すのは下調べの失敗と、カードを1枚も作れなかった場合だけ */}
      {failure && (failure.phase === "prepare" || executed.length === 0) ? (
        <UploadErrorNotice failure={failure} onReprepare={startPrepare} />
      ) : null}

      {stage === "executing" && (
        <div className={styles.uploadProgress}>
          <div
            className={
              progress?.percent == null
                ? `${styles.uploadProgressBar} ${styles.uploadProgressIndeterminate}`
                : styles.uploadProgressBar
            }
            style={{ width: progress?.percent == null ? "100%" : `${progress.percent}%` }}
          />
          <span>
            {/* 2つ選んでいるときは、どちらを処理しているのかが分からないと
                「同じ画面のまま止まっている」ように見える */}
            {progress?.buildTarget && selectedTargets.length > 1
              ? `[${UPLOAD_BUILD_TARGET_LABEL[progress.buildTarget]}] `
              : ""}
            {progress == null
              ? "Unityを起動しています…（GUIモードのため1分ほどかかります）"
              : progress.kind === "build"
                ? `ビルド中: ${progress.status}`
                : `アップロード中 ${progress.percent}%: ${progress.status}`}
          </span>
        </div>
      )}

      {(busy || log.length > 0) && (
        <div className={styles.vpmLog}>
          {log.map((line, i) => (
            <div key={i}>{line}</div>
          ))}
          <div ref={logEndRef} />
        </div>
      )}

      {/* --- 結果（プラットフォームごとに1枚） --------------------------------
          **失敗しても成功した方を必ず出す。** 片方だけ失敗したときに
          「PCは上がっている」が画面から読めないと、次に何をすればいいのか
          分からなくなる（既に上がっているものをもう一度上げに行ってしまう） */}
      {executed.length > 0 && (stage === "succeeded" || stage === "failed") && (
        <div className={styles.uploadResults}>
          {executed.map((outcome, i) => (
            <UploadTargetCard
              key={outcome.buildTarget}
              outcome={outcome}
              // 自分より前のターゲットが失敗していたら、このターゲットは
              // 「実行されなかった」。結果JSONが無い理由がそれで説明できる
              skipped={executed.slice(0, i).some((o) => !o.result?.ok)}
              reason={failure?.reason ?? ""}
              onReprepare={startPrepare}
            />
          ))}
          <button type="button" className={styles.retry} onClick={reset}>
            閉じる
          </button>
        </div>
      )}
    </div>
  );
}

/** 1プラットフォーム分の結果。成功・失敗・未実行の3通りを出し分ける */
function UploadTargetCard({
  outcome,
  skipped,
  reason,
  onReprepare,
}: {
  outcome: UploadTargetOutcome;
  skipped: boolean;
  reason: string;
  onReprepare: () => void;
}) {
  const { buildTarget, result } = outcome;
  const label = UPLOAD_BUILD_TARGET_LABEL[buildTarget];

  if (skipped && !result) {
    return (
      <div className={styles.uploadResultSkipped}>
        <p className={styles.uploadResultSkippedTitle}>{label}: 実行しませんでした</p>
        <p className={styles.muted}>
          先に上げるプラットフォームが失敗したため、ここは実行していません。
          原因を直してからやり直してください。
        </p>
      </div>
    );
  }

  if (!result || !result.ok) {
    return (
      <div className={styles.uploadResultFailed}>
        <p className={styles.uploadResultTitle}>{label}</p>
        <UploadErrorNotice
          failure={{ phase: "execute", result, reason, buildTarget }}
          onReprepare={onReprepare}
        />
      </div>
    );
  }

  return (
    <div className={styles.uploadResult}>
      <p className={styles.uploadResultTitle}>{label}: アップロードしました</p>
      <dl className={styles.modalFacts}>
        <dt>アバター</dt>
        <dd>
          {result.targetName}（ver {result.version}）
        </dd>
        <dt>URL</dt>
        <dd>
          <a href={result.avatarUrl} target="_blank" rel="noreferrer noopener">
            {result.avatarUrl}
          </a>
        </dd>
        <dt>サイズ</dt>
        <dd>{megabytes(result.bundleBytes)}</dd>
        <dt>所要</dt>
        <dd>
          合計 {seconds(result.totalMs)}（ビルド {seconds(result.buildMs)} / 送信{" "}
          {seconds(result.uploadMs)}）
        </dd>
      </dl>
      {result.blueprintIdSaved && (
        <p className={styles.muted}>
          新しいBlueprint IDをシーンに保存しました（{result.blueprintId}）。
          次回からは同じアバターへの上書きになります。
          保存によりシーンのYAMLが大きく書き換わるため、Gitパネルの差分は膨らみます。
        </p>
      )}
    </div>
  );
}
