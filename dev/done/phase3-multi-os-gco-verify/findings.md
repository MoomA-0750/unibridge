# Findings（Phase 3「複数OS完全対応」タスク2: linux-host実機検証の作業ログ）

## 2026-07-31

前提として、タスク1（windows-host上の静的監査）が残した3つの「実機検証待ち」項目を、
**推測ではなく実際に動かして**決着させることがこのセッションの目的。

---

## 1. `-force-vulkan` + `xvfb-run` は linux-host で動く（修正不要）

タスク1の`findings.md`には「Xvfbは GPU を提供しないヘッドレスXサーバーなので、
Vulkanの初期化には lavapipe 等が必要。無ければUnity起動自体が失敗する可能性がある」
「`-force-vulkan`を外すかどうかは実機の結果を見てから判断すべき」と書かれていた。

### 実測結果: **問題なく動作した。`-force-vulkan`は残すべき。**

まず環境側の確認:

- `mesa-vulkan-drivers-26.1.4` / `vulkan-loader-1.4.341.0` が導入済みで、
  `/usr/share/vulkan/icd.d/` に **`lvp_icd`（lavapipe）を含む** ICD が揃っている
- `xvfb-run -a vulkaninfo --summary` が Xvfb 配下で正常に列挙に成功

そのうえで linux-host が列挙した物理デバイスは以下の3つ:

```
[0] "Virtio-GPU Venus (Intel(R) UHD Graphics 630 (CFL GT2))" deviceType=1 (INTEGRATED_GPU)
[1] "Virtio-GPU Venus (llvmpipe (LLVM 19.1.7, 256 bits))"    deviceType=4 (CPU)
[2] "llvmpipe (LLVM 22.1.8, 128 bits)"                       deviceType=4 (CPU)
```

linux-hostはQEMU-KVM仮想マシンだが、**virtio-gpu の Venus パススルーによりホストの
Intel UHD 630 が Vulkan デバイスとして見えている**。つまり「lavapipe による
ソフトウェア描画に頼るしかない」という当初の懸念自体が外れており、
ハードウェア実装が使える環境だった。

Unity 実行時のログ（`-batchmode -force-vulkan`）:

```
Forcing GfxDevice: Vulkan
[vulkan] LoadVulkanLibrary libvulkan.so.1
[Vulkan init] Physical Device [0]: "Virtio-GPU Venus (Intel(R) UHD Graphics 630 (CFL GT2))"
[Vulkan init] Selected physical device 0x...     ← ソフトウェアではなく[0]を選択
...
Exiting batchmode successfully now!
```

C#側から見た値も確認した（`SystemInfo`）:

```
UNIBRIDGE_SMOKE_OK graphics=Vulkan name=Virtio-GPU Venus (Intel(R) UHD Graphics 630 (CFL GT2))
```

`-executeMethod` の実行、終了コード0、`Exiting batchmode successfully now!` まで
すべて正常。**`-nographics`への切り替えも lavapipe の追加インストールも不要**。

### 副次的に判明: Unityライセンス未アクティベートでもバッチモードは通る

ログには毎回以下が出るが、実行自体は完走する:

```
[Licensing::Client] Error: Code 500 ... No ULF license found.
Pro License: NO
```

linux-hostではUnityのライセンス認証をしていないが、`-batchmode -executeMethod`は
問題なく動作した。ログにこのエラーが出ていても**異常ではない**ので、
今後linux-hostでログを見る際に誤診断しないよう記録しておく。

---

## 2. ALCOM/VCC設定ファイルのパスは推測どおりだった（修正不要）

タスク1は`.NET`の`SpecialFolder.LocalApplicationData`のLinux解決先からの類推で
`$XDG_DATA_HOME`（既定`~/.local/share`）配下を第1候補に追加していたが、未検証だった。

`vrc-get repo add` を実行させて実際に設定ファイルを書かせ、パスを特定した:

```
/home/example-user/.local/share/VRChatCreatorCompanion/settings.json
/home/example-user/.local/share/VRChatCreatorCompanion/Repos/dev.nadena.vpm.json
/home/example-user/.local/share/VRChatCreatorCompanion/vrc-get/vcc-settings-backup.json
```

**`findAlcomSettingsPath()`の第1候補と完全に一致**。タスク1の推測は正しかった。

JSONの構造も`AlcomSettings`型の期待どおり（`userRepos[]`に`name`/`localPath`/`url`/`id`）:

```json
"userRepos": [
  {
    "localPath": "/home/example-user/.local/share/VRChatCreatorCompanion/Repos/dev.nadena.vpm.json",
    "name": "bd_",
    "url": "https://vpm.nadena.dev/vpm.json",
    "id": "dev.nadena.vpm",
    "headers": {}
  }
]
```

`localPath`が実在するファイルを指しているので、「localPathがあればネットワーク取得より
優先する」という最適化も Linux でそのまま効く。

backend経由でも end-to-end で確認済み（`GET /api/vpm/registries`）:

```json
"vccRepos":[{"name":"bd_","url":"https://vpm.nadena.dev/vpm.json","builtin":false,
             "localPath":"/home/example-user/.local/share/VRChatCreatorCompanion/Repos/dev.nadena.vpm.json"}]
```

**注意**: この検証のため linux-host の ALCOM 設定に `bd_`(https://vpm.nadena.dev/vpm.json) を
1件追加した状態のまま残してある（実用上も有用なので削除していない）。

---

## 3. `vrc-get`のPATH解決はそのまま機能する（修正不要）

linux-hostには cargo が無かったため、Rustツールチェーンを入れずに
**GitHub Releases の musl 静的ビルド**を`~/.local/bin/vrc-get`に配置した
（`x86_64-unknown-linux-musl-vrc-get`、v1.9.2 = windows-hostと同一バージョン）。

`findVrcget()`は「①PATH上の`vrc-get`/`vrc-get.exe` → ②`~/.cargo/bin/vrc-get`」の順で
探す実装。`~/.local/bin`はFedoraの標準ログインPATHに含まれるため、**①で解決される**:

```
resolved via PATH branch: vrc-get -> vrc-get 1.9.2
```

backend経由でも確認（`GET /api/vpm/status` → `{"engine":"vrc-get",...}`）。
②の`~/.cargo/bin`フォールバックは今回使われていないが、コード変更は不要。

---

## 4. EXDEV修正は linux-host で「実際に必要」だった（タスク1の修正が正しかったことの確認）

タスク1は`routes/files.ts`のチャンクアップロード完了処理に EXDEV フォールバックを
入れていたが、これは「Linuxでは/tmpが別マウントであることが多い」という一般論に
基づく予防的修正だった。linux-hostで実際にどうかを確認した:

```
/tmp   → tmpfs        (device id 41)
/home  → btrfs /dev/vda3 (device id 34)
```

**別ファイルシステム**。`uploadsTempDir`の既定は`os.tmpdir()/unibridge/uploads` = `/tmp/...`、
`PROJECTS_ROOT`は`/home/...`なので、両者をまたぐ`renameSync`は必ず失敗する。
実際に再現させた:

```
rename threw code = EXDEV
fallback OK, bytes = [137, 80, 78, 71, 1, 2, 3]   ← copyFileSync+unlinkSync でバイト列も保持
```

つまり**この修正が無ければ linux-host では全てのチャンクアップロードが失敗していた**。
タスク1の予防的修正は結果的に必須の修正だった。

---

## 5. backend の end-to-end 動作確認（Linux）

Redis(podman) + backend(tsx watch) を起動し、実APIを叩いて確認した。

| 確認内容 | 結果 |
|---|---|
| backend起動・Redis接続 | ✅ `[Server] listening on http://localhost:3001` / `[Redis] connected` |
| `GET /api/projects` | ✅ `gco-testproj`のみ検出。`Assets/`を持たない`unibridge`・`Obsidian-vault`は正しく除外 |
| `PUT /api/projects/current` | ✅ 選択できる |
| 未選択時のエラー応答 | ✅ 構造化されたJSON（`{"error":"プロジェクトが開かれていません…"}`）。opaqueな500ではない |
| `GET /api/scenes`（FSスキャン） | ✅ `Assets/Scenes/TestScene.unity`を検出 |
| `POST /api/jobs`（screenshot） | ✅ 完走、PNG出力 |
| `POST /api/jobs`（hierarchy-dump）＋`GET /api/hierarchy` | ✅ GlobalObjectId・ネストした子・コンポーネント一覧すべて正しく取得 |
| `GET /api/vpm/status` | ✅ `{"engine":"vrc-get",...}` |
| `GET /api/vpm/registries` | ✅ builtin 2件 + ALCOM由来1件 |

### スクリーンショットは実際に描画されている

Xvfb配下でも黒画面にならず、空のグラデーション・地面・オブジェクトの陰影・
奥行きが正しく描画された。Phase 1タスク5で実装した**自動フレーミングも機能しており、
対象がフレームの大部分を占めている**。

### Windows固有だった「ウォッチャーロック」は Linux では起きない

Phase 1タスク3で発見された「vrc-get実行中にWindowsで`Access is denied`になる」
「Unity実行中にEBUSYのログノイズが出る」現象について、linux-hostのbackendログを検索したところ
`EBUSY`/`EACCES`/`Access is denied`の出現は**0件**だった。
`withWatcherPaused()`は Windows のために必要な措置であり、Linuxでは不要（が、
あっても害は無い）ということが確認できた。

---

## 6. 追いかけた見かけ上の異常: オブジェクトが真っ黒に描画された

最初のスクリーンショットで、空と地面は正常なのに **Body/Head だけが真っ黒な
シルエット**で描画された。Vulkan/Xvfb のライティング欠陥＝実アバターのプレビューが
使い物にならない、という可能性があるため切り分けた。

シーンの状態をダンプすると異常なし:

```
PROBE ambientMode=Skybox ambientLight=RGBA(0.212,0.227,0.259,1) ambientIntensity=1 skybox=Default-Skybox
PROBE light=Directional intensity=1 color=RGBA(1,0.957,0.839,1) enabled=True
```

`RenderSettings.ambientMode`を`Flat`＋明るい色に変更して再撮影したところ、
**オブジェクトが正常に色付きで描画された**。

### 結論: Linux固有の描画欠陥ではない

原因は「`ambientMode=Skybox`はベイク済みGI（アンビエントプローブ）を参照するが、
`-createProject`で作ったばかりでライティングをベイクしていないプロジェクトでは
そのプローブが黒」というUnityの仕様。**Windowsでも同じ状態のプロジェクトなら
同様に黒くなる**ため、多OS対応の問題ではない。

windows-hostでの実アバター撮影（Phase 1タスク5）が正常だったのは、実プロジェクトが
ライティング情報を持っていたため。**今回の`gco-testproj`が素のプロジェクトである
ことに起因する現象**であり、コード修正は行っていない。

（将来の改善案として、`UnibridgeTools.cs`が撮影時にアンビエントが黒に近い場合は
フォールバックの環境光を当てる、という手はありうる。ただし「実プロジェクトの
見た目を忠実に写す」という現在の方針を変えることになるので、今回は見送り。）

---

---

## 7. 実アバタープロジェクトでの追加検証（セッション後半、ユーザーがlinux-hostにクローン後）

ユーザーが linux-host に実アバタープロジェクト `sample-avatar`（windows-host の `phase0-testproj` の
元になったものと同じ）をクローンしたため、windows-host と同じ流儀で
**`.git`を除いてコピー → `git init`し直した使い捨てプロジェクト**
`~/Documents/git-cloned/sample-avatar-testproj` を作成し、検証をやり直した。

- コピー後 185MB / 追跡ファイル 7069件 / `Library/`は`.gitignore`済み
- Unity 2022.3.22f1（linux-hostのEditorと一致）
- VRChat Avatars SDK 3.10.4・Modular Avatar・lilToon・FaceEmo 等 11パッケージ
- `Assets/Editor/UnibridgeTools.cs` を配置して初回コミット

### 7-1. 実アバターの描画に成功（多OS対応としては完全にクリア）

素のプロジェクトではなく**実際のVRChatアバターが正しく描画された**。
lilToonのシェーダー・テクスチャ・髪や衣装の色すべて正常で、`6.`で見た黒描画も
当然ながら発生しない（実プロジェクトはライティング情報を持っているため）。

これで「実アバターでの描画検証は未実施」という積み残しが解消され、
**`-force-vulkan` + Xvfb での実用上の描画品質に問題が無いことが確定**した。

### 7-2. Unity冷起動の実測値が取れた（Phase 0以来の積み残しを解消）

`Library/`が無い状態からの初回スクリーンショット撮影を計測:

```
submit 07:37:20 → completed 271秒後（約4分31秒）
```

Phase 0 が windows-host で記録した「初回約5分」とほぼ一致する。linux-host（仮想マシン）でも
同等の時間で完了しており、**冷起動時間に関してOS/マシン間の大きな差は無い**。

2回目以降（Library温存）の`hierarchy-dump`は**25秒以内**に完了しており、
これも Phase 0 の「2回目以降約25秒」と一致する。

### 7-3. VPM が実manifestに対して正しく動作（displayName解決も確認）

```
installed: 11  updatable: 1
UPDATE nadena.dev.ndmf  1.14.0 -> 1.14.1
```

Phase 0 で「更新可能0件という嘘を返していた」問題が、実manifestに対しても
正しく1件検出できている。

**displayName**については、当初 VRChat SDK の2つ以外がすべてパッケージIDに
フォールバックしていた。`POST /api/vpm/registries/sync-alcom` を実行したところ:

```
nadena.dev.ndmf            → "Non-Destructive Modular Framework"
nadena.dev.modular-avatar  → "Modular Avatar"
```

と解決された。**つまりコードの不具合ではなく、linux-hostにレジストリが未登録だっただけ**。
同時に、`syncAlcomRepos()`が Linux の `~/.local/share/.../settings.json` を読んで
レポジトリを取り込む経路が end-to-end で動くことも確認できた（`2.`の裏取り）。

残りがIDのままなのは lilxyzw / azukimochi / suzuryg / anatawa12 / hai-vr の
各レポジトリが linux-host に登録されていないため（windows-host には登録済みだったと思われる）。

### 7-4. Git操作も実プロジェクトで正常

`GET /api/git/local/status` がブランチ`master`・変更ファイル一覧を正しく返した
（Unityのインポートが lilToon の `CurrentRP.txt` 等を書き換えた分が検出されている）。
`GET /api/git/local/branches` も `{"name":"master","current":true,"remote":false}` と
Phase 1タスク4の remote 判定修正が効いていることを確認。

### 7-5. Inspector は実VRCSDKコンポーネントに対しても正常

アバタールート`Plum`に対する`inspector-dump`:

```
Transform: 4 props / Animator: 12 props (m_Avatar = PlumAvatar)
VRCAvatarDescriptor: 40 props (ViewPosition = (0.000, 1.095, 0.035), Animations = Male, ...)
PipelineManager: 0 props
```

Phase 2タスク2の「SerializedProperty経由の汎用ダンプはVRCSDKの型に依存せず動く」が
Linux でも成立することを確認。

---

## 8. 【新規バグ発見】Hierarchyダンプが深さ11以上で静かに切り捨てられる

**これは多OS対応の問題ではなく、Phase 2タスク1から存在していた既存の不具合**。
実アバター（深いボーン階層を持つ）で初めて露見した。

### 症状

`GET /api/hierarchy` の結果を解析すると、**深さ10（0起点）のノードだけが
`components`・`position`・`rotation`・`scale`・`children` をすべて失い、
`active`・`id`・`name` の3フィールドしか持たない**。そしてそれより深いノードは
1件も出力されない。

```
 depth   full  truncated
     0      5          0
   ...    ...        ...
     9     38          0
    10      0         36     ← 全滅
total dumped=248  full=212  truncated=36
```

切り捨てが起きるのは**深さ10ちょうどのみ**（それ以外の深さでは0件）。

実例（切り捨てられたノード）:

```
/Plum/Armature/Hips/Spine/Chest/Neck/Head/Ear_Root/Ear_L/Ear_L.001/Ear_L.002
/Plum/Armature/Hips/Spine/Chest/Neck/Head/Hair_Root/Hair_Ahoge/Hair_Ahoge.001/Hair_Ahoge.002
```

### 原因

`UnibridgeTools.DumpHierarchy` は再帰的な `GameObjectNode[] children` を
`JsonUtility.ToJson(dump, true)` でシリアライズしている(`UnibridgeTools.cs:306`)。
**Unityの`JsonUtility`にはネスト深さ10段までという制限**があり、それを超えた分は
例外もエラーも出さずに静かに落とされる。深さ10で「フィールドだけ残って中身が空」に
なっているのはこの制限の挙動と一致する。

Phase 2タスク1の findings には「`JsonUtility.ToJson`が再帰的な木構造を問題なく
シリアライズできることを実機で確認」とあるが、**浅い範囲しか確認していなかった**
ということになる。

### 影響

VRChatアバターでは髪・耳・スカート・指のボーンが深さ11を超えるのはごく普通で、
実際 `Hips/Spine/Chest/Shoulder/Arm/Forearm/Hand/Index1/Index2...` という指ボーンも
この制限に掛かる。したがって:

- Hierarchyツリーで**アバターの末端ボーンが一切表示されない**
- 深さ10のノードは名前だけ表示され、Transform値やコンポーネントが出ない
- 深さ11以深のGameObjectはInspector編集（Phase 2タスク3）・Prefab対応（タスク4）の
  対象にもできない

### 対処していない理由

多OS対応（このタスク）のスコープ外であり、**1セッション1タスクの方針に従って
今回は修正していない**。またこの規模の修正はC#側のシリアライズ方式そのものの
変更（木構造をやめてフラットな配列＋親IDで持つ、`JsonUtility`ではなく手書きの
JSON生成にする、等）を伴い、Phase 2の受け入れ条件の見直しも必要になるため、
独立したタスクとして扱うべきと判断した。**次タスクの最有力候補として申し送る。**

---

## 対応しなかったもの（意図的）

- **Hierarchyの深さ11以上の切り捨て（上記8）**: 既存バグだがスコープ外のため未修正。
  次タスク候補として申し送り
- **`docker:up`のpodman対応**: linux-hostにはdockerが無く`pnpm docker:up`は動かない。
  今回はpodmanで直接コンテナを起動して回避した。`package.json`のスクリプトを
  podman対応にする（`podman compose`へのフォールバック等）のは**多OS対応として
  検討に値するが、今回のタスク1が挙げた3項目には含まれておらず、スコープ外**と
  判断して手を付けていない。次のタスク候補として申し送る
- **frontend（Next.js）のlinux-hostでの起動確認**: backendのAPIレベルまでで、
  ブラウザからの操作確認は行っていない
- **Unity冷起動中のUI体験（SSE進捗表示）**: 冷起動の所要時間そのものは実測できたが
  （4分31秒）、その間ブラウザUIがどう見えるかは未確認（frontend未起動のため）
