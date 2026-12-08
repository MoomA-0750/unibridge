"use client";

import { ASSETS_CHANGED_EVENT } from "@/lib/assets-changed";
import { currentSceneViewFlags } from "@/lib/sceneView";
import { onUnityContentChanged } from "@/lib/events";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { fetchPreviewFrame, submitScreenshotJob } from "@/lib/api";
import { awaitJobDone } from "@/lib/jobs";
import type { PreviewPose } from "@/lib/types";
import type { PreviewFocus, PreviewFocusResult } from "@unibridge/shared";

/** トグルの状態の保存先。プロジェクトを跨いで共有する（単一キー） */
const STORAGE_KEY = "unibridge.autoPreview.enabled";

/**
 * 編集の成功を受けてから撮影を投入するまでの待ち時間。
 * 連続して保存されたときに撮影を1回にまとめるためのもの。
 */
const DEBOUNCE_MS = 600;

type CaptureRequest = {
  scenePath?: string;
  /** 指定時は新しくジョブを投入せず、既にあるジョブの完了を待つ */
  jobId?: string;
  /** 撮影に使う視点。省略時は自動フレーミング */
  pose?: PreviewPose | null;
  /** 撮る大きさ（Scene パネルの枠。無ければ 1280x720） */
  size?: { width: number; height: number } | null;
};

type AutoPreviewContextValue = {
  /** 編集後に自動で撮り直すかどうか */
  enabled: boolean;
  setEnabled: (v: boolean) => void;
  /** 手動撮影。デバウンスせずすぐ投入する */
  capture: (scenePath?: string) => void;
  /** Scene パネルの枠の大きさを教える（撮影はこの大きさで頼む。null で既定に戻す） */
  setCaptureSize: (size: { width: number; height: number } | null) => void;
  /**
   * 既に投入済みの撮影ジョブの完了を待つ（「Unityで開く」が積んだジョブ用）。
   * 撮影中の扱いも画像の更新も自前で撮った場合と同じになる。
   */
  followCapture: (jobId: string) => void;
  /**
   * 「撮り直しが要る」ことを知らせる。実際に撮るかどうか（トグル）、
   * デバウンス、重複排除はすべてprovider側の責任。
   */
  requestRecapture: (scenePath?: string) => void;
  /** 撮影が成功するたびに増える。プレビュー画像の再取得のトリガーに使う */
  captureVersion: number;
  capturing: boolean;
  /** 撮影の失敗。編集の失敗とは別物として扱う */
  error: unknown;
  /**
   * プレビューで動かした視点の今の値（**未操作なら null**＝自動フレーミング）。描き直しを起こさずに読む。
   * 描くのに使うなら `useAutoPreviewPose`。
   *
   * プレビューパネルではなくここに置く。パネルを閉じている間に走る自動再撮影も
   * この視点で撮らないと、編集するたびに構図が勝手に戻ってしまう。
   */
  getPose: () => PreviewPose | null;
  setPose: (pose: PreviewPose | null) => void;

  /**
   * 「これを見る」。渡したものが画面いっぱいに写る視点にして、撮り直す。
   *
   * **どのツールにも紐づかない。** メニュー実行で増えたオブジェクトでも、
   * Hierarchyで選んだものでも、`GlobalObjectId` を渡せば同じように寄る。
   */
  focusOn: (target: PreviewFocus) => void;
  /** 寄せている最中か（ボタンを二度押しさせないため） */
  focusing: boolean;
  /**
   * 直近の「これを見る」の結果。**`ok` 以外も入る**。
   * 寄れなかったときに黙って全体を見せると、
   * 「寄ったつもりで別のものを見ている」に気づけない（findings F21-4）
   */
  focusResult: { target: PreviewFocus; result: PreviewFocusResult | null } | null;
  clearFocusResult: () => void;
};

const AutoPreviewContext = createContext<AutoPreviewContextValue | null>(null);

/**
 * 視点だけを別の context にする。視点はドラッグ中に毎秒数十回変わり、同じ context に
 * 入れていると、読んでいる全員（Hierarchy の provider・作業領域など）が毎回描き直し、
 * 1回の動きに約 200ms かかって Scene の操作が付いてこなかった（2026-11-01）
 */
const AutoPreviewPoseContext = createContext<PreviewPose | null>(null);

/** プレビューで動かした視点（未操作なら null）。変わるたびに描き直す */
export function useAutoPreviewPose(): PreviewPose | null {
  return useContext(AutoPreviewPoseContext);
}

/**
 * dockviewのパネルはReact Portal経由でマウントされるが、Reactのcontextは
 * portal境界を越えて伝播するのでパネル側は素直にuseContextで読める
 * （{@link ProjectContext} と同じ）。
 */
export function useAutoPreview(): AutoPreviewContextValue {
  const ctx = useContext(AutoPreviewContext);
  if (!ctx) {
    throw new Error("useAutoPreview must be used within AutoPreviewProvider");
  }
  return ctx;
}

/**
 * providerが無ければ null を返す版。
 *
 * **「この画面はプレビューを撮り直せるか」の判定そのもの**として使う。
 * このproviderがあるのは `/project/[id]`（Unityで編集する画面）だけで、
 * 管理画面（`/`）には無い——あの画面はUnityを起動しないため。
 * 履歴パネルのように**両方の画面に置くもの**は、これで振る舞いを変える。
 */
export function useOptionalAutoPreview(): AutoPreviewContextValue | null {
  return useContext(AutoPreviewContext);
}

/**
 * 撮影ジョブ1件の完了までSSEで追う。
 * `req.jobId` があればそれを追い、無ければ新しく投入する。
 */
/**
 * 撮影ジョブの大きさは、どちらの辺も 1920 まで（backend の jobs の決まり）。縦横比を保って縮める。
 * ★スマホの縦長の Scene（816×2128 など）でそのまま頼み、「API error (HTTP 400) [object Object]」が出て
 *   撮れなかった（2026-11-20、本人の iPhone。tofu の記録で POST /api/jobs 400 が 16 回）
 */
export const SCREENSHOT_JOB_MAX_SIDE = 1920;
export function fitScreenshotJobSize(size: { width: number; height: number }): { width: number; height: number } {
  const k = Math.min(1, SCREENSHOT_JOB_MAX_SIDE / size.width, SCREENSHOT_JOB_MAX_SIDE / size.height);
  const fit = (v: number) => Math.min(SCREENSHOT_JOB_MAX_SIDE, Math.max(64, Math.floor(v * k)));
  return { width: fit(size.width), height: fit(size.height) };
}

async function captureOnce(req: CaptureRequest): Promise<void> {
  const jobId =
    req.jobId ??
    (await submitScreenshotJob(req.scenePath, req.pose ?? undefined, req.size ? fitScreenshotJobSize(req.size) : undefined, currentSceneViewFlags() || undefined))
      .id;
  // ログ行はbackendが集約バスへ流している（ログパネルで読める）。
  // **待ち方は共通のものに寄せた**（`lib/jobs.ts`）——写しを置いていた頃は、
  // 接続が一瞬切れただけで撮影が「失敗」として扱われていた
  await awaitJobDone(jobId, "capture.failed");
}

/**
 * 自動プレビュー（編集後の自動再撮影）の状態と実行を一手に持つprovider。
 *
 * **PreviewPanelの中に置いてはいけない。** PreviewPanelはプレビュータブを
 * 開いていないとマウントされないため、タブを閉じている間に自動再撮影が
 * 止まってしまう。撮影の実行自体もここに閉じることで、手動撮影と自動再撮影が
 * 同じデバウンス・重複排除を通る。
 */
export function AutoPreviewProvider({ children }: { children: React.ReactNode }) {
  // 既定はON（要望の本体が「編集したら自動で更新されてほしい」であるため）。
  // localStorageはSSR時に読めないので、初期値はONのまま描いてマウント後に上書きする
  const [enabled, setEnabledState] = useState(true);
  const [capturing, setCapturing] = useState(false);
  const [captureVersion, setCaptureVersion] = useState(0);
  const [error, setError] = useState<unknown>(null);
  const [pose, setPoseState] = useState<PreviewPose | null>(null);
  const [focusing, setFocusing] = useState(false);
  const [focusResult, setFocusResult] =
    useState<{ target: PreviewFocus; result: PreviewFocusResult | null } | null>(null);

  // 撮影の投入は `runCapture` の中（＝古いクロージャの中）で起きるので、
  // 「その瞬間の視点」を読めるようにrefでも持つ
  const poseRef = useRef<PreviewPose | null>(null);

  // 撮影中かどうかはsetStateの反映を待たずに判定する必要がある（連打対策）
  const capturingRef = useRef(false);
  // 「これを見る」の二度押し止め。setStateの反映を待たずに判定する
  const focusingRef = useRef(false);
  // 撮影中に届いた要求。「終わったらもう1回だけ」に畳むための1件だけの置き場
  const pendingRef = useRef<CaptureRequest | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    // 保存が許されていない（プライベートウィンドウ・サイトデータを塞いでいる）ときは既定のまま
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(STORAGE_KEY);
    } catch {
      // 読めなければ既定のまま
    }
    // localStorageからの復元。eslint-config-nextの`set-state-in-effect`は
    // クライアント専用APIの読み出しも一律で検知するため無効化する
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (stored !== null) setEnabledState(stored === "true");
  }, []);

  const setEnabled = useCallback((v: boolean) => {
    setEnabledState(v);
    try {
      window.localStorage.setItem(STORAGE_KEY, String(v));
    } catch {
      // 覚えられないだけ（この画面の間は切り替わる）
    }
  }, []);

  /**
   * 撮影を実行する。すでに撮影中なら要求を畳んで戻り、
   * 走っている方が終わったあとに1回だけ引き継いで撮る（キューには積み増さない）。
   * backendのworkerはconcurrency=1なので、積み増すとHierarchy取得やInspector取得まで詰まる。
   */
  // アセットが変わったら、Unity が起きなかった撮影の失敗は消す（原因のスクリプトを消したあとも箱が残った）。
  // ほかの失敗は消さない
  useEffect(() => {
    const clear = () =>
      setError((e: unknown) =>
        e instanceof Error && /unity_compile_error|Could not start the resident Unity/.test(e.message) ? null : e,
      );
    window.addEventListener(ASSETS_CHANGED_EVENT, clear);
    return () => window.removeEventListener(ASSETS_CHANGED_EVENT, clear);
  }, []);

  const runCapture = useCallback(async (req: CaptureRequest) => {
    if (capturingRef.current) {
      pendingRef.current = req;
      return;
    }

    capturingRef.current = true;
    setCapturing(true);
    try {
      let next: CaptureRequest | null = req;
      while (next) {
        // 視点は投入する瞬間のものを使う（畳んで持ち越した要求でも、
        // 撮るのは「今の視点」であってほしい）
        const target: CaptureRequest = { ...next, pose: poseRef.current, size: sizeRef.current };
        pendingRef.current = null;
        setError(null);
        try {
          await captureOnce(target);
          setCaptureVersion((v) => v + 1);
        } catch (e) {
          setError(e);
        }
        next = pendingRef.current;
      }
    } finally {
      capturingRef.current = false;
      setCapturing(false);
    }
  }, []);

  /**
   * Scene パネルの枠の大きさ（パネルが教える）。撮るときはこの大きさ・縦横比で頼む
   * （1280x720 で撮って縮めると、縦長の枠では上下が大きく余った）
   */
  const sizeRef = useRef<{ width: number; height: number } | null>(null);
  const setCaptureSize = useCallback((size: { width: number; height: number } | null) => {
    sizeRef.current = size;
  }, []);

  const capture = useCallback(
    (scenePath?: string) => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
      void runCapture({ scenePath });
    },
    [runCapture],
  );

  const followCapture = useCallback(
    (jobId: string) => {
      void runCapture({ jobId });
    },
    [runCapture],
  );

  const requestRecapture = useCallback(
    (scenePath?: string) => {
      if (!enabled) return;
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        debounceRef.current = null;
        void runCapture({ scenePath });
      }, DEBOUNCE_MS);
    },
    [enabled, runCapture],
  );

  // Unity の中身が変わった（窓を押した・Play に入った等）ら Scene も撮り直す。requestRecapture は
  // 間引くので、編集の側が自分で撮り直しを頼んでいても二重には撮らない
  useEffect(() => onUnityContentChanged(() => requestRecapture()), [requestRecapture]);

  const setPose = useCallback((next: PreviewPose | null) => {
    poseRef.current = next;
    setPoseState(next);
    // 視点を捨てる＝自動フレーミングに戻す。**寄せていた事実もそこで終わる**。
    // 残しておくと「〜に寄せています」がシーン全体を見ている間も出続けて嘘になる
    if (next === null) setFocusResult(null);
  }, []);

  /**
   * 「これを見る」。
   *
   * **やっているのは「視点を計算し直す」だけ。**
   * ストリーム用の1枚を `focusId` 付きで頼み、Unityが返してくる視点だけを採る
   * （絵は捨てる）。以後はその視点が普通の視点として効くので、
   * 撮影もストリームもそのまま寄った構図になる。**撮影ジョブ側に
   * 寄せる仕組みは要らない**——視点が寄せた結果そのものだから。
   *
   * `scenePath` は**渡さない**。渡すとUnityがそのシーンを開き直す可能性があり、
   * メニュー実行で増えた（まだ保存されていない）オブジェクトはそこで消える（F3）。
   * 寄せたい相手は今開いているシーンの中にしか居ない。
   */
  const focusOn = useCallback(
    (target: PreviewFocus) => {
      if (focusingRef.current) return;
      focusingRef.current = true;
      setFocusing(true);
      setError(null);

      void (async () => {
        try {
          // 小さめに頼む。欲しいのは視点であって絵ではない
          const frame = await fetchPreviewFrame({ focusId: target.id, width: 320, height: 180 });
          URL.revokeObjectURL(frame.url);

          const result = frame.focus;
          setFocusResult({ target, result });

          // **寄れた時だけ視点を採る。** 寄れていない視点を採ると
          // 「押したら構図が変わったので寄れたのだろう」と読めてしまう
          if (result?.state === "ok" && frame.pose) {
            poseRef.current = frame.pose;
            setPoseState(frame.pose);
            void runCapture({});
          }
        } catch (e) {
          setError(e);
        } finally {
          focusingRef.current = false;
          setFocusing(false);
        }
      })();
    },
    [runCapture],
  );

  const clearFocusResult = useCallback(() => setFocusResult(null), []);
  const getPose = useCallback(() => poseRef.current, []);

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  const value = useMemo(
    () => ({
      enabled,
      setEnabled,
      capture,
      setCaptureSize,
      followCapture,
      requestRecapture,
      captureVersion,
      capturing,
      error,
      getPose,
      setPose,
      focusOn,
      focusing,
      focusResult,
      clearFocusResult,
    }),
    [
      enabled,
      setEnabled,
      capture,
      setCaptureSize,
      followCapture,
      requestRecapture,
      captureVersion,
      capturing,
      error,
      getPose,
      setPose,
      focusOn,
      focusing,
      focusResult,
      clearFocusResult,
    ],
  );

  return (
    <AutoPreviewContext.Provider value={value}>
      <AutoPreviewPoseContext.Provider value={pose}>{children}</AutoPreviewPoseContext.Provider>
    </AutoPreviewContext.Provider>
  );
}
