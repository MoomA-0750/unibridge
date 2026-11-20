"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  fetchHierarchy,
  fetchPreviewMeta,
  fetchScenes,
  fileDownloadUrl,
  previewImageUrl,
  submitHierarchyDumpJob,
  type MyAvatar,
} from "@/lib/api";
import type {
  GameObjectNode,
  SceneEntry,
  UploadBuildTarget,
  UploadInfo,
  UploadTargetOutcome,
} from "@/lib/types";
import { useAutoPreview, useAutoPreviewPose } from "../context/AutoPreviewContext";
import { useProjectContext } from "../context/ProjectContext";
import {
  sortBuildTargets,
  UPLOAD_BUILD_TARGET_LABEL,
  UPLOAD_BUILD_TARGET_ORDER,
  useUpload,
} from "../context/UploadContext";
import { ErrorNotice } from "./ErrorNotice";
import { useT } from "../context/LocaleContext";
import { UiError, type MessageKey, type MessageParams } from "@/lib/i18n";
import { awaitJobDone } from "@/lib/jobs";
import { PanelActivity } from "./PanelActivity";
import { UploadErrorNotice } from "./UploadErrorNotice";
import { UploadBlueprint } from "./UploadBlueprint";
import { UploadChecks } from "./UploadChecks";
import { UploadInfoOnly } from "./UploadInfoOnly";
import { UploadSteps } from "./UploadSteps";
import { useHierarchyPick } from "../context/HierarchyContext";
import styles from "../ui.module.css";
import { Icon } from "./Icon";
import { useUnityStatusFeed } from "@/lib/unity-status-feed";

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

/** ワールドのシーンか（VRChat のワールドの記述子がある）。あれば、アバターの代わりにワールドとして上げる */
function hasWorldDescriptor(nodes: GameObjectNode[]): boolean {
  return nodes.some((n) => n.components.includes("VRCSceneDescriptor") || hasWorldDescriptor(n.children));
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

/**
 * ★プロジェクトごとに持つ。1つだと、別のプロジェクトでも前のアバター名が入ったままになり、
 *   別のアバターを同じ名前で上げかねなかった
 */
const storageKey = (projectId: string) => `unibridge.upload.form.${projectId}`;

/** Unity の BuildTarget の名前を、送り先の選択肢と同じ呼び名で出す */
const ACTIVE_TARGET_LABEL: Record<string, string> = {
  StandaloneWindows64: UPLOAD_BUILD_TARGET_LABEL.Win64,
  Android: UPLOAD_BUILD_TARGET_LABEL.Android,
  iOS: UPLOAD_BUILD_TARGET_LABEL.iOS,
};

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

function seconds(ms: number, t: (key: MessageKey, p?: MessageParams) => string): string {
  return t("upload.seconds", { value: (ms / 1000).toFixed(1) });
}

function megabytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function UploadPanel() {
  const t = useT();
  const { current } = useProjectContext();
  const projectId = current?.id ?? "";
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

  const {
    stage,
    prepared,
    askConsent,
    notice,
    executed,
    steps,
    mirrored,
    stepsPhase,
    startedAt,
    failure,
    error,
    reset,
    infoUpdate,
    setInfoUpdate,
  } = useUpload();
  // 自動プレビューが撮り直すたびにサムネイルの見た目も追随させる
  // （既定のサムネイルは「直近のプレビュー撮影の画像」そのものなので）
  const { captureVersion } = useAutoPreview();
  const previewPose = useAutoPreviewPose();
  // Blueprint 欄から受け取る、紐づいている ID と一覧の値（情報だけ更新に使う）
  const [linked, setLinked] = useState<{ id: string; remote: MyAvatar | null }>({ id: "", remote: null });
  const onBlueprint = useCallback((id: string, remote: MyAvatar | null) => setLinked({ id, remote }), []);
  const [listVersion, setListVersion] = useState(0);


  const busy = stage === "preparing" || stage === "executing";
  // 確認ダイアログが出ている間も入力を止める。開いてから内容を変えられると
  // 「確認した内容」と「送られる内容」がずれるため（送る内容はprepare時に確定済み）
  const locked = busy || stage === "confirming";

  const update = useCallback((patch: Partial<UploadForm>) => {
    dirtyRef.current = true;
    setForm((prev) => ({ ...prev, ...patch }));
  }, []);

  // プロジェクトの今のビルド対象（常駐の Unity が答えたもの。止まっている間は最後に分かったもの、
  // 無ければ下調べの結果）。アップロードは送り先ごとに切り替えてビルドするので、選ぶ欄の横に添えるだけ
  const [activeTarget, setActiveTarget] = useState<string | null>(null);
  useUnityStatusFeed((s) => {
    if (s?.activeBuildTarget) setActiveTarget(s.activeBuildTarget);
  });
  const shownActiveTarget = activeTarget ?? prepared?.buildTarget ?? null;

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
      // 撮影が1枚も無いと新規作成が missing_thumbnail で失敗する。
      // 3分待たされた末に気づくより先に画面で言う
      const meta = await fetchPreviewMeta();
      // ★時刻にしていて、同じ絵を読み込みのたびに取り直していた（2026-11-20）。絵の更新時刻にする
      setPreviewBust(Date.parse(meta.lastModified ?? "") || Date.now());
      setPreviewAvailable(meta.available);
    } catch (e) {
      setLoadError(e);
    }
  }, []);

  useEffect(() => {
    let stored: string | null = null;
    try {
      stored = projectId ? window.localStorage.getItem(storageKey(projectId)) : null;
    } catch {
      // 保存が許されていなければ下書きは無い扱い
    }
    dirtyRef.current = false;
    // プロジェクトが変わったら、そのプロジェクトの下書き（無ければ空）に入れ替える
    let next = EMPTY_FORM;
    if (stored) {
      try {
        next = { ...EMPTY_FORM, ...(JSON.parse(stored) as Partial<UploadForm>) };
      } catch {
        // 壊れていたら黙って初期値のまま進む（入力欄の下書きなので実害がない）
      }
    }
    // localStorageからの復元。eslint-config-nextの`set-state-in-effect`は
    // クライアント専用APIの読み出しも一律で検知するため無効化する
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setForm(next);
    // マウント時のデータ取得（非同期なのでこちらは検知されない）
    void loadScenes();
  }, [loadScenes, projectId]);

  useEffect(() => {
    if (!dirtyRef.current || !projectId) return;
    try {
      window.localStorage.setItem(storageKey(projectId), JSON.stringify(form));
    } catch {
      // 下書きを覚えられないだけ（容量の上限・保存が許されていない）
    }
  }, [form, projectId]);

  /**
   * シーンからアバターを探す（Hierarchyダンプ）。
   *
   * `ambiguous_target` の候補は**名前だけ**なので、入れ子のアバターは
   * `-targetPath`（シーンルートからのパス）では指せない。Hierarchyダンプなら
   * GlobalObjectIdが取れるので、そちらを `-targetId` に渡せば確実に指せる。
   */
  /** 探したシーンがワールドのシーンだった（アバターが無く、ワールドの記述子がある） */
  const [isWorld, setIsWorld] = useState(false);
  const scanAvatars = async () => {
    setScanning(true);
    setScanError(null);
    try {
      const job = await submitHierarchyDumpJob(form.scenePath || undefined);
      // **待ち方は共通のものに寄せた**（`lib/jobs.ts`）。写しを置いていた頃は、
      // 接続が一瞬切れただけで「失敗」として扱っていた
      await awaitJobDone(job.id, "upload.hierarchy_failed");

      const hierarchy = await fetchHierarchy();
      const avatars = collectAvatars(hierarchy.roots, "");
      setIsWorld(avatars.length === 0 && hasWorldDescriptor(hierarchy.roots));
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
      { key: "", label: t("upload.target.auto") },
    ];
    const push = (choice: TargetChoice) => {
      if (!choices.some((c) => c.key === choice.key)) choices.push(choice);
    };

    for (const a of form.scanned) {
      push({ key: `id:${a.id}`, label: a.path, note: t("upload.target.from_scene") });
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
      push({ key: `path:${c}`, label: c, note: t("upload.target.from_unity") });
    }
    return choices;
  }, [form.scanned, form.picked, failure, t]);

  // Blueprint ID を見る対象。選んであればそれ、自動なら「シーンにアバターが1体だけ」のときのそれ
  const { roots: hierarchyRoots, dumpedScenePath } = useHierarchyPick("roots", "dumpedScenePath");
  const blueprintTarget = useMemo(() => {
    const key = form.targetKey;
    if (key.startsWith("id:")) {
      const id = key.slice(3);
      const scanned = form.scanned.find((a) => a.id === id);
      return { id, name: scanned?.path.split("/").pop() ?? "" };
    }
    if (key !== "") return null;
    const fromScan = form.scanned.length > 0 ? form.scanned : null;
    const avatars =
      fromScan ??
      (hierarchyRoots && dumpedScenePath === form.scenePath ? collectAvatars(hierarchyRoots, "") : []);
    return avatars.length === 1 ? { id: avatars[0].id, name: avatars[0].path.split("/").pop() ?? "" } : null;
  }, [form.targetKey, form.scanned, form.scenePath, hierarchyRoots, dumpedScenePath]);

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
    // ★押した瞬間に確認（著作権の同意・上書き先）を出し、同意したら下調べのあとそのまま上げる
    //   （以前は下調べを待ってから確認ダイアログが出て、押すまで進まなかった）
    askConsent(
      {
        scenePath: form.scenePath || undefined,
        targetId: kind === "id" ? value : blueprintTarget?.id,
        targetPath: kind === "path" ? value : undefined,
        info: buildInfo(),
        buildTargets: selectedTargets,
      },
      kind === "path" ? value : (blueprintTarget?.name ?? ""),
    );
  };

  return (
    <div className={styles.uploadPanel}>
      <div className={styles.fileBrowserToolbar}>
        <select className={styles.field}
          value={form.scenePath}
          onChange={(e) => onSceneChange(e.target.value)}
          disabled={locked || scenes.length === 0}
        >
          {scenes.length === 0 && (
            <option value="">{t("preview.no_scenes")}</option>
          )}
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
          {stage === "preparing"
            ? t("upload.preparing")
            : t("upload.confirm_button")}
        </button>
      </div>

      {/* --- アップロード先 --------------------------------------------------
          対象アバターより先に置いてある。ここが空だと何も始められないため
          （視界の一番上に来るようにしてある） */}
      <div className={styles.uploadField}>
        <span>
          {t("upload.destination")}
          {shownActiveTarget && (
            <span className={styles.muted}>
              {" "}
              {t("upload.active_target", { target: ACTIVE_TARGET_LABEL[shownActiveTarget] ?? shownActiveTarget })}
            </span>
          )}
        </span>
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
            {t("upload.no_destination")}
          </span>
        )}
        {selectedTargets.length > 1 && (
          <span className={styles.uploadPathHint}>
            {selectedTargets.map((bt, i) => (
              <span key={bt}>
                {i > 0 && <> <Icon name="arrowRight" size={12} /> </>}
                {UPLOAD_BUILD_TARGET_LABEL[bt]}
              </span>
            ))}
            {t("upload.order_note")}
            <strong>{t("upload.order_note_strong")}</strong>
          </span>
        )}
        {(selectedTargets.includes("Android") || selectedTargets.includes("iOS")) && (
          <span className={styles.uploadPathHint}>
            {t("upload.quest_note_before")} <code>VRChat/Mobile/*</code>
            {t("upload.quest_note_after")}
          </span>
        )}
      </div>

      {/* --- 対象のアバター --------------------------------------------------- */}
      <label className={styles.uploadField}>
        {t("upload.target_avatar")}
        <div className={styles.uploadRow}>
          <select className={styles.field}
            value={effectiveTargetKey}
            onChange={(e) => onTargetChange(e.target.value)}
            disabled={locked}
          >
            {targetChoices.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
                {c.note ? t("upload.target_note", { note: c.note }) : ""}
              </option>
            ))}
          </select>
          <button
            type="button"
            className={styles.uploadButton}
            onClick={() => void scanAvatars()}
            disabled={locked || scanning || !form.scenePath}
          >
            {scanning ? t("upload.scanning") : t("upload.scan")}
          </button>
        </div>
      </label>
      <p className={styles.muted}>
        {t("upload.target_help")}
      </p>
      {scanError ? <ErrorNotice error={scanError} onRetry={() => void scanAvatars()} /> : null}
      {isWorld && <p className={styles.structuralAddNotice}>{t("upload.world_scene")}</p>}
      {form.scanned.length === 0 && !scanning && !scanError ? null : (
        <p className={styles.muted}>
          {scanning
            ? t("upload.scanning_hierarchy")
            : t("upload.scanned_count", { count: form.scanned.length })}
        </p>
      )}

      {/* --- Blueprint ID（SDK の Attach / Detach と Content Manager） ------------- */}
      <UploadBlueprint
        targetId={blueprintTarget?.id ?? null}
        targetName={blueprintTarget?.name ?? ""}
        scenePath={form.scenePath}
        disabled={locked}
        listVersion={listVersion}
        onBlueprint={onBlueprint}
      />

      {/* --- 送る内容 --------------------------------------------------------- */}
      <label className={styles.uploadField}>
        {t("upload.name")}
        <input className={styles.field}
          type="text"
          value={form.name}
          disabled={locked}
          placeholder={t("upload.name_placeholder")}
          onChange={(e) => update({ name: e.target.value })}
        />
      </label>

      <label className={styles.uploadField}>
        {t("upload.description")}
        <textarea className={styles.field}
          value={form.description}
          disabled={locked}
          rows={2}
          placeholder={t("upload.description_placeholder")}
          onChange={(e) => update({ description: e.target.value })}
        />
      </label>

      <label className={styles.uploadField}>
        {t("upload.release_status")}
        <select className={styles.field}
          value={form.releaseStatus}
          onChange={(e) =>
            update({ releaseStatus: e.target.value as "" | "private" | "public" })
          }
          disabled={locked}
        >
          {/* 既定は「指定しない」。ここでprivateを既定にすると、
              公開中のアバターを上書きした瞬間に非公開になる */}
          <option value="">{t("upload.status_unspecified")}</option>
          <option value="private">{t("upload.dialog.status_private")}</option>
          <option value="public">{t("upload.dialog.status_public")}</option>
        </select>
      </label>

      <label className={styles.uploadField}>
        {t("upload.tags")}
        <input className={styles.field}
          type="text"
          value={form.tags}
          disabled={locked}
          placeholder={t("upload.tags_placeholder")}
          onChange={(e) => update({ tags: e.target.value })}
        />
      </label>

      {/* --- サムネイル ------------------------------------------------------- */}
      <div className={styles.uploadField}>
        {t("upload.thumbnail")}
        <label className={styles.uploadRadio}>
          <input
            type="radio"
            name="upload-thumbnail"
            checked={form.thumbnailMode === "preview"}
            disabled={locked}
            onChange={() => update({ thumbnailMode: "preview" })}
          />
          {t("upload.thumb_use_preview")}
        </label>
        {form.thumbnailMode === "preview" && !previewAvailable && (
          <span className={styles.uploadPathHint}>
            {t("upload.thumb_no_preview")}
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
          {t("upload.thumb_use_file")}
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
          {t("upload.thumb_keep")}
        </label>
        {form.thumbnailMode === "keep" && (
          <span className={styles.uploadPathHint}>
            {t("upload.thumb_keep_note_before")}
            <strong>{t("upload.thumb_keep_note_strong")}</strong>
            {t("upload.thumb_keep_note_after")}
          </span>
        )}
        {form.thumbnailMode === "custom" && (
          <>
            <input className={styles.field}
              type="text"
              value={form.thumbnailInput}
              disabled={locked}
              placeholder={t("upload.thumb_path_placeholder")}
              onChange={(e) => update({ thumbnailInput: e.target.value })}
            />
            <span className={styles.uploadPathHint}>
              {thumbnailPath
                ? t("upload.thumb_path_resolved", { path: thumbnailPath })
                : customThumbnail
                  ? t("upload.thumb_project_path_pending")
                  : t("upload.thumb_enter_path")}
            </span>
            {thumbnailSize && (
              <span className={styles.uploadPathHint}>
                {t("upload.thumb_size", {
                  w: thumbnailSize.w,
                  h: thumbnailSize.h,
                })}
                {oversizedThumbnail && (
                  // 実測: 4096×4096 のテクスチャを指定したらVRChat側が受け取らず、
                  // アップロードの最後（サムネイル送信）で upload_failed になった。
                  // ビルドまで済んでから3分後に落ちるので、押す前に言う
                  <>
                    {" — "}
                    <strong>{t("upload.thumb_oversized")}</strong>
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
            <span className={styles.muted}>{t("upload.thumb_not_sent")}</span>
          ) : form.thumbnailMode === "preview" ? (
            previewBust == null ? (
              <span className={styles.muted}>{t("common.loading")}</span>
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={previewImageUrl(`${previewBust}-${captureVersion}`)}
                alt={t("upload.thumb_alt")}
              />
            )
          ) : thumbnailPath && !customIsAbsolute ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={fileDownloadUrl(customThumbnail.replace(/^\.?\//, ""))}
              alt={t("upload.thumb_alt")}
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
                ? t("upload.thumb_outside_project")
                : t("upload.thumb_pick_to_preview")}
            </span>
          )}
        </div>
      </div>

      {/* --- リモートの現在値（上書きのときだけ） ------------------------------ */}
      {overwriteRemote && stage !== "confirming" && (
        <div className={styles.uploadRemote}>
          <p className={styles.muted}>
            {t("upload.remote_current", {
              name: overwriteRemote.name || t("upload.dialog.no_name"),
              version: overwriteRemote.version,
            })}
            <strong>{t("upload.remote_current_strong")}</strong>
            {t("upload.remote_current_after")}
          </p>
          <dl className={styles.modalFacts}>
            <dt>{t("upload.dialog.name")}</dt>
            <dd>{overwriteRemote.name || t("upload.remote_none")}</dd>
            <dt>{t("upload.description")}</dt>
            <dd>{overwriteRemote.description || t("upload.remote_none")}</dd>
            <dt>{t("upload.release_status")}</dt>
            <dd>
              {overwriteRemote.releaseStatus || t("upload.remote_unknown")}
            </dd>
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
            {t("upload.import_name_desc")}
          </button>
          <p className={styles.muted}>
            {t("upload.import_note")}
          </p>
        </div>
      )}

      {/* --- 情報だけ更新（上げ済みのときだけ） ----------------------------------- */}
      {linked.id && (
        <UploadInfoOnly
          blueprintId={linked.id}
          remote={linked.remote}
          info={buildInfo()}
          thumbnailMode={form.thumbnailMode}
          scenePath={form.scenePath}
          previewPose={previewPose}
          previewSrc={previewBust == null ? null : previewImageUrl(`${previewBust}-${captureVersion}`)}
          disabled={locked || thumbnailUnresolved}
          done={infoUpdate?.id === linked.id ? infoUpdate.result : null}
          onUpdated={(result) => {
            setInfoUpdate(result ? { id: linked.id, result } : null);
            if (result) setListVersion((v) => v + 1);
          }}
        />
      )}

      {/* --- SDK の Validations 欄 ------------------------------------------- */}
      <UploadChecks targetId={blueprintTarget?.id ?? null} scenePath={form.scenePath} disabled={locked} />

      <p className={styles.muted}>
        {t("upload.confirm_help")}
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

      {/* 下調べ・アップロードの段階。失敗したときも、どこで止まったかが分かるように残す */}
      {steps.length > 0 && stepsPhase && (stage === "preparing" || stage === "executing" || stage === "failed") ? (
        <UploadSteps
          groups={steps}
          phase={stepsPhase}
          running={stage === "preparing" || stage === "executing"}
          failed={stage === "failed"}
          startedAt={startedAt}
          mirrored={mirrored}
        />
      ) : null}

      {/*
        ログ行はログパネルへ寄せた。ここに残すのは
        「いま何をしているか」の1行と、ログパネルへの導線だけ
      */}
      {notice && <p className={styles.muted}>{notice}</p>}
      <PanelActivity running={busy} runningLabel={t("activity.running")} />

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
            {t("common.close")}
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
  const t = useT();
  const { buildTarget, result } = outcome;
  const label = UPLOAD_BUILD_TARGET_LABEL[buildTarget];

  if (skipped && !result) {
    return (
      <div className={styles.uploadResultSkipped}>
        <p className={styles.uploadResultSkippedTitle}>
          {t("upload.result_skipped", { label })}
        </p>
        <p className={styles.muted}>{t("upload.result_skipped_note")}</p>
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
      <p className={styles.uploadResultTitle}>
        {t("upload.result_done", { label })}
      </p>
      <dl className={styles.modalFacts}>
        <dt>{t("upload.result.avatar")}</dt>
        <dd>
          {t("upload.result.avatar_value", {
            // VRChat上の名前。シーン上の GameObject 名（targetName）を出すと、
            // URLの隣で「VRChatでの名前」に読める（実際とは違う名前だった）
            name: result.avatarName || result.targetName,
            version: result.version,
          })}
        </dd>
        <dt>URL</dt>
        <dd>
          <a href={result.avatarUrl} target="_blank" rel="noreferrer noopener">
            {result.avatarUrl}
          </a>
        </dd>
        <dt>{t("upload.result.size")}</dt>
        <dd>{megabytes(result.bundleBytes)}</dd>
        <dt>{t("upload.result.elapsed")}</dt>
        <dd>
          {t("upload.result.elapsed_value", {
            total: seconds(result.totalMs, t),
            build: seconds(result.buildMs, t),
            upload: seconds(result.uploadMs, t),
          })}
        </dd>
      </dl>
      {result.blueprintIdSaved && (
        <p className={styles.muted}>
          {t("upload.blueprint_saved", { id: result.blueprintId })}
        </p>
      )}
      {result.audit && result.audit.issues.length > 0 && (
        <div>
          <p className={styles.uploadResultTitle}>{t("upload.audit_title", { count: result.audit.issues.length })}</p>
          <ul className={styles.uploadAuditList}>
            {result.audit.issues.slice(0, 20).map((i, k) => (
              <li key={k} className={i.severity === "error" ? styles.menuResultBad : undefined}>
                {i.message}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
