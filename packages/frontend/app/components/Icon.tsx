// ---------------------------------------------------------------------------
// 小さなアイコン（線の SVG）。矢印・三角・× などの記号の代わりに使う。
//
// 記号は字体によって形・太さ・位置がばらばらで（スマホの字体には ⌨ が無く四角になった）、
// 文字と並べたときに上下がずれる。アイコンは 16 の枠に線で描き、色は文字色（currentColor）
// ---------------------------------------------------------------------------

const PATHS = {
  chevronDown: <path d="M4 6l4 4 4-4" />,
  chevronRight: <path d="M6 4l4 4-4 4" />,
  arrowLeft: <path d="M13 8H3M7 4L3 8l4 4" />,
  arrowRight: <path d="M3 8h10M9 4l4 4-4 4" />,
  arrowUp: <path d="M8 13V3M4 7l4-4 4 4" />,
  arrowDown: <path d="M8 3v10M4 9l4 4 4-4" />,
  reload: (
    <>
      <path d="M13 8a5 5 0 1 1-1.6-3.7" />
      <path d="M13 2.5v3h-3" />
    </>
  ),
  close: <path d="M4 4l8 8M12 4l-8 8" />,
  check: <path d="M3.5 8.5l3 3 6-7" />,
  more: (
    <>
      <circle cx="8" cy="3.5" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="8" cy="12.5" r="0.9" fill="currentColor" stroke="none" />
    </>
  ),
  plus: <path d="M8 3v10M3 8h10" />,
  // 送る（Enter の形）・止める（四角）。Claude パネルの入力欄
  enter: <path d="M13 3.5v4.5a2 2 0 0 1-2 2H3.5M6.5 7l-3 3 3 3" />,
  stop: <rect x="4.5" y="4.5" width="7" height="7" rx="1.2" fill="currentColor" stroke="none" />,
  menu: <path d="M2.5 4h11M2.5 8h11M2.5 12h11" />,
  dash: <path d="M4 8h8" />,
  dots: (
    <>
      <circle cx="3.5" cy="8" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="12.5" cy="8" r="0.9" fill="currentColor" stroke="none" />
    </>
  ),
  keyboard: (
    <>
      <rect x="1.5" y="4" width="13" height="8" rx="1.5" />
      <path d="M4 6.5h.01M6.5 6.5h.01M9 6.5h.01M11.5 6.5h.01M5 9.5h6" />
    </>
  ),
  alert: (
    <>
      <path d="M8 2.5l6 10.5H2z" />
      <path d="M8 7v2.5M8 11.3h.01" />
    </>
  ),
  info: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 7.3v3.7M8 5h.01" />
    </>
  ),
  download: <path d="M8 2.5v8M4.5 7L8 10.5 11.5 7M3 13.5h10" />,
  external: <path d="M6 3.5H3.5v9h9V10M9 3h4v4M13 3L7.5 8.5" />,
  backspace: (
    <>
      <path d="M5.5 3.5h8v9h-8L2 8z" />
      <path d="M8 6.5l3 3M11 6.5l-3 3" />
    </>
  ),
  /** 物を入れる欄の選ぶ印（Unity の ◉） */
  target: (
    <>
      <circle cx="8" cy="8" r="5" />
      <circle cx="8" cy="8" r="1.8" fill="currentColor" stroke="none" />
    </>
  ),
  /** Scene の道具: 視点（Unity の手） */
  hand: (
    <path d="M5.5 8.5V4.2a1 1 0 0 1 2 0V7.5M7.5 7V3a1 1 0 0 1 2 0v4M9.5 7V3.8a1 1 0 0 1 2 0v3.7M11.5 7a1 1 0 0 1 2 0v2.5a5 5 0 0 1-5 5h-.3a4.2 4.2 0 0 1-3.4-1.7L2.6 9.9a1 1 0 0 1 1.6-1.2l1.3 1.3" />
  ),
  /** Scene の道具: 移動（四方の矢印） */
  move: <path d="M8 2v12M2 8h12M6.2 3.8L8 2l1.8 1.8M6.2 12.2L8 14l1.8-1.8M3.8 6.2L2 8l1.8 1.8M12.2 6.2L14 8l-1.8 1.8" />,
  /** Scene の道具: 回転（回る矢印2つ） */
  rotate: (
    <>
      <path d="M13 8a5 5 0 0 1-8.7 3.4M3 8a5 5 0 0 1 8.7-3.4" />
      <path d="M11.9 2.2v2.6H9.3M4.1 13.8v-2.6h2.6" />
    </>
  ),
  /** Scene の道具: 拡大（Unity の箱つきの線） */
  scale: (
    <>
      <path d="M4.5 11.5l6-6" />
      <rect x="10" y="2.5" width="3.5" height="3.5" />
      <rect x="2.5" y="10" width="3.5" height="3.5" />
    </>
  ),
  /** 全体が収まるように引く（四隅） */
  frame: <path d="M2.5 5.5v-3h3M10.5 2.5h3v3M13.5 10.5v3h-3M5.5 13.5h-3v-3" />,
  /** Scene の道具: 矩形（四角と四隅の点） */
  rect: (
    <>
      <rect x="3" y="4" width="10" height="8" />
      <circle cx="3" cy="4" r="1.2" />
      <circle cx="13" cy="4" r="1.2" />
      <circle cx="3" cy="12" r="1.2" />
      <circle cx="13" cy="12" r="1.2" />
    </>
  ),
  /** 選んだ物に寄せる（四隅と真ん中） */
  focus: (
    <>
      <path d="M2.5 5.5v-3h3M10.5 2.5h3v3M13.5 10.5v3h-3M5.5 13.5h-3v-3" />
      <circle cx="8" cy="8" r="2" />
    </>
  ),
  camera: (
    <>
      <path d="M2 5.5h2.5L6 3.5h4l1.5 2H14v7H2z" />
      <circle cx="8" cy="9" r="2.2" />
    </>
  ),
  /** Hierarchy の目（Scene に見えている） */
  /** Hierarchy の行の種類: 中身の無い物（空の GameObject） */
  objectEmpty: <path d="M8 2l5 3v6l-5 3-5-3V5zM8 8v6M3 5l5 3 5-3" strokeDasharray="1.5 1.5" />,
  /** 形（メッシュ）を持つ物 */
  objectMesh: <path d="M8 2l5 3v6l-5 3-5-3V5zM8 8v6M3 5l5 3 5-3" />,
  /** 光 */
  light: (
    <>
      <circle cx="8" cy="8" r="2.5" />
      <path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1" />
    </>
  ),
  /** アバター（人） */
  person: (
    <>
      <circle cx="8" cy="5" r="2.3" />
      <path d="M3.5 13.5c.4-2.6 2.2-4 4.5-4s4.1 1.4 4.5 4" />
    </>
  ),
  /** アバターの根の行の、表情ツール（FaceEmo）を開くボタン */
  smile: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M5.8 9.6c.5.9 1.3 1.4 2.2 1.4s1.7-.5 2.2-1.4M6 6.5v.6M10 6.5v.6" />
    </>
  ),
  eye: (
    <>
      <path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z" />
      <circle cx="8" cy="8" r="2" />
    </>
  ),
  /** Hierarchy の目（Scene で隠している） */
  eyeOff: (
    <>
      <path d="M2.5 10.5C4 12 6 12.5 8 12.5c4.1 0 6.5-4.5 6.5-4.5s-.7-1.3-2-2.5M10.6 4.2A6.6 6.6 0 0 0 8 3.5C3.9 3.5 1.5 8 1.5 8s.6 1.1 1.7 2.2" />
      <path d="M2.5 13.5l11-11" />
    </>
  ),
  /** Hierarchy の押す印（Scene で押せる） */
  pointer: <path d="M4 2.5l8.5 5.2-3.7.9 2.2 4.1-1.6.8-2.1-4.1L4.5 12z" />,
  /** Hierarchy の押す印（Scene で押せない） */
  pointerOff: (
    <>
      <path d="M4 2.5l8.5 5.2-3.7.9 2.2 4.1-1.6.8-2.1-4.1L4.5 12z" />
      <path d="M2.5 13.5l11-11" />
    </>
  ),
  /** Scene の表示（重なった面） */
  layers: (
    <>
      <path d="M8 2.5l6 3-6 3-6-3z" />
      <path d="M2 8.5l6 3 6-3M2 11.5l6 3 6-3" />
    </>
  ),
  /** 編集する（鉛筆）。Collider・Bounds の範囲を編集する道具など */
  edit: <path d="M10.5 2.5l3 3-7.5 7.5H3v-3zM9 4l3 3" />,
  /** 囲んで選ぶ（点線の四角） */
  rectSelect: <path d="M2.5 2.5h2M6.5 2.5h3M11.5 2.5h2v2M13.5 6.5v3M13.5 11.5v2h-2M9.5 13.5h-3M4.5 13.5h-2v-2M2.5 9.5v-3M2.5 4.5v-2" />,
  /** 文字の大きさ（大きい A と小さい A） */
  textSize: (
    <>
      <path d="M1.5 13L5 3.5 8.5 13M2.8 9.5h4.4" />
      <path d="M9.5 13l2.5-6 2.5 6M10.3 11h3.4" />
    </>
  ),
  /** 写しを取り直す（写し＝紙に、回る矢印） */
  recapture: (
    <>
      <path d="M9.5 2.5H3.5v11h4" />
      <path d="M13.5 10a3 3 0 1 1-1-2.2M13.5 6.5v1.8h-1.8" />
    </>
  ),
  /** 映像で見る（画面と再生の三角） */
  video: (
    <>
      <rect x="1.5" y="3" width="13" height="10" rx="1.5" />
      <path d="M6.5 6v4l3.5-2z" />
    </>
  ),
  /** 読むモードで見る（開いた本） */
  book: <path d="M8 4.5C6.5 3.3 4.3 3 2 3.3v9C4.3 12 6.5 12.3 8 13.5c1.5-1.2 3.7-1.5 6-1.2v-9c-2.3-.3-4.5 0-6 1.2zM8 4.5v9" />,
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({
  name,
  size = 14,
  className,
  label,
}: {
  name: IconName;
  size?: number;
  className?: string;
  /** 読み上げる名前。無ければ飾り（aria-hidden） */
  label?: string;
}) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={{ flex: "0 0 auto", verticalAlign: "-0.15em" }}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
    >
      {PATHS[name]}
    </svg>
  );
}
