import type { FileEntry } from "@/lib/types";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Project の種類ごとのアイコン。パネルのタブのアイコン（panels.tsx）と同じ線画にそろえる
// （16x16・線・角丸）。★絵文字は色があって見分けやすいが、ほかの画面と雰囲気が合わなかった
// ---------------------------------------------------------------------------

type FileKind =
  | "folder"
  | "prefab"
  | "scene"
  | "material"
  | "animation"
  | "model"
  | "image"
  | "script"
  | "shader"
  | "package"
  | "asset"
  | "file";

export function fileKindOf(entry: FileEntry): FileKind {
  if (entry.type === "directory") return "folder";
  const n = entry.name.toLowerCase();
  if (n.endsWith(".prefab")) return "prefab";
  if (n.endsWith(".unity")) return "scene";
  if (n.endsWith(".mat")) return "material";
  if (/\.(anim|controller|overridecontroller|mask)$/.test(n)) return "animation";
  if (/\.(fbx|obj|blend|dae)$/.test(n)) return "model";
  if (/\.(png|jpe?g|gif|webp|bmp|psd|tga|exr|hdr)$/.test(n)) return "image";
  if (/\.(cs|js|json|asmdef)$/.test(n)) return "script";
  if (/\.(shader|cginc|hlsl|shadergraph)$/.test(n)) return "shader";
  if (/\.(unitypackage|zip)$/.test(n)) return "package";
  if (n.endsWith(".asset")) return "asset";
  return "file";
}

const PATHS: Record<FileKind, React.ReactNode> = {
  // フォルダ
  folder: <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.8l1.4 1.5h4.8A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z" />,
  // 立方体（プレハブ。Unity も箱で表す）
  prefab: (
    <>
      <path d="M8 2l5.5 3v6L8 14l-5.5-3V5z" />
      <path d="M2.5 5L8 8l5.5-3M8 8v6" />
    </>
  ),
  // 枠と三角（シーン）
  scene: (
    <>
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <path d="M2 10.5l3.5-3 2.5 2 2-1.5 4 3" />
    </>
  ),
  // 球（マテリアル）
  material: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M5 6.5a3 3 0 0 1 2.5-2" />
    </>
  ),
  // 曲線（アニメーション）
  animation: (
    <>
      <path d="M2.5 12c2-0 2.5-8 5.5-8s3.5 8 5.5 8" />
      <path d="M2.5 13.5h11" />
    </>
  ),
  // 人の形（モデル）
  model: (
    <>
      <circle cx="8" cy="4" r="1.8" />
      <path d="M3.5 7.5h9M8 7.5v3M8 10.5l-2.5 3.5M8 10.5l2.5 3.5" />
    </>
  ),
  // 山と太陽（画像）
  image: (
    <>
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <circle cx="5.5" cy="6.5" r="1.2" />
      <path d="M3 12l3.5-3.5 2.5 2.5 1.5-1.5 2.5 2.5" />
    </>
  ),
  // 山かっこ（スクリプト）
  script: (
    <>
      <path d="M5.5 4.5L2.5 8l3 3.5M10.5 4.5l3 3.5-3 3.5" />
      <path d="M9 3.5l-2 9" />
    </>
  ),
  // ひし形の光（シェーダー）
  shader: (
    <>
      <path d="M8 2.5l1.6 3.9 3.9 1.6-3.9 1.6L8 13.5l-1.6-3.9L2.5 8l3.9-1.6z" />
    </>
  ),
  // 箱（パッケージ）
  package: (
    <>
      <path d="M2.5 5.5L8 3l5.5 2.5v6L8 14l-5.5-2.5z" />
      <path d="M2.5 5.5L8 8l5.5-2.5M8 8v6M5.2 4.2l5.5 2.5" />
    </>
  ),
  // 紙と欄（アセット）
  asset: (
    <>
      <path d="M4 2h5.5L12 4.5V14H4z" />
      <path d="M6 7h4M6 9.5h4M6 12h2.5" />
    </>
  ),
  // 紙（その他）
  file: (
    <>
      <path d="M4 2h5.5L12 4.5V14H4z" />
      <path d="M9.5 2v2.5H12" />
    </>
  ),
};

/** 種類のアイコン。size はピクセル。線の太さは大きさに関わらず同じに見せる */
export function FileIcon({ entry, size = 16 }: { entry: FileEntry; size?: number }) {
  const kind = fileKindOf(entry);
  const large = size > 24;
  return (
    <svg
      // 大きく出すとき（アイコン表示）は線を拡大しない（.fileIconLarge で non-scaling-stroke）
      className={`${kind === "folder" ? styles.fileIconFolder : styles.fileIcon} ${large ? styles.fileIconLarge : ""}`}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={large ? 1.6 : 1.3}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[kind]}
    </svg>
  );
}
