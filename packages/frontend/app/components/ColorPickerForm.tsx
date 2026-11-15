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

/**
 * Unity が返した今の色（"r,g,b,a"。HDR は 1 を超える）を、0〜1 の色と明るさ（2 の何乗倍か）に分ける
 * （Unity の HDR の色の窓と同じ分け方。いちばん明るい成分が 1 になるように割る）
 */
export function splitHdr(value: string | undefined): { hex: string; intensity: number } | null {
  const v = (value ?? "").split(",").map(Number);
  if (v.length !== 4 || v.some((x) => !Number.isFinite(x))) return null;
  const m = Math.max(v[0], v[1], v[2]);
  const intensity = m > 1 ? Math.log2(m) : 0;
  const k = m > 1 ? 1 / m : 1;
  const ch = (x: number) => hex2(Math.min(255, Math.max(0, x * k * 255)));
  return { hex: `#${ch(v[0])}${ch(v[1])}${ch(v[2])}${hex2(Math.min(255, Math.max(0, v[3] * 255)))}`, intensity };
}

export function ColorPickerForm({
  initial,
  disabled,
  onApply,
  onCancel,
  hdr = false,
  initialIntensity = 0,
}: {
  /** 今の色（"#RRGGBBAA"）。分からなければ白 */
  initial: string | null;
  disabled: boolean;
  /** HDR の色の欄（明るさを 1 より大きくできる。Unity の Intensity） */
  hdr?: boolean;
  initialIntensity?: number;
  /** 決めた色（"RRGGBBAA"）と、HDR のときの明るさ（2 の何乗倍か） */
  onApply: (rgba: string, intensity: number) => void;
  onCancel: () => void;
}) {
  const t = useT();
  const start = parse(initial);
  const [rgb, setRgb] = useState(start.rgb);
  const [alpha, setAlpha] = useState(start.alpha);
  const [hexDraft, setHexDraft] = useState<string | null>(null);
  const [intensity, setIntensity] = useState(Math.round(initialIntensity * 100) / 100);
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
      {hdr && (
        <label className={styles.colorPickerRow}>
          <span>{t("color_picker.intensity")}</span>
          <input
            type="range"
            min={-10}
            max={10}
            step={0.1}
            value={intensity}
            disabled={disabled}
            onChange={(e) => setIntensity(Number(e.target.value))}
          />
          <span className={styles.colorPickerNumber}>{intensity.toFixed(1)}</span>
        </label>
      )}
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
            if (e.key === "Enter" && !e.nativeEvent.isComposing) commitHex(e.currentTarget.value);
          }}
        />
      </label>
      <div className={styles.colorPickerButtons}>
        <button type="button" className={styles.uploadButton} disabled={disabled} onClick={() => onApply(rgba, hdr ? intensity : 0)}>
          {t("color_picker.apply")}
        </button>
        <button type="button" className={styles.inspectorMinorButton} disabled={disabled} onClick={onCancel}>
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}
