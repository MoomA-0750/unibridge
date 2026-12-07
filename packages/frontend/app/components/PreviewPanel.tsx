"use client";

import { onShortcut, type ShortcutId } from "@/lib/shortcuts";
import { MODEL_ASSET, MODEL_ASSET_ACCEPT, useAssetDropTarget } from "@/lib/asset-drag";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchPreviewFrame,
  openPreviewStream,
  pickPreviewObject,
  pickPreviewRect,
  updatePreviewStream,
  fetchPreviewMeta,
  previewImageUrl,
  postClientDiagnostics,
} from "@/lib/api";
import { onPreviewControlsChanged, onUnityContentChanged } from "@/lib/events";
import { DEFAULT_SCENE_VIEW, readSceneView, sceneViewFlags, useSceneView, writeSceneView, type SceneDrawMode, type SceneGizmoMode } from "@/lib/sceneView";
import { streamStats } from "@/lib/stream-stats";
import { createVideoSink, sinkDiagnostics, type VideoSink } from "@/lib/video-sink";
import { readStillLimit, stillLimiter, stillMaxPixels } from "@/lib/still-limit";
import { fly, look, orbit, pan, samePose, walk, zoom } from "@/lib/previewCamera";
import {
  readControlScheme,
  readPreviewMode,
  type PreviewControlScheme,
  type PreviewMode,
} from "@/lib/previewControls";
import type { PreviewPose } from "@/lib/types";
import { useAutoPreview, useAutoPreviewPose } from "../context/AutoPreviewContext";
import { useHierarchyPick } from "../context/HierarchyContext";
import { ErrorNotice } from "./ErrorNotice";
import { useT } from "../context/LocaleContext";
import type { MessageKey } from "@/lib/i18n";
import { PanelActivity } from "./PanelActivity";
import { ViewGizmo } from "./ViewGizmo";
import { SceneGizmo, type GizmoTool } from "./SceneGizmo";
import styles from "../ui.module.css";
import { Icon } from "./Icon";

/**
 * ストリームの解像度。**表示枠の形（縦横比）に合わせる。**
 *
 * これまでは常に16:9（640x360 / 960x540）を頼み、枠の幅に縮めて出していた。
 * パネルが縦長や横長だと上下・左右に余白が残り、絵が小さくなっていた。
 *
 * 画素数の上限は従来と同じにする。実測（`dev/done/preview-stream/findings.md`）で
 * Unity側の1枚の費用は 640x360で約16ms・10KB、960x540で約26ms・19KB、
 * 1280x720で約82ms・31KB だった。2026-11-02 に tofu で測り直すと、常駐への往復込みで
 * 960x544 が約17ms、1280x720 が約25ms、1920x1080 が約31ms。30fps に収まる
 * 以前は **1280x720 相当の画素数まで**にしていたが、画素の細かい画面で広いパネルだと縮めて流すことになり、
 * 荒いと言われた（2026-11-12）。1920x1080 でも約31ms で 30fps に収まるので、そこまで上げた。
 * 枠が小さければ、画面の画素密度（devicePixelRatio）込みの実寸で頼む。
 */
const STREAM_MAX_PIXELS = 1920 * 1080;

/** 視点を変えたのに絵がこれだけ届かなければ、配信を開き直す */
const STALL_REOPEN_MS = 2500;

/**
 * 撮影（Capture）の大きさ。画素数の上限はストリームより大きく取る（1枚なので滑らかさは要らない）。
 * ★1920×1080 のままで、Retina の広いパネルでは縮めて撮っていた（2026-11-19）。4K まで
 */
const CAPTURE_MAX_PIXELS = 3840 * 2160;

/**
 * maxPixels: 画素数の上限。既定は 4K。止まったときの細かい1枚と「1枚ずつ」は、設定と回線で決めた上限
 * （lib/still-limit.ts の stillMaxPixels）を渡す
 */
/** 下へ開くメニューを Scene の枠の中に収める（枠の外は切られる。収まらない分は中でスクロール） */
function fitBelow(el: HTMLDivElement | null) {
  if (!el) return;
  const frame = el.closest('[data-shortcut-scope="scene"]')?.getBoundingClientRect().bottom ?? window.innerHeight;
  el.style.maxHeight = `${Math.max(80, Math.min(frame, window.innerHeight) - el.getBoundingClientRect().top - 8)}px`;
}

function captureSize(clientWidth: number, clientHeight: number, maxPixels = CAPTURE_MAX_PIXELS): { width: number; height: number } {
  const dpr = typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 3) : 1;
  let w = Math.max(64, clientWidth * dpr);
  let h = Math.max(64, clientHeight * dpr);
  const s = Math.min(1, Math.sqrt(Math.min(CAPTURE_MAX_PIXELS, maxPixels) / (w * h)), 3840 / w, 2160 / h);
  w *= s;
  h *= s;
  const round8 = (v: number) => Math.min(3840, Math.max(64, Math.round(v / 8) * 8));
  return { width: round8(w), height: round8(h) };
}

function streamSize(clientWidth: number, clientHeight: number): { width: number; height: number } {
  const dpr = typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 3) : 1;
  let w = Math.max(64, clientWidth * dpr);
  let h = Math.max(64, clientHeight * dpr);
  // Unity側の上限（幅1920・高さ1080）は縦横比を保って縮める（高さだけ切ると、縦長の枠で絵が枠より細くなった）
  const s = Math.min(1, Math.sqrt(STREAM_MAX_PIXELS / (w * h)), 1920 / w, 1080 / h);
  w *= s;
  h *= s;
  // JPEGの符号化単位（8画素）に揃える
  const round8 = (v: number, max: number) => Math.min(max, Math.max(64, Math.round(v / 8) * 8));
  return { width: round8(w, 1920), height: round8(h, 1080) };
}

const QUALITY = 75;

/**
 * 押し出し型ストリームで、視点の更新を同時に送ってよい件数。ブラウザの同一ホストへの
 * 接続は6本まで（HTTP/1.1）で、うち1本はストリーム自身が使う。他の画面の要求の分を残す。
 * https（tailscale serve。HTTP/2 で1本に束ねる）では本数の縛りが無いので 6 件まで送る
 * （視点を画面の書き換えごとに送るので、3 件では往復が 50ms を超えると送る時機が遅れた）
 */
const MAX_UPDATES_IN_FLIGHT = typeof location !== "undefined" && location.protocol === "https:" ? 6 : 3;

/**
 * 画面が表示されるまで待つ。
 *
 * **見ていない間はUnityを回さない。** 常駐は2GBを抱えたまま描き続けるので、
 * 隠れているタブのために毎秒20枚描かせる理由がない。
 *
 * 止めるのではなく「待つ」のは、`document.hidden` が
 * 「ユーザーが見ていない」より広いため（別のタブ・最小化のほか、
 * 環境によっては他のウィンドウに隠れただけでも真になる）。
 * 止めてしまうと、見えているのに勝手に止まったように見える。
 */
function whenVisible(signal: AbortSignal): Promise<void> {
  if (!document.hidden) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      if (document.hidden && !signal.aborted) return;
      document.removeEventListener("visibilitychange", done);
      signal.removeEventListener("abort", done);
      resolve();
    };
    document.addEventListener("visibilitychange", done);
    signal.addEventListener("abort", done);
  });
}

/** 枠が画面に出ている（大きさがある）か。display:none の中では 0 になる */
function hasSize(el: HTMLElement | null): boolean {
  return !!el && el.clientWidth > 0 && el.clientHeight > 0;
}

/**
 * 枠に大きさが付くまで待つ。
 * ★隠れた枠（display:none の中）は大きさ 0 で、最小の 64×64 で配信を開いては閉じるのを繰り返していた
 *   （2026-11-12、tofu のログで約 5,700 回。Unity がそのぶん描き、見えている Scene がカクついた）
 */
function whenSized(el: () => HTMLElement | null, signal: AbortSignal): Promise<void> {
  if (hasSize(el())) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = window.setInterval(() => {
      if (!signal.aborted && !hasSize(el())) return;
      window.clearInterval(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }, 250);
    const done = () => {
      window.clearInterval(timer);
      resolve();
    };
    signal.addEventListener("abort", done);
  });
}

/** 開いてすぐ（絵が来ないまま）閉じた配信を、間を空けて開き直す（待つ時間は倍々で 30 秒まで） */
function retryDelay(quickEnds: number): number {
  return quickEnds <= 0 ? 0 : Math.min(30_000, 500 * 2 ** (quickEnds - 1));
}

function sleepFor(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const t = window.setTimeout(done, ms);
    function done() {
      window.clearTimeout(t);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done);
  });
}

/** 直近の実測値。「今どれだけ流れているか」を画面に出すために持つ */
type Stats = { fps: number; kbps: number };

/** 視点を端末に覚える場所（プロジェクトとパネルごと） */
function poseKey(projectId: string | undefined, panelId: string | undefined): string | null {
  return projectId && panelId ? `unibridge.scene.pose.${projectId}.${panelId}` : null;
}

function readPose(key: string | null): PreviewPose | null {
  if (!key) return null;
  try {
    const v = JSON.parse(window.localStorage.getItem(key) ?? "null") as PreviewPose | null;
    const ok = v && ["targetX", "targetY", "targetZ", "yaw", "pitch", "distance"].every((k) => Number.isFinite((v as Record<string, unknown>)[k]));
    return ok ? v : null;
  } catch {
    return null;
  }
}

export function PreviewPanel({
  ownPose = false,
  projectId,
  panelId,
}: {
  ownPose?: boolean;
  /** 視点を覚えるための名前（プロジェクトとパネル）。★開くたびに Unity の自動の視点に戻っていた（2026-11-19） */
  projectId?: string;
  panelId?: string;
} = {}) {
  // この Scene の実測の名前（同じ画面に Scene を何枚出しても混ざらない）
  const [meterId] = useState(() => Math.random().toString(36).slice(2, 7));
  const t = useT();
  const [error, setError] = useState<unknown>(null);
  // 既に撮影済みの画像があるかどうか（マウント時のmetaで判定）。
  // 値はキャッシュバスターの基準時刻も兼ねる
  const [imageBase, setImageBase] = useState<number | null>(null);

  // 撮影の実行・ログ・トグルはprovider側にある（プレビュータブを閉じている間も
  // 自動再撮影を動かすため）。ここは投入と表示だけを受け持つ
  const {
    enabled,
    setEnabled,
    capture,
    capturing,
    captureVersion,
    error: captureError,
    setPose: setSharedPose,
    focusResult,
    clearFocusResult,
    focusOn,
    focusing,
    setCaptureSize,
  } = useAutoPreview();
  const sharedPose = useAutoPreviewPose();
  // ★2つ目からの Scene は自分の視点を持つ（共有の視点を使っていて、何枚出しても同じ絵だった）
  const storeKey = poseKey(projectId, panelId);
  const [ownPoseState, setOwnPoseState] = useState<PreviewPose | null>(() => (ownPose ? readPose(storeKey) : null));
  const pose = ownPose ? ownPoseState : sharedPose;
  const setPoseRaw = ownPose ? setOwnPoseState : setSharedPose;
  // 視点が変わったら覚える（少し遅らせてまとめる。ドラッグ中は何十回も変わる）
  const saveTimerRef = useRef<number | undefined>(undefined);
  const setPose = useCallback(
    (p: PreviewPose | null) => {
      setPoseRaw(p);
      if (!storeKey || !p) return;
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        try {
          window.localStorage.setItem(storeKey, JSON.stringify(p));
        } catch {
          // 覚えられなくても、この画面の間は効く
        }
      }, 400);
    },
    [setPoseRaw, storeKey],
  );
  // 共有の視点（1つ目の Scene）は、開いたときに覚えた視点へ戻す
  const restoredRef = useRef(false);
  useEffect(() => {
    if (ownPose || restoredRef.current) return;
    restoredRef.current = true;
    const saved = readPose(storeKey);
    if (saved && !sharedPose) setSharedPose(saved);
  }, [ownPose, storeKey, sharedPose, setSharedPose]);
  // 選んでいるものに寄せる。髪や衣装の位置合わせは「そこを近くで見る」の繰り返しで、
  // ホイールとドラッグで探すと見失う（実際に見失った）。シーンの時だけ（Prefabモードの
  // idはシーンの外のもので、寄せる先がプレビューに居ない）
  const { selectedNode, selectedIds, dumpedScenePath, selectionKind, selectNodeById, selectNodesByIds, clearSelection } =
    useHierarchyPick(
      "selectedNode",
      "selectedIds",
      "dumpedScenePath",
      "selectionKind",
      "selectNodeById",
      "selectNodesByIds",
      "clearSelection",
    );
  // Files の Prefab・モデルを映像の上に落とすと、シーンのいちばん上に置く（Hierarchy の空いた所に落とすのと同じ）
  const { addPrefabUnderSelected } = useHierarchyPick("addPrefabUnderSelected");
  const assetDropRef = useAssetDropTarget<HTMLDivElement>((d) => {
    void (async () => {
      for (const a of [d.asset, ...(d.asset.more ?? [])]) {
        if (MODEL_ASSET.test(a.name)) await addPrefabUnderSelected(a.path, null);
      }
    })();
  });
  const viewportDropRef = useCallback(
    (el: HTMLDivElement | null) => {
      viewportRef.current = el;
      assetDropRef(el);
    },
    [assetDropRef],
  );
  // 映すシーンは Hierarchy で開いているもの（Unity の Scene ビューと同じ。選ぶ欄は置かない）
  const selectedScene = dumpedScenePath ?? "";
  /**
   * 縁取る物（Unity の Scene ビューと同じく、選んでいる物をオレンジで縁取る）。シーンの物を
   * 選んでいる間だけ（Project でアセットを選んだら外す。Prefab モードの id はシーンの外のもの）
   */
  // 複数選んでいればすべて（カンマ区切りで Unity に渡す）
  const outlineId =
    selectionKind === "node" && dumpedScenePath && selectedNode
      ? (selectedIds.length > 0 ? selectedIds : [selectedNode.id]).join(",")
      : "";
  const outlineRef = useRef(outlineId);
  /**
   * 止まっているときの細かい1枚（2026-11-19、本人の頼み「プレビューの解像度を上げたい」）。動かしている間の配信は
   * 滑らかさのため 1920×1080 相当まで（それより上げると fps が落ちて遅れが伸びた。docs/decisions.md）。視点・選択・
   * 表示が 0.6 秒変わらず、枠の実寸が配信より大きいとき、1枚ずつと同じく 4K まで撮って重ねる。何か変わったら外す
   */
  const [still, setStill] = useState<{ key: string; url: string } | null>(null);
  const stillGen = useRef(0);
  /** 配信の見回りを起こす（視点・選択・表示を変えたとき。止まっている間は見回りを間引いている） */
  const wakeStreamRef = useRef<(() => void) | null>(null);
  /** いま Inspector に出している物（押したとき、Prefab の中へ1段入るかの基準） */
  const currentIdRef = useRef("");
  useEffect(() => {
    outlineRef.current = outlineId;
    wakeStreamRef.current?.();
    currentIdRef.current = selectionKind === "node" && dumpedScenePath && selectedNode ? selectedNode.id : "";
  }, [outlineId, selectionKind, dumpedScenePath, selectedNode]);
  const [pickError, setPickError] = useState<unknown>(null);

  // ストリーム（Q26で「押している間だけ」に決めた。既定は写真のまま）
  const [streaming, setStreaming] = useState(false);
  /** 映し方（設定で選ぶ。既定はストリーム） */
  const [mode, setMode] = useState<PreviewMode>("stream");
  const [frameUrl, setFrameUrl] = useState<string | null>(null);
  /**
   * 動画（H.264）で映している受け取り口。絵は canvas か video に直接描かれるので、
   * 1枚ごとに state を通さない。置き場は `attachVideo` が用意する
   */
  const videoRef = useRef<VideoSink | null>(null);
  const [video, setVideo] = useState<VideoSink | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [streamError, setStreamError] = useState<unknown>(null);
  /** 表示されていないので描くのを待っている状態（止めたわけではない） */
  const [paused, setPaused] = useState(false);
  const [scheme, setScheme] = useState<PreviewControlScheme>("simple");
  /**
   * Unityが自動フレーミングした視点。**「動かしたかどうか」の基準**にする。
   * 視点を捨てると次の1枚でこれを受け取り直すので、
   * 「フレームに合わせる」を押したあとはボタンが消える
   */
  const [autoPose, setAutoPose] = useState<PreviewPose | null>(null);
  const autoPoseRef = useRef<PreviewPose | null>(null);
  useEffect(() => {
    autoPoseRef.current = autoPose;
  }, [autoPose]);

  const viewportRef = useRef<HTMLDivElement>(null);

  // Scene の表示（描き方・グリッド・空・スナップ）。端末ごとに覚える
  const [view, setView] = useSceneView();
  const viewFlags = sceneViewFlags(view);
  const viewRef = useRef(viewFlags);
  // 止まっているときの細かい1枚（stillUrl）を撮り直す・外す
  const [contentVersion, setContentVersion] = useState(0);
  useEffect(() => onUnityContentChanged(() => setContentVersion((v) => v + 1)), []);
  // 撮った時の視点・選択・表示（今と違えば出さない。何か変わった瞬間に外れる）
  const stillKey = JSON.stringify([pose, outlineId, viewFlags, selectedScene, contentVersion]);
  const stillUrl = still && still.key === stillKey ? still.url : null;
  useEffect(() => {
    const gen = ++stillGen.current;
    if (!streaming || !video || !pose) return;
    const el = viewportRef.current;
    if (!el) return;
    // 上限は設定と回線で決める（lib/still-limit.ts）。1080p まで下がっていれば配信と同じなので重ねない
    const shot = captureSize(el.clientWidth, el.clientHeight, stillMaxPixels(readStillLimit()));
    const live = streamSize(el.clientWidth, el.clientHeight);
    // 配信で足りている（縮めて流していない）なら撮らない
    if (shot.width * shot.height < live.width * live.height * 1.3) return;
    const ctl = new AbortController();
    const timer = window.setTimeout(() => {
      const askedAt = performance.now();
      fetchPreviewFrame(
        {
          pose,
          width: shot.width,
          height: shot.height,
          quality: 90,
          scenePath: selectedScene || undefined,
          view: viewFlags || undefined,
          selectedId: outlineId || undefined,
        },
        ctl.signal,
      ).then(
        (f) => {
          // 届くまでの時間で回線を測る（遅ければ次から上限を下げる）
          stillLimiter.noteStill(performance.now() - askedAt);
          if (gen !== stillGen.current) {
            URL.revokeObjectURL(f.url);
            return;
          }
          setStill((old) => {
            if (old) URL.revokeObjectURL(old.url);
            return { key: stillKey, url: f.url };
          });
        },
        () => {
          // 撮れなければ配信の絵のまま
        },
      );
    }, 600);
    return () => {
      window.clearTimeout(timer);
      ctl.abort();
    };
  }, [streaming, video, pose, outlineId, viewFlags, selectedScene, contentVersion, stillKey]);
  useEffect(() => {
    viewRef.current = viewFlags;
    wakeStreamRef.current?.();
  }, [viewFlags]);
  const [viewMenu, setViewMenu] = useState(false);
  /** 指で操作する端末か（案内の文を替える） */
  const [coarse, setCoarse] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(pointer: coarse)");
    const update = () => setCoarse(mq.matches);
    const timer = window.setTimeout(update, 0);
    mq.addEventListener("change", update);
    return () => {
      window.clearTimeout(timer);
      mq.removeEventListener("change", update);
    };
  }, []);
  const viewMenuRef = useRef<HTMLSpanElement>(null);
  // メニューの外を押すか Esc で閉じる
  useEffect(() => {
    if (!viewMenu) return;
    const down = (e: PointerEvent) => {
      if (!viewMenuRef.current?.contains(e.target as Node)) setViewMenu(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setViewMenu(false);
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key);
    };
  }, [viewMenu]);

  // ★Unity と同じ道具（Q 視点 / W 移動 / E 回転 / R 拡大）。見ている人ごとの好みとして端末に覚える
  const [tool, setToolState] = useState<GizmoTool>("move");
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const v = window.localStorage.getItem("unibridge.scene.tool");
        if (v === "view" || v === "move" || v === "rotate" || v === "scale" || v === "rect") setToolState(v);
      } catch {
        // 読めなくても既定で動く
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);
  const setTool = (v: GizmoTool) => {
    setToolState(v);
    try {
      window.localStorage.setItem("unibridge.scene.tool", v);
    } catch {
      // 覚えられなくても、この画面の間は効く
    }
  };
  // Q/W/E/R（Hierarchy を触っているときも。Unity と同じ）
  useEffect(
    () =>
      onShortcut((id) => {
        const tools: Partial<Record<ShortcutId, GizmoTool>> = {
          "tool-view": "view",
          "tool-move": "move",
          "tool-rotate": "rotate",
          "tool-scale": "scale",
          "tool-rect": "rect",
        };
        // Z: Pivot と Center、X: Global と Local（Unity と同じ）
        if (id === "toggle-pivot" || id === "toggle-space") {
          const cur = readSceneView();
          writeSceneView(id === "toggle-pivot" ? { ...cur, pivotCenter: !cur.pivotCenter } : { ...cur, globalSpace: !cur.globalSpace });
          return true;
        }
        const v = tools[id];
        if (!v) return false;
        setToolState(v);
        try {
          window.localStorage.setItem("unibridge.scene.tool", v);
        } catch {
          // 覚えられなくても、この画面の間は効く
        }
        return true;
      }),
    [],
  );
  /** 絵が枠の中のどこにどの大きさで出ているか（ギズモを重ねる位置） */
  const imgRef = useRef<HTMLElement | null>(null);
  const [imgBox, setImgBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const measureImg = useCallback(() => {
    const img = imgRef.current;
    const vp = viewportRef.current;
    if (!img || !vp) {
      setImgBox(null);
      return;
    }
    // ★絵を枠いっぱいまで広げる（縦横比はそのまま）。CSS の max-width/max-height では
    //   小さく撮った絵（回線に合わせた大きさ）を広げられず、枠より小さく出ていた。
    //   要素の大きさ＝絵の大きさにしておく（ギズモ・ダブルクリックは要素の大きさで測る）
    const natural =
      img instanceof HTMLVideoElement
        ? [img.videoWidth, img.videoHeight]
        : img instanceof HTMLCanvasElement
          ? [img.width, img.height]
          : img instanceof HTMLImageElement
            ? [img.naturalWidth, img.naturalHeight]
            : [0, 0];
    if (natural[0] > 0 && natural[1] > 0 && vp.clientWidth > 0 && vp.clientHeight > 0) {
      const kw = vp.clientWidth / natural[0];
      const kh = vp.clientHeight / natural[1];
      // 撮る大きさは8画素刻みなので、縦横比が枠とわずかに違い、端に数 px の隙間が残る。
      // 2% 以内の違いなら枠にぴったり合わせる（伸びは目に見えない）
      const exact = Math.abs(kw / kh - 1) <= 0.02;
      const k = Math.min(kw, kh);
      img.style.width = `${exact ? vp.clientWidth : Math.floor(natural[0] * k)}px`;
      img.style.height = `${exact ? vp.clientHeight : Math.floor(natural[1] * k)}px`;
    }
    const a = img.getBoundingClientRect();
    const b = vp.getBoundingClientRect();
    setImgBox({ left: a.left - b.left, top: a.top - b.top, width: a.width, height: a.height });
  }, []);
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const ro = new ResizeObserver(() => measureImg());
    ro.observe(vp);
    return () => ro.disconnect();
  }, [measureImg]);

  /** 動画の受け取り口（canvas か video）を絵の位置に置く */
  const attachVideo = useCallback(
    (host: HTMLDivElement | null) => {
      const sink = videoRef.current;
      if (!host || !sink) return;
      if (sink.element.parentElement !== host) host.replaceChildren(sink.element);
      sink.element.className = styles.previewImage;
      imgRef.current = sink.element;
      sink.onResize = measureImg;
      measureImg();
    },
    [measureImg],
  );

  /**
   * 「今の視点」。
   *
   * stateだけでは足りない。`pointermove` はReactが再描画するより速く飛んでくるので、
   * stateを読むと**ドラッグ中ずっと同じ値を起点に計算してしまい、
   * 指を動かしても最初の1回分しか動かない**（S7のShift+クリックと同じ形の罠）。
   * 更新は必ず `commitPose` を通して、refとstateを同時に進める。
   */
  const poseRef = useRef<PreviewPose | null>(null);
  /**
   * 視点を変えた時刻（performance.now）。絵の時刻はこれ（lib/video-sink.ts が描く時刻に揃える）。
   * ★送った時刻にしていたら、1枚届いたとき・30ms おきの見回りでも送るので、絵の時刻が操作とずれた
   */
  const poseAtRef = useRef(0);

  // 視点がまだ分からない間（「フレームに合わせる」の直後など）の操作。視点が届いたらまとめて当てる
  const pendingMovesRef = useRef<((p: PreviewPose) => PreviewPose)[]>([]);
  const commitPose = useCallback(
    (target: PreviewPose | null) => {
      const next = target && pendingMovesRef.current.reduce((p, move) => move(p), target);
      pendingMovesRef.current = [];
      poseRef.current = next;
      poseAtRef.current = performance.now();
      wakeStreamRef.current?.();
      setPose(next);
    },
    [setPose],
  );

  // 別の経路（provider側の撮影など）で視点が変わった時に追従する
  useEffect(() => {
    poseRef.current = pose;
  }, [pose]);

  const load = useCallback(async () => {
    setError(null);
    try {
      const meta = await fetchPreviewMeta();
      // ★URL を読み込みのたびの時刻で変えていて、同じ絵（345KB）を毎回取り直していた（2026-11-20 の計測）。
      //   絵の更新時刻で決める（同じ絵なら同じ URL で、ブラウザが持っている物を使う）
      if (meta.available) setImageBase(Date.parse(meta.lastModified ?? "") || Date.now());
    } catch (e) {
      setError(e);
    }
  }, []);

  useEffect(() => {
    // マウント時のデータ取得。eslint-config-nextの`set-state-in-effect`は
    // 標準的なfetch-on-mountパターンも一律で検知するため無効化する
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  useEffect(() => {
    // 操作系の選択はlocalStorageにしかない。サーバー側の描画とは必ず食い違うので
    // マウント後に読む（テーマと同じ）
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setScheme(readControlScheme());
    setMode(readPreviewMode());
    return onPreviewControlsChanged(() => {
      setScheme(readControlScheme());
      setMode(readPreviewMode());
    });
  }, []);

  // 映し方が変わったら流し始める・止める（流れている途中で止まったときは、エラーの「やり直す」で戻す）
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setStreaming(mode === "stream");
    setStreamError(null);
  }, [mode]);

  // ------------------------------------------------------------------
  // ストリーム本体。
  //
  // **1枚受け取ってから次を頼む。** 常駐Unityは1件ずつしか処理しないので、
  // 積み増すと編集やHierarchy取得がフレームの行列の後ろに並ぶ。
  // この形なら飛んでいるリクエストは常に1件で、遅い時は勝手にfpsが落ちるだけ。
  // ------------------------------------------------------------------
  useEffect(() => {
    if (!streaming) return;

    const controller = new AbortController();
    let stopped = false;
    let shownUrl: string | null = null;
    let frames = 0;
    let bytes = 0;
    let windowStart = performance.now();

    const run = async () => {
      while (!stopped) {
        // **見ていないなら次を頼まない。** イベントを聞くだけでは足りない
        // （実測: タブを切り替えても止まらず、隠れたタブが毎秒21枚を
        // Unityに描かせ続けていた）。頼む直前に毎回確かめる
        if (document.hidden) {
          setPaused(true);
          await whenVisible(controller.signal);
          if (stopped) return;
          setPaused(false);
          windowStart = performance.now();
          frames = 0;
          bytes = 0;
          continue;
        }
        if (!hasSize(viewportRef.current)) {
          setPaused(true);
          await whenSized(() => viewportRef.current, controller.signal);
          if (stopped) return;
          setPaused(false);
          continue;
        }
        const size = streamSize(
          viewportRef.current?.clientWidth ?? 960,
          viewportRef.current?.clientHeight ?? 540,
        );
        // **この1枚を視点なしで頼んだかどうか**を覚えておく。
        // 「今視点を持っていないか」で判断すると、視点を捨てた直後に
        // 飛んでいた古い1枚の返事を採用してしまい、捨てた視点が復活する
        const asked = poseRef.current;
        try {
          const frame = await fetchPreviewFrame(
            {
              pose: asked,
              width: size.width,
              height: size.height,
              quality: QUALITY,
              scenePath: selectedScene || undefined,
              view: viewRef.current || undefined,
            },
            controller.signal,
          );

          if (stopped) {
            URL.revokeObjectURL(frame.url);
            return;
          }

          // 視点なしで頼んだ1枚だけ、Unityが自動フレーミングした視点を返す。
          // それを以後の操作の起点にする
          if (frame.pose && asked === null && !poseRef.current) {
            commitPose(frame.pose);
            setAutoPose(frame.pose);
          }

          // 表示を差し替えてから前のURLを解放する。**解放しないと
          // 1秒に15個ずつBlobが積み上がる**
          const previous = shownUrl;
          shownUrl = frame.url;
          setFrameUrl(frame.url);
          if (previous) URL.revokeObjectURL(previous);

          frames += 1;
          bytes += frame.bytes;
          const elapsed = performance.now() - windowStart;
          if (elapsed >= 1000) {
            setStats({
              fps: Math.round((frames * 1000) / elapsed),
              kbps: Math.round(bytes / 1024 / (elapsed / 1000)),
            });
            frames = 0;
            bytes = 0;
            windowStart = performance.now();
          }
        } catch (e) {
          if (stopped || controller.signal.aborted) return;
          // 止まった理由を出さずに黙って止めない（Unityが落ちた・
          // プロジェクトが切り替わった等はここでしか分からない）
          setStreamError(e);
          setStreaming(false);
          return;
        }
      }
    };

    /**
     * 押し出し型（backend が描けた順に流す）。1枚ごとの往復を待たないので、
     * 往復の長い回線ほど効く（往復100msで 6→11fps、200msで 4→8fps。遅延を足した中継で実測）。
     *
     * 開けなかった（古い backend など）ときは false を返し、上の1枚ずつ頼む方式に戻る。
     * 視点と枠の大きさは、変わったかを短い間隔で見て送る（commitPose の呼び出し元を
     * 全部直さずに済む）。
     *
     * ★更新は**届くのを待たずに重ねて送る**（同時に MAX_UPDATES_IN_FLIGHT 件まで）。
     *   1件ずつにすると、新しい視点が届くのが往復1回につき1回になり、その間に描いた絵は
     *   視点が同じなので送られず、**結局 1÷往復時間 fps に戻っていた**（往復200msで 3.9fps）。
     *   追い越しは通し番号で backend が捨てる
     */
    const runPush = async (): Promise<boolean> => {
      let opened = false;
      /** 絵が来ないまま閉じた回数（続いている間だけ数える） */
      let quickEnds = 0;
      while (!stopped) {
        await sleepFor(retryDelay(quickEnds), controller.signal);
        if (stopped) return true;
        if (!hasSize(viewportRef.current)) {
          setPaused(true);
          await whenSized(() => viewportRef.current, controller.signal);
          if (stopped) return true;
          setPaused(false);
          continue;
        }
        if (document.hidden) {
          setPaused(true);
          await whenVisible(controller.signal);
          if (stopped) return true;
          setPaused(false);
        }

        // 隠れたら閉じる（見ていない間はUnityに描かせない）。見えたら開き直す
        const inner = new AbortController();
        const onAbort = () => inner.abort();
        controller.signal.addEventListener("abort", onAbort);
        const onHidden = () => {
          if (document.hidden) inner.abort();
        };
        document.addEventListener("visibilitychange", onHidden);

        const vp = viewportRef.current;
        const size = streamSize(vp?.clientWidth ?? 960, vp?.clientHeight ?? 540);
        // 動画で映せるなら動画で頼む（backend が動画にできなければ JPEG が来る）
        const sink = createVideoSink();
        // 実測（描いた枚数・間隔・操作から表示まで。lib/stream-stats.ts）
        const meter = streamStats(`scene-${meterId}`);
        if (sink) sink.stats = meter;
        let lastSeq = 0;
        /**
         * backend に返す「受け取った番号」。★WebCodecs はデコードできた1枚の番号を返す（受け取った番号を返していたので、
         * 端末のデコードが追いつかないと描く前の列が伸び続け、操作から表示まで 7 秒遅れた。2026-11-13、
         * 手元の Chrome の実測）。backend は返ってこない分が ACK_WINDOW 枚になると描くのを待つので、
         * 遅れは数枚分で止まる。描いた1枚が分からない映し方では、受け取った番号を返す
         */
        const ackSeq = () => (sink?.presentsFrames ? sink.ackSeq : lastSeq);
        let lastDelay: number | null = null;
        let sentPose: PreviewPose | null | undefined = undefined;
        let sentSize = "";
        let sentSelected: string | undefined = undefined;
        let sentView = viewRef.current;
        let sentAck = 0;
        let sentFps = 0;
        let inFlight = 0;
        let pending = false;
        let updateNo = 0;
        let sid = "";

        const sendUpdate = () => {
          if (!sid || inner.signal.aborted) return;
          if (inFlight >= MAX_UPDATES_IN_FLIGHT) {
            pending = true;
            return;
          }
          const v = viewportRef.current;
          const s = streamSize(v?.clientWidth ?? 960, v?.clientHeight ?? 540);
          const pose = poseRef.current;
          const ack = ackSeq();
          const body: Parameters<typeof updatePreviewStream>[1] = { n: ++updateNo, ack };
          if (lastDelay !== null) body.delay = lastDelay;
          // 描くのが追いついていない（受け取った枚数より描けた枚数が 3 枚以上少ない）ときだけ、描けている
          // fps を知らせる（backend はこれより速く送らない）。追いついていれば 0（制限しない）
          // 映し方が描く時刻まで手元に置く分（数枚）は数えない（2秒の窓で比べ、差が 2 割を超えたときだけ）
          const drawn = meter.presentedFps(2000);
          const got = meter.receivedFps(2000);
          // ★WebCodecs は知らせない。描く時刻に揃えるために重なった1枚を捨てる（描けないのではない）ので、
          //   捨てた分を「描けていない」と数えて送る速さを下げ、遅れが 230ms まで伸びた（2026-11-13、
          //   cramgent の実測）。デコードが追いつかないときは、デコードできた番号の ack で backend が待つ
          const fpsNow =
            !sink?.presentsFrames && got - drawn >= Math.max(3, got * 0.2) ? Math.max(1, drawn) : 0;
          if (fpsNow !== sentFps && (fpsNow === 0 || Math.abs(fpsNow - sentFps) >= 3)) {
            body.fps = fpsNow;
            sentFps = fpsNow;
          }
          if (pose !== sentPose) {
            body.pose = pose;
            meter.onPoseSent(body.n, poseAtRef.current || undefined);
          }
          if (`${s.width}x${s.height}` !== sentSize) {
            body.width = s.width;
            body.height = s.height;
          }
          const selected = outlineRef.current;
          if (selected !== sentSelected) body.selected = selected;
          const viewNow = viewRef.current;
          if (viewNow !== sentView) body.view = viewNow;
          // ★fps だけが変わった更新も送る（以前は送らずに「送った」ことにしていて、3fps と知らせた後の
          //   「追いついた（0）」が届かず、backend は 3fps のまま送り続けた。2026-11-13、cramgent の実測）
          if (
            body.fps === undefined &&
            body.pose === undefined &&
            body.width === undefined &&
            body.selected === undefined &&
            body.view === undefined &&
            ack === sentAck
          )
            return;
          // 送った時点で「送った」ことにする（届くのを待たない）
          sentPose = pose;
          sentSelected = selected;
          sentView = viewNow;
          sentSize = `${s.width}x${s.height}`;
          sentAck = ack;
          inFlight += 1;
          updatePreviewStream(sid, body)
            .catch(() => {
              // 届かなかった ack は次の1枚で送り直される
            })
            .finally(() => {
              inFlight -= 1;
              if (pending) {
                pending = false;
                sendUpdate();
              }
            });
        };

        // 調べるとき（URL に ?ubdebug=1）だけ、配信の内側の数を 3 秒おきに backend のログへ送る
        //   ★端末の開発ツールが使えない iPhone で、fps が 0 のままの理由を見るため（2026-11-13）
        const debugTimer =
          typeof window !== "undefined" && new URLSearchParams(window.location.search).has("ubdebug")
            ? window.setInterval(() => {
                void postClientDiagnostics({
                  ua: navigator.userAgent,
                  stats: meter.summary(),
                  sink: sinkDiagnostics(sink),
                });
              }, 3000)
            : 0;
        inner.signal.addEventListener("abort", () => window.clearInterval(debugTimer));

        let gotFrame = false;
        // ★視点は画面の書き換えごとに送る（30ms おきと1枚届いたときだけに送っていて、送る間隔が 20〜35ms に
        //   ばらついた。描かれる絵の動きは視点を送った時刻で決まるので、送る間隔の揺れがそのまま動きの揺れになる）
        // ★動かしていない間は回さない（2026-11-13、iPhone 13 Pro が止まっている画面でも熱くなりカクついた。
        //   測ると、何もしていなくても毎コマの確認と 30ms ごとの見回りが回り続けていた）。
        //   視点を動かした・絵が届いたときに起こし、最後の動きから 1 秒は毎コマ・30ms で回し、あとは 250ms の見回りだけ
        let poseRaf = 0;
        let activeUntil = performance.now() + 1000;
        const ACTIVE_MS = 1000;
        const poseTick = () => {
          poseRaf = 0;
          if (poseRef.current !== sentPose) sendUpdate();
          if (performance.now() < activeUntil) poseRaf = requestAnimationFrame(poseTick);
        };
        let watch = 0;
        const wake = () => {
          activeUntil = performance.now() + ACTIVE_MS;
          if (!poseRaf) poseRaf = requestAnimationFrame(poseTick);
          if (watch) {
            window.clearTimeout(watch);
            watch = window.setTimeout(watchTick, 30);
          }
        };
        wakeStreamRef.current = wake;
        poseRaf = requestAnimationFrame(poseTick);
        const watchTick = () => {
          watch = window.setTimeout(watchTick, performance.now() < activeUntil ? 30 : 250);
          const v = viewportRef.current;
          // 枠が隠れた（大きさ 0）。閉じて、見えるまで待つ
          if (!hasSize(v)) {
            inner.abort();
            return;
          }
          // ★止まったときの備え（2026-11-19、本人の頼み）: 視点を変えたのに絵が 2.5 秒届かなければ、線が詰まった
          //   とみなして閉じ、開き直す（閉じたあとは下の「隠れたので閉じた」と同じく開き直す）
          const now = performance.now();
          if (poseRef.current !== sentPose && waitingSince <= lastFrameAt) waitingSince = now;
          if (opened && waitingSince > lastFrameAt && now - waitingSince > STALL_REOPEN_MS) {
            console.warn("[Scene] 絵が届かないので配信を開き直します");
            waitingSince = 0;
            inner.abort();
            return;
          }
          const s = streamSize(v?.clientWidth ?? 960, v?.clientHeight ?? 540);
          if (
            poseRef.current !== sentPose ||
            `${s.width}x${s.height}` !== sentSize ||
            outlineRef.current !== sentSelected ||
            viewRef.current !== sentView ||
            ackSeq() !== sentAck
          ) {
            sendUpdate();
          }
        };
        watch = window.setTimeout(watchTick, 30);
        /** 最後に絵が届いた時刻と、それより後に視点を変え始めた時刻（止まったのを見分ける） */
        let lastFrameAt = performance.now();
        let waitingSince = 0;

        try {
          const stream = await openPreviewStream(
            {
              width: size.width,
              height: size.height,
              quality: QUALITY,
              scenePath: selectedScene || undefined,
              sink,
              view: viewRef.current || undefined,
              // 覚えている視点で1枚目から描かせる（自動で寄せる1枚を挟まない）
              pose: poseRef.current,
            },
            inner.signal,
          );
          opened = true;
          sid = stream.sid;
          sentSize = `${size.width}x${size.height}`;
          sentView = viewRef.current;
          sendUpdate();

          for (;;) {
            const frame = await stream.next();
            if (!frame) break;
            gotFrame = true;
            lastFrameAt = performance.now();
            quickEnds = 0;
            if (stopped) {
              if (frame.url) URL.revokeObjectURL(frame.url);
              return true;
            }
            lastSeq = frame.seq;
            lastDelay = frame.delay;
            stillLimiter.noteDelay(frame.delay);
            if (frame.url !== null) {
              // JPEG は受け取ったら差し替えて描く
              meter.onReceived(frame.seq, frame.poseN);
              meter.onPresented(frame.seq);
            }
            // 絵が届いている間は見回りを速くする（描いた印 ack をすぐ返す）
            wake();
            sendUpdate();

            // 構図を任せた（視点なし）ときだけ、Unityが決めた視点が載ってくる
            if (frame.pose && !poseRef.current) {
              commitPose(frame.pose);
              setAutoPose(frame.pose);
              sentPose = frame.pose; // backend も同じ視点を起点にしている
            }

            if (frame.url === null) {
              // 動画。絵は sink に描かれている。置き場がまだ無ければ用意させる
              if (videoRef.current !== sink) {
                videoRef.current = sink;
                setVideo(sink);
              }
              if (shownUrl) {
                URL.revokeObjectURL(shownUrl);
                shownUrl = null;
                setFrameUrl(null);
              }
            } else {
              if (videoRef.current) {
                videoRef.current = null;
                setVideo(null);
              }
              const previous = shownUrl;
              shownUrl = frame.url;
              setFrameUrl(frame.url);
              if (previous) URL.revokeObjectURL(previous);
            }

            frames += 1;
            bytes += frame.bytes;
            const elapsed = performance.now() - windowStart;
            if (elapsed >= 1000) {
              setStats({
                // ★受け取った枚数ではなく、描いた枚数（受け取った数で出していて、見え方と合わなかった）
                fps: meter.presentedFps(),
                kbps: Math.round(bytes / 1024 / (elapsed / 1000)),
              });
              frames = 0;
              bytes = 0;
              windowStart = performance.now();
            }
          }
        } catch (e) {
          if (stopped || controller.signal.aborted) return true;
          if (!inner.signal.aborted) {
            // 動画を映せなかった（デコーダの失敗など）。このページでは以後 JPEG で開き直す
            if (sink?.error) continue;
            // 一度も開けなかった＝この backend では使えない。1枚ずつ方式に戻る
            if (!opened) return false;
            setStreamError(e);
            setStreaming(false);
            return true;
          }
          // 隠れたので閉じた。見えるまで待って開き直す
        } finally {
          if (!gotFrame && !inner.signal.aborted) quickEnds += 1;
          window.clearTimeout(watch);
          watch = 0;
          cancelAnimationFrame(poseRaf);
          if (wakeStreamRef.current === wake) wakeStreamRef.current = null;
          document.removeEventListener("visibilitychange", onHidden);
          controller.signal.removeEventListener("abort", onAbort);
          inner.abort();
          sink?.dispose();
          if (videoRef.current === sink) {
            videoRef.current = null;
            setVideo(null);
          }
        }
      }
      return true;
    };

    void (async () => {
      if (!(await runPush()) && !stopped) await run();
    })();

    return () => {
      stopped = true;
      controller.abort();
      if (shownUrl) URL.revokeObjectURL(shownUrl);
      setFrameUrl(null);
      videoRef.current = null;
      setVideo(null);
      setStats(null);
      setPaused(false);
    };
  }, [streaming, selectedScene, commitPose]);

  // ------------------------------------------------------------------
  // 視点操作
  // ------------------------------------------------------------------

  /** 押している指・ボタン。2つになったらピンチとして扱う */
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const drag = useRef<{ mode: "orbit" | "pan" | "look" } | null>(null);
  const pinchDistance = useRef<number | null>(null);

  /** 向きのギズモの軸で合わせた直後か（そこから回すと透視に戻す） */
  const snappedRef = useRef(false);
  const snapView = (yaw: number, pitch: number) => {
    snappedRef.current = true;
    applyPose((p) => ({ ...p, yaw, pitch, ortho: true }));
    if (!streaming) capture(selectedScene || undefined);
  };
  const toggleOrtho = () => {
    snappedRef.current = false;
    applyPose((p) => ({ ...p, ortho: !p.ortho }));
    if (!streaming) capture(selectedScene || undefined);
  };

  const applyPose = useCallback(
    (update: (p: PreviewPose) => PreviewPose) => {
      // ★視点を捨てた直後（「フレームに合わせる」）でも、前に Unity が自動で決めた視点から動かす。
      //   次の1枚で視点が届くまでドラッグを受け付けず、戸惑わせていた（2026-12-06、本人の報告）
      const current = poseRef.current ?? autoPoseRef.current;
      // 自動の視点をまだ受け取っていなければ（覚えた視点で開いた直後など）、届くまで操作を取っておく
      if (!current) {
        pendingMovesRef.current.push(update);
        wakeStreamRef.current?.();
        return;
      }
      commitPose(update(current));
    },
    [commitPose],
  );

  const dragMode = (e: React.PointerEvent): "orbit" | "pan" | "look" | null => {
    // タッチには修飾キーも中ボタンも右ボタンも無い。**どちらの操作系でも
    // 指1本は回転**にしないと、スマホで何もできなくなる。ただし手の道具（Q）を選んでいれば、指1本は平行移動
    // （道具を選んだのは本人なので。2026-11-19）
    if (e.pointerType !== "mouse") return tool === "view" ? "pan" : "orbit";
    if (e.button === 1) return "pan";
    if (scheme === "unity") {
      if (e.button === 2) return "look";
      if (e.altKey) return "orbit";
      // 手の道具（Q）の左ドラッグは平行移動（Unity と同じ）。ほかの道具の左ドラッグは囲んで選ぶ
      return tool === "view" && e.button === 0 ? "pan" : null;
    }
    if (e.button === 2) return null;
    // ★「シンプル」でも、手の道具（Q）の左ドラッグは平行移動、ほかの道具（移動など）は回り込み（2026-11-19、本人の頼み）。
    //   Shift を押していれば逆にする
    if (tool === "view") return e.shiftKey ? "orbit" : "pan";
    return e.shiftKey ? "pan" : "orbit";
  };

  /**
   * 押し始め。動かさずに離したら「押した」（Unity と同じく、その物を選ぶ）。囲むときは枠を出す。
   * 動かした距離が小さい間は視点を回さない（押しただけで絵が少し回るのを防ぐ）
   */
  const press = useRef<{
    id: number;
    x: number;
    y: number;
    at: number;
    moved: boolean;
    shift: boolean;
    ctrl: boolean;
    button: number;
    /** 囲んで選んでいる */
    rect: boolean;
    longPress?: number;
  } | null>(null);
  const [rectBox, setRectBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);

  /** 囲み始めるか（マウス）。Unity 寄りの操作系は左ドラッグ、単純な操作系は Ctrl（⌘）を押して左ドラッグ */
  const startsRect = (e: React.PointerEvent): boolean => {
    if (e.pointerType !== "mouse" || e.button !== 0 || tool === "view") return false;
    if (scheme === "unity") return !e.altKey;
    return e.ctrlKey || e.metaKey;
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (press.current?.longPress) window.clearTimeout(press.current.longPress);
    if (pointers.current.size === 2) {
      drag.current = null;
      pinchDistance.current = null;
      press.current = null;
      setRectBox(null);
      return;
    }
    const rect = startsRect(e);
    press.current = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      at: performance.now(),
      moved: false,
      shift: e.shiftKey,
      ctrl: e.ctrlKey || e.metaKey,
      button: e.button,
      rect,
    };
    // 指は、動かさずに押し続けて（0.45 秒）から動かすと囲む（スマホにはドラッグの修飾キーが無い）
    if (e.pointerType !== "mouse" && tool !== "view") {
      const pr = press.current;
      pr.longPress = window.setTimeout(() => {
        if (press.current !== pr || pr.moved || pointers.current.size !== 1) return;
        pr.rect = true;
        drag.current = null;
        const r = viewportRef.current?.getBoundingClientRect();
        if (r) setRectBox({ x0: pr.x - r.left, y0: pr.y - r.top, x1: pr.x - r.left, y1: pr.y - r.top });
        navigator.vibrate?.(10);
      }, 450);
    }
    const mode = rect ? null : dragMode(e);
    // 枠の外まで指・カーソルが出ても操作を続けられるようにする。
    // **失敗しても操作そのものは続けられる**（枠の中にいる限り届く）ので、
    // ここで例外を投げてドラッグごと死なせない
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // 捕まえられないポインタ（合成イベント等）
    }
    drag.current = mode ? { mode } : null;
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const previous = pointers.current.get(e.pointerId);
    if (!previous) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    const height = viewportRef.current?.clientHeight ?? 360;

    // 2本指: 間隔で拡縮、中心の移動で平行移動
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinchDistance.current !== null && distance > 0) {
        const ratio = pinchDistance.current / distance;
        applyPose((p) => zoom(p, ratio));
      }
      pinchDistance.current = distance;
      const dx = e.clientX - previous.x;
      const dy = e.clientY - previous.y;
      // 2本指ぶん重ねて動かさないよう、移動量は半分にする
      applyPose((p) => pan(p, dx / 2, dy / 2, height));
      return;
    }

    const pr = press.current;
    if (pr && pr.id === e.pointerId && !pr.moved) {
      // 少し動いただけ（押したときの手ぶれ）は押したことにする。指は少し大きめに見る
      const slop = e.pointerType === "mouse" ? 4 : 8;
      if (Math.hypot(e.clientX - pr.x, e.clientY - pr.y) < slop) return;
      pr.moved = true;
      if (pr.longPress) window.clearTimeout(pr.longPress);
    }
    if (pr?.rect && pr.id === e.pointerId) {
      const r = viewportRef.current?.getBoundingClientRect();
      if (r) setRectBox({ x0: pr.x - r.left, y0: pr.y - r.top, x1: e.clientX - r.left, y1: e.clientY - r.top });
      return;
    }

    if (!drag.current) return;
    const dx = e.clientX - previous.x;
    const dy = e.clientY - previous.y;
    if (drag.current.mode === "orbit")
      applyPose((p) => {
        const next = orbit(p, dx, dy);
        // Unity と同じく、軸に合わせた平行投影から回すと透視に戻る
        if (snappedRef.current) {
          snappedRef.current = false;
          return { ...next, ortho: false };
        }
        return next;
      });
    else if (drag.current.mode === "look") applyPose((p) => look(p, dx, dy));
    else applyPose((p) => pan(p, dx, dy, height));
  };

  /** 画面の点（clientX・Y）を、Unity に頼む絵の中の点にする。絵の外なら null */
  const toImagePoint = (clientX: number, clientY: number) => {
    const vp = viewportRef.current;
    if (!vp || !imgBox) return null;
    const r = vp.getBoundingClientRect();
    const x = clientX - r.left - imgBox.left;
    const y = clientY - r.top - imgBox.top;
    // Unity の上限（1920×1080）に収める。縦横比は絵と同じ
    const k = Math.min(1, 1920 / imgBox.width, 1080 / imgBox.height);
    return {
      x: Math.min(Math.max(x, 0), imgBox.width - 1) * k,
      y: Math.min(Math.max(y, 0), imgBox.height - 1) * k,
      inside: x >= 0 && y >= 0 && x < imgBox.width && y < imgBox.height,
      width: Math.round(imgBox.width * k),
      height: Math.round(imgBox.height * k),
    };
  };

  /**
   * 押した物を選ぶ（Unity の Scene ビューと同じ）。Prefab の中の物はまず Prefab の根、根を選んで
   * いればその中の物。Shift・Ctrl（⌘）で押すと足す・外す。何も無い所なら選択を外す
   */
  const clickPick = async (clientX: number, clientY: number, additive: boolean) => {
    const p = poseRef.current;
    const at = toImagePoint(clientX, clientY);
    if (!at?.inside || !p || !dumpedScenePath) return;
    setPickError(null);
    try {
      const got = await pickPreviewObject({
        x: at.x,
        y: at.y,
        width: at.width,
        height: at.height,
        pose: p,
        currentId: currentIdRef.current || undefined,
        scenePath: selectedScene || undefined,
      });
      if (additive) {
        if (got.id) await selectNodesByIds([got.id], "toggle");
      } else if (got.id) await selectNodeById(got.id);
      else clearSelection();
    } catch (err) {
      setPickError(err);
    }
  };

  /** 囲んだ枠に写っている物を選ぶ。Shift で今の選択に足す、Unity 寄りの操作系の Ctrl は足す・外す */
  const rectPick = async (a: { x: number; y: number }, b: { x: number; y: number }, shift: boolean, ctrl: boolean) => {
    const p = poseRef.current;
    const pa = toImagePoint(a.x, a.y);
    const pb = toImagePoint(b.x, b.y);
    if (!pa || !pb || !p || !dumpedScenePath) return;
    const x = Math.min(pa.x, pb.x);
    const y = Math.min(pa.y, pb.y);
    const w = Math.abs(pa.x - pb.x);
    const h = Math.abs(pa.y - pb.y);
    if (w < 1 || h < 1) return;
    setPickError(null);
    try {
      const got = await pickPreviewRect({
        x,
        y,
        rectWidth: Math.max(1, Math.round(w)),
        rectHeight: Math.max(1, Math.round(h)),
        width: pa.width,
        height: pa.height,
        pose: p,
        scenePath: selectedScene || undefined,
      });
      const mode = shift ? "add" : ctrl && scheme === "unity" ? "toggle" : "replace";
      if (got.ids.length === 0 && mode === "replace") clearSelection();
      else await selectNodesByIds(got.ids, mode);
    } catch (err) {
      setPickError(err);
    }
  };

  const endPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const pr = press.current;
    const wasPinch = pointers.current.size >= 2;
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinchDistance.current = null;
    if (pointers.current.size === 0) drag.current = null;
    if (!pr || pr.id !== e.pointerId) return;
    if (pr.longPress) window.clearTimeout(pr.longPress);
    press.current = null;
    if (e.type === "pointercancel" || wasPinch) {
      setRectBox(null);
      return;
    }
    if (pr.rect) {
      setRectBox(null);
      if (pr.moved) void rectPick({ x: pr.x, y: pr.y }, { x: e.clientX, y: e.clientY }, pr.shift, pr.ctrl);
      else if (e.pointerType === "mouse") void clickPick(e.clientX, e.clientY, pr.shift || (pr.ctrl && scheme === "unity"));
      return;
    }
    // 動かさずに離した＝押した。左ボタン（指）だけ。長く押したままのものは押したことにしない
    if (!pr.moved && pr.button === 0 && performance.now() - pr.at < 600) {
      void clickPick(e.clientX, e.clientY, pr.shift || pr.ctrl);
    }
  };

  // ホイールは**Reactのイベントでは止められない**。Reactはルートに
  // passiveなリスナとして付けるので、`onWheel` の中の preventDefault が効かず、
  // 拡縮のたびに画面ごとスクロールしてしまう。ここだけ直に付ける
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      applyPose((p) => zoom(p, Math.exp(e.deltaY * 0.001)));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [applyPose]);

  // ★キーを押している間、毎コマ動かす（以前は keydown の 1 回ごとに 1 歩で、キーの繰り返しの
  //   間隔でカクついた。矢印キーでは動かなかった。2026-11-18、本人の要望）。
  //   矢印: 水平に前後左右（いつでも。Unity と同じ）。WASDQE: 右ボタンで見回している間だけ飛ぶ。
  //   Shift で 4 倍
  const heldKeys = useRef(new Set<string>());
  const shiftHeld = useRef(false);
  const moveFrame = useRef<number | null>(null);
  const moveLast = useRef(0);
  const stepMove = useCallback(
    (now: number) => {
      const keys = heldKeys.current;
      if (keys.size === 0) {
        moveFrame.current = null;
        return;
      }
      const dt = Math.min(0.1, (now - moveLast.current) / 1000);
      moveLast.current = now;
      // 1 秒で距離の 1.2 倍（fly・walk の 1 は距離の 8%）
      const amount = 15 * dt * (shiftHeld.current ? 4 : 1);
      // 右ボタンを離したら WASDQE では飛ばない（Unity と同じ）
      if (drag.current?.mode !== "look") for (const k of ["KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE"]) keys.delete(k);
      if (keys.size === 0) {
        moveFrame.current = null;
        return;
      }
      const has = (k: string) => (keys.has(k) ? 1 : 0);
      const walkF = has("ArrowUp") - has("ArrowDown");
      const walkR = has("ArrowRight") - has("ArrowLeft");
      const flyF = has("KeyW") - has("KeyS");
      const flyR = has("KeyD") - has("KeyA");
      const flyU = has("KeyE") - has("KeyQ");
      applyPose((p) => {
        let next = p;
        if (walkF || walkR) next = walk(next, walkF * amount, walkR * amount);
        if (flyF || flyR || flyU) next = fly(next, flyF * amount, flyR * amount, flyU * amount);
        return next;
      });
      moveFrame.current = requestAnimationFrame(stepMove);
    },
    [applyPose],
  );
  const startMove = useCallback(() => {
    if (moveFrame.current !== null) return;
    moveLast.current = performance.now();
    moveFrame.current = requestAnimationFrame(stepMove);
  }, [stepMove]);
  // 離したキーは窓のどこで離しても拾う（フォーカスが外れたら全部離したことにする）
  useEffect(() => {
    const up = (e: KeyboardEvent) => {
      heldKeys.current.delete(e.code);
      shiftHeld.current = e.shiftKey;
    };
    const clear = () => heldKeys.current.clear();
    window.addEventListener("keyup", up);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", clear);
      if (moveFrame.current !== null) cancelAnimationFrame(moveFrame.current);
    };
  }, []);

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing) return;
    shiftHeld.current = e.shiftKey;
    if (!e.ctrlKey && !e.metaKey && !e.altKey && e.code.startsWith("Arrow")) {
      e.preventDefault();
      heldKeys.current.add(e.code);
      startMove();
      return;
    }
    // Unity と同じく、右ボタンで見回している間だけ WASDQE で飛ぶ。それ以外は Q/W/E/R で道具を選ぶ
    const flying = scheme === "unity" && drag.current?.mode === "look";
    if (!flying && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const tools: Record<string, GizmoTool> = { q: "view", w: "move", e: "rotate", r: "scale", t: "rect" };
      const picked = tools[e.key.toLowerCase()];
      if (picked) {
        e.preventDefault();
        setTool(picked);
        return;
      }
    }
    if (!flying || e.ctrlKey || e.metaKey || e.altKey) return;
    if (!["KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE"].includes(e.code)) return;
    e.preventDefault();
    heldKeys.current.add(e.code);
    startMove();
  };

  // タブを閉じている間に自動再撮影が走っていても、開き直した時点のcaptureVersionが
  // 0より大きければ画像はある。キャッシュバスターにも混ぜて毎回取り直す
  const hasImage = imageBase !== null || captureVersion > 0;

  // ★撮る絵の大きさと縦横比を枠に合わせる（1280x720 で撮って縮めていたので、縦長や狭い枠では
  //   余白が大きく、細部も潰れた）。枠が1割以上変わったら撮り直す（ストリーム中は枠の大きさで流れる）
  const lastSizeRef = useRef<{ width: number; height: number } | null>(null);
  const resizeTimerRef = useRef<number | undefined>(undefined);
  const stateForResize = useRef({ streaming, hasImage, selectedScene });
  useEffect(() => {
    stateForResize.current = { streaming, hasImage, selectedScene };
  });
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const update = () => {
      // 「1枚ずつ」も、止まったときの細かい1枚と同じ上限（設定と回線）で撮る
      const size = captureSize(el.clientWidth, el.clientHeight, stillMaxPixels(readStillLimit()));
      setCaptureSize(size);
      const prev = lastSizeRef.current;
      lastSizeRef.current = size;
      if (!prev) return;
      const changed =
        Math.abs(size.width - prev.width) / prev.width > 0.1 || Math.abs(size.height - prev.height) / prev.height > 0.1;
      if (!changed) return;
      window.clearTimeout(resizeTimerRef.current);
      resizeTimerRef.current = window.setTimeout(() => {
        const s = stateForResize.current;
        if (!s.streaming && s.hasImage) capture(s.selectedScene || undefined);
      }, 800);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      ro.disconnect();
      window.clearTimeout(resizeTimerRef.current);
      setCaptureSize(null);
    };
  }, [setCaptureSize, capture]);

  // ★ギズモを描くにはカメラの向きが要る。止まっている絵は Unity が自動で構図を決めて撮るので、
  //   向きがこちらに届いていない。小さな1枚を同じ自動の構図で頼み、返ってくる向きを使う
  const needPose = tool !== "view" && pose === null && hasImage && !streaming && selectedNode !== null;
  useEffect(() => {
    if (!needPose) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const frame = await fetchPreviewFrame(
          { pose: null, width: 64, height: 36, quality: 30, scenePath: selectedScene || undefined },
          controller.signal,
        );
        URL.revokeObjectURL(frame.url);
        if (frame.pose && !poseRef.current) {
          commitPose(frame.pose);
          setAutoPose(frame.pose);
          // 絵もこの向きで撮り直す（止まっている絵の自動の構図とは少し違うことがあり、
          // ギズモが絵からずれた）
          capture(selectedScene || undefined);
        }
      } catch {
        // 取れなければギズモは出ないだけ（絵と操作はそのまま使える）
      }
    })();
    return () => controller.abort();
  }, [needPose, selectedScene, commitPose, capture]);
  // 1枚ずつのときは、表示を変えたら撮り直す（ストリームは次の1枚から変わる）
  const lastViewRef = useRef(viewFlags);
  useEffect(() => {
    if (lastViewRef.current === viewFlags) return;
    lastViewRef.current = viewFlags;
    if (!streaming && hasImage) capture(selectedScene || undefined);
  }, [viewFlags, streaming, hasImage, capture, selectedScene]);
  const cacheBust = `${imageBase ?? 0}.${captureVersion}`;
  // 自動フレーミングのままなら「フレームに合わせる」を出す意味がない
  const moved = pose !== null && !samePose(pose, autoPose);

  return (
    // ★映像を枠いっぱいに出し、道具・ボタン・注意は映像の上に重ねる（Unity の Scene ビューと同じ）。
    //   重ねた行はボタン以外を素通りにして、映像のドラッグ（視点の操作）を邪魔しない
    <div className={styles.previewPanel} data-shortcut-scope="scene">
      <div className={styles.previewStage}>
      <div className={styles.previewOverlayTop}>
        {/* Unity の道具（Q W E R） */}
        <span
          className={styles.gizmoTools}
          role="radiogroup"
          aria-label={t("gizmo.tools")}
          // 道具は左、ほかのボタンは右にまとめる
          style={{ marginRight: "auto" }}
        >
          {(
            [
              ["view", "Q", "gizmo.tool.view", "hand"],
              ["move", "W", "gizmo.tool.move", "move"],
              ["rotate", "E", "gizmo.tool.rotate", "rotate"],
              ["scale", "R", "gizmo.tool.scale", "scale"],
              ["rect", "T", "gizmo.tool.rect", "rect"],
            ] as const
          ).map(([id, key, label, icon]) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={tool === id}
              title={`${t(label)} (${key})`}
              aria-label={t(label)}
              className={tool === id ? styles.gizmoToolOn : styles.gizmoTool}
              onClick={() => setTool(id)}
            >
              <Icon name={icon} size={16} />
            </button>
          ))}
          {/* Pivot/Center（Z）・Global/Local（X）。Unity の道具の右の2つのボタンと同じ */}
          <button
            type="button"
            className={styles.gizmoToggle}
            title={`${t(view.pivotCenter ? "gizmo.center" : "gizmo.pivot")} (Z)`}
            aria-label={t(view.pivotCenter ? "gizmo.center" : "gizmo.pivot")}
            onClick={() => setView({ ...view, pivotCenter: !view.pivotCenter })}
          >
            <span className={styles.gizmoToolText}>{view.pivotCenter ? "Center" : "Pivot"}</span>
          </button>
          <button
            type="button"
            className={styles.gizmoToggle}
            title={`${t(view.globalSpace ? "gizmo.global" : "gizmo.local")} (X)`}
            aria-label={t(view.globalSpace ? "gizmo.global" : "gizmo.local")}
            onClick={() => setView({ ...view, globalSpace: !view.globalSpace })}
          >
            <span className={styles.gizmoToolText}>{view.globalSpace ? "Global" : "Local"}</span>
          </button>
        </span>
        {/* 映し方（ストリーム / 1枚ずつ）は設定で選ぶ。1枚ずつのときだけ手で撮るボタンを出す */}
        {mode === "snapshot" && (
          <button
            type="button"
            className={styles.previewIconButton}
            title={capturing ? t("preview.capturing") : t("preview.capture")}
            aria-label={capturing ? t("preview.capturing") : t("preview.capture")}
            onClick={() => capture(selectedScene || undefined)}
            disabled={capturing}
          >
            <Icon name="camera" size={16} />
          </button>
        )}
        {/* 表示（Unity の Scene ビューの上の描き方・グリッド・空・スナップ） */}
        <span className={styles.sceneViewMenuHost} ref={viewMenuRef}>
          <button
            type="button"
            className={viewFlags !== sceneViewFlags(DEFAULT_SCENE_VIEW) || view.snap ? styles.gizmoToolOn : styles.previewIconButton}
            title={t("sceneView.title")}
            aria-label={t("sceneView.title")}
            aria-expanded={viewMenu}
            onClick={() => setViewMenu((v) => !v)}
          >
            <Icon name="layers" size={16} />
          </button>
          {viewMenu && (
            <div ref={fitBelow} className={styles.sceneViewMenu} role="dialog" aria-label={t("sceneView.title")}>
              <div role="radiogroup" aria-label={t("sceneView.draw")} className={styles.sceneViewGroup}>
                <span className={styles.muted}>{t("sceneView.draw")}</span>
                {(["shaded", "wire", "shadedWire"] as SceneDrawMode[]).map((m) => (
                  <label key={m} className={styles.toggleLabel}>
                    <input
                      type="radio"
                      name="scene-draw-mode"
                      checked={view.drawMode === m}
                      onChange={() => setView({ ...view, drawMode: m })}
                    />
                    {t(`sceneView.draw.${m}` as MessageKey)}
                  </label>
                ))}
              </div>
              <div role="radiogroup" aria-label={t("sceneView.gizmos")} className={styles.sceneViewGroup}>
                <span className={styles.muted}>{t("sceneView.gizmos")}</span>
                {(["selected", "all", "off"] as SceneGizmoMode[]).map((m) => (
                  <label key={m} className={styles.toggleLabel}>
                    <input
                      type="radio"
                      name="scene-gizmo-mode"
                      checked={view.gizmos === m}
                      onChange={() => setView({ ...view, gizmos: m })}
                    />
                    {t(`sceneView.gizmos.${m}` as MessageKey)}
                  </label>
                ))}
              </div>
              <div className={styles.sceneViewGroup}>
                <label className={styles.toggleLabel}>
                  <input type="checkbox" checked={view.grid} onChange={(e) => setView({ ...view, grid: e.target.checked })} />
                  {t("sceneView.grid")}
                </label>
                <label className={styles.toggleLabel}>
                  <input type="checkbox" checked={view.skybox} onChange={(e) => setView({ ...view, skybox: e.target.checked })} />
                  {t("sceneView.skybox")}
                </label>
              </div>
              <div className={styles.sceneViewGroup}>
                <label className={styles.toggleLabel}>
                  <input type="checkbox" checked={view.snap} onChange={(e) => setView({ ...view, snap: e.target.checked })} />
                  {t("sceneView.snap")}
                </label>
                {(
                  [
                    ["snapMove", "sceneView.snap_move"],
                    ["snapRotate", "sceneView.snap_rotate"],
                    ["snapScale", "sceneView.snap_scale"],
                  ] as const
                ).map(([k, label]) => (
                  <label key={k} className={styles.sceneViewNumber}>
                    <span>{t(label)}</span>
                    <input
                      type="number"
                      className={styles.field}
                      min={0}
                      step="any"
                      defaultValue={view[k]}
                      onBlur={(e) => {
                        const n = Number(e.target.value);
                        if (Number.isFinite(n) && n > 0) setView({ ...view, [k]: n });
                        else e.target.value = String(view[k]);
                      }}
                    />
                  </label>
                ))}
                <span className={styles.muted}>{t("sceneView.snap_hint")}</span>
              </div>
            </div>
          )}
        </span>
        {moved && (
          <button
            type="button"
            className={styles.previewIconButton}
            title={t("preview.frame_content")}
            aria-label={t("preview.frame_content")}
            onClick={() => {
              // 自動で決まった視点が分かっていれば、すぐそれに戻す（視点が無い間を作らない）。
              // 分からなければ視点を捨て、次の1枚でUnityが自動フレーミングし直す
              commitPose(autoPose);
              clearFocusResult(); // 全体に戻したので「寄せています」を消す
              if (!streaming) capture(selectedScene || undefined);
            }}
          >
            <Icon name="frame" size={16} />
          </button>
        )}
        {selectedNode && dumpedScenePath && (
          <button
            type="button"
            className={styles.previewIconButton}
            disabled={focusing}
            title={`${t("preview.focus_selected", { name: selectedNode.name })} (F)`}
            aria-label={
              focusing
                ? t("preview.focusing_selected")
                : t("preview.focus_selected", { name: selectedNode.name })
            }
            onClick={() => focusOn({ id: selectedNode.id, name: selectedNode.name })}
          >
            <Icon name="focus" size={16} />
          </button>
        )}
      </div>

      {/* 右上の向きのギズモ（Unity と同じ。軸でその向き、真ん中で Persp / Iso） */}
      {pose && <ViewGizmo pose={pose} onSnap={snapView} onToggleOrtho={toggleOrtho} />}

      <div className={styles.previewOverlayNotes}>
      {/* 今どこに寄せているか。**視点を捨てた時点で消える**ようにしてある
          （providerの `setPose(null)` が結果ごと捨てる）ので、
          「寄せています」と出ている間は本当に寄っている */}
      {focusResult?.result?.state === "ok" && (
        <p className={styles.previewFocusNote}>
          {t("preview.focused_on", { name: focusResult.target.name })}
        </p>
      )}

      {mode === "snapshot" && (
        <label className={styles.toggleLabel}>
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          {t("preview.auto_recapture")}
        </label>
      )}

      {error ? <ErrorNotice error={error} onRetry={() => void load()} /> : null}
      {captureError ? <ErrorNotice error={captureError} /> : null}
      {pickError ? <ErrorNotice error={pickError} /> : null}
      {streamError ? (
        <ErrorNotice
          error={streamError}
          onRetry={() => {
            setStreamError(null);
            setStreaming(true);
          }}
        />
      ) : null}

      <PanelActivity running={capturing} runningLabel={t("preview.capturing_activity")} />
      </div>

      <div
        ref={viewportDropRef}
        data-asset-drop=""
        data-asset-accept={MODEL_ASSET_ACCEPT}
        className={styles.previewViewport}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onKeyDown={onKeyDown}
        onBlur={() => heldKeys.current.clear()}
        // 本家Unity寄りの操作系では右ドラッグで見回すので、
        // ブラウザのメニューが出ると操作にならない
        onContextMenu={(e) => e.preventDefault()}
        // **ブラウザは画像をドラッグ＆ドロップの対象として掴む。**
        // CSSだけでは足りない環境があるので、ここでも止める
        // （実機で確認: Macでは視点を回そうとすると画像の複製が付いてきて、
        // ドラッグ系の操作が一切できなかった）
        onDragStart={(e) => e.preventDefault()}
        tabIndex={0}
      >
        {streaming && video ? (
          // 動画は受け取り口（canvas か video）にそのまま描かれる。ここはその置き場
          <div ref={attachVideo} className={styles.previewVideoHost} />
        ) : streaming && frameUrl ? (
          // backendが返すJPEGをそのまま出すだけなのでnext/imageの最適化は不要
          // eslint-disable-next-line @next/next/no-img-element
          <img
            ref={(el) => {
              imgRef.current = el;
            }}
            onLoad={measureImg}
            className={styles.previewImage}
            src={frameUrl}
            alt={t("preview.alt")}
            draggable={false}
          />
        ) : hasImage ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            ref={(el) => {
              imgRef.current = el;
            }}
            onLoad={measureImg}
            className={styles.previewImage}
            src={previewImageUrl(cacheBust)}
            alt={t("preview.alt")}
            draggable={false}
          />
        ) : (
          !capturing && (
            <p className={styles.muted}>{t("preview.not_captured")}</p>
          )
        )}
        {/* 止まっている間だけ、細かい1枚を動画の上に重ねる（動かすと消える） */}
        {streaming && video && stillUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img className={styles.previewStill} src={stillUrl} alt="" draggable={false} />
        )}
        {streaming && !frameUrl && !video && !paused && (
          // 映像の横に並ぶと絵が縮み、文字もはみ出した。上に重ねる
          <p className={styles.previewStartingNote}>{t("preview.starting_stream")}</p>
        )}
        {/* 選んでいる物のギズモ（絵の上に重ねる） */}
        {imgBox && (
          <div
            className={styles.gizmoBox}
            style={{ left: imgBox.left, top: imgBox.top, width: imgBox.width, height: imgBox.height }}
          >
            <SceneGizmo pose={pose} width={imgBox.width} height={imgBox.height} tool={tool} snap={view} />
          </div>
        )}
        {/* 囲んで選んでいる枠（Unity の Scene ビューと同じ） */}
        {rectBox && (
          <div
            className={styles.previewRectSelect}
            style={{
              left: Math.min(rectBox.x0, rectBox.x1),
              top: Math.min(rectBox.y0, rectBox.y1),
              width: Math.abs(rectBox.x1 - rectBox.x0),
              height: Math.abs(rectBox.y1 - rectBox.y0),
            }}
          />
        )}
      </div>

      <p className={styles.previewOverlayHint}>
        {/* 指の端末では指の操作だけを短く出す（マウスの説明が2行になって絵に重なった） */}
        {coarse ? t("controls.hint.touch") : t(`controls.hint.${scheme}` as MessageKey)}
        {/* ★「　／　計測中…」と全角の空きで区切っていて、間が空きすぎて見えた。測れるまでは何も出さない（2026-11-18 の点検） */}
        {streaming && (paused || stats) && (
          <span className={styles.previewOverlayStats}>
            {paused
              ? t("preview.paused")
              : // ★止まっていると絵を送らないので 0fps になり、配信が止まったように見えた（2026-11-19 の点検）
                stats!.fps === 0
                ? t("preview.stats_still")
                : t("preview.stats", { fps: stats!.fps, kbps: stats!.kbps })}
          </span>
        )}
      </p>
      </div>
    </div>
  );
}
