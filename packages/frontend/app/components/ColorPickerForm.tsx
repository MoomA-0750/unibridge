"use client";

import { useState } from "react";
import { useT } from "../context/LocaleContext";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// 色を選ぶ（Unity の色の欄を押したとき）。
//
// Unity の色の窓（ColorPicker）は、色の輪や R/G/B のつまみを独自に描くので、部品として拾えず
// 画面に出せなかった。色はここで選び、決めたら Unity の色の窓に渡す（Unity が元の欄へ届ける）
// ---------------------------------------------------------------------------

/** "#RRGGBBAA" / "RRGGBB" → { rgb: "#rrggbb", alpha: 0..255 } */
function parse(hex: string | null): { rgb: string; alpha: number } {
  const h = (hex ?? "").replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(h)) return { rgb: "#ffffff", alpha: 255 };
  return { rgb: `#${h.slice(0, 6).toLowerCase()}`, alpha: h.length === 8 ? parseInt(h.slice(6, 8), 16) : 255 };
}

const hex2 = (n: number) => Math.round(n).toString(16).padStart(2, "0");

export function ColorPickerForm({
  initial,
  disabled,
  onApply,
  onCancel,
}: {
  /** 今の色（"#RRGGBBAA"）。分からなければ白 */
  initial: string | null;
  disabled: boolean;
  /** 決めた色（"RRGGBBAA"） */
  onApply: (rgba: string) => void;
  onCancel: () => void;
}) {
  const t = useT();
  const start = parse(initial);
  const [rgb, setRgb] = useState(start.rgb);
  const [alpha, setAlpha] = useState(start.alpha);
  const [hexDraft, setHexDraft] = useState<string | null>(null);
  const rgba = `${rgb.slice(1)}${hex2(alpha)}`.toUpperCase();
  const commitHex = (v: string) => {
    setHexDraft(null);
    const h = v.replace(/^#/, "");
    if (!/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(h)) return;
    const p = parse(h);
    setRgb(p.rgb);
    setAlpha(p.alpha);
  };
  return (
    <div className={styles.colorPickerForm}>
      <div className={styles.colorPickerPreview}>
        <span style={{ ["--swatch" as string]: `${rgb}${hex2(alpha)}` }} className={styles.colorPickerSwatch} />
      </div>
      <label className={styles.colorPickerRow}>
        <span>{t("color_picker.color")}</span>
        <input type="color" value={rgb} disabled={disabled} onChange={(e) => setRgb(e.target.value)} />
      </label>
      <label className={styles.colorPickerRow}>
        <span>{t("color_picker.alpha")}</span>
        <input
          type="range"
          min={0}
          max={255}
          value={alpha}
          disabled={disabled}
          onChange={(e) => setAlpha(Number(e.target.value))}
        />
        <span className={styles.colorPickerNumber}>{alpha}</span>
      </label>
      <label className={styles.colorPickerRow}>
        <span>{t("color_picker.hex")}</span>
        <input
          className={styles.inspectorEditInput}
          value={hexDraft ?? rgba}
          disabled={disabled}
          spellCheck={false}
          onChange={(e) => setHexDraft(e.target.value)}
          onBlur={(e) => commitHex(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") commitHex(e.currentTarget.value);
          }}
        />
      </label>
      <div className={styles.colorPickerButtons}>
        <button type="button" className={styles.uploadButton} disabled={disabled} onClick={() => onApply(rgba)}>
          {t("color_picker.apply")}
        </button>
        <button type="button" className={styles.inspectorMinorButton} disabled={disabled} onClick={onCancel}>
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}
