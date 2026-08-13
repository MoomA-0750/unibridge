"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { submitScreenshotJob } from "@/lib/api";
import { UiError } from "@/lib/i18n";
import type { PreviewPose } from "@/lib/types";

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
};

type AutoPreviewContextValue = {
  /** 編集後に自動で撮り直すかどうか */
  enabled: boolean;
  setEnabled: (v: boolean) => void;
  /** 手動撮影。デバウンスせずすぐ投入する */
  capture: (scenePath?: string) => void;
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
   * プレビューで動かした視点。**未操作なら null**（＝自動フレーミング）。
   *
   * プレビューパネルではなくここに置く。パネルを閉じている間に走る自動再撮影も
   * この視点で撮らないと、編集するたびに構図が勝手に戻ってしまう。
   */
  pose: PreviewPose | null;
  setPose: (pose: PreviewPose | null) => void;
};

const AutoPreviewContext = createContext<AutoPreviewContextValue | null>(null);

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
async function captureOnce(req: CaptureRequest): Promise<void> {
  const jobId =
    req.jobId ?? (await submitScreenshotJob(req.scenePath, req.pose ?? undefined)).id;
  const es = new EventSource(`/api/jobs/${jobId}/logs/stream`);

  await new Promise<void>((resolve, reject) => {
    // ログ行はbackendが集約バスへ流している（ログパネルで読める）
    es.addEventListener("done", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as {
        state: "completed" | "failed";
        reason?: string;
      };
      es.close();
      if (data.state === "completed") resolve();
      else reject(data.reason ? new Error(data.reason) : new UiError("capture.failed"));
    });
    es.addEventListener("error", () => {
      es.close();
      reject(new UiError("job.stream_disconnected"));
    });
  });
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

  // 撮影の投入は `runCapture` の中（＝古いクロージャの中）で起きるので、
  // 「その瞬間の視点」を読めるようにrefでも持つ
  const poseRef = useRef<PreviewPose | null>(null);

  // 撮影中かどうかはsetStateの反映を待たずに判定する必要がある（連打対策）
  const capturingRef = useRef(false);
  // 撮影中に届いた要求。「終わったらもう1回だけ」に畳むための1件だけの置き場
  const pendingRef = useRef<CaptureRequest | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    // localStorageからの復元。eslint-config-nextの`set-state-in-effect`は
    // クライアント専用APIの読み出しも一律で検知するため無効化する
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (stored !== null) setEnabledState(stored === "true");
  }, []);

  const setEnabled = useCallback((v: boolean) => {
    setEnabledState(v);
    window.localStorage.setItem(STORAGE_KEY, String(v));
  }, []);

  /**
   * 撮影を実行する。すでに撮影中なら要求を畳んで戻り、
   * 走っている方が終わったあとに1回だけ引き継いで撮る（キューには積み増さない）。
   * backendのworkerはconcurrency=1なので、積み増すとHierarchy取得やInspector取得まで詰まる。
   */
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
        const target: CaptureRequest = { ...next, pose: poseRef.current };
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

  const setPose = useCallback((next: PreviewPose | null) => {
    poseRef.current = next;
    setPoseState(next);
  }, []);

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  return (
    <AutoPreviewContext.Provider
      value={{
        enabled,
        setEnabled,
        capture,
        followCapture,
        requestRecapture,
        captureVersion,
        capturing,
        error,
        pose,
        setPose,
      }}
    >
      {children}
    </AutoPreviewContext.Provider>
  );
}
