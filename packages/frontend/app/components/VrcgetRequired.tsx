"use client";

import { useState } from "react";
import { recheckVrcget } from "@/lib/api";
import { notifyRegistriesChanged } from "@/lib/events";
import styles from "../ui.module.css";

/**
 * vrc-getが入っていないことと、その入れ方。
 *
 * **vrc-getはunibridgeの前提条件**（2026-08-12にユーザーが決定）。
 * パッケージの解決もリポジトリの登録先もvrc-get側にしかないので、
 * 無い時にunibridgeが代わりを務めると「登録できたのに効かない」
 * 「更新可能◯件が別物の数字」といった、嘘の表示しか作れない。
 * 代わりを務めずに、**入れ方と、入れたあとの確かめ方**を出す。
 *
 * 探索結果はbackendがプロセス内に握っているため、入れただけでは変わらない。
 * 「再確認」でbackendに探し直させる（再起動を強いない）。
 */
export function VrcgetRequired({
  /** 再確認で見つかった時に呼ぶ（呼び出し元が読み直す） */
  onFound,
}: {
  onFound: () => void;
}) {
  const [busy, setBusy] = useState(false);
  /** 押した結果。押しても何も変わらないと「効いていない」と読めてしまう */
  const [stillMissing, setStillMissing] = useState(false);

  const recheck = async () => {
    setBusy(true);
    setStillMissing(false);
    try {
      const res = await recheckVrcget();
      if (res.vrcget.available) {
        onFound();
        // **この案内は複数のパネルに同時に出ている。** 片方で押したら
        // もう片方も直す（実機で確認: 設定パネルで見つけてもVPMパネルは
        // 案内を出したままだった）
        notifyRegistriesChanged();
      } else {
        setStillMissing(true);
      }
    } catch {
      setStillMissing(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.settingsWarn}>
      <p className={styles.vrcgetRequiredTitle}>vrc-getが見つかりません</p>
      <p>
        パッケージの一覧・更新・インストールと、VPMリポジトリの登録は、
        すべてvrc-getを通して行っています。unibridgeだけでは代わりができないため、
        この画面はvrc-getを入れるまで動きません。
      </p>
      <p>次のどちらかで入れてください。</p>
      <ul className={styles.vrcgetRequiredList}>
        <li>
          <code className={styles.settingsPath}>cargo install vrc-get</code>
        </li>
        <li>
          <a
            className={styles.fileDownloadLink}
            href="https://github.com/vrc-get/vrc-get/releases"
            target="_blank"
            rel="noreferrer"
          >
            GitHub Releases
          </a>
          {" のバイナリを PATH（または "}
          <code className={styles.settingsPath}>~/.cargo/bin/</code>
          ）に置く
        </li>
      </ul>
      <p>
        ALCOM／VCCで登録済みのリポジトリは、vrc-getを入れればそのまま使えます
        （設定ファイルを共有しています）。
      </p>
      <div className={styles.vrcgetRequiredActions}>
        <button
          type="button"
          className={styles.uploadButton}
          onClick={() => void recheck()}
          disabled={busy}
        >
          {busy ? "確認中…" : "入れたので再確認"}
        </button>
        {stillMissing && (
          <span>
            まだ見つかりません。backendを動かしているマシンのPATHに入っているか確認してください
            （スマホから見ている場合、入れる先はスマホではなくbackendのマシンです）。
          </span>
        )}
      </div>
    </div>
  );
}
