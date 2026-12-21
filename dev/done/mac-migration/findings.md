# Findings（linux-host（Linux）から M1 Mac への移行と、macOSでの実機検証）

## 2026-08-13

移行そのもの（rsyncでの持ち込み・移行先の調査）は別途デスクトップのメモに書いた。
ここに残すのは**Macで実際に動かして分かったこと**だけ。

移行先: MacBook（M1 / macOS 27 / arm64）。
Unity 2022.3.22f1（arm64ネイティブ）、Node v26.7.0、pnpm 11.21.0、vrc-get 1.9.2。

---

## 1. グラフィックスAPIの決め打ちを直した（これが無いとUnityが起動しない）

`-force-vulkan` / `-force-glcore` が2か所で決め打ちになっていた。
**macOSにはVulkanもOpenGLも無い**（Appleが両方サポートしていない）ので、
そのままでは常駐Unity・プレビュー・アップロードの全部が起動しない。

`unity/graphics.ts` に `graphicsApiArg(gui)` を作って集約した。
`unity/daemon.ts` と `unity/process.ts` の2か所がこれを呼ぶ。

**常駐とアップロードで別々に判断させないこと。** 片方だけ直すと
「常駐は上がるのにアップロードだけ落ちる」という切り分けの難しい壊れ方をする。

非darwinでは渡る引数が従来と完全に同じになるようにしてある
（`dev/done/phase3-multi-os-gco-verify/` で出した「`-force-vulkan`は残すべき」という
実測の結論を壊さないため）。

### macOSはGUI・バッチとも `-force-metal` で通る

Linuxでは**GUIモードだけ** `-force-glcore` に落とす必要があった
（XvfbがDRI3非対応でVulkanが上がらない。`dev/done/phase3-vrchat-upload/`）。
macOSにはこの事情が無い。**GUI・バッチのどちらも `-force-metal` 一本で動いた。**
アップロードのGUIモード（`-batchmode` 無し）も `-force-metal` で完走している。

`xvfb-run` は `os.platform() === "linux"` で分岐済みなのでMacでは素通りする。触っていない。

---

## 2. Unity Editor のパスは `.app` の中を指す

`config.ts` の非Windowsの既定が `/usr/bin/unity-editor` だったので darwin 分岐を足した。

```
/Applications/Unity/Hub/Editor/2022.3.22f1/Unity.app/Contents/MacOS/Unity
```

**`Unity.app` を直接指しても起動しない。** `Contents/MacOS/Unity` まで書く必要がある。

---

## 3. Homebrewの redis 8.10.0 はそのままでは起動しない

`brew install redis` の直後に `brew services start redis` すると、成功と表示されるのに
`brew services list` は `error` になる。`/opt/homebrew/var/log/redis.log` に理由が出ている:

```
Module ./modules/redisbloom/redisbloom.so failed to load: dlopen(...) (no such file)
Can't load module from ./modules/redisbloom/redisbloom.so: server aborting
```

**ボトルには `bin` しか入っておらず**（`ls /opt/homebrew/opt/redis/` で確認）、
`/opt/homebrew/etc/redis.conf` の末尾にある4行の `loadmodule` が解決できない。
Redisはモジュールが読めないと**起動を中断する**（警告で済ませない）。
KeepAliveで再起動を繰り返すので、ログには同じ中断が並ぶ。

unibridgeはRedisをジョブキュー（BullMQ）にしか使わないのでモジュールは要らない。
その4行をコメントアウトすれば動く。元ファイルは `redis.conf.bak-unibridge` に退避した。

---

## 4. VRChat SDKのアップロードはmacOSで通る（移行前の最大の懸念）

移行メモでは「これだけは実際に上げてみないと分からない。他の作業より先に」と
書いていた項目。**結論: 通る。**

`sample-avatar-testproj` の `Plum` を Win64 向けに新規アップロードして成功した。

| | |
|---|---|
| アバター | `avtr_00000000-0000-4000-8000-000000000000`（private） |
| バンドル | 8,736,088 bytes |
| 採番 | 1.1秒 |
| ビルド | 57.9秒 |
| 転送 | 54.7秒 |
| 合計 | **114.6秒** |

Validating → Asset Bundle ビルド → `.vrca` 生成 → ファイル転送 → 署名アップロード →
データ更新まで、macOS固有の中断は一つも無かった。

### 資格情報はマシンごと。rsyncでは移らない

`prepare` が `not_logged_in` で止まる。**GUIのUnityを開いて VRChat SDK Control Panel から
一度ログインする**必要がある。ログイン情報はEditorPrefsにもホーム直下にも
平文の痕跡が無く、SDK内部の保持になっている（探しても見つからないので探さないこと）。

ログインの前に**常駐Unityを落とすこと**。同じプロジェクトのロックファイルが競合する。

```bash
curl -X POST localhost:3001/api/projects/current/close
```

### `prepare` は `-scenePath` を明示しないと止まる

指定しないと `scene_unsaved`（開いているシーンが未保存）で失敗する。
`{"scenePath": "Assets/Scene/base 1.unity"}` のように渡す。

---

## 5. 実測した所要時間（Linux機との比較用）

| | 実測 |
|---|---|
| 常駐Unityの冷起動 | **245.9秒**（Library をゼロから作り直した回。以降は速い） |
| ListScenes（常駐経由） | 4ms |
| DumpHierarchy（常駐経由） | 917ms |
| プレビュー撮影 | 9.7秒 |
| upload prepare | 2.6秒 |
| upload execute（Win64） | 114.6秒 |
| `pnpm install`（385パッケージ） | 1分45秒 |

冷起動が245秒なのは `Library/` を移行対象から外したため（プラットフォームに紐づく
中身なので持っていっても作り直しになる）。想定内。

プレビューはlilToonのシェーダを含めて正常に描画された。Metalで真っ黒になる、
シェーダが崩れる、といった事故は無い。

---

## 6. 触らなくてよかったもの

- `PROJECTS_ROOT` に非Unityのリポジトリが同居していても問題ない。
  走査は**直下のディレクトリに `Assets/` があるか**を見るだけで、深く潜らない
  （`projects/manager.ts`）。15GBの `ghostty-reference` が隣にいても影響しない。
  Unityプロジェクト専用のディレクトリを切る必要は無かった
- READMEのトラブルシュートにある `ps -eo pid,etime,comm` はmacOSでもそのまま動く

---

## 7. 未解決・注意

- **APFSは既定で大文字小文字を区別しない。** Linuxで動いていたパスの取り違えが
  Macでは表面化せず、逆にMacで書いたものがLinuxで壊れる、という向きの事故が起こりうる。
  今回それに起因する不具合は出ていないが、今後の変更では意識すること
- ALCOM／VCC の `settings.json` はMac側に無い。リポジトリの正はvrc-get側なので実害は無いが、
  設定パネルの「リポジトリの登録先」は「見つかりません」と出る
- ~~Quest（Android）向けのアップロードは試していない~~
  → **2026-08-13に通した。下の8章**
- GUIのUnityを終わらせるとき `osascript -e 'tell application "Unity" to quit'` は効かなかった。
  Cmd+Q で普通に終了する

---

## 8. Quest（Android）もmacOSで通る（2026-08-13）

7章で「試していない」と残していた最後の項目。**結論: 通る。**

`sample-avatar-testproj` の `Plum`（`avtr_1ec59523…`、使い捨て）を Android 向けに
上書きして成功した。Quest対応マテリアルは2026-08-02のLinux検証で作ったものが
そのまま使えた（`dev/done/quest-android/findings.md` 5章の対応表で貼り直す）。

| | 実測 |
|---|---|
| ビルド | 27.5秒 |
| 転送 | 98.5秒 |
| 合計 | **126.8秒** |
| バンドル | 8,879,236 bytes（version 3） |

Linux機（ビルド22.6秒・合計41.2秒）と比べて転送が長いが、これは回線の差。
**ビルド自体はLinuxと同程度**で、Apple Silicon固有の遅さは出ていない。

### ビルドターゲットの切り替えは初回だけ（Linuxと同じ）

`prepare` に `buildTarget` を付けるだけで測れる（**読み取りだけ。VRChat側に
何も作らない**）。

| | 実測 |
|---|---|
| Android 初回（切り替え発生） | **59.7秒**（Unity側の処理は8.0秒） |
| Android 2回目 | 19.2秒 |

初回の上乗せは**約+57秒**で、Linuxの+65.8秒とほぼ同じ。
D7「アップロード後にアクティブターゲットを戻さない」はmacOSでもそのままでよい。

### Androidモジュールの同梱JDKはx86_64（Rosetta必須）

```
PlaybackEngines/AndroidPlayer/OpenJDK/bin/java  Mach-O 64-bit executable x86_64
Unity.app/Contents/MacOS/Unity                  Mach-O 64-bit executable arm64
```

Rosetta 2 が入っていれば動く（このMacでは `java -version` が通った）。
**ただしアバターのアップロードはAssetBundleを焼くだけでAPKを組まないので、
この経路でJDKが要るところまでは行っていない。** 「Rosettaが無いと
Quest向けアップロードができない」とまでは今回の実測では言えない。
NDKのclangは universal（arm64を含む）。

### Modular AvatarのHarmonyパッチはApple Siliconで当たらない

Unityの起動ごとに出る:

```
Exception: mprotect returned EACCES
  at MonoMod.RuntimeDetour.Platforms.DetourNativeMonoPosixPlatform.SetMemPerms
  at nadena.dev.modular_avatar.core.editor.HarmonyPatches.VRCSDKBuildInitiationHook.Patch
```

Apple SiliconはW^Xを強制するので、MonoMod／Harmonyの実行時パッチが書き込み権限を
取れない。**検証に使ったアバターには影響しない**（prefabのスクリプトを全部辿ったら
PhysBone・Constraint・VRCSDK3Aだけで、Modular Avatarのコンポーネントは無かった）。
PC向けアップロードが成功しているのも同じ理由。
**MAを使うアバターをMacで扱うときは、ここが効く可能性がある。**

### `Plugins: Couldn't open …/AudioPluginOculusSpatializer.bundle`

毎回9行出るが、VRChat SDK同梱のオーディオプラグインのネイティブバンドルの話で、
アップロードには影響していない（成功した実行でも同じ行が出る）。
