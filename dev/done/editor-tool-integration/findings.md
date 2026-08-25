# Findings — プロジェクトに入っているエディタ拡張を unibridge から使う

実測で分かったことを、区切りごとに追記していく。決定事項は `plan.md`、着手前の事実は `context.md`。

---

## F0. Unityのライセンスで一度止まった。原因はMACの紐付け（2026-08-20、解決済み）

最初の起動が **`No valid Unity Editor license found.`** で即終了した。
その後 Unity Hub が立ち上がったことで解決し、実測は完走している。記録として残す。

### 何が起きていたか

```
Legacy.MachineBinding5: License value (c0:95:6d:42:ec:5a) != Current context (86:4a:2d:a6:c1:23)
Legacy MachineBinding validation failed … Found 0 entitlements
```

- ライセンスは**期限内**（Unity Personal、`UpdateDate 2026-09-13`）。切れたのではない
- 外れていたのは**マシン紐付け**。`Legacy.MachineBinding5` に Wi-Fi の MAC が焼かれている
- `networksetup -listallhardwareports` の **en0 本来のMACは `c0:95:6d:42:ec:5a`**
  （`c0:95:6d` はAppleのOUI）。一方 `ifconfig en0` は `86:4a:2d:a6:c1:23` で、
  ローカル管理ビットの立った**ランダムMAC**＝ macOS のプライベートWi-Fiアドレス

### 直った理由（ログで確認）

| | 失敗した起動 (20:09) | 成功した起動 (20:19) |
|---|---|---|
| ライセンスクライアント | Editor同梱 `Unity.app/…/UnityLicensingClient.app` **v1.15.0** | **Unity Hub** の `Unity Hub.app/…/UnityLicensingClient_V1.app` **v1.17.4** |
| 接続 | `channel doesn't exist` → 自前で起動 | `Successfully connected` |
| 結果 | MachineBinding不一致 → `Found 0 entitlements` | `Successfully updated license` → 動いた |

**Unity Hub が動いていなかったため、Editorが同梱の古いライセンスクライアントを
自分で起動し、それが現在のランダムMACで照合して落ちていた。**
Hub側の新しいクライアントが引き継いだ後は、再発行されたライセンスが
**ハードウェア本来のMAC `c0:95:6d:42:ec:5a` に紐付いて**通っている
（`IssueDate 2026-08-20T11:20:28`、`Legacy.MachineBinding5 = c0:95:6d:42:ec:5a` を確認）。
MACはランダムのままなのに通るので、新しいクライアントはハードウェアMACを見ている。

なお「新しいクライアントの照合方法が違う」のか「Hubのトークンで再発行できた」のかは、
Hubを落とさないと切り分けられないので**断定はしていない**。実務上の結論は同じ。

### unibridge への影響（対処が要る）

- **常駐Unityは、Unity Hub が動いていないと同じ理由で上がらなくなりうる。**
  しかも「ライセンスが無い」という、機能の不具合と区別のつかない形で失敗する
- 起動失敗時に Unity のログから `Legacy MachineBinding validation failed` /
  `No valid Unity Editor license found` を拾い、
  **`unity_license_unbound` という専用のエラーコードで返す**（L0に追加済み）

## F1. D19（受け口の直列性）は**ソースだけで確定した**。Unity起動を待つ必要はなかった

`unity-editor/UnibridgeTools.cs` を読めば結論が出る。実測待ちから外してよい。

- `:3316` `daemonAcceptThread = new Thread(DaemonAcceptLoop)` — 受け口のスレッドは**1本だけ**
- `:3340` `AcceptTcpClient()` の直後、`:3348` で **`HandleDaemonClient(client)` を
  ループ内で直接呼んでいる**。クライアントごとにスレッドを立てていない
- `:3365` `client.NoDelay = true` は設定しているが、**`ReceiveTimeout` を設定していない**。
  ヘッダは `stream.Read(one, 0, 1)` の1バイトずつで `\r\n\r\n` まで読むので、
  途中で黙った接続は**無期限に待つ**

これらを重ねた結論:

> **接続してヘッダを送り切らないクライアントが1つあるだけで、常駐Unityは永久に固まる。**
> `/ping` はキューを通さず受け口のスレッドが直接答える設計（`:3410`）なので
> 「pingは軽い」は正しいが、**そもそも新しい接続をacceptできない**ので意味がない。

さらに backend 側:

- `daemon.ts:590` `ping(daemon.port, 3000)` — 3秒で見切る
- `daemon.ts:174` 失敗時は `SIGKILL`

つまり **正常に仕事をしている最中のUnityが、書き込みの途中でSIGKILLされうる**。
レビュー2体の言い分（「pingは返る」「返らない」）は**どちらも半分正しく、
合わせた結果は片方だけの想定より悪い**。D19の対処（クライアントごとにacceptを分ける）は
優先度を上げる。加えて **`ReceiveTimeout` の設定**も必要（D19に追記すべき）。

---

## F2. メニューのパスは**静的に読み出せない**。実行時列挙が唯一の手段

検証用プロジェクトにインストール済みの10パッケージの `.cs` を全走査した結果:

- `[MenuItem(...)]` 属性は **133個**
- そのうち **第1引数が文字列リテラルでないもの（const参照や連結）が60個 = 45%**

| パッケージ | 非リテラル / 総数 |
|---|---|
| nadena.dev.modular-avatar | **17 / 25 (68%)** |
| jp.lilxyzw.liltoon | 18 / 24 |
| com.anatawa12.avatar-optimizer | 13 / 17 |
| nadena.dev.ndmf | 7 / 29 |
| jp.suzuryg.face-emo | 2 / 8 |
| com.vrchat.base / avatars | 0 / 23 |

実例:

```csharp
[MenuItem(TOPLEVEL_MANUAL_BAKE_MENU_NAME, false, TOPLEVEL_MANUAL_BAKE_PRIO)]   // NDMF
[MenuItem(UnityMenuItems.GameObject_SetupOutfit, false, …)]                    // MA
[MenuItem(BASE_PATH + MERGE_SKINNED_MESH, true, PRIORITY)]                     // AAO（連結）
```

**いちばん使いたい `Tools/NDM Framework/Manual bake avatar` がまさにこれ**で、
ソースをgrepしても出てこない。ビルド時にメニュー一覧を作る案は成立しない。
`plan.md` L2 の「実行時に `TypeCache.GetMethodsWithAttribute<MenuItem>()` で列挙する」は正しい。

### 文字列リテラルだけで分かった範囲（参考。全体の55%）

- 大文字小文字だけが違うパスの組: **0組**
- validateだけあってactionが無いパス: **0件**
- 接頭辞: `Tools/` 25、`VRChat SDK/` 19、`GameObject/` 11、`Assets/` 6、`FaceEmo/` 5、
  `CONTEXT/` 3、`Window/` 3、`Help/` 1
- `CONTEXT/` の中身は `CONTEXT/Animator/…`、`CONTEXT/IConstraint/…`、
  `CONTEXT/LightLimitChangerSettings/…` の3つ。**型名で対象を絞る形**であり、
  D28（`ExecuteMenuItem` では対象を渡せない）の裏付けになる

非リテラルの45%を含めた正確な数字は、Unityが起動できてから取り直す。

---

## F3. ★D26の答え: bake結果は「次のリクエスト」で無言のうちに消える

**`tasks.md` 最優先項目の答え。プランの前提が崩れる。**

検証用プロジェクト（アバター `Plum`、NDMF 1.x + MA 1.18.1）で実測した流れと結果:

```
bake前のルート(4): Main Camera | Directional Light | nadena.dev.ndmf__Activator | Plum
Menu.GetEnabled("Tools/NDM Framework/Manual bake avatar") = True
ExecuteMenuItem(bake) = True / 所要 1670ms
bake後のルート(5): … | Plum | Plum(Clone)     ← 生成物はシーンのルートに現れる
bake後の scene.isDirty = False                 ← ★汚れたことになっていない
Assets直下に増えたもの: ZZZ_GeneratedAssets    ← ディスク側の生成物は残る

--- 次のリクエストを模す: OpenScene(同じパス, Single) ---
再オープン後のルート(4): Main Camera | Directional Light | nadena.dev.ndmf__Activator | Plum
★bake結果が残っているか: 消えた（ログ0件）
```

### 意味するところ

1. **bake自体は batchmode の常駐で普通に動く。**1.7秒。GUIもPlay Modeも要らない
2. しかし現行の `TryLoadScene`（`UnibridgeTools.cs:78-118`）は**毎リクエスト無条件に
   `EditorSceneManager.OpenScene(scenePath, Single)` を呼ぶ**。つまり
   **「bakeして、結果を見るために `DumpHierarchy` を叩く」の2手目で生成物が消える**
3. しかも **`scene.isDirty` が `False` のまま**なので、
   「未保存の変更があるから開き直すのをやめる」という判断ができない。
   Unityは警告も出さない（再オープンのログは0件）
4. ディスク側の `Assets/ZZZ_GeneratedAssets` だけが残る。
   **シーンから参照が消えた生成物が孤児として溜まっていく**

### 対処（L2の形が決まる）

- `TryLoadScene` に「**すでに同じパスが開いていれば開き直さない**」を入れるのは**必須**。
  ただし `isDirty` が当てにならないので、判定は**パスの一致だけ**で行う
- そのうえで、bake のような**シーンの状態を作るメニュー**は、
  実行〜結果の観測〜破棄までを**1リクエストの中で完結させる**のが安全。
  「実行するリクエスト」と「見るリクエスト」を分けない
- L2の戻り値に、**そのメニューがシーンに何を足したか（増えたルート名）と
  ディスクに何を書いたか（`Assets`直下の差分）を同梱する**。
  これがあれば、消える前にユーザーへ見せられる

---

## F4. `ExecuteMenuItem` の戻り値は成功を意味しない（D28）

| 呼び方 | 戻り値 | 実際 |
|---|---|---|
| 存在しないパス | `False` | エラーログ `ExecuteMenuItem failed because there is no menu named '…'` |
| 選択なしで NDMF bake | `False` | **validate は尊重される**（ログ0件、静かに拒否） |
| `CONTEXT/StateMachineBehaviour/Remove` を対象なしで | **`True`** | **何も起きていないのに true**（ログ0件） |
| bake（成功パス） | `True` | ただし**実行中に `NullReferenceException` が3件出ていても `True`** |

つまり戻り値で分かるのは「**メニュー項目を叩けたか**」だけで、
成功も、対象があったかも分からない。**D28は想定より悪い**。

- `CONTEXT/` は対象を `MenuCommand` で受け取る作りなので、`ExecuteMenuItem` からは
  対象を渡せない。**89件ある `CONTEXT/` は L2 の一覧から丸ごと除外する**
- 例外が出ても `True` なので、**実行中のログを捕まえて結果に添えるのは必須**
  （`Application.logMessageReceived` で `[Exception]` / `[Error]` を拾う）

## F5. メニューのパス照合は**大文字小文字を区別する**。MAの validate が実際に孤立している

- `ExecuteMenuItem("tools/ndm framework/manual bake avatar")` → **`False`**
  （`no menu named` のエラー）。`Menu.GetEnabled` も同様に `False`
- そのうえで、実行時列挙(421件)の中に**大文字小文字だけが違う組が1組だけ実在した**:

| パス | validate | メソッド |
|---|---|---|
| `Tools/Modular Avatar/Manual bake avatar` | False（本体） | `AvatarProcessor.ApplyToCurrentAvatar` |
| `Tools/Modular Avatar/Manual **B**ake **A**vatar` | True（検証） | `AvatarProcessor.ValidateApplyToCurrentAvatar` |

**MAのトップレベルbakeは、validateが別パス扱いになっていて効いていない。**
（`GameObject/Modular Avatar/Manual Bake Avatar` の方は正しく対になっている）
→ `Menu.GetEnabled` が `True` を返しても、**そのメニューが安全に実行できるとは限らない**。
L2は「validateの対が存在するか」も一覧に持たせ、**対が無い項目は区別して見せる**。

## F6. D3' は**逆にすべき**。MonoScript GUID は builtin に効かない

| 方式 | Component 449件のうち解決できた数 |
|---|---|
| `Type.GetType("FullName, AssemblyName")` | **449 / 449** |
| `Type.GetType(AssemblyQualifiedName)` | 449 / 449 |
| MonoScript の GUID | **209 / 449** |

GUIDが引けないのは `UnityEngine.CoreModule`(27)、`Physics2DModule`(28)、`UniTask`(67) など、
**MonoScriptアセットを持たないビルトインやDLL提供の型**。MAは 41/42 で引ける。

→ **型IDは `"FullName, AssemblyName"` を第一にし、MonoScript GUID は補助**にする
（`plan.md` D3' は「GUID優先、FullNameを第二」だった。**入れ替える**）。
なお `FindAssets("t:MonoScript")` は 4105件で13ms、全部 `GetClass()` しても34ms なので、
補助として持つこと自体の負担は無い。

### 単純名の一致は使ってはいけない（現行 `ResolveTypeByName` の危険性）

単純名が衝突している Component が **3組7件**あり、内容が悪い:

```
AvatarActivator x3  MA / AvatarOptimizer / NDMF  ← 3つのツールで同名
Activator       x2  MA / AvatarOptimizer
DropdownItem    x2  UnityEngine.UI / TextMeshPro
```

`UnibridgeTools.cs:1219` の `ResolveTypeByName` は**先勝ち**なので、
アセンブリの読み込み順しだいで別ツールの型を掴む。FullNameの衝突は0組。

## F7. `AddComponent` はどの方法でも MA の初期化を走らせない（6章A-3の答え）

`AddComponent` / `ObjectFactory.AddComponent` / `Undo.AddComponent` の**3つとも同じ**で、
`RuntimeUtil.IsResetFromInspector()` のゲートを通らない。追加直後の実値:

```
ModularAvatarMergeAnimator: "deleteAttachedAnimator":false, "matchAvatarWriteDefaults":false
```

MAの `InitSettings()` は**両方 `true` にする**（`Runtime/ModularAvatarMergeAnimator.cs:82-86`）。
つまり **Inspectorから足したものとは違う設定のコンポーネントが載る**。しかも黙って。

同様に `ModularAvatarMenuItem` は `isSaved` / `isSynced` が `true` にならず、
`PortableControl.Type` も Toggle にならない。`ModularAvatarSyncParameterSequence` は
`PrimaryPlatform` が PC にならない。

`InitSettings()` は `internal` なので外から呼べず、名指しで呼ぶのは
「ツール名を書かない」規約にも反する。**L1では「追加はできるが初期値はツールの
Inspector経由と異なりうる」ことを明示し、埋め合わせは L4 のレシピに寄せる。**

## F8. コンポーネント削除は「例外」ではなく「エラーログ＋無変化」（L1の実装形）

```
Transform:        [Error] Can't destroy Transform component of '…'. … not allowed.
RequireComponent: [Error] Can't remove AudioSource because VRCSpatialAudioSource (Script), … depends on it
```

どちらも **`DestroyImmediate` は例外を投げず、戻り値も無く、対象は残ったまま**。
→ **削除後に `GetComponent` で消えたことを必ず確認する**（`plan.md` D5' のとおり）。
拒否理由はログからしか取れないので、`logMessageReceived` で捕まえて訳して返す。

### 実装で踏む罠

**`RequireComponent` を2つ以上持つ型が24件ある。**
`GetCustomAttribute<RequireComponent>()`（単数形）は
`AmbiguousMatchException: Multiple custom attributes of the same type found` を投げる。
**必ず `GetCustomAttributes<T>()`（複数形）を使う**（プローブ自身がこれで一度落ちた）。

## F9. Prefab まわり: removed-override は素直、`componentIndex` は素直でない

- **D25**: Prefabインスタンスのコンポーネントを `DestroyImmediate(comp, true)` すると、
  拒否されずに **removed-override として記録される**（0件→1件、ログ0件）。
  `PrefabUtility.RevertRemovedComponent(...)` で戻せることも確認。既存のrevert経路に繋げられる
- **6章C-3**: Prefab**アセット**側にコンポーネントを足して並べ替えると、
  **開いているシーンのインスタンス側の並びが即座に追随する**:

  ```
  インスタンス(前): Transform, BoxCollider, Light
  アセット側で追加+上へ移動
  インスタンス(後): Transform, SphereCollider, BoxCollider, Light
  ```

  → **`componentIndex` は他の操作で無言のうちにずれる**。D24（indexを指すリクエストの
  型照合）は必須。照合に失敗したら `stale_view` で拒否する

## F10. Prefabモードでも Selection は立つ（L2の適用範囲が広がる）

```
LoadPrefabContents("…/Plum_kaihen.prefab") 成功 / scene=Plum_kaihen (isLoaded=True)
Selection.activeGameObject 読み戻し: Plum_kaihen   ← 立つ
その状態での Menu.GetEnabled(bake) = True          ← 効く
```

プレビューシーンのオブジェクトも `Selection` に入り、`Menu.GetEnabled` も正しく反応する。
**Prefabモードでもメニュー実行を提供できる**。

## F11. `Menu.GetChecked` は batchmode で**1手ずれる**（D29）

```
初期値 = False
トグル実行(戻り値True) → 直後の GetChecked = False   ← 追随していない
もう一度トグル        → GetChecked = True            ← 前回の結果が今ごろ出る
EditorApplication.Internal_CallDelayFunctions() を呼ぶ → GetChecked = True
```

NDMFは `Config.OnChange` → `EditorApplication.delayCall` 経由で `Menu.SetChecked` している。
**batchmodeでは delayCall が自動で回らない**ため、状態が1手遅れる。

→ **`Menu.GetChecked` を読む前に delayCall をポンプする**。
`Internal_CallDelayFunctions` は非公開なので、公開APIで同じことをする手段
（1フレーム進める等）を用意するか、**トグル系は「実行はできるが現在値は保証しない」**
として扱う。`plan.md` D29 に条件を追記する。

## F12. 一覧の材料（L1/L2の規模感）

| | 件数 |
|---|---|
| `TypeCache.GetTypesDerivedFrom<Component>()` | 530（abstract/generic除いて **449**）0ms |
| うち `AddComponentMenu` 属性あり | 149（**空文字が41件** = メニューに出さない指定） |
| Modular Avatar の Component | **42** |
| アセンブリ名に `Editor` を含む Component | 18（`PipelineManager` 等。シーンに付けると壊れる候補） |
| `TypeCache.GetMethodsWithAttribute<MenuItem>()` | 419メソッド / **421属性** 0ms |
| うち `validate=true` | **82**（`MenuItem.validate` は **publicフィールド**。素直に読める） |
| `UnityEditor.CoreModule` 由来 | **146** ← フィルタ必須 |
| `CONTEXT/` | **89** ← F4より除外 |
| `internal:` 始まり | 14 ← 除外 |

`MenuItem` のpublicフィールドは `menuItem` / `validate` / `priority` /
`secondaryPriority` / `editorModes`。**D27の「validateを判別できるか」は解決**。

## F13. batchmode のモーダルは固まらない。しかも**安全側に倒れる**

```
isBatchMode = True
DisplayDialog("OK"/"Cancel")  -> False (0ms)
DisplayDialogComplex(A/B/C)   -> 1     (0ms)   ← Unityの慣習では ok=0 / cancel=1 / alt=2
DisplayDialog("OK"のみ)       -> False (0ms)
```

3つとも**即座に返り**、すべて**否定側の答え**を返す。
`tasks.md` で恐れていた「無人でOKが押されて破壊的操作が自動承認される」は**起きない**。

裏返しの問題はある: **確認を求めるツールは黙って何もせずに終わる。**
`ExecuteMenuItem` は `True` を返す（F4）ので、**「成功したのに何も起きていない」**になる。
`createdAssets[]` の差分と実行中ログの併記でしか気づけない。

なお **GUIモード（L3）では本物のモーダルが出て誰も押せないので永久に止まる**はずで、
こちらは未実測。`{path, mode}` をキーに記録する必要性（D10''）は変わらない。

---

## F14. L0を実装して、実機で確かめたこと（2026-08-20）

実測で分かったことを実装に落とし、**同じUnityで動かして確かめた**。
「直したつもり」で終わらせないために、修正ごとに再現条件で試している。

### F14-1. `TryLoadScene` の開き直し防止は効いた。**ついでに120倍速くなった**

同じ `DumpHierarchy` を2回続けて投げた結果:

```
1回目: [UnibridgeTools] シーンを開きます: Assets/Scene/base 1.unity          729ms
2回目: [UnibridgeTools] シーンは既に開いています。開き直しません: ...          6ms
```

F3の穴（次のリクエストがbake結果を無言で消す）は塞がった。

**予期していなかったのは速度のほう。** これまで**すべてのリクエストが毎回
シーンを開き直していた**。常駐にした意義（25秒→0.32秒）の中に、まだ
0.7秒の無駄が残っていたことになる。判定はパス一致だけで、`isDirty` は見ない（F3）。

### F14-2. 黙った接続はもう常駐を止めない

F1の再現条件そのもの——**接続だけして何も送らないクライアント**を1本開いたまま
`/ping` を叩いた:

```
黙った接続を開いたまま ping #1: {"ok":true,"pid":61108} (18ms)
                        ping #2: {"ok":true,"pid":61108} (3ms)
                        ping #3: {"ok":true,"pid":61108} (3ms)
黙った接続の行方: 向こうから閉じられた (recv=b'')
```

対策は2枚重ねにした。接続ごとにスレッドを分ける（1本詰まっても accept は回る）のと、
ソケットに2秒のタイムアウトを置く（詰まった1本も必ず死ぬ）。
片方だけだと、前者は黙った接続が溜まり続け、後者は**タイムアウトするまでの2秒間**
やはり全体が止まる。

### F14-3. `/status` は処理中でも3msで返る

1秒かかる処理を3件同時に投げ、その最中に `/status` を叩き続けた:

```
t= 0.16s busy=True  method=RenderPreviewFrame elapsedMs=145 queued=2
t= 0.48s busy=True  method=RenderPreviewFrame elapsedMs=458 queued=2
t= 0.95s busy=True  method=RenderPreviewFrame elapsedMs=933 queued=2
t= 1.11s busy=False method=None               elapsedMs=0   queued=0
```

これで backend は「無反応」と「時間の掛かる作業中」を区別できる。
区別できないままL2（メニュー実行、5分かかりうる）に入ると、**動いているUnityを
殺す**という壊れ方をする。

### F14-4. backendの上限がUnity側より短かった（D20の実体）

コードを突き合わせて確定:

| どこ | 値 |
|---|---|
| backend `config.unityDaemon.requestTimeoutMs` | **5分** |
| Unity `UnibridgeTools.DaemonRequestTimeoutMs` | **10分** |

順序が逆だった。5分でbackendが諦め、`runViaDaemon` の catch がそれを
「通信に失敗した」と解釈し、**まだ作業中のUnityを SIGKILL してから同じ処理を
もう一度投げる**。5〜10分かかる処理は、成功しないうえに2回実行される。

backendを11分にして順序を直した。あわせて、**届いた可能性のある処理は
再試行しない**ようにした（`idempotent` が真か、`ECONNREFUSED` 等で
「届いていないことが確実」な場合だけ再試行する）。

### F14-5. `readToolsStamp` は他のスクリプトを見ていなかった（D21）

`UnibridgeTools.cs` の mtime + サイズだけを見ていた。穴は2つ:

- **`UnibridgeUpload.cs` を直しても常駐は古いまま。** 分割（`UnibridgeCatalog.cs` 等）
  すると、この穴がそのまま広がる
- **mtimeとサイズはすり抜ける。** 同じ長さの書き換え（定数値の変更）と、
  mtimeを保つコピー（`rsync -t`・`git checkout`）が重なると検知できない

`EDITOR_SCRIPTS` 全部の**内容のSHA-256**にした。スクリプトを増やしたときは
`EDITOR_SCRIPTS` に足すだけで判定が追随する。

### F14-6. 方針を守る検査は、「言及」ではなく「振る舞い」だけを見る

D18の検査スクリプトを最初に書いたとき、15件引っかかった。
うち**14件はコメントとユーザー向けヘルプ文**だった:

- 「NDMFのbakeがこの経路で消える」という、私が書いたばかりの実測コメント
- 「QuestではlilToon等のシェーダーは通らない」という、ユーザーへの案内文

どちらも消すべきではない。前者を消したらコードが読めなくなるし、後者は
具体名を出さないと役に立たない。**禁じたいのは「そのツールが在ることを前提に
動くコード」**であって、言及ではない。

検査をコメント行を見ないように直し、i18n辞書は理由付きで除外した。
残った1件は本物（`ExecuteMenuItem("Tools/NDM Framework/...")` の類）を捕まえる。
わざと違反を書いて試し、コメント行は見逃しコード行は捕まえることを確認済み。

**検査対象の語は `tool-data/known-tools.json` から読む**（D18）。
スクリプト自身にツール名を書くと、検査器が「特定ツールの知識を持つコード」に
なってしまう。ツールを足すときに触るのはデータ1箇所だけ。

---

## 残っている実測

- `[AddComponentMenu("")]` の41件が Add Component メニューに出ないことの裏取り（属性値は取れている）
- Editorアセンブリ定義のComponentをシーンに付けて保存し、再オープンで何が起きるか
- ~~`ShowModal` / `ShowModalUtility`~~ → **F22-9で解決**
- ~~**GUIモード**でのモーダルの挙動（L3の判断材料）~~ → **F22-9で解決**
- Play Mode を跨ぐ挙動

---

## F15. L1のUnity側を実装して、実機で確かめたこと（2026-08-21）

`ListComponentTypes` / `AddComponentToGameObject` / `RemoveComponentFromGameObject` と
D24の型照合を書き、**同じUnity（plum-avatar-testproj / 2022.3.22f1）で動かして確かめた**。

### F15-1. D23の列挙条件は**そのままでは使えなかった**。285件が落ちる

D23は「`[AddComponentMenu]` があり、かつパスが空でないもの」だったが、実際に走らせると

```
コンポーネント型: 388件（走査530件 / 除外142件:
  abstract=75, hidden-menu=41, editor-assembly=10, obsolete=8, generic=6, not-addable=2）
```

**一覧に出した388件のうち285件は `[AddComponentMenu]` を持っていない。**
D23の条件を素直に適用すると一覧は約103件になり、落ちるのは:

| 型 | アセンブリ | 属性 |
|---|---|---|
| `UnityEngine.BoxCollider` | `UnityEngine.PhysicsModule` | 無し |
| `UnityEngine.SkinnedMeshRenderer` | `UnityEngine.CoreModule` | 無し |
| `UnityEngine.Animator` | `UnityEngine.AnimationModule` | 無し |
| `VRC.Core.PipelineManager` | `VRCCore-Editor` | 無し |

ビルトインはC#の属性ではなく**ネイティブ側でメニューに載っている**ので属性を持たない。
→ 条件を「**中身の無いメニューパスを持つものだけ除外**」に変えた。
平坦なリスト（D1）なのでフォールバック規則の再現は「ラベル＝型名」の1行で済む。

### F15-2. 「隠せ」の書き方は1つではない。`[AddComponentMenu("")]` と `[AddComponentMenu("/")]`

空文字が38件、**`"/"` が3件**あった。後者はMAの `Activator` / `AvatarActivator` と
NDMFの `ProxyTagComponent`——どれも内部用のマーカーで、人が手で付けるものではない。
最初の実装は空文字しか見ておらず、この3件が**ラベル空欄のまま一覧に出た**。
「区切り記号と空白を取り除いて何も残らないパス」を隠す指定とみなすことで両方拾える。

### F15-3. エディタ専用アセンブリは**名前で判定してはいけない**

F12は「アセンブリ名に `Editor` を含む Component 18件」を挙げていたが、その中に
**`VRC.Core.PipelineManager @VRCCore-Editor`** が入っていた。これはBlueprint IDを持つ、
**全VRChatアバターに必ず付いているランタイムのコンポーネント**で、名前で弾くと
最重要のものが消える。

`CompilationPipeline.GetAssemblies` の Editor集合 − Player集合（＝asmdefで
エディタ専用にコンパイルされたスクリプトアセンブリ）で判定すると、
プリコンパイルDLLである `VRCCore-Editor` は掛からず、狙ったものだけが落ちた:

```
Anatawa12.AvatarOptimizer.Internal*          @ com.anatawa12.avatar-optimizer.editor  (7件)
lilToon.CoroutineHandler                     @ lilToon.Editor
nadena.dev.ndmf.AvatarBuildStateTracker      @ nadena.dev.ndmf
nadena.dev.ndmf.VRChat.ContextHolder         @ nadena.dev.ndmf.vrchat
```

D23の「AAOに実在」は正しかった。判定方法だけが違った。

### F15-4. `Reset()` は呼べる。だが**MAは呼ばれても既定値を入れない**（意図的に）

追加直後に `Reset()` を呼ぶようにした（UnityのGUIがAdd Componentでやっていることで、
`AddComponent` / `ObjectFactory.AddComponent` / `Undo.AddComponent` はどれもやらない＝F7）。
MAのコンポーネントでは `resetInvoked=True` になる。**それでも値は変わらなかった**:

```
deleteAttachedAnimator     = False      ← F7の実測値と同じ
matchAvatarWriteDefaults   = False
```

理由はMAのソースを読んで確定した:

```csharp
protected override void Reset() {
    base.Reset();
    // Init settings only when added or reset manually from the Inspector.
    // Otherwise, some plugins that add this component may break in non-playmode builds.
    if (RuntimeUtil.IsResetFromInspector()) InitSettings();
}
```

`IsResetFromInspector()` は**スタックトレースを見る**。フレーム数が1（Unityのネイティブが
直接呼んだ＝コンテキストメニューのReset）か、フレームのどれかの宣言型が
UnityのAddComponentウィンドウであるときだけ真になる。リフレクション経由の呼び出しは
どちらにも当たらない。

**これはMA側の意図的な設計**（「プラグインがこのコンポーネントを足すケースで壊れないように」）
なので、通すために偽装するのは方針違反であり、MAの意図にも反する。
`Reset()` の呼び出し自体は汎用の正しい処理なので残すが、
**`resetInvoked=True` は「既定値が入った」を意味しない**。
MA固有の既定値は、L1で編集できるようになった2つのチェックボックスを人が入れるか、
L4のレシピが受け持つ（プラン6章A-3の想定どおり）。

### F15-5. 削除の4パターンは全部意図どおりに出た（D5' / D24 / D25）

```
A. [RequireComponent] に守られた AudioSource を外す
   → ok=false  failureCode=required_by  failureBy=['VRCSpatialAudioSource']
     "Can't remove AudioSource because VRCSpatialAudioSource (Script),
      VRCSpatialAudioSource (Script) depends on it"
     （Unityは同じ名前を2回出す。重複は落としてある）
B. Transform を外す              → ok=false  failureCode=not-removable
C. 添字1に AudioSource を期待して要求（実際は Animator）
   → 拒否。"stale_view: componentIndex 1 は … のはずでしたが、現在は … です"
D. 依存している側から順に外す    → 両方 ok=true
```

`DestroyImmediate` が**例外も戻り値も返さない**（F8）ので、
実行中のログを捕まえて `ok=false + failureCode` に直している。
**断られた場合はシーンを保存しない**（何も変わっていないため）。

### F15-6. removed-override は既存の戻す経路にそのまま繋がった（D25）

```
Prefab由来の PipelineManager を外す
  → removalKind=removed-override
    sourcePrefabPath=Assets/Amatousagi/Plum/Plum.prefab
    assetId=GlobalObjectId_V1-1-f68f9d1e…-8801055366525735552-0
  → GET /api/hierarchy の removedComponents に PipelineManager が出る
  → RevertRemovedComponentInScene に同じ assetId を渡す
  → 元の添字[3]に戻った
```

コンポーネント側で同じ嘘を再発させない、というD25の要求は満たせている。

### F15-7. 【罠】`IsPartOfPrefabInstance` は**GameObjectとコンポーネントで答えが逆**

既存の `DescribeRemoval`（GameObject版）と同じ順序でコンポーネント版を書いたら、
自分で足したコンポーネントを外しても `added-override-removed` にならず
`plain` が返った。実測:

| | `IsPartOfPrefabInstance` | `IsAdded…Override` |
|---|---|---|
| 足したコンポーネント | **False** | True |
| Prefab由来のコンポーネント | True | False |
| 足したGameObject | **True** | True |

GameObjectは足したものでも `True` を返すので、`!IsPartOfPrefabInstance → plain` を
先に置く形で成立している。**コンポーネントは `False` を返すので、同じ順序だと
`added-override-removed` の分岐に永久に到達しない。**
コンポーネント版は `IsAddedComponentOverride` を先に見る形に直した。

なお GameObject 版には別の不正確さがある。Prefabインスタンスの配下に
Prefabを足してから消すと、`IsAddedGameObjectOverride=True` なのに
「ルート自身か」の特別扱いが先に効いて `plain` が返る。
ただし**どちらも「本当に消えた」を意味する**ので、
`removed-override`（アセットには残っている）を誤って出すような危険な嘘ではない。
既存の特別扱いには明示的な理由が書かれているため、**今回は変えない**。

### F15-8. `.meta` は無視できていなかった

検証中に気づいた別件。`syncEditorScripts` は `.git/info/exclude` に
`.cs` と `.cs.meta` の両方を書いているが、Unityが配布する標準の `.gitignore` には
Assets配下の `.meta` を無視対象から**外す否定パターン**が入っており、
gitの優先順位は「`.gitignore` > `.git/info/exclude`」なので**必ず負ける**。

検証用プロジェクトでは実際に `UnibridgeTools.cs.meta` と `UnibridgeUpload.cs.meta` が
**追跡済みになっていた**（この仕組みが防ぐはずだったもの）。
こちら側に直す手立てが無いので、`isTrackedByGit` が `.meta` も見るようにして
**報告だけはできる**ようにした（配置済みで中身が同じ場合も見る。
以前は初回配置時にしか報告されなかった）。

## F16. 配列とシーン内参照（D15 / D16）。**入れ子の展開が抜けていた**

### F16-1. D15とD16だけでは足りない。リストの要素が「(...)」のままだった

MA Object Toggle のリスト要素は `{ AvatarObjectReference Object, bool Active }` という
**構造体**で、`Object` の中にさらに `referencePath` / `targetObject` がある。
既存の `ExpandArrayElements` は要素そのものを1行出すだけで中には降りないため、
D15（要素の追加）とD16（参照の編集）を入れても、
**リストに `(...)` という空の行が増えるだけ**で目的は果たせない。

配列要素が構造体なら中身も出すようにした（`ExpandNested`）。実際の出力:

```
d0 m_objects                                    Generic  array=True   [1 件]
d1 m_objects.Array.data[0]                      Generic
d2 m_objects.Array.data[0].Object               Generic
d3 m_objects.Array.data[0].Object.referencePath String   editable=True
d3 m_objects.Array.data[0].Object.targetObject  ObjRef   editable=True refKind='scene'
d2 m_objects.Array.data[0].Active               Boolean  editable=True
```

階層は `depth` としてデータに持たせる（字下げを name に埋め込まない）。
終端の判定は `GetEndProperty()`——これを使わないと**隣の要素まで食い込む**。
要素数×フィールド数で膨らむため、`ArrayExpandCap` とは別に上限（600行）を持ち、
打ち切ったら親行に明示する。

### F16-2. L1の到達目標（服のON/OFFトグル）は実機で通った

```
1. MA Object Toggle を追加            → idx=4
2. m_objects に ArrayInsert           → [1 件]
3. targetObject に Costume_MaidApron  → 'Costume_MaidApron'
4. Active = false                     → 'False'
5. 2件目を足して Costume_Socks        → [2 件]
6. 参照が入っている [0] を ArrayDelete → [1 件]（Costume_Socks が残る）
7. 範囲外の削除                        → 拒否
8. 全部消す                            → [0 件]
```

### F16-3. 参照の編集値は3種類。**空文字は「外す」の意味にしない**

```
"(None)"               → 参照を外す
"GlobalObjectId_V1-…"  → シーンの中のオブジェクト
"GUID:localFileId"     → アセット
""                     → **エラー**（拒否されることを実測で確認）
```

空文字を「外す」に割り当てると、値の組み立てを間違えた経路が黙って参照を消していき、
**外したのかバグなのかを後から区別できない**。`(None)` を明示的な合図にした。

送られてきた値の種類とプロパティが受け取れる種類が食い違う場合も書かずに落とす。
Unityは型の合わない参照を**黙ってnullにする**ので、通すと
「保存できたのに参照が消えている」になる。

シーン側のidが指すのはGameObjectだが、プロパティが欲しいのは `Transform` や
特定のコンポーネントであることがある（ボーンの指定が典型）。
**画面はGameObjectを選ぶ**ので、Unity側で必要な型に落とす。

### F16-4. 配列の増減で踏んだUnityの癖

- **途中への挿入は複製**。`InsertArrayElementAtIndex(i)` はその位置の要素をコピーする
  （参照も引き継ぐ）。Unity本体の「+」と同じ挙動。空の要素が欲しければ末尾に足す
  （末尾は `arraySize` を伸ばす＝既定値の要素が増える）
- **要素が参照型だと1回の `DeleteArrayElementAtIndex` では消えない**。
  1回目は「参照をnullにする」だけで要素が減らない。減っていなければもう一度呼ぶ
- どちらも**操作後に `arraySize` を検算**して、期待どおりでなければ例外にしている
  （増減は目視で気づきにくく、静かに失敗されると一番困る）

## F17. L1を通しで確かめた（backend経由。2026-08-21）

Unity単体ではなく、**redis → backend(:3001) → BullMQ → 常駐Unity** の実際の経路で
L1の全機能を動かした。frontendはビルドが通ることまで（画面操作は未確認）。

```
 1. component-types ジョブ          → completed / 388件・除外142件
 2. add-component（MA Object Toggle）→ newComponentIndex=4 resetInvoked=True alsoAdded=[]
 3. inspector-dump                  → typeId・removable が載っている
 4. ArrayInsert（apply-edit経由）    → [1 件]、入れ子のフィールドが4行出る
 5. targetObject に Costume_MaidApron / Active=false → 反映
 6. **添字1にMA Object Toggleを期待して編集** → ジョブ failed
      reason: "The view is out of date. Reload the inspector and try again."
 7. 参照を外す "(None)"             → '(None)'
 8. ArrayDelete                     → [0 件]
 9. remove-component                → ok=true kind=added-override-removed
10. AudioSource を依存されたまま外す → **ジョブは completed、ok=false**
      failureCode=required_by  failureBy=['VRCSpatialAudioSource']
11. 後片付け                        → 元の4コンポーネントに戻る
12. 履歴                            → add-component / remove-component が型IDつきで載る
```

### F17-1. 「断られた」と「失敗した」を別の返し方にしたのが効いている

10番は**ジョブとしては成功**（`completed`）し、結果JSONに `ok=false` と理由の
コードが入る。6番は**ジョブとして失敗**し、コード付きのエラーになる。

前者は「Unityが正しく判断して断った」＝画面は理由を出せばよい。
後者は「送った指定が現物と合っていない」＝取り直しが要る。
どちらも `failed` にしていたら、画面はこの2つを区別できなかった。

### F17-2. `stale_view` はUnityの文言をまたいで伝わる

C#が `stale_view:` の前置きで例外を投げ、backendが `runUnityJobMappingStaleView`
でそれを拾って `CodedError` に直し、frontendの辞書が
「画面に出ている一覧が古くなっています…」に訳す。
**前置きの文字列はC#とTypeScriptの取り決め**なので、片方だけ変えると
黙って生のUnityエラーに戻る（両側のコメントに書いてある）。

### F17-3. 罠: 共有パッケージ（`.d.ts`）に実行時の値を置いてしまった

`packages/shared` は型だけの `.d.ts` 1本なので、`export const NONE_REFERENCE = "(None)"`
と書くと**import した瞬間に落ちる**（型検査は通る）。型だけを共有パッケージに置き、
値は `packages/frontend/lib/types.ts` に移した。

そもそも共有パッケージを作ったのは、`expectedTypeId` をzodで必須にしたとき
frontend側の `PropertyEdit` が別定義だったため、
**型検査は通ったまま実行時に400になる**状態が一瞬できたため。
二重定義がある限りこれは繰り返し起きる。

## F18. ブラウザで実際に触った（2026-08-21）

Chromeの拡張が使えなかったので、**別プロファイルのChromeをCDP付きで立てて
puppeteer-coreで操作した**（ユーザーが開いていたセッションには触らない）。
redis → backend(:3001) → Next.js(:3000) → 常駐Unity の通しで、L1のUIを全部押した。

```
Plum を選ぶ            → Transform に Remove が無く、Animator には出る（removable が効いている）
Add Component          → 388件の平坦なリスト。"Object Toggle" で1件に絞れる
                         行に「AudioSource will be added as well」（RequireComponent）
MA Object Toggle を追加 → "Added ModularAvatarObjectToggle"
+ Add element          → [1]
展開                   → [0] › Object › Reference Path / Target Object / Active が字下げ付きで出る
Target Object          → "Pick from Hierarchy" ＋ Plum/Costume_MaidApron を選ぶ
保存                   → シーンに targetObject: {fileID: 53951046} が書かれる
Remove（2段階）        → "Really remove" に変わり、2回目で外れる
```

**画面で初めて分かった不具合が4つ**あった。どれも型検査と `next build` では出ない。

### F18-1. Unityが日本語の表示文字列を組み立てていた

配列の親行が英語UIでも `[1 件]` と出た。`ExpandArrayElements` が
`$"[{size} 件／変更あり {changed}件]"` を組み立てて `value` に入れていたため。
**backendもUnity側も日本語を持たない**という方針（`api-errors.ts` 冒頭）に
真正面から反しているのに、日本語で使っている限り誰も気づかない。

Unity側は `arraySize` / `arrayChangedCount` / `arrayNotShown` の**数だけ返し**、
文言はfrontendの `arrayLabel()` が組み立てる形にした。

### F18-2. 「n shown」が入れ子のフィールドまで数えていた

要素1件のリストが `1 of 5` と出た。絞り込みバーの母数が `group.children.length`
＝**要素＋入れ子のフィールド**だったため。F16-1で入れ子を展開できるように
したことの副作用で、展開を入れるまでは children ＝ 要素だった。
`depth === 1` の行だけを数えるようにした（母数はUnityが返す `arraySize` を優先）。

### F18-3. `arraySize` を伸ばすと**末尾の要素が複製される**

テストの当て先を間違えて VRCAvatarDescriptor の `VisemeBlendShapes` に
3件足してしまい、`vrc.v_ou` が3つ増えているのを見つけた。
コードのコメントには「**既定値の要素**が増える」と書いていたが**嘘**だった。

空のリストに1件目を足すときは既定値になる（MA Object Toggleで見えていたのは
これ）。要素があるところに足すと Unity は末尾の値を複製する。
Unity本体のInspectorの「+」と同じ挙動なので**動作は変えず、コメントを直した**。

### F18-4. テストの当て先が間違っていても、画面は正しく動いていた

`+ Add element` を押しても何も起きないように見えたのは、
`textContent === "+ Add element"` で**最初に見つかったボタン**を押していて、
それが VRCAvatarDescriptor の配列だったから。
リクエストを覗いて `componentIndex: 2` が飛んでいるのに気づいた。

**「動かない」と判断する前に、何が飛んでいるかを見ること。**
このときUIは正しく動いており、直すべきものは何も無かった。

### F18-5. 残りの但し書き

- 一覧に `VRC_SdkBuilder`（`VRCSDKBase-Editor`）が出る。プリコンパイルDLLなので
  `CompilationPipeline` の判定に掛からない。**名前で弾くと `PipelineManager` が
  消える**（F15-3）ので、今はこちらの誤検出を受け入れている
- Next.jsのdevサーバーは `127.0.0.1` を dev リソースの cross-origin として弾く。
  `localhost:3000` で開く必要がある（`allowedDevOrigins` の設定でも回避できる）

---

## F19. L2のUnity側を実装して、実機で確かめたこと（2026-08-21）

`unity-editor/UnibridgeMenus.cs`（`ListMenuItems` / `RunMenuItem`）。
検証は常駐（`-batchmode -force-metal`、**backendと同じ起動の仕方**）で行った。
一度 `-nographics` でも測ったが、結果は同じで、副作用として lilToon の
`CurrentRP.txt` が `Metal` → `Null` に書き換わっただけだった（戻した）。

### F19-1. 列挙は105件。**パスを作り損ねたことを自分で検査できる**

```
走査421件 / 残り105件 / 除外316件
  editor-builtin=104  validate=82  context-menu=63  project-window=53  internal=14
GetEnabled 105件 = 4ms
```

除外の件数がD27'の数字（`CONTEXT/`89、`internal:`14、`UnityEditor.CoreModule`146）と
違うのは**判定の順番**のせい。validate → CONTEXT → internal → Assets → 本体アセンブリ
の順に落としているので、後ろの条件はすでに落ちた分を数えない。

ホットキーの剥がしは37件。実例:

```
"Assets/Create/TextMeshPro/Font Asset #%F12" -> "Assets/Create/TextMeshPro/Font Asset"
"Edit/Search All... %k"                      -> "Edit/Search All..."
"Window/General/Services %0"                 -> "Window/General/Services"
"GameObject/Create Empty Child &#n"          -> "GameObject/Create Empty Child"
"Assets/Properties... _&P"                   -> "Assets/Properties..."
```

**`...` は残す。**`ExecuteMenuItem` に渡すパスの一部なので、落とすと弾かれる。
表示名からだけ落とす。

剥がした37件はこのプロジェクトでは全部Unity本体側で、一覧に残らなかった。
つまり**剥がし規則を実行で裏取りする機会が無い**。代わりに自己検査を入れた:

> validate の対が無い項目は、Unityは常に有効として扱う。
> **にもかかわらず `Menu.GetEnabled` が false なら、Unityがそのパスを知らない**
> ＝こちらの作ったパスが間違っている。

このプロジェクトでは該当0件（＝105件すべてUnityが認識している）。
規則を壊す変更を入れれば、次の列挙で警告として出る。

### F19-2. `Selection` を立てると enabled が 89 → 103 になる（D9'の裏取り）

選択なしでは validate を持つ26件が全部落ちる。アバターを選ぶと通る。
`Tools/NDM Framework/Manual bake avatar` もここで初めて有効になる。

**`Tools/Modular Avatar/Manual bake avatar` は選択が無くても `enabled=True` のまま。**
F5のとおり validate が大文字違いのパスに孤立していて効いていない。
一覧の `hasValidate` が `false` で出るので、画面で区別できる。

### F19-3. ★F11の「1手ずれる」は**常駐では起きない**。判定材料が違った

F11は「batchmodeでは `Menu.GetChecked` が1手ずれる」と記録した。
常駐で測ったら**ずれなかった**:

| 項目 | 1回目 | 2回目 |
|---|---|---|
| `Tools/NDM Framework/Enable Previews` | before=True → after=False | before=False → after=True |
| `Tools/NDM Framework/Apply on Play`   | before=True → after=False | before=False → after=True |

同じリクエストの中で新しい値になり、後から一覧を取り直しても一致した
（3つのトグルとも元のTrueに戻っている）。

**原因はbatchmodeではなく「エディタのループが回っているか」。**
トグルは `EditorApplication.delayCall` 経由で `Menu.SetChecked` する作りが普通で、
F11が測った**一発実行**（`-executeMethod` で起動してその場で終わる）では
ループが回らないまま終わるので反映が次回に持ち越される。
常駐は `EditorApplication.update` を回し続けているのでこれが起きない。

→ D29' の「トグルは表示中の状態を保証しない」は**常駐に限れば不要**。
`checkedStateReliable` の判定を `Application.isBatchMode` から
**「常駐のリクエスト処理中か」**（`requestArgs != null`）に変えた。

### F19-4. 「呼べなかった」と「呼んだが落ちた」は別物。**最初これを取り違えた**

D8'の直呼び（`(MenuCommand)` を取るメソッド）を実装した最初の版は、
例外を捕まえたあと `returnValue` が false のままなので
`failureCode = "menu_not_executed"`（＝「実行されませんでした」）を返していた。
**嘘。**実際には呼ばれていて、処理の途中で落ちている。次にやることが違う
（前者は対象や条件を直す、後者はツール側の問題を見る）。

→ `menu_threw` を分けた。実測:

```
GameObject/Modular Avatar/Setup Outfit を Plum（＝服ではない）に対して直呼び
  invocation = method-invoke        ← contextは渡っている
  failureCode = menu_threw
  ESOErrorWindow.InitStyles () at SetupOutfit.cs:32
  ESOErrorWindow.Show (…)     at SetupOutfit.cs:47
  SetupOutfit.SetupOutfitUI (outfitRoot) at SetupOutfit.cs:141
```

**プランが予想した `ESOErrorWindow.InitStyles()` の罠を実際に踏んだ。**
ただし踏み方が予想と違う。プランは「contextが入れば失敗経路に入らないので罠も回避できる」
としていたが、contextは正しく渡っていて、**対象が条件を満たさなかったので
ツールがエラー画面を出そうとし、そこで `EditorStyles` を触って落ちた**。

つまり **context を渡しても、ツールが画面を出そうとする経路はbatchmodeで落ちる。**
落ちること自体は避けられない（相手のコード）。避けられるのは
「落ちたのに成功と報告すること」だけで、それはできている。

### F19-5. bake は L2 の形で通った。**戻り値True・例外8件・isDirty False が同時に成立する**

```
Tools/NDM Framework/Manual bake avatar（Plum選択）  2234ms
  returnValue      True     ← 成功を意味しない（F4）
  hadErrors        True     ← 例外8件
  sceneDirty       False    ← bakeしても汚れていないことになっている（F3）
  addedSceneRoots  ["Plum(Clone)"]
  createdAssets    ["Assets/ZZZ_GeneratedAssets"]
```

F3・F4が予告した3つの嘘が**同じ1回の実行の中で全部出た**。
`returnValue` だけを見ていたら「成功」と報告していた。

次のリクエストで `DumpHierarchy` を叩くと `Plum(Clone)` は**残っていた**。
`TryLoadScene` の開き直し防止（F3の対処）が効いている。

**保存はしない。**bakeの生成物をシーンに焼き付けるのは利用者の判断で、
実行しただけで永続化するものではない。代わりに「増えた」ことを結果に載せ、
ログにも「保存していない。別のシーンを開くと消える」と出す。

### F19-6. 8件のNREの正体は、スタックトレースがあって初めて分かった

メッセージはどれも `NullReferenceException: Object reference not set to an instance of an object`
で、それだけでは何も分からない。スタックトレースを添えると:

```
io.github.azukimochi.Utils..cctor () at Utils.cs:13
Rethrow as TypeInitializationException
io.github.azukimochi.Passes+Session.InitializeSession (…) at Passes.cs:110
```

**Light Limit Changer の静的初期化がbatchmodeで落ちている**（bake本体ではない）。
D28'は「`[Exception]`/`[Error]` を結果に添える」だったが、
**メッセージだけでは足りない。スタックトレースまで載せて初めて使える。**

### F19-7. 断りと失敗の切り分けは L1 と同じ形に揃えた

| 状況 | ジョブ | `ok` | コード |
|---|---|---|---|
| 選択が条件を満たさない | 完了 | false | `menu_disabled` |
| `ExecuteMenuItem` が false | 完了 | false | `menu_not_executed` |
| 呼べたが例外で落ちた | 完了 | false | `menu_threw` |
| 一覧が古い（別のメソッドを指している） | 失敗 | — | `stale_view`（例外） |
| ドメインリロードで中断 | — | false | `domain_reload`（次回起動時に記録） |

`stale_view` だけを例外にしているのは、他が「Unityが正しく答えを返した」のに対し、
これだけが**こちらの持っている情報が古い**＝画面を取り直させる必要があるため。

---

## F20. L2をbackendとfrontendまで通した（2026-08-21）

ジョブは2つ（`menu-items` / `menu-run`）、APIは `GET /api/menus/{items,run-result,outcomes}`、
画面は `Menus` パネルを1枚。backend経由の通しと、CDP付きの別プロファイルのChromeでの
画面操作の両方で確かめた。

### F20-1. メニュー実行は**履歴（history）に載せてはいけない**

最初は L1 と揃えて履歴に載せるつもりだったが、載せると害になると分かった:

- Unity側はシーンを保存しない（F19-5）。だから対象ファイルは1バイトも変わらず、
  履歴には `changed: false` の記録が並ぶ
- なのに `Assets` 側には生成物が残る。
  → **戻せないものを「戻せる」の棚に置くことになる。**無いより悪い

代わりに `menus/outcomes.ts` を作った。**巻き戻しには使わない、振る舞いの観測だけの記録**。
置き場は `<historyDir>/<projectId>/menu-outcomes.json`。

### F20-2. D10'' の `{path, mode} → outcome` は、画面に出て初めて意味が出た

記録の形:

```json
{ "path": "Tools/NDM Framework/Manual bake avatar", "mode": "batch",
  "runs": 1, "lastErrorCount": 8, "lastElapsedMs": 1825,
  "everCreatedAssets": true, "everAddedSceneRoots": true, "everEnteredPlayMode": false }
```

画面ではこれが項目の右のバッジになる（「前回はAssetsにファイルを作りました」
「前回はシーンにオブジェクトを増やしました」）。**押す前に出るのが要点。**

`ever*` は一度立ったら下ろさない。「前回は何も作らなかった」は
「作らない項目だ」を意味しない（選択や状態しだいで変わる）。
警告として使う以上、危険側に倒れたままにしておくのが正しい。

### F20-3. `stale_view` の文言が Inspector 専用だった

`error.stale_view` は「**Inspector**を取り直してください」と書いてあった。
L2で同じコードをメニューにも使うので、Inspectorを開いていない人にも
Inspectorの話をすることになる。「一覧を取り直してください」に広げた
（backendの英語・frontendの日英の3箇所）。

**共有するエラーコードに、片方の画面の名前を書いていたのが原因。**
コード自体は正しく共有できていたので、翻訳側だけ直せば済んだ。

### F20-4. 画面で見て初めて分かった不具合が2つ

**(a) 「未検証」バッジが8割の行に並んで、警告として死んでいた。**
`hasValidate === false` は105件中77件。全部の行に印を付けたら、
それは印ではなく背景になる。**読んでほしいのは「まさに今これを走らせようとしている」
瞬間だけ**なので、2段階ボタンが構えた状態のときにだけ出すように変えた。
一覧全体の注意（「うち77件は検証関数を持ちません」）は上に1度だけ出す。

**(b) 件数の span を素で並べたら、数字どうしが繋がって読めなくなった。**

```
2 / 10577 of them have no validate function (…)316 excluded
```

`2 / 105` と `77 of them…` と `316 excluded` が地続きになっている。
flexの器（`.menuMeta`）に入れて折り返させた。
**これはコードを読んでも気づけない類**で、L1のときと同じ種類の見落とし。

### F20-5. 通しで見えた形

```
Plum を選ぶ → 「一覧を作る」 → 105件（うち77件は未検証 / 316件除外）
  Tools/NDM Framework/Manual bake avatar に
  「前回はAssetsにファイルを作りました」「前回はシーンにオブジェクトを増やしました」
「実行」→「本当に実行」→ 実行結果:
  Ran it / 358ms
  3 errors during the run — Unity reported success, but that only means
                            the menu item could be invoked
  Added to the scene: Plum(Clone)
  The scene was not saved. …
  [Details] を開くと nadena.dev.ndmf.AssetSaver..ctor のスタックトレース
Hierarchy にも Plum(Clone) が出る（結果を見て自動で取り直している）
選択を Body に変えると:
  "This list was built with "Plum" selected. The current selection is "Body",
   so what it says about being clickable no longer applies. Rebuild it"
```

**この3件のエラーは自分で作った。** 前の検証で作られた `Assets/ZZZ_GeneratedAssets` を
**Unityを起動したまま**ディスクから退避したため、AssetDatabase側に食い違いが残って
`AssetSaver` が落ちた。**結果としてL2の値打ちが出た**——Unityは `true` を返しており、
スタックトレースが無ければ「成功したのに何も作られない」で終わっていた。

教訓として: 検証用プロジェクトの生成物を片付けるのは、**Unityを止めてから**。

---

## F21. bakeの生成物を「見る」ための実測（L2の残り）

### F21-1. bakeで増えたオブジェクトの `GlobalObjectId` は、**次のリクエストで引き直せる**

`Plum(Clone)` はシーンに増えただけで**まだ一度も保存されていない**オブジェクトなので、
idを持ち越せるかは自明ではなかった。実測:

```
RunMenuItem  Tools/NDM Framework/Manual bake avatar  -targetId <Plum>
  → addedSceneRoots = [{ id: "GlobalObjectId_V1-2-8486ba…-1918271957-0",
                         name: "Plum(Clone)" }]

（別のリクエスト）
DumpGameObjectDetail -targetId "GlobalObjectId_V1-2-8486ba…-1918271957-0"
  → name = Plum(Clone)
    id   = GlobalObjectId_V1-2-8486ba…-1918271957-0   （渡したものと一致）
    components = Transform / Animator / VRCAvatarDescriptor /
                 PipelineManager / NDMFAvatarRoot
```

**引き直せる。** しかも `TryLoadScene` の「同じパスなら開き直さない」（F3の対処）が
効いているので、bakeの結果はリクエストを跨いでシーンに残っている。
つまり「増えたルートのidを結果に載せる」→「後からそれを指す」が成り立つ。

ただし**保存済みオブジェクトとidの形が違う**ことには注意がいる:

| | 例 | localId |
|---|---|---|
| シーンに保存済み（`Plum`） | `…-4112424955460182655-53951043` | 64bit相当 |
| 保存されていない（`Plum(Clone)`） | `…-1918271957-0` | 32bit相当・prefab側は0 |

後者はInstanceID由来に見える。**ドメインリロードを跨いだ後も引けるかは未検証**で、
おそらく引けない（InstanceIDは振り直される）。だから「引けなかった」を
黙って全体表示に落とさず、そう言う作りにする。

### F21-2. bake後の全体フレーミングは、**手前のアバターを大きく写しすぎる**

生成物は原点ではなく **z=2.000** に置かれる（元の `Plum` は原点）。

```
Plum(Clone) の Transform: Local Position = (0.000, 0.000, 2.000)
```

**ここで予想を外した。** 「両方を収めようとしてどちらも小さく写るはず」と
書いていたが、実際に描かせたら逆だった:

| | center | halfWidth | distance | 見え方 |
|---|---|---|---|---|
| bake前（Plumだけ） | z=0.00 | 1.00 | 1.99 | ちょうどよい |
| bake後・全体 | z=1.00 | 2.00 | 2.24 | **手前のPlum(Clone)が画面いっぱい** |
| bake後・生成物に寄せる | z=2.00 | 1.00 | 1.99 | bake前と同じ大きさ |

合成バウンディングボックスは z=0〜2 に広がるので中心が z=1 に来る。
カメラは中心から `distance` だけ手前（+z側）に置かれるため **z≈3.24**。
そこから見ると `Plum(Clone)`（z=2）までは1.24しかなく、収めたかった2.24より
ずっと近い。しかも2体は同じ向きに並んでいるので、**奥の `Plum` は手前の
`Plum(Clone)` にぴったり隠れて見えない**。

つまり bake後の全体表示は「1体が大きく写っているだけ」に見えて、
実際にはどちらを見ているのかも、もう1体が居ることも分からない。
寄せると bake前とまったく同じ構図で生成物だけが写る。
**絵が実際に変わる機能**であることは変わらないが、理由は逆だった。

### F21-3. LLCのNRE 8件は、bakeのたびに**必ず**出る

F19-6で「8件全部が同じ文言のNRE」と書いたものを、スタックトレースで重複を潰したら
**種類は1つだけ**だった:

```
NullReferenceException: Object reference not set to an instance of an object
  io.github.azukimochi.Utils..cctor ()
    (at ./Packages/io.github.azukimochi.light-limit-changer/Editor/Utils.cs:13)
```

F20-5で「自分で作った3件」と書いたものとは**別物**で、こちらは
生成物を片付けた状態でも出る。batchmodeでエディタ拡張の静的初期化子が
落ちる例（`context.md` が想定していた形）そのもの。
**bakeは通っている**ので、「エラーは出たが結果は出た」を分けて見せる作りが要る、
という F4 の結論をもう一度裏付けた。

### F21-4. `-focusId` は Unity単体で通った。**引けなかったときも黙らない**

```
1. bake前・寄せない       → center=(0.00,0.72,0.00) halfWidth=1.00 distance=1.99
2. bake                   → addedSceneRoots=[{id:"…-14332474-0", name:"Plum(Clone)"}]
3. bake後・寄せない       → center=(0.00,0.72,1.00) halfWidth=2.00 distance=2.24
4. bake後・生成物に寄せる → [UnibridgePreview] focus {"state":"ok","name":"Plum(Clone)"}
                             center=(0.00,0.72,2.00) halfWidth=1.00 distance=1.99
5. 引けないidを渡す       → [Warning] 注視対象が見つかりません: …-999999999-0
                             [UnibridgePreview] focus {"state":"unresolved","name":""}
                             center=(0.00,0.72,1.00) …（全体に落ちる）
```

5番が肝。**全体に落ちること自体は正しい**（何も描かないよりよい）が、
落ちたことを `focus` 行で必ず言う。frontendはこれを見て
「寄れませんでした」と出せる。黙って全体を見せると
**「寄ったつもりで別のものを見ている」**という一番たちの悪い状態になる。

なお2番のidは前回の測定（F21-1）の `…-1918271957-0` と違う。
**同じ操作をしても常駐を立て直すと別のidになる**＝InstanceID由来という
F21-1の見立ての裏付けで、5番の経路が要るという根拠でもある。

### F21-5. 実装は「寄せる」だけ。**ツールの名前も、bakeという概念も知らない**

`-focusId <GlobalObjectId>` を受けて、その配下のRendererだけで
バウンディングボックスを組む。それだけ。呼ぶ側（メニュー実行の結果でも、
Hierarchyの選択でも）が対象を決める。

- `TryComputeContentFrame(cam, focus, …)` に注視対象を足し、
  bounds→中心・距離の計算は `ComputeFrameFromRenderers` に切り出した。
  **撮影（`CaptureScreenshot`）とストリーム（`RenderPreviewFrame`）が
  同じ関数を通る**構造は元のまま——構図がずれない
- 「見つかったが配下にRendererが無い」は**解決できなかったのと同じ扱い**にした
  （`no-renderers`）。呼ぶ側から見れば寄れていないのと変わらない
- 注視対象が効くのは**視点を計算するときだけ**。視点が渡ってきている間は
  frontendが持っているものを使う（寄せた結果の視点も1枚目で返るので、
  以後は普通の視点操作として続く）

### F21-6. ★**F3の対処が、撮影にシーンを書き換えさせるようになっていた**

寄せる機能を確かめている途中で見つけた、**こちらが作り込んだ回帰**。

L2で `TryLoadScene` に「同じパスなら開き直さない」を入れた（F3の対処）。
ところが `CaptureScreenshot` は**シーンの `Camera.main` のTransformを直接動かして**
撮っており、それが許されていたのは「毎回開き直すので巻き戻るから」だった。
その前提を消したのに、動かす側は直していなかった。

実測:

```
Main Camera（撮影前）      (0.000, 1.000, -10.000)
CaptureScreenshot          →
Main Camera（撮影後）      (0.000, 0.280,  3.955)     ← 開いたまま残る

そのあと ApplyGameObjectEdit を1回（＝SaveSceneが走る）
git diff "Assets/Scene/base 1.unity"
  -  m_LocalPosition: {x: 0, y: 1, z: -10}
  +  m_LocalPosition: {x: 0, y: 0.28013206, z: 3.9547415}
```

**ユーザーのシーンファイルに書き込まれる。** しかも撮影は自動再撮影で
編集のたびに走るので、気づく機会が無い。
`RenderPreviewFrame` の側には「シーンのカメラは絶対に使わない」と
はっきり書いてあり、理由まで書いてあった——**書いてある側は守られていて、
書かれていない側が破れた**。

**直し方: 撮影も専用カメラを通す。** 視点を渡された時の経路は元から
`RenderPreviewTexture`（`HideFlags.HideAndDontSave` の専用カメラ）を使っていて、
自動フレーミングの時だけシーンのカメラを触っていた。ここを `AutoPose` +
`RenderPreviewTexture` に寄せると、**シーンを触る経路が無くなる**うえに、
「撮った絵と流れている絵の構図が一致する」という元々の狙いも完全になる。

### F21-7. 同じ保存で、bakeの生成物も**丸ごとシーンに焼き付いていた**

上の diff は19516行増えていた。カメラは数行で、残りは全部 `Plum(Clone)` 。
メニュー実行でシーンに増えたものは、**次に何か編集して保存した時点で
シーンファイルに入る**。

これはUnity本体と同じ挙動なので**バグではない**（GUIでbakeして
Ctrl+Sしたのと同じこと）。問題なのは**画面の言い方**の方で、
L2は「シーンは保存していません。別のシーンを開くとこの結果は消えます」
とだけ出していた。消える話しかしていないので、
**「放っておけば無かったことになる」と読める**。実際には次の編集で残る。

文言に「あとで何か編集して保存すると、これはシーンに残ります」を足す。
勝手に消す方向には倒さない——生成物を黙って捨てる方が害が大きい。

### F21-8. 直したあと、同じ手順で確かめた

```
Main Camera（撮影前）              (0.000, 1.000, -10.000)
CaptureScreenshot                  →
Main Camera（撮影後）              (0.000, 1.000, -10.000)   ← 動かない
CaptureScreenshot -focusId <Plum>  →
  [UnibridgePreview] focus {"state":"ok","name":"Plum"}
  カメラを自動フレーミング（center=(0.00,0.72,0.00) distance=1.99）
Main Camera（寄せた撮影の後）      (0.000, 1.000, -10.000)   ← 動かない
git status "Assets/Scene/base 1.unity"                        ← 変更なし
```

ついでに **撮影側の `-focusId` もこれで実際に通した**。
使われない道を残すと、いつか誰かが通った時に初めて壊れているのが分かる。

### F21-9. ブラウザで通した。**画面でしか出なかった不具合が1つ**

```
Plum を選ぶ → 一覧を作る（105件） → Tools/NDM Framework/Manual bake avatar に絞る
「実行」→「本当に実行」→ 1111ms
  Ran it
  8 errors during the run — Unity reported success, but that only means
                            the menu item could be invoked
  Added to the scene: Plum(Clone)
    Plum(Clone)                                        [ Look at this ]
  The scene was not saved. Opening another scene discards this, but editing
  anything else from here saves it into the scene (…)
「Look at this」を押す
Preview タブ:
  Framed on "Plum(Clone)" — use "Frame content" to see everything again
  → 絵が Plum(Clone) に寄ったものに変わる
「Frame content」を押す
  → 「Framed on …」の行が消え、シーン全体の構図に戻る
```

**Menusパネルが横スクロールしていて、注意書きの末尾が読めなかった。**

```
The scene was not saved. Opening another scene discards this, but editing
anything else from here saves it into the scene (the generated assets stay eith▓
                                                                              ↑ ここで切れる
```

原因は `.addComponentGroup`（**短いラベル用**で `white-space: nowrap`）を
文章に使い回していたこと。F21-7で文言を長くしたことで表面化したが、
**元の文言でも同じ性質のバグ**だった。折り返す `.menuResultFootnote` を作って移した。
`scrollWidth === clientWidth` になったことを確認済み。

Hierarchyに `Plum(Clone)` が自動で出てくる（増えたルートを見て取り直す）ことも
同じ通しで確認した。

---

## F22. L3（EditorWindowの配信）の判断材料（2026-08-22）

`plan.md` 5章が挙げた未検証5点を測る。プローブは `probe/UnibridgeProbeL3.cs`
（`RunStatic` / `RunGui` / `RunModal` の3入口。危険度で分けてある）。
出力は `/tmp/claude-501/.../scratchpad/l3/` に控えた。

### F22-1. ★`plan.md` の「主要ツールのUIはUIToolkit」は**間違いだった**

plan.md 5章は `.uxml` の数（MA 28 / NDMF 7 / FaceEmo 6）を根拠に
「主要ツールのUIはUIToolkit。IMGUIの `Event` が届かなければ**映るのに押せない**」と
書いていた。**数えていたものが違った。**

`EditorWindow` 派生 **225件**（abstract/generic除く）のうち、導入済みツール由来は **32件**。
`OnGUI` / `CreateGUI` を**どの型が宣言しているか**（基底も辿る）で判別した内訳:

| | IMGUI | UIToolkit | どちらも無し |
|---|---|---|---|
| ツール由来32件 | **21** | 6 | 5 |
| 全体225件 | 155 | 21 | 48（+両方1） |

`.uxml` の持ち主を数え直すと理由がはっきりする:

| アセンブリ | EditorWindow | Editor（Inspector） |
|---|---|---|
| `nadena.dev.modular-avatar.core.editor` | 6 | **42** |
| `nadena.dev.ndmf` | 7 | 6 |

**MAの28個の `.uxml` は、ウィンドウではなくInspector（コンポーネントの
カスタムエディタ42件）のものだった。** つまりL1で既に扱っている領域であって、
L3のリスクではない。**L3最大の懸念だった「映るのに押せない」は、
少なくともウィンドウについては前提から外れる。**

UIToolkitだった6件は `ErrorReportWindow` `SingleStepBuildWindow` `PreviewPrefsUI`
`ParamsUsageWindow` `VersionMismatchWindow` `ReadableErrorWindow`。
**どれも報告・設定系で、アバター改変の本筋ではない。**

### F22-2. `GetWindow` だけでは開けないものは実在した（FaceEmo。plan.mdは正しい）

引数を要求する `Initialize` を持つウィンドウは**FaceEmoに5件**あった:

```
Suzuryg.FaceEmo.AppMain.MainWindow                    Initialize(String launcherObjectPath)
…ExpressionEditor.Views.PreviewWindow                 Initialize(Vector3 target)
…ExpressionEditor.Views.PropertyEditorWindow          Initialize(PropertyEditorViewFacade viewFacade)
…View.InspectorWindow                                 Initialize(InspectorView inspectorView)
…View.Element.CombineClipsDialog / View.SubWindowBase  IsInitialized { get; set; }
```

`PropertyEditorViewFacade` / `InspectorView` は**そのツールの内部型**で、
外から組み立てられない。plan.md の見立てどおり **DI前提**。
MA/NDMF/AAO/lilToon 側には引数付き `Initialize` は無かった。

一方**引数なしコンストラクタを持たない `EditorWindow` は225件中11件**で、
そのうちツール由来は `FitPreviewWindow` の1件だけ。
**「生成」の段でDIに阻まれるわけではない**（阻まれるのは初期化）。

### F22-3. `PreviewWindow` / `FitPreviewWindow` は `SceneView` 派生だった

どちらも `OnGUI` を自分では宣言せず、基底の **`SceneView`** から継いでいる。
L3の配信対象として見ると、**シーンを描くビューをもう1枚配信する**ことになる。
unibridgeは既に専用カメラでシーンを撮っている（F21）ので、
**この2つはL3ではなく既存のプレビュー機構の延長で考えるほうが筋がいい。**

### F22-4. ★`GetWindow(type)` は**32件すべて開けた**。詰まるのは生成ではなく初期化

GUIモードで `EditorWindow.GetWindow(t, false, t.Name, false)` を
ツール由来の32件**全部**に試した結果:

```
★GetWindow(type) だけで開けた = 32 / 失敗 = 0
```

FaceEmoの `MainWindow` / `PropertyEditorWindow` / `InspectorWindow` も**開く**。
plan.md の「`GetWindow(type)` だけでは開けないウィンドウがある」は、
**開けないのではなく、開いても中身が空**という話だった（F22-2の `Initialize` 引数）。
20tick後に生きていたのは29件で、3件は自分で閉じている。

L3の設計としては差が大きい。「開けない型を除外する」ではなく
**「開いた後に意味のある状態にできるかは型ごとに違う」**になる。
前者は列挙で機械的に落とせるが、後者は落とせない。

### F22-5. ★`SendEvent` は IMGUI にも UIToolkit にも届く。しかも**同じ呼び出しの中で**

自作の最小ウィンドウを2つ（IMGUIの `GUI.Button` と UIToolkitの `Button`）用意して、
`EditorWindow.SendEvent` に `MouseDown` / `MouseUp` を流した。
**押されたことをウィンドウ自身に数えさせている**ので、届いたかどうかに解釈の余地がない。

```
G3 IMGUI      SendEvent(MouseDown@(120,40)) -> True / MouseUp -> True
              送った直後の clicks = 1          ← **戻ってきた時点でもう押されている**
G4 UIToolkit  SendEvent(MouseDown@(120,40)) -> True / MouseUp -> True
              送った直後の clicks = 1          ← **同じ**
```

これで plan.md の未検証点が2つ同時に解ける:

- **「UIToolkitに `Event` が届かなければ映るのに押せない」→ 届く。** しかも
  UIToolkit側の送り先は `button.worldBound.center`（パネル座標）で素直に当たった
- **「1リクエスト＝メインスレッド1回の同期呼び出しでは複数フレームにまたがる操作が組めない」
  → 入力の反映にフレームを跨ぐ必要が無い。** `SendEvent` が返った時点でハンドラは走り終えている。
  跨ぐ必要があるのは**描き直して読む**ほうだけ

`PointerDownEvent.GetPooled(Event)` は 2022.3 には**存在しなかった**（反射で確認）。
B案は不要だったが、`SendEvent` が効くので問題にならない。

### F22-6. ★★`InternalEditorUtility.ReadScreenPixel` は**Unityごと落とす**（L3の要が壊れている）

plan.md 5章はL3の売りを「**OSのキャプチャAPI/入力注入を通らないので、
macOSのTCC権限が不要**」と書いていた。**キャプチャ側は通っていた。**

```
Assertion failed on expression: 'image != nil'
UnityEditorInternal.InternalEditorUtility:ReadScreenPixel (Vector2,int,int)
…
*** Terminating app due to uncaught exception 'NSInternalInconsistencyException',
    reason: 'Invalid parameter not satisfying: cgImage != NULL'
  3  AppKit  -[NSBitmapImageRep initWithCGImage:] + 200
  4  Unity   ReadScreenPixelsImpl(float,float,int,int,unsigned int,ColorRGBAf*)
```

**`ReadScreenPixel` の実体は `CGImage` → `NSBitmapImageRep`、つまりOSのキャプチャ経路そのもの。**
`CGImage` が NULL になると `NSException` が飛び、**C#の `try/catch` では捕まらずプロセスごと abort する**
（実測の終了コードは 134 = SIGABRT）。

座標のせいではないことも切り分け済み。**`(0,0)` から `4x4` を読むだけでも同じく落ちた**ので、
Retina（`pixelsPerPoint == 2`）の換算を直しても届かない。plan.md の未検証点4
「`position`（ポイント）と `ReadScreenPixel`（ピクセル）の対応」は、
**そこに辿り着く前に死ぬので問い自体が成立しない。**

この環境には画面収録の権限が無い（`CGPreflightScreenCaptureAccess() == False`、
`CGWindowListCopyWindowInfo` も引けない）。原因が権限だとしても結論は変わらない:

- 権限が要る＝**plan.md が L3 の利点として挙げた「TCC不要」は成り立たない**
- 権限が無いときに **null が返るのではなく落ちる**＝常駐サーバの部品として失格

### F22-7. ★★代わりは在った。`HostView.GrabPixels` は**OSを通らずに撮れる**

`EditorWindow.m_Parent`（internal）は `UnityEditor.HostView` / `DockArea`。
反射で口を並べると、OSを経由しない読み出しが見つかる:

```
候補: RepaintImmediately()          候補: GrabPixels(RenderTexture, Rect)
候補: CaptureRenderDocScene()       候補: CaptureMetalScene()  ほか
```

`GrabPixels(RenderTexture, Rect)` は**Unity自身のGPU経路**（`GfxDeviceMetalBase::
GrabIntoRenderTextureFromWindow`）で描画面をRenderTextureに写す。撮れた:

| 対象 | 種別 | 結果 |
|---|---|---|
| 自作の最小ウィンドウ | IMGUI | 800x400、色数155 |
| 自作の最小ウィンドウ | UIToolkit | 800x400、色数136 |
| **NDMF Console（`ErrorReportWindow`）** | UIToolkit・実物 | **800x600、色数182。ドロップダウン・ボタン・"No avatar selected" まで読める** |
| **NDMF `SolverWindow`** | IMGUI・実物 | 800x600、色数154 |

つまり **plan.md がL3の利点として書いた「OSのキャプチャAPIを通らない」は、
提案されていた `ReadScreenPixel` では偽だったが、`GrabPixels` なら本当**になる。
`ReadScreenPixel` が落ちた環境（画面収録の権限なし）でそのまま成功している。

**Retina（未検証点4）もこれで解ける。** `RenderTexture` は**ピクセル**（400x200点 → 800x400）、
`GrabPixels` に渡す矩形は**ポイント**（`Rect(0,0,400,200)`）。両方正しく渡せば素直に撮れた。

罠を2つ踏んだので書いておく:

- **`Repaint()` では駄目。`RepaintImmediately()` が要る。** `Repaint()` は予約するだけなので、
  同じ呼び出しの中で読むと**背景色1色**が返る（最初これを「撮れていない」と誤読した）
- **上下が反転する**（RenderTextureの原点が左下）。読み出し側で1回ひっくり返せば済む

ただし `GrabPixels` も `m_Parent` も **internal**。反射で触っている以上、
Unityのバージョンが変われば黙って壊れる。**L3を選ぶならここが最大の負債**になる。

### F22-8. ★ドッキング中のウィンドウを撮ると**Metalドライバごと落ちる**

`GetWindow(t, false, …)` で開いたウィンドウは**1つのドックにタブとしてまとまる**
（32件すべてが `position=(649,385,321,552)` と同じ矩形を返した）。
この状態の `m_Parent` は `DockArea` で、**見えていないタブは描画面を持たない**。
そこへ `GrabPixels` を投げると:

```
_ZN18GfxDeviceMetalBase31GrabIntoRenderTextureFromWindowE… → SIGSEGV（exit 255）
```

**null や空画像ではなく、GPUワーカースレッドでのセグメンテーション違反**。
`try/catch` では捕まらない。

`GetWindow(t, true /* utility */, …)` で**浮かせて**開き直すと `m_Parent` が `HostView` になり、
同じウィンドウが問題なく撮れた（F22-7の表の実物2件がそれ）。

**L3の実装制約として決定的**: 配信するウィンドウは1枚ずつ浮かせて持つ。
ドックに積んではいけない。積むと「見えていないほうを撮った瞬間にUnityが死ぬ」。

### F22-9. モーダル: `ShowModal` は助けられる。**`DisplayDialog` は助けられない**

GUIモードで測った（F13はbatchmodeの話なので別物）:

| 呼び出し | ブロックするか | 最中に `EditorApplication.update` は回るか | 助かるか |
|---|---|---|---|
| `EditorWindow.ShowModal()` | する | **回る**（5891msの間に41回） | **回る＝外から `Close()` できる** |
| `EditorWindow.ShowModalUtility()` | する | **回る**（4473msの間に40回） | 同上 |
| `EditorUtility.DisplayDialog(...)` | **する。返らない** | **止まる。1回も回らない** | **無理** |

`ShowModal` / `ShowModalUtility` は入れ子のイベントループを回すので、
先に `EditorApplication.update` へ仕掛けておいた保険から `Close()` して脱出できた。
`DisplayDialog` はネイティブの `NSAlert` で、**エディタのループごと止まる**。
150秒待っても鼓動が1回も出ず、`SIGKILL` 以外に戻す手が無かった。

**batchmodeとGUIで真逆**なのが要点:

- batchmode（F13）: `DisplayDialog` は即座に否定側を返す。**黙って何もせず成功扱い**になる危険
- GUIモード: `DisplayDialog` は**永久に固まる**。backendのping切れ→SIGKILLでしか復旧しない

L0で `PersistedState` に `mode: "batch" | "gui"` を入れ、`menus/outcomes` のキーにも
`mode` を含めたのは正しかった（D22 / D10''）。**同じメニュー項目が、モードによって
「無言で失敗」と「常駐ごと死亡」に分かれる。**

### F22-10. 排他（未検証点5）は測らず、既に分かっていることで足りる

「GUI常駐とVRChatアップロード（GUI必須・毎回起動し直し）は排他」は、
**同じプロジェクトをUnityで2つ開くと `abort()` する**という既知の事実そのもの
（`unity/daemon.ts` の `-ApplePersistenceIgnoreState` のコメントに経緯がある）。
`unity/process.ts` は既に「GUIモードは常駐では代替できないので必ず起動し直す」として
常駐を止めてから起こす作りになっている。**L3で常駐をGUIにしても、この構造は変わらない**
（アップロードのたびにL3のウィンドウが全部消える）。新たな実測は要らないと判断した。

### F22-11. まとめ: plan.md 5章の5点がどうなったか

| plan.md の懸念 | 実測 |
|---|---|
| 1. `GetWindow(type)` だけでは開けないものがある | **外れ。32/32 開いた。** 詰まるのは初期化（FaceEmoの5件が引数付き `Initialize`。F22-2 / F22-4） |
| 2. UIToolkitに `Event` が届かず「映るのに押せない」 | **外れ。IMGUIにもUIToolkitにも届く**（F22-5）。そもそもツールのウィンドウ32件中21件はIMGUIだった（F22-1） |
| 3. 同期1回のプロトコルでは複数フレームを跨げない | **入力は跨がない**（`SendEvent` が返った時点で処理済み）。跨ぐのは描画だけで、`RepaintImmediately()` で同じ呼び出しに畳める（F22-5 / F22-7） |
| 4. Retina の `position`（点）と読み出し（ピクセル）の対応 | **解けた。** RenderTextureはピクセル、矩形はポイント（F22-7） |
| 5. GUI常駐とVRChatアップロードは排他 | **そのとおり。**変わらない（F22-10） |

**plan.md が挙げた懸念のうち4つは、消えたか解けた。** 代わりに、
plan.md には**書かれていなかった**問題が3つ出た:

1. **提案されていた撮影API（`ReadScreenPixel`）が使えない。** 4x4を読むだけでUnityが abort する（F22-6）。
   代わりの `GrabPixels` は**internal**で、反射でしか触れない＝**Unityのバージョン更新で黙って壊れる**
2. **ドックに積んだウィンドウを撮るとGPUワーカーで SIGSEGV**（F22-8）。
   「1枚ずつ浮かせて持つ」がL3の必須制約になる
3. **GUIモードの `DisplayDialog` は復旧不能**（F22-9）。batchmodeとは真逆で、
   `EditorApplication.update` ごと止まるため**Unityの中からは何もできない**

差し引きで、L3は**「未検証で危ない」から「できるが、internalへの依存と凍結リスクを抱える」**に変わった。
判断そのものはユーザーのもの。材料として言えるのは:

- **L3を選ぶなら**、`GrabPixels` / `m_Parent` の反射を1箇所に閉じ込め、
  **バージョンが変わったら黙って壊れるのではなく「読めなかった」と言える**形にすること。
  L4の「3分類のエラー報告」と同じ思想がそのまま要る
- **L4のほうが安い。** Unity側0行で、L1/L2で作った既存プリミティブの並べ替えだけで済む。
  L3が要る場面（FaceEmoのようにウィンドウでしか操作できないツール）は、
  L4では**原理的に届かない**ので、両者は代替ではなく別物

---

## F23. L3のリスクを詰めるための追加実測（2026-08-22）

F22で「できるが負債を抱える」まで分かったので、**リスクの大きさを決める2点**を測り足した。

### F23-1. ドックのタブが1枚でも、見えていても、撮ると落ちる

F22-8で落ちたのは「29枚のタブのうち見えていない1枚」だった。
条件が「見えていないこと」なら制約は軽い。**そうではなかった。**

```
ErrorReportWindow の親は DockArea / タブ数=1 選択中=0   ← 唯一のタブ＝見えている
→ GrabPixels → GrabIntoRenderTextureFromWindow で SIGSEGV（exit 255）
```

**条件は「浮いている（`HostView`）こと」。** ドックに載っている限り、
1枚だけでも最前面でも撮れない。

### F23-2. ★これが痛い: ツールが自分で開いたウィンドウは**ドックに載る**

`Tools/NDM Framework/Show NDMF Console` をGUIモードで実行すると:

```
実行後: ErrorReportWindow  parent=DockArea  title=NDMF Console
```

つまり **L3が撮りたいウィンドウは、ツールに開かせると必ず撮れない形で出てくる。**
一方 `GetWindow(t, utility: true, …)` で自分で開けば撮れるが、
**FaceEmoのように `Initialize(引数)` が要る型は空のまま**になる（F22-2）。

> 初期化を取ればドックに載って撮れない。撮れる形で開けば初期化されない。

### F23-3. ★★抜け道が在った: **先に浮かせて作っておく**

`GetWindow` は**同じ型の実体が既にあればそれを返す**。だから順番を変えればいい:

1. L3が先に `GetWindow(t, utility: true, …)` で**浮いた実体**を作る
2. そのあとツールのメニュー項目を実行する
3. ツール側の `GetWindow` は新規作成せず、**こちらが作った浮いた実体を初期化する**

実測:

```
M1b 先に作った        : parent=HostView  position=(0,0,400,421)
M2  メニューを実行     : execute=True / エラーログ 0件
M3  実行後            : parent=HostView  position=(620,150,400,421)  title=NDMF Console
                        ↑ ツールが位置とタイトルを設定した。**親は HostView のまま**
M4  GrabPixels        : ★成功 800x842 色数182
```

**「初期化はツールに任せ、置き場だけこちらが先に押さえる」で両立する。**

ツール名を知らずに済ませる形にもできる: メニューを実行した後に
**ドックに載った新しいウィンドウが出たら、閉じて→浮かせて作り直し→メニューを再実行**する。
型は実行後に観測できるので、事前の対応表は要らない。
ただし**メニューを2回実行することになる**ので、`writes` が `none` のものに限る
（L4で入れる申告がここでも効く）。

### F23-4. FaceEmo は `New Menu` を実行しても**ウィンドウが出なかった**

```
FaceEmo/New Menu を実行: enabled=True execute=True / エラーログ 0件
実行後: ツール由来のウィンドウ 0件
```

`ExecuteMenuItem` の `True` が成功を意味しないことの、また別の例（F4）。
選択が要る／`delayCall` 越しに開く／アセットを作るだけ、のいずれかだと思われるが**未確定**。

**L3の動機として一番大きいのがFaceEmoなので、ここが空白のままなのは効く。**
L3をやると決める前に、これだけは詰めたほうがいい（アバターを選択した状態で再実行する、
`New Menu` の実装を読む、の2手で済むはず）。

## F24. FaceEmoの入口は「メニュー」ではなく「インスペクタのボタン」だった（2026-08-22）

F23-4の空白を、実装を読んで埋めた。
`Packages/jp.suzuryg.face-emo/Editor/AppMain/FaceEmoLauncher.cs`

### F24-1. `New Menu` は**ウィンドウを開くコードを1行も持っていない**

```csharp
[MenuItem("FaceEmo/New Menu", false, 0)]
public static GameObject CreateCommand()
{
    var gameObject = GetLauncherObject();
    // アクティブシーン内で名前が衝突しないようにする
    while (GameObject.Find(objectName)) { objectName = $"{baseName}_{cnt}"; cnt++; }
    gameObject.name = objectName;
    return gameObject;
}
```

**`execute=True` は正しかった。** シーンに `FaceEmoLauncherComponent` を持つGameObjectを
1個作って終わる、それだけのメニュー項目だった。ウィンドウが出ないのが正常動作。

- L3の失敗ではない。**むしろ `New Menu` はL2（メニュー実行）とL1（コンポーネント）で足りる**
- ただし `writes` は `none` ではなく **`scene`**（L4の申告対象）

### F24-2. ★ウィンドウを開くのは `FaceEmoLauncher` = **CustomEditor のボタン**

```csharp
[CustomEditor(typeof(FaceEmoLauncherComponent))]
public class FaceEmoLauncher : ScriptlessEditor
{
    public override void OnInspectorGUI()
    {
        base.OnInspectorGUI(); Initialize(); _inspectorView?.OnGUI();
    }
    private void Initialize()
    {
        _inspectorView.OnLaunchButtonClicked.Synchronize()
            .Subscribe(_ => Launch(target as FaceEmoLauncherComponent)).AddTo(_disposables);
        …
    }
}
```

つまりFaceEmoの起動手順は:

1. `FaceEmo/New Menu` → シーンにGameObjectができる（**L2で到達済み**）
2. **そのGameObjectを選択し、インスペクタに出るFaceEmo独自のIMGUIの「Launch」ボタンを押す**
3. `Launch()` が `MainWindow` を作って `Initialize(path)` → `Show()`

**2 が今のL1〜L3のどれにも無い。** `context.md` §2 のA/B/C/D分類に
「**独自CustomEditorのボタンが入口**」という形が抜けていた。

### F24-3. ここからL3の射程が変わる: **インスペクタ自体もEditorWindow**

`UnityEditor.InspectorWindow` はEditorWindowなので、
**L3がインスペクタを浮かせて配信できれば、ツール名を一切知らずに 2 を押せる。**
FaceEmo専用の導線を書かずに済む——制約（「グローバルに効く部分にする」）を守れる。

しかも副産物が大きい: **CustomEditorを持つツール全部が同じ導線に乗る**
（種類Aのうち、インスペクタに独自UIを出すものすべて）。

未測定:
- 浮いた `InspectorWindow` が `GrabPixels` で撮れるか
- そこへの `SendEvent` でFaceEmoの `_inspectorView.OnGUI()` のボタンが反応するか

### F24-4. `Launch` は public static なので、種類Bとしても呼べる（が使わない）

```csharp
public static void Launch(FaceEmoLauncherComponent launcher)
```

F23-3の「先に浮かせて作っておく」もそのまま効く。`Launch` は `GetWindow` ではなく
`Resources.FindObjectsOfTypeAll<MainWindow>()` で既存を探すので、
**こちらが先に作った実体を確実に拾う**（`GetWindow` より条件が緩い）。

ただし**メソッド名を名指しする実装は制約違反**なので、製品としてはF24-3を採る。
（実測でL3の到達可否を確かめる用途としてだけ使う）

### F24-5. ⚠ FaceEmoの起動路は `DisplayDialog` を踏む

```csharp
private static bool CanLaunch()
{
#if !USE_MODULAR_AVATAR
    EditorUtility.DisplayDialog(DomainConstants.SystemName, …, "OK"); canLaunch = false;
#endif
#if !VALID_VRCSDK3_AVATARS
    EditorUtility.DisplayDialog(…); canLaunch = false;
#endif
```

このテストプロジェクトは両方入っているので `#if` で消えるが、
**片方でも欠けたユーザープロジェクトでは、GUIモードの常駐が復帰不能に固まる**（F22-9）。
F22-9の risk が、よりによってL3の主目的のツールで実際に踏める形で在る、という実例。

## F25. インスペクタは「撮れる」が「まだ押せていない」（2026-08-22）

F24-3（インスペクタを浮かせて配信すればツール名を知らずに種類Dへ届く）を実測した。

### F25-1. ★浮いたインスペクタは撮れる。しかも完全に描けている

```
N4 インスペクタを浮かせて開く : parent=HostView position=(0,0,420,760)
N5 GrabPixels               : ★成功 840x1520 色数=366
```

`ScriptableObject.CreateInstance(UnityEditor.InspectorWindow)` + `ShowUtility()` で
**確実に浮く**（`GetWindow` だと既存のドック済みインスペクタを拾ってしまう）。

撮れた絵には FaceEmo の独自インスペクタが**そのまま**写っていた:
`FaceEmo 1.7.0` / `Import Expression Patterns From Avatar` / `Target Avatar` /
`Blink Settings` 以下の折りたたみ群まで、すべて。

**つまり配信側（見せる）はインスペクタでも成立する。**

### F25-2. ★★そして「Launchボタンが無い」のがF23-4の全貌だった

撮れた絵のボタンがあるべき場所には、こう出ていた:

```
        Please specify the target avatar.
```

`Target Avatar` が `None (VRC Avatar Descriptor)` なので、
**FaceEmoは起動ボタン自体を出していない。** F23-4で「何も起きない」ように見えたのは、
`New Menu` がGameObjectを作るだけ（F24-1）＋その先の入口が未成立、の二段構えだった。

`writes` の観点でも確認: `New Menu` は**シーンに書く**（`writes: "scene"`）。

### F25-3. ⚠ `EditorWindow.SendEvent` はインスペクタに**届かなかった**（→ **F26で決着。原因は座標だった**）

```
SendEvent(MouseDown@(60,480)) -> False
SendEvent(MouseUp@(60,480))   -> False
```

折りたたみ（`Blink Settings`）を狙って押したが、前後のPNGが**md5まで同一**:

```
l3-grab-inspector.png        31fd475d76099aa8c1ffc9537eb358f6
l3-grab-inspector-avatar.png 31fd475d76099aa8c1ffc9537eb358f6
l3-grab-inspector-after.png  31fd475d76099aa8c1ffc9537eb358f6
```

F22-5では**自作のIMGUI窓とUIToolkit窓の両方に同期で届いていた**ので、
「SendEventは使える」という前提が、インスペクタでは崩れている。

切り分けが要る（未確定）:
- 座標系の取り違え（ユーティリティ窓のタイトルバー分のずれ等）なのか
- `EditorWindow.SendEvent` がインスペクタの経路には合わないのか
  （実際にイベントを配るのは `m_Parent`＝`GUIView.SendEvent` のほう）

**ここが通らないとF24-3の道は成立しない**ので、次はこの2つを分けて測る。

### F25-4. 前提の副次確認: 先に作った `MainWindow` は最後まで `HostView` のままだった

```
N1  作った  : parent=HostView (321x573)
N7  最後まで: parent=HostView position=(649,385,321,573)
```

F23-3の「先に浮かせておく」はFaceEmoでも崩れない（`Launch` は `GetWindow` ではなく
`Resources.FindObjectsOfTypeAll<MainWindow>()` で拾うので、条件はむしろ緩い＝F24-4）。
中身は空（色数=1）＝`Initialize` 未実行、で期待どおり。

## F26. ★決着: インスペクタは撮れるし、押せる（2026-08-22）

F25-3の「届かない」は**送り口の問題ではなく、x座標の問題**だった。
順に潰した記録を残す（同じ回り道を二度しないため）。

### F26-1. 切り分けの経過

| 試したこと | 結果 |
|---|---|
| 対照1: 自作IMGUI窓（`OnGUI` 直下）に `EditorWindow.SendEvent` | `True` / `Clicks=1` |
| インスペクタに `EditorWindow.SendEvent` @(60,480) | `False` / 絵はmd5まで同一 |
| インスペクタに `GUIView.SendEvent`（internal）@(60,480) | `False` |
| インスペクタの `IMGUIContainer.HandleIMGUIEvent` @local(60,306) | `False` |
| **対照2: UIToolkitパネルの中のIMGUI**（＝インスペクタと同じ構造）に上記3経路 | **3経路とも `True` / `Clicks=1`** |

対照2が全部通ったので「構造（UIToolkitパネル内のIMGUI）が悪い」は消えた。
残るのは座標だけ。**同じ行を左から掃いた**:

```
x=8 y=480 -> down=True up=True    ★1発目で当たり
```

### F26-2. 原因: `EditorGUILayout.Foldout` は**ラベルを押しても反応しない**

既定では矢印しか効かない（`toggleOnLabelClick` の既定が false）。
x=60 はラベルの上、x=8 は矢印の上。**送り口はどれも最初から正しかった。**

> 教訓: `SendEvent` が `False` を返したとき、それは「経路が違う」ではなく
> **「そこに押せるものが無い」**でもある。経路を疑う前に座標を掃く。

### F26-3. ★★結論: **撮れて、押せて、ツール名を知らなくていい**

押した後のPNGが変わり（md5 `31fd475d…` → `5da77b94…`）、絵を見ると
`Blink Settings` が開いて `Specify AnimationClip for Blink` /
`None (Animation Clip)` が現れていた。**FaceEmo自身のインスペクタUIが反応した。**

使った型は `UnityEditor.InspectorWindow` と `IMGUIContainer` だけ。
**FaceEmoの型名もメソッド名も一切登場しない。**
制約（「グローバルに効く部分にする」）を守ったまま、独自インスペクタを持つツール全部に効く。

### F26-4. 手順（これがL3のインスペクタ経路の最小形）

```csharp
// 1. 必ず「浮いた」インスペクタを作る（GetWindow だと既存のドック済みを拾う→撮ると落ちる）
var t = typeof(EditorWindow).Assembly.GetType("UnityEditor.InspectorWindow");
var w = ScriptableObject.CreateInstance(t) as EditorWindow;
w.ShowUtility();
w.position = new Rect(80, 80, 420, 760);

// 2. 見せたい対象を選択（Selection.activeGameObject）
// 3. RepaintImmediately() → HostView.GrabPixels() で撮る（F22-11）
// 4. ブラウザ側の座標を **点** に直して w.SendEvent(MouseDown/MouseUp)
```

`GrabPixels` の出力は上下反転なので、読み出し側で1回ひっくり返す。
ppp=2 なので **画像ピクセル ÷ 2 = ウィンドウ点**、そのまま `mousePosition` に渡せる
（今回 840x1520px の画像座標 (16,960) → 点 (8,480) で当たった）。

### F26-5. 残った1点: `Target Avatar` を差す導線

Launchボタンが出るには `Target Avatar` が要る（F25-2）。これは `ObjectField` なので、
製品では **右端の ◉ を押す → `ObjectSelector` ウィンドウが開く → そこを撮って選ぶ**
という、同じ仕組みの繰り返しで足りるはず（`ObjectSelector` もEditorWindow）。
**未実測**だが、F26-3で仕組み自体は通っているので、残りリスクは小さい。

### F26-6. ついでに踏んだ罠: Burstのバックグラウンドコンパイラが落ちる

```
Obtained 35 stack frames.
#1 Burst.Compiler.IL.Server.LibraryCompiler:CompileMethodGroupImpl … [Burst Child Domain]
→ exit=138
```

自分のコードと無関係にエディタごと落ちた（1回だけ）。`-burst-disable-compilation` を
付けて回避した。**常駐サーバとしては「自分のせいでない死に方」もあるという実例**なので、
backend側の再起動導線は結局要る。

（同じログに Modular Avatar の `mprotect returned EACCES`（HarmonyのW^X）も毎回出るが、
こちらは例外ログだけで落ちはしない）

## F27. L3-a: `ping` が嘘をつくことを実際に踏んで確かめた（2026-08-22）

レビューの指摘（「`ping` では凍結を検知できない」）を、GUI常駐を立てて実測で確定させた。

### F27-1. ★56秒固まっていても `/ping` は `ok:true` を返し続ける

F24-5と同じ形（メニュー項目から `EditorUtility.DisplayDialog` を呼ぶ）を
検証用に1本作り、常駐の `RunMenuItem` で叩いた:

```
[10秒後] ping={"ok":true,"pid":22701}
         status={... busy:true, method:"RunMenuItem", elapsedMs:5638,  lastTickAgoMs:5640}
[30秒後] ping={"ok":true,"pid":22701}
         status={... elapsedMs:25766, lastTickAgoMs:25766}
[60秒後] ping={"ok":true,"pid":22701}
         status={... elapsedMs:55971, lastTickAgoMs:55972}
```

**`ping` は最後まで健全を主張し続けた。** `/ping` も `/status` も受信スレッドが
直接答える作りなので（D19。意図的にそうなっている）、
`EditorApplication.update` が止まっても影響を受けない。

> **初版の計画（コミット `975d416`）の「N秒無応答 → `forceKill`」は、
> この経路では永久に発火しない。** 実装前にレビューで拾えたのは大きい。

### F27-2. 足した鼓動（`lastTickAgoMs`）はそのまま使える

`PumpDaemonQueue` の**先頭**で `Interlocked.Exchange(ref daemonLastTickTicks, …)` を打ち、
`/status` に「最後に回ってから何ミリ秒経ったか」として出す。上の実測どおり、
止まった瞬間から素直に伸びる。**プロセス間の時計合わせが要らない**形にしてある。

### F27-3. 起動直後は `lastTickAgoMs = -1`（待ち受けはポンプより先に立つ）

```
再起動して待ち受けが立った
{"ok":true, …, "lastTickAgoMs":-1}
```

**待ち受けが立った時点ではまだ1度も `update` が回っていない。**
監視側は `-1` を「凍結」と読んではいけない（実装済み）。

### F27-4. この経路では `elapsedMs` でも拾えた。が、一般には拾えない

上の実測では `busy:true` / `method:"RunMenuItem"` も一緒に伸びており、
`elapsedMs` を見ても検知できた。**ただしそれはダイアログがリクエストの中で
開いたから**で、ツールが `delayCall` 越しに開く形だと `daemonCurrentMethod` は
`null` のまま＝`busy:false` になる。**だから判定は `lastTickAgoMs` に寄せる。**

### F27-5. 実装した対処（backend側）

- `scheduleFreezeWatch()`: GUIモードのときだけ回す。**応答が無い場合は何もしない**
  （ドメインリロード中かもしれない）。応答したうえで `lastTickAgoMs` が閾値超過
  のときだけ落として起動し直す
- `pingWithReloadGrace()`: GUIではUnityが自分で再コンパイルし、その間
  `beforeAssemblyReload` → `StopListening` で ping が落ちる。**猶予無しだと
  正常なリロードのたびに殺す**ので、GUIのときだけ猶予を置く
- `ensureDaemon` のメモリ上の再利用判定に `mode` を追加（**抜けていた**。
  `adoptPersisted` は見ていたのにこちらは見ていなかった）
- `launch()` の引数をモードで分岐（`-batchmode` / `graphicsApiArg(gui)` /
  xvfbの `-s "-screen 0 1920x1080x24"` / `-burst-disable-compilation`）
- `stopUnityDaemon` に「GUI常駐だったので窓と選択と未保存の変更が失われる」告知を1箇所で

---

## F28. モーダル脱出フックを実装して測った（2026-08-23）

L3-aの残り。`plan.md` 7.1.2の「常駐の起動時に `EditorApplication.update` へフックを
常設し、backendから叩けるようにする」を実装して、**GUI常駐で本当に脱出できるか**を測った。

### F28-1. ★`EditorApplication.update` は**再入しない**。F22-9の救済はそのままでは使えない

F22-9は「`ShowModal` 中に `EditorApplication.update` が 41回/5891ms 回った」を根拠に
「先に仕掛けておけば `Close()` で脱出できる」と結論した。**production の呼ばれ方では回らない。**

実測（GUI常駐 port=58241、`ShowModal` する `MenuItem` を `/run` 経由で叩いた）:

```
[8秒後]  {"busy":true,"method":"RunMenuItem","elapsedMs":8057, "lastTickAgoMs":8058}
[28秒後] {"busy":true,"method":"RunMenuItem","elapsedMs":28103,"lastTickAgoMs":28104}
   /escape-modal -> {"ok":false,"closed":0,"reason":"main-thread-not-ticking"}（5秒待って諦め）
```

`lastTickAgoMs` が `elapsedMs` にぴったり張り付く＝**リクエストが始まってから update が
1回も回っていない**。理由はUnityのログのスタックトレースに出ていた:

```
UnityEngine.UIElements.TimerEventScheduler:UpdateScheduledEvents ()
UnityEngine.UIElements.UIElementsUtility:UpdateSchedulers ()
UnityEditor.RetainedMode:UpdateSchedulers ()          ← **これは回る**
UnityEditor.EditorWindow:MakeModal ()                  (EditorWindow.cs:538)
UnityEditor.EditorWindow:ShowModal ()
UnibridgeModalProbe:BlockWithShowModal ()
UnityEditor.EditorApplication:ExecuteMenuItem (string)
UnibridgeTools:RunMenuItem ()
UnibridgeTools:ExecuteDaemonRequest ()
UnibridgeTools:PumpDaemonQueue ()
UnityEditor.EditorApplication:Internal_CallUpdateFunctions ()  ← **既にこの中に居る**
```

`MakeModal` の入れ子ループが回すのは **UIElementsのスケジューラ**であって、
`EditorApplication.update`（`Internal_CallUpdateFunctions`）ではない。
そして常駐は**その `Internal_CallUpdateFunctions` の中から**リクエストを実行している。

F22-9との差は**どこから `ShowModal` を呼んだか**だけ。F22-9のプローブは
`-executeMethod` から呼んだので update ループの外に居り、入れ子ループが
update を回してくれた。**常駐は必ず update の中から呼ぶ**ので、同じ手は効かない。

> 測った条件が production の呼ばれ方と違うと、**「できる」と結論した実測が
> そのまま罠になる**。F22-9は嘘ではないが、使える場所が限られていた。

### F28-2. 代わりに使えるのは UIElements のスケジューラ

上のスタックが示すとおり、`MakeModal` は `RetainedMode.UpdateSchedulers()` を回す。
これは `UIElementsUtility` が持つ**全パネル**のスケジュールを進めるので、
どれか1枚の `EditorWindow.rootVisualElement` に
`schedule.Execute(...).Every(n)` で載せておけば、モーダル中も動く。

- 「**先に**仕掛けておく」条件は変わらない（開いてからでは間に合わない）
- 反射は要らない。`rootVisualElement` も `schedule` も public
- 載せ先の窓が閉じたら（`panel == null`）張り直す

### F28-3. ポンプは再入する。ガードが要る

同じスタックが「`PumpDaemonQueue` の中でモーダルが開き、そこから
`UpdateSchedulers` が回る」ことを示している。つまり**入れ子ループから
ポンプがもう一度呼ばれうる**。素通しすると後から来たリクエストが
`requestArgs` / `daemonExitCode` / `daemonCurrentMethod` を上書きし、
直列（concurrency 1）の前提が崩れる。`daemonPumpBusy` で塞いだ。

### F28-4. `freezeMs` の単一閾値は**正常な長い処理を殺す**（前日の実装の誤り）

`bf3ad8c` で入れた凍結監視は「鼓動が60秒止まったら落とす」だったが、上の実測が示すとおり
**リクエスト実行中は正常でも鼓動が止まる**（ポンプは `update` の中から処理本体を
同期で呼ぶ）。10分かかる正しい処理を毎回クラッシュ扱いで潰すことになる。

- 手が空いているのに止まっている → `freezeMs`（60秒）で落とす。これは曖昧さが無い
- 実行中（`busy`）→ `busyFreezeMs`（12分）。Unity側10分・backend側11分の
  **どちらのタイムアウトよりも後ろ**に置く。そこまで来れば待っている人は居ない

`config.ts` に書いていた「長い処理中も鼓動は止まらない（ポンプは処理の前後で回る）」は
**誤り**だったので直した。

### F28-5. `dirtyScenes` を `/status` に出した（7.2.3）

常駐を落とす前に「何を捨てるか」を名指しで言えるようにした。受信スレッドからは
Unity APIを触れないので、`daemonPlayModeFlag` と同じくポンプが2秒ごとに写す。

**`isDirty` が False でも未保存の変更は在りうる**（NDMFのbake後がそれ。F3）。
だから「名前が出ない＝安全」とは言わない。告知の文面もそう書き分けてある。

### F28-6. スケジューラに載せ替えたら脱出できた（実測）

`ShowModal` する `MenuItem` を `/run` 経由で叩き、詰まらせた状態で `/escape-modal`:

```
[8秒後]  {"busy":true,"method":"RunMenuItem","elapsedMs":8041, "queued":0,"lastTickAgoMs":8044}
（詰まっている間にもう1本 /run を投げる）
[11秒後] {"busy":true,"method":"RunMenuItem","elapsedMs":11079,"queued":1,"lastTickAgoMs":11080}
   /escape-modal -> {"ok":true,"closed":1,"windows":["UnibridgeModalProbeWindow"],"failed":[]}   209ms
   詰まっていたリクエスト -> {"ok":true,"exitCode":0,"elapsedMs":11328}
   後から積んだリクエスト -> {"ok":true,"exitCode":0,"elapsedMs":15}
   その後の status      -> {"busy":false,"queued":0,"lastTickAgoMs":3}
```

- **閉じたのはモーダル1枚だけ。** 「手が空いていたときの一覧」との差分で選ぶので、
  元から開いていたエディタの窓（`VRCSdkControlPanel` 等）には触れていない
- `queued:1` は**再入ガードが効いた証拠**。素通しなら2本目が入れ子で走っていた
- 常駐は死んでいない。窓も `Selection` も残ったまま元の処理が再開した

載せ先は起動時に見つかった窓（この環境では `VRCSdkControlPanel`）。
**どの窓でもよい**（`UpdateSchedulers` は全パネルを進める）。
ドメインリロード後は静的フィールドが飛ぶが、2秒以内に張り直すことも確認した。

### F28-7. 受け入れ条件の実測

**1. `DisplayDialog` を踏ませて自動復帰する** — backendを `UNITY_DAEMON_MODE=gui` で動かし、
`busyFreezeMs` を45秒に縮めて実測（`runViaDaemon` を直接叩く使い捨てスクリプト）:

```
起動 17.1秒 → ListScenes 完了(3ms)  … 正常
DisplayDialog を踏む
 47秒: メインスレッドが47秒止まっています（RunMenuItem の最中）。まず脱出を試みます
       脱出フックが動きません（update が回っていない）。…終了させて起動し直します
       メインスレッドが止まっているため正常終了は試みません → forceKill
       RunMenuItem はUnity側で実行された可能性があるため、再試行しません（D20）
 → 次のリクエストで 17.6秒かけて起動し直し、ListScenes 完了(4ms)
```

固まってから次の処理が通るまで**約73秒**。理由も画面（ログ）に出ている。
ただし**FaceEmo固有の経路（MA/VRCSDKを欠いた環境で `CanLaunch()` が出すダイアログ）は
まだ踏ませていない**。踏ませたのは同じ `EditorUtility.DisplayDialog` を直接呼ぶ検証用の項目。

**2. ドメインリロードで殺されない** — `EditorUtility.RequestScriptReload()` を
メニュー経由で呼んで実測。ping が落ちていたのは**4〜6秒**で、同じポート・同じPIDで復帰した:

```
[UnibridgeDaemon] ドメインリロードを検知したため待ち受けを再開します (port=58243)
[UnibridgeDaemon] READY port=58243
[UnibridgeDaemon] モーダル脱出フックを … のスケジューラに載せました   ← 張り直しも確認
```

`reloadGraceMs`（60秒）には十分収まる。

**ついでに分かったこと: GUI常駐はフォーカスが無いとスクリプト変更に気付かない。**
`.cs` を書き換えてから60秒待ってもリロードは起きなかった（自動リフレッシュは
アプリのフォーカス時に走るため）。**macOSでは常駐が実画面に居るので（7.1.4）、
人がUnityのウィンドウをクリックした瞬間にリロードが始まる**＝リロードは
「起こしたとき」ではなく「人が触ったとき」に来る。猶予はそのためにこそ要る。

**3. GUI常駐でプレビューが撮れる** — `RenderPreviewFrame` を GUI常駐で実行し、
640x360のJPEGが50msで取れた（絵も正しい）。ただし**macOSは GUI/batch とも
`-force-metal`** なので、`vulkan → glcore` の切り替わりが効くのは Linux。
**Linux（gco）でのGUI常駐は未実測**。

### F28-8. ★GUI常駐は**勝手にプロジェクトを書き換える**

検証後、テストプロジェクトに身に覚えのない差分が残っていた:

```
ProjectSettings/ProjectSettings.asset
-  legacyClampBlendShapeWeights: 0
+  legacyClampBlendShapeWeights: 1
```

unibridgeは何も書いていない。GUIで開いたことで**VRChat SDKのコントロールパネルが
起動して検証を走らせ、設定を自動修正した**（ログにも `VRCSdkControlPanel:RunValidations`
のスタックが出ている）。batchモードでは窓が開かないので起きなかった。

**L3でGUIに切り替えるということは、「ツールが勝手に動く環境」に切り替えるということ。**
ユーザーのアバターのリポジトリで起きると、**身に覚えのない差分がコミット対象に現れる**。
`ProjectSettings` に限らず、初回起動時に何かを生成するツールは他にもありうる。
GUIモードに入る前に「ツールが勝手に設定を書き換えることがある」と伝える導線が要る。

---

## F29. L3-a2: `InspectorWindow.isLocked` で D22 と両立できる（2026-08-23）

`plan.md` 7.2.4 の未解決点。「撮る→押す→撮り直す」を**別リクエストで**繰り返すには
対象が跨いで残らないといけないが、D22は「`Selection` はリクエストを跨いで持ち越さない」を
要求する。案1（施錠）を実測した。**成立する。**

★測り方: 各ステップを別々の `MenuItem` にして、**常駐へ別々のリクエストとして**投げた。
F28-1で「`-executeMethod` から測ると本番と違う」を踏んだので、最初から本番の
呼ばれ方（update の中／リクエスト境界を跨ぐ）で測っている。

### F29-1. `isLocked` は反射で読み書きできる

```
isLocked を見つけた: UnityEditor.InspectorWindow  get=True set=True
★isLocked = true にした → 読み返し True
```

`UnityEditor.InspectorWindow` 自身が持っている（基底の `PropertyEditor` ではなかった）。

### F29-2. ★施錠すると `Selection` を空にしても対象を保持する

```
Selection を立てた: Main Camera
★isLocked = true
Selection を戻した（D22）: null
  inspected = Main Camera (GameObject)      ← 保持されている
```

### F29-3. ★**別のリクエストから見ても**保持されている

```
==== Lock 2  別リクエストから見る ====
  Selection = null
  isLocked = True
  inspected = Main Camera (GameObject)
  前のリクエストの絵と **同じ**（E329FB2DF3BC vs E329FB2DF3BC）
```

### F29-4. ★**別のものを選んでも追従しない**（L2との共存の可否そのもの）

L2のメニュー実行は `SelectionScope` で別のオブジェクトを選ぶ。これに引きずられたら共存できない。

```
今の inspected = Main Camera (GameObject)
別のものを選ぶ: Directional Light
  Selection = Directional Light
  inspected = Main Camera (GameObject)      ← 追従していない
  絵は **同じ**（追従していない）
```

**→ 案1を採用する。** `Selection` は今までどおり try/finally で立てて戻し（D22を変えない）、
L3の対象は施錠したインスペクタが持つ。案2（毎回立て直す）も案3（D22を緩める）も要らない。

### F29-5. 施錠したまま押せる。押しても `Selection` は汚れない

```
★反応した座標: (8, 40) down=True up=True
Selection = null  ← 押しても選択は汚れていない
```

絵は変わらなかったが、それは押した場所に折りたためるものが無かったから（F26-2の話）。
`SendEvent` が受け取られたことと、`Selection` が汚れないことが分かればここでは足りる。

### F29-6. L3-bに効く付随的な実測

| 見たこと | L3-bで守ること |
|---|---|
| **開いた直後の1枚目は真っ白**（色数=1。2枚目は345色） | 開いた直後に撮って返さない。描かせてから撮る |
| **`position` がリクエスト間で動く**（`(0,0,420,760)` → `(209,80,420,760)`） | 座標をfrontendにキャッシュさせない。**毎回のキャプチャに `position` を載せる** |
| **タイトルは自分で書き換わる**（`probe-inspector` → `Inspector`） | タイトルを同一性の判定に使えない。**別途ウィンドウIDが要る**（7.2.2の裏付け） |
| `InspectorWindow` が2枚ある（ドック側と浮かせた側） | **`HostView` かを肯定形で確かめて**から撮る（7.3の設計どおり。ドック側を撮ると死ぬ＝F22-8） |
| 絵のハッシュはウィンドウが動くだけで変わる | ハッシュ「一致」を正常の条件にしない。**不一致を撮り直しの合図に使うだけ**にする |

**記録**: プローブは `probe/UnibridgeLockProbe.cs`、実測ログは `probe/report-l3-lock.txt`、
撮れた絵は `probe/l3-shots/lock-*.png`（上下反転しているのは既知＝F22）。

---

## F30. L3-bの実装と、実測がUnityのライセンスで止まったこと（2026-08-24）

### F30-1. 実装したもの（未実測）

| 場所 | 中身 |
|---|---|
| `unity-editor/UnibridgeWindows.cs`（新規） | `ListEditorWindowTypes` / `OpenEditorWindow` / `ListEditorWindows` / `CaptureEditorWindow` / `CloseEditorWindow`。**反射はこの1ファイルだけ** |
| `unity-editor/UnibridgeTools.cs` | `ResolveDaemonMethod` の許可リストに上の5つを追加 |
| `unity-editor/UnibridgeMenus.cs` | `WriteMenuJson` → `WriteResultJson` に改名（メニュー専用ではなくなったため） |
| `packages/backend/src/projects/editor-scripts.ts` | `EDITOR_SCRIPTS` に `UnibridgeWindows.cs` を追加（**同じpartial classなので1本欠けると全操作が死ぬ**） |
| `packages/backend/src/routes/editor-windows.ts`（新規） | `/api/editor-windows`。**BullMQには載せないが `runUnityJob` は通す**（7.4） |
| `packages/backend/src/unity/process.ts` | `isSpawnedUnityRunning()` を追加（`requiresGui` のジョブ実行中を断るため） |
| `api-errors.ts` + `i18n/ja.ts` + `i18n/en.ts` | `editor_window_*` の6コード |

**世代IDは `static readonly` の初期化子にした。** プロセスの起動だけでなく
**ドメインリロードでも変わる**ので、7.2.2が要求するより厳しい側に倒れる。
窓自体はリロードを跨いで生き残るが `GetInstanceID()` は保証されないので、これで正しい。

**アイドルのリース（7.2.1）は別途要らなかった。** `runViaDaemon` → `runOnce` が
毎回 `scheduleIdleShutdown()` を呼ぶので、キャプチャのたびにGUIの60分が延びる。
「7.4の直接経路が `runViaDaemon` を通らないなら10分後に死ぬ」という懸念は、
`runUnityJob` を通す設計にした時点で消えている。

### F30-2. ★実測できたのは門だけ。Unityがライセンスで起動しない

`packages/backend/l3b-e2e.mts` から**実際のHonoルータをそのまま叩いて**測った
（Redisが無いので `index.ts` は読み込まない。ルート自体は本物）。

```
==== 0. batchモードの門（Unityを起こさずに断るか） ====
  status=400 13ms  {"code":"editor_window_not_gui","params":{"mode":"batch"}}

==== 1. 開ける型の一覧（Unityの起動を含む） ====
  status=400 89645ms
  ★失敗: {"code":"unity_license_unbound"}
```

- **13ms**。GUIでない時にUnityを起こさずに断れている（起こしてから断ると20秒待たせる）
- 1のほうはUnityのライセンスが切れていて起動しなかった:

```
[Licensing::Client] Error: Code 500 while updating license in client
  (status: Unable to update licenses. Errors: No ULF license found.,Token not found in cache)
[Licensing::Module] Error: License is not active (com.unity.editor.ui)
No valid Unity Editor license found. Please activate your license.
```

**これは既知の失敗として既に型に落ちていた**（`unity_license_unbound`）。
macOSがプライベートWi-Fiアドレスを回すとライセンスの機械紐付けが外れる。
Unity Hubを一度開いて再発行させるまで、L3-bの残りは測れない。

**したがって、以下はまだ「書いただけ」で一度も動いていない**（→ **F31で全部測った**）:

- `UnibridgeWindows.cs` は**コンパイルすら通っていない**（Unityが起動していないため）
- 上下反転を戻す処理、真っ白対策の2回撮り、色数の標本、`GetInstanceID()` の安定性
- **ドックに載った窓を撮ろうとした時に、肯定形の門が本当に止めるか**（F22-8。
  止まらなければエディタごとSIGSEGVで落ちる。**ここは絶対に実測が要る**）

---

## F31. L3-bを実測した（2026-08-24）

ライセンスを再発行してもらって再開。**書いたものは全部動いた。**
実測ログは `probe/report-l3b.txt` / `probe/report-l3b-2.txt`、
撮れた絵は `probe/l3b-shots/`、そのプロジェクトの窓の型は `probe/l3b-window-types.txt`。

### F31-1. ★ドックに載った窓への門は本当に止まった（いちばん危なかったところ）

```
==== 6. ドックに載った窓を撮ろうとする（肯定形の門。ここで死んだら負け） ====
  対象: id=30250 UnityEditor.AnimationWindow 親=DockArea
  status=500 450ms  この窓は撮影できません（親=DockArea）。撮影できるのは浮いている窓（HostView）だけです

==== 7. 門のあとも常駐は生きているか ====
  status=200 125ms  10件
```

**エディタは落ちなかった。** F22-8のSIGSEGVは `try/catch` で拾えないので、
ここが素通りしていたら実測そのものが終わっていた。肯定形で書いた判断は正しかった。

### F31-2. 撮る経路は端から端まで動く

| 見たもの | 結果 |
|---|---|
| コンパイル | 通った。`EditorWindow` の型 **223件**（走査234件 / 本体以外76件） |
| 浮かせて開く | `parentKind=HostView` `capturable=true`。idは負値（`-2862` 等） |
| 撮影 | 1040×1240px / `pixelsPerPoint=2.0`。178〜571ms |
| **上下反転** | **戻せている**（`probe/l3b-shots/hierarchy-2.png` は文字が読める向き） |
| 閉じる | 閉じた後にもう一度閉じても失敗にしない。閉じた窓を撮ると「もう開いていません」 |
| `position` | **やはりリクエスト間で動いた**（`0,0` → `209,60`）。F29-6の再現 |

### F31-3. ★「真っ白」の正体は撮り方ではなく、中身が無かったこと

最初はインスペクタしか撮っておらず、**2回撮っても単色**だった。撮り方が壊れているのかと
思ったが、**中身を自分で描く窓**を撮って切り分けた:

```
UnityEditor.ConsoleWindow          色数=64 blank=false 試行=1
UnityEditor.SceneHierarchyWindow   色数=64 blank=false 試行=1
UnityEditor.InspectorWindow        色数=1  blank=true  試行=2
```

**何も選んでいないインスペクタは、本当に空**。`blank` は嘘をついていない
（色数の上限は64なので、64は「上限に当たった」の意味）。

**ただし2回撮りは効いていない。** 単色だった時に撮り直しても結果は同じだった。
同じリクエストの中で撮り直しても、メインスレッドを握ったままなのでエディタは
1フレームも進めない。**空なら何回撮っても空**で、この再試行が救えるのは
「中身は在るのにまだ描かれていない」場合だけ。無害だが、効く場面は思っていたより狭い。

### F31-4. ★★型から開いた窓は「初期化されていない」

L3-bの受け入れ条件（ブラウザにFaceEmoのインスペクタを出す）を測ったら、
**撮れたが、中身がこれだった**:

```
This window is not initialized. Please open it again.
```

`Suzuryg.FaceEmo.AppMain.MainWindow` に至っては単色（何も描かない）。

**これは不具合ではなく、F24-4がそう言っていたこと。**
FaceEmoの `Launch` は `Resources.FindObjectsOfTypeAll<MainWindow>()` で既存を探すので、
**こちらが先に浮かせて作っておけば、その実体を拾って初期化してくれる**。
つまり `OpenEditorWindow` の役割は「ツールの代わりに窓を開くこと」ではなく、
**「ツールが後で拾う実体を、ドックではなく浮いた状態で先に置いておくこと」**。

`GetWindow` を使うツールでも同じことが成り立つ（既存があればそれを返す）ので、
この筋はツール名に依存しない。ただし**中身が出るのはツール側の初期化を通した後**で、
それはL3-d / L3-e の仕事。**L3-bだけでは「絵が出る」までは行かない。**

### F31-5. ツールが自分で開いた窓は**ドックに載る**

一覧を取ったら、そのプロジェクトで既に開いていた9件は**全部 `DockArea`＝撮影不可**だった
（`VRCSdkControlPanel` を含む）。人がUnityで普通に開けば、窓はドックに入る。

だからF31-4の「先に浮かせて置いておく」は体裁の話ではなく、**撮れるかどうかの分かれ目**。
先に浮かせておかなければ、ツールは自分でドックに窓を作り、こちらからは一生撮れない。

---

## F32. L3-d / L3-e を実測した。**ブラウザからツールのUIを操作できた**（2026-08-24）

L3-bは「窓が出る」までだった（F31-4。中身は "not initialized"）。今回、
**対象を差す → ◉を押す → 選ぶ → Launchを押す → ツールの窓を押す**まで一続きに通った。

実測ログは `probe/report-l3d-a.txt` / `-b.txt` / `-c.txt`、
撮れた絵は `probe/l3d-shots/`。

### F32-0. ★今回はRedisを起こして**本番の経路**で測った

前回まで「この環境にはRedisが無い」としてキューを飛ばしていたが、
`packages/backend/.env` にそもそも設定が書いてあり、
`redis-server --daemonize yes` の1行で立った（homebrew版が入っていた）。

**押す（入力）はキュー内と決めた**（plan.md 7.4）ので、キューを飛ばして測ると
「本番では通らない道」を測ることになる。今回は `startWorker()` を起こし、
`POST /api/jobs` → worker → Unity という本番と同じ順路で測っている。
撮る側だけはこれまでどおりキュー外（`editorWindowsRouter` 直叩き）。

### F32-1. ★「真っ白なインスペクタ」の本当の直し方は施錠だった

F31-3で撮れた真っ白は撮り方の問題ではなかったが、**では何を足せば映るのか**が
空いていた。答えはL3-a2で決めておいた施錠（F29）で、今回それを実装した。

```
POST /-2900/target {"targetId":"…-725870408-0"}
→ {"locked":true,"targetName":"FaceEmo","inspectedName":"FaceEmo",
   "inspectedType":"UnityEngine.GameObject","selectionAfter":""}
```

- `inspectedName` は**頼んだ名前ではなく窓が実際に見ているもの**を返している。
  施錠が空を掴む失敗をここで検出できる（実際、施錠を外すと `inspectedName` は空になった）
- `selectionAfter` が空＝**D22は破っていない**。跨いで残るのは施錠だけ
- 撮った絵にはFaceEmoの独自インスペクタが全部出た（色数64 / `blank=false` /
  920x1640px）。F25-1の再現

★**実装で1か所だけ注意が要る**: `Selection` を立てた**直後に施錠すると空を固定する**。
窓はまだ選択を拾っていない。`RepaintImmediately()` を1回挟んでから施錠する。
F29のプローブが施錠の前に1枚撮っていたのは、偶然この再描画を挟んでいたということだった。

### F32-2. ★★◉ を押したら `ObjectSelector` が開いた（F26-5の答え合わせ）

インスペクタの `Target Avatar` の右端（窓ローカルの点 `(433, 389)`）を押した結果:

```
{"sent":2,"used":1,"windowClosed":false,
 "steps":[{"type":"MouseDown","used":true},{"type":"MouseUp","used":false}],
 "opened":[{"id":-3110,"type":"UnityEditor.ObjectSelector",
            "title":"Select VRC Avatar Descriptor",
            "parentKind":"HostView","capturable":true,"width":200,"height":390}]}
```

**`ObjectSelector` は `HostView` で開く＝撮れる。** F26-5の「同じ仕組みの繰り返しで
足りるはず」は当たっていた。ドックに載る心配は無かった。

★**押した結果あらたに開いた窓を差分で返す設計が、ここで効いた。** 一覧を取り直さずに
「◉を押したら選択窓が出た」と分かる。**型名は判断に使っていない**（差分を返すだけ）ので
制約も守れている。

### F32-3. 選ぶのは「クリックで選択」→「Enterで確定」の2手

| 送ったもの | 結果 |
|---|---|
| `MouseDown`+`MouseUp` @ `(49,66)`（`Plum` の行） | `used=1`。絵が変わり `Plum` が反転表示。**窓は開いたまま** |
| `KeyDown`+`KeyUp` `Return` | `windowClosed:true` `closedIds:[-3110]`。閉じた |

そして**インスペクタ側が変わった**（hash `EA360B16…` → `D22E81CF…`）:

```
Target Avatar  [ Plum (VRC Avatar Descriptor) ] ◉
Please specify the target avatar.  →  [ Launch FaceEmo ]
```

**L3-dの受け入れ条件そのもの。** `probe/l3d-shots/confirm-inspector.png`。

### F32-4. ★`SendEvent` の `false` は「効かなかった」ではない（F26-2の続き）

Enterを送った時の結果は `used: 0` だった。**それでも窓は閉じ、値は差さっている。**

```
"sent":1,"used":0,"windowClosed":true,"closedIds":[-3110]
```

F26-2では「`false` は『そこに押せるものが無い』でもある」と書いたが、
今回はその逆側の実例が出た: **`false` でも効いていることがある。**
`used` を成否の判定に使ってはいけない。**判定材料は絵のハッシュと窓の増減**のほう。

（`sent` が1なのは、`KeyDown` で窓が消えたので `KeyUp` を送らずに止めたため。
送っていたら `MissingReferenceException` になっていた）

### F32-5. ★★Launchを押したら、**先に浮かせておいた窓をツールが拾った**

F24-4 / F31-5の読みどおりだった。順番は:

1. `POST /open {"type":"…MainWindow"}` → `parentKind=HostView` `900x700`
2. インスペクタの `Launch FaceEmo`（点 `(230, 245)`）を押す
3. 結果は **`opened: []`**＝**新しい窓は1枚も増えていない**

```
ツール側: …MainWindow id=-3144 親=HostView 撮影可=true 1068x700 ←幅が変わっている
```

**`opened` が空なのに窓の大きさが変わった**のが、ツールがこちらの実体を
拾って初期化した証拠になっている（`900x700` → `1068x700`）。
`Launch` は `GetWindow` ではなく `Resources.FindObjectsOfTypeAll<MainWindow>()` で
既存を探す（F24-4）ので、こちらが置いたものが確実に当たる。

撮った絵（`probe/l3d-shots/launch-mainwindow.png`、2136x1400px）には
`Expression Patterns` / `Expressions` / `Apply to Avatar` まで**完全に描かれていた**。
F31-4で撮れた空の `MainWindow` とは別物。

### F32-6. ツール自身の窓も押せた

`MainWindow` の `Show Tree View`（点 `(15, 43)`）を押した:

```
"sent":2,"used":2,"windowClosed":false
撮り直し: 2566x1400（押す前は 2136x1400）hash 3F243EC3… → 972E9E03…
```

絵には `Tree View` ペインが増え、`Expression Menu` / `Archive` が出ていた。
**ここまでで使ったUnityの型は `InspectorWindow` / `ObjectSelector` /
`EditorWindow` / `IMGUIContainer` だけ**で、ツールの型名もメソッド名も
製品コードには1つも出てこない（`pnpm check:tool-names` も通っている）。

### F32-7. 履歴は狙いどおりに載った（`writes` が読めない操作の扱い）

```
2026-08-23T22:04:35Z editor-window-input changed=false snapshot=なし
  detail={"kind":"editor-window-input","windowId":-2900,
          "events":[{"type":"MouseDown","x":433,"y":389},{"type":"MouseUp",…}]}
  控えなしの理由: No target file was given (this operation lets Unity detect it,
                  so the backend cannot tell what will be written)
```

**押す操作は控え（スナップショット）を取れない。** 押した先が何を書くかは
Unityの中にしか無いので、backendは対象ファイルを知りようがない。
既存の「対象ファイルの指定が無い」経路にそのまま乗り、理由が
`snapshotError` に残る形になった。**「戻せる」ふりをしない**という既存の方針と一致する。

それでも記録する価値はあり、実際に**いつ・どの窓の・どこを押したか**が3件残った。
これが無いと、押した結果おかしくなった時に手がかりが1つも無い。

### F32-8. 測った入力の種類（L3-cのタスクの答え）

| 種類 | 実測 |
|---|---|
| `MouseDown` / `MouseUp` | 効く。**押し下げと離しは同じジョブに入れる**（別ジョブに割ると間に他が挟まる） |
| `KeyDown` / `KeyUp` + `keyCode` | 効く（`Return` で `ObjectSelector` が確定して閉じた） |
| `ScrollWheel` | **未実測**。今回のインスペクタは窓を820点に取ったので下まで見えてしまい、転がす必要が無かった |
| `MouseMove` / `MouseDrag` / `Event.character` | **未実測**（今回の経路では要らなかった） |
| ドック配下への入力 | **測っていない。撮影と同じ肯定形の門で断っている**。ドックの窓は撮れない＝ユーザーが見る手段が無いので、押させる意味が無いと判断した |

### F32-9. 踏んだ罠

- **`clickCount` は `MouseUp` にも要る**わけではなかったが、
  `ObjectSelector` の確定はダブルクリックではなく `Return` の方が確実だった
  （ダブルクリックは試していない）
- 実測を2つのプロセスに割り、**間で常駐を止めなかった**のは正しかった。
  窓のidと世代は常駐が生きている限り有効で、撮れた絵を人間が見て座標を決める
  という手順がそのまま踏める。`stopUnityDaemon` を `finally` に入れていたら
  1往復ごとに20秒の再起動が要ることになっていた
- 後始末で閉じる窓は **idが負のもの**（`CreateInstance` 由来＝こちらが作ったもの）に
  限った。ドックに元から載っている窓を閉じるとユーザーのレイアウトを壊す

---

## F33. F28-8の導線を作り、**再現条件が思っていたより狭い**と分かった（2026-08-24）

`tasks.md` に1つだけ残っていた「GUIに切り替えるとツールが勝手にプロジェクトを
書き換えることを伝える導線」。作ったうえで、主張そのものを測り直した。

### F33-1. 文章だけの警告では足りないので、**控えとの差**を出せるようにした

起動時のログには前から警告を出していた（`daemon.ts` の `launch()`）。
ただしこれは**読まないし、読んでも何が起きたか分からない**。

`packages/backend/src/unity/gui-writes.ts` を足した。やることは1つだけ:

- **GUIで起こす直前**に `git status` を控える（`snapshotBeforeGuiLaunch`）
- 後から `guiWriteReport()` で「控えの時点から増えた/状態が変わった」ものを返す

★**控えはUnityを起こす前でなければ意味がない。** ツールが書くのはエディタの
起動時が最も多い。常駐が「起動しました」と言ってから撮ると、その書き換えごと
控えの側に入って**永久に見えなくなる**。実測でも控えは起動ログの40ms前に取れていた:

```
控え     : 2026-08-23T22:43:53.776Z
起動します: 1787525033777 (= 22:43:53.777)
```

### F33-2. 状態は5つ。**見張っているふりをしない**

| state | 意味 |
|---|---|
| `watching` | 控えがあり、比較できている |
| `not_gui` | batchモード。そもそもツールは勝手に動かない |
| `not_git` | git管理外 or 控えを取れなかった。**気づく手段が無い状態**なのでそう言う |
| `other_project` | 控えを取った時と別のプロジェクトを開いている |
| `error` | `git status` が読めなかった |

Unityを起こさずに5つ全部を実測した（`dev/gui-writes-check.mts`）:

```
--- batchのとき ---            { state: 'not_gui', preexisting: 0 }
--- 控えを取る前 ---           { state: 'not_git', preexisting: 0 }
--- 控えを取る ---             { state: 'watching', preexisting: 4 }
--- ツールが1本書いた後 ---    added: [ProjectSettings/UnibridgeGuiWriteProbe.txt (untracked)]
--- 別プロジェクト扱い ---      { state: 'other_project' }
--- 片付けた後 ---             added: []
```

`preexisting: 4` は検証用プロジェクトに元からある `.cs.meta` 4本。数が合っている。

### F33-3. ★**常駐が落ちても控えは捨てない**

最初は `stopUnityDaemon` で捨てる実装にしかけて、やめた。
**アイドルで落ちた後にこそ「何が書き換わったのか」を見たくなる。**
落とした瞬間に証拠を消すのは、いちばん困る捨て方になる。実測でも、
常駐を落とした後の `guiWriteReport` は同じ `since` で答え続けた。

同じ理由で、ルート側の判定に `getDaemonStatus().mode` は使えない
（**動いている時しか入らない**）。`config.unityDaemon.mode` で判定している。

### F33-4. ★再現しなかった。**「GUIで開けば書く」ではない**

検証用プロジェクトには餌が仕掛かったままになっている
（`legacyClampBlendShapeWeights: 0`。SDKはこれを1にしたがる）。
本物の常駐で2通り試した:

| やったこと | 結果 |
|---|---|
| GUIで常駐を起こす（18.1秒）→ 45秒待つ | `added: []`。**書き換わらない** |
| さらに `VRCSdkControlPanel` を開く → 30秒待つ | `added: []`。**書き換わらない** |

窓は普通に開いた（`parentKind: HostView` / `capturable: true` / 640x780）。
つまり F28-8 の書き換えは「プロジェクトをGUIで開いた」でも
「SDKの窓を開いた」でもなく、**検証が実際に走った時**に起きている
（当時のログの `VRCSdkControlPanel:RunValidations` と符合する）。

**F28-8を取り消すものではない。** 起きたことは起きたし、控えの仕組みは
どちらの経路でも同じように効く。狭まったのは**いつ起きるか**のほうで、
「GUIにした瞬間から危ない」ではなく「**ツールに何かをさせた時に危ない**」。
L3のパネルはまさにその瞬間に立ち会う場所なので、注意書きの置き場としては合っている。

★**「押して検証を走らせるところまで」は測っていない。** そこまでやるには
座標を絵から拾ってキュー越しに押す一式（L3-d と同じ手間）が要る。
再現済みの事実を再現し直すためにそれをやる価値は無いと判断した。

### F33-5. 画面側

- 上部バーに **`GUI` のバッジ**を出す（batchでは出さない）。
  今どちらに居るかを知る手段が他に無かった
- L3のパネルの先頭に注意書き＋「増えた差分を見る」ボタン。
  押した時だけ `git status` を回す（`/api/unity/status` は5秒ごとに叩かれるので混ぜない）
- ★**「ツールが書いた」とは書かない。** 出せるのは「増えた」までで、
  ユーザー自身がunibridgeから行った編集も混ざる。赤（失敗）にもしない
- ★**ツール名を出さない。** 1つのツールの話ではないし、名指しすると
  「それ以外は安全」に読める。`check:tool-names` も通る

---

## F34. 残っていた入力種別を測った（2026-08-24）

`tasks.md` の L3-c に `[~]` で残っていた `ScrollWheel` / `MouseMove` /
`MouseDrag` / `Event.character` を、GUI常駐＋Redis（**本番と同じキュー経路**）で
まとめて測った。検証用プロジェクトの `Plum`（`VRCAvatarDescriptor` 持ち）を
**わざと短い窓**（460x400）のインスペクタに差して、中身が溢れる状態を作っている。

### F34-1. `ScrollWheel` は効く。**向きも合っていた**

一番測りたかったのはここ。`ScrollWheel` は既に画面の「上へ/下へ転がす」2つの
ボタンに繋がって**出荷されているのに一度も走らせていなかった**。符号が逆なら
ボタンは名札と反対に動く。

| 送ったもの | 絵のハッシュ |
|---|---|
| （最初） | `661747DDEB04D3A9` |
| `deltaY:+3` | `AACCCA913F14461E` |
| `deltaY:+3` | `2A2CAD4451D3992C` |
| `deltaY:-3` | `AACCCA913F14461E` |
| `deltaY:-3` | `661747DDEB04D3A9` ←**最初に戻った** |
| `deltaY:+30` | `1543CA4F26034DB3` |

**きれいに可逆で対称。** 絵を見て向きも確かめた（ハッシュでは向きは分からない）:
`+3` で名前欄が上へ抜けて `VRC Avatar Descriptor` が現れる＝**下へ進む**。
画面のボタンの名札と一致していた。**符号は正しい。**

分かったことが2つある。

- **1単位あたり約18点**。`deltaY:3` で `Transform` の見出しが 242px → 134px
  （ppp=2 なので54点）動いた。400点の窓で1回54点は**窓の1/8ほど**しかなく、
  このインスペクタを下端まで見るのに10回近く押すことになる
- **大きすぎても安全**。`deltaY:30`（540点相当）は**下端で止まった**。
  行き過ぎて余白が出ることはない

→ 画面側を直した。`deltaY` を定数の `3` にせず、**見えている高さの8割**を
   送る（`scrollBy()`。`meta.height * 0.8 / 18`）。端数は切り上げでよい
   ——大きすぎても止まるだけだと分かったので。

### F34-2. `MouseMove` は**受け取られない**。しかも空振りの警告が出る

`used:false`、絵のハッシュも1ビットも変わらず（`661747DDEB04D3A9` のまま）。
IMGUIの窓は `wantsMouseMove` を立てないと `MouseMove` を見ないという通説の通り。

★おまけの罠: 空振りすると
`送った1件はどれも受け取られませんでした…押せるものが無かった可能性があります`
の警告が出る。`MouseMove` では**これは常に出る**ので、この警告を見た人が
「座標が悪い」と誤解する。白名簿からは外さない（外す理由が無い）が、
**当てにしないもの**として `UnibridgeWindows.cs` に書いた。

### F34-3. `MouseDrag` は効く。転がし棒を掴んで引ける

`MouseDown`(452,60) → `MouseDrag`(452,200) → `MouseUp`(452,200) の3つを
**1ジョブに入れて**送ると3つとも `used:true`、ハッシュは `3F0481D9DCCD58CA`。
これは `ScrollWheel` のどの位置とも違う＝**`3`刻みでは届かない場所に置ける**。

### F34-4. `character` の主張は正しかった。ただし全選択の罠がある

`UnibridgeWindows.cs` には「IMGUIのテキスト欄が見るのは `keyCode` ではなく
`character`」というコメントがあったが、**根拠が書かれていなかった**ので裏を取った。

- 名前欄をクリック → `character:"Z"` を2回 → 欄が **`ZZ`** になった（絵で確認）
- 続けて同じ場所へ `key:"Y"`（`character` 無し）→ **ハッシュが1ビットも変わらない**

主張は正しい。**ただし `used` は後者でも `true` を返した。**
F32-4（`used` を成否の判定に使わない）が別の形でもう一度出た。

★**クリックすると中身が全選択される。** `Plum` の欄をクリックしてから
1文字打つと `Plum` は消えて `Z` になる。足したいなら先に選択を解く必要がある。
これは知らないと必ず踏む。

### F34-5. 常駐を**引き継いだ**ときは控えが無い（F33の続き）

後半のプロセスは常駐を新しく起こさず `既存の常駐を引き継ぎました` で入った。
このとき `snapshotBeforeGuiLaunch` は走らないので `gui-writes` は
`not_git` を返す。

文言は直さなくてよかった——
`プロジェクトがgit管理外か、GUIで起動する前の状態を控えられませんでした…
書き換わっても気づく手段がない状態です` は、この場合にもそのまま正しい。
ただし**「git管理外」以外にこの状態になる道がある**ことは分かっていなかった。
backendを起こし直すと（常駐は生きたまま引き継がれるので）**普通に起きる**。

### F34-6. 打った名前はディスクに残らなかった

`ZZ` に書き換えた状態で常駐を落とすと
`**未保存の変更があるシーン: base 1** も破棄されます` と言って捨てた。
落とした後の検証用プロジェクトの `git status` は、元からある `.cs.meta` 4件だけ。
**シーンには1バイトも書かれていない。**

---

## F35. L4（レシピ）を実装して通した — 2026-08-24

`plan.md` 5章の最後の項目。**「個別ツールに対応させる実装を拡張機能的に
入れられるようにする」というユーザーの言葉の、直接の実装**にあたる層。

やったこと: `~/.unibridge/tool-data/adapters/*.json` に置いた
**既存プリミティブの呼び出しの並び**を、backendが読んで検証し、順に叩く。
**Unity側のコードは1行も増えていない**（`unity-editor/` は無変更）。

> ★今回は**独立レビューを掛けられなかった。** 3体のサブエージェントを
> 立てたが、いずれもセッション上限で即座に落ちた。設計の穴探しは
> 自分で1周しただけで、他人の目は入っていない。以下のF35-1〜F35-3は
> その自己レビューで**設計が変わった**3点。

### F35-1. 履歴の控えは「レシピの中身しだい」でしか正しくならない

最初の案は「`tool-adapter-run` を履歴の対象に足す」だけだった。これは
`menus/outcomes.ts` の頭に書いてある判断を、そのまま踏み直すことになる:

- `run-menu-item` だけのレシピは**シーンを保存しない**ので、控えても
  前後のsha256が同じ記録が並ぶ
- なのに `Assets` の生成物は残る＝**戻せないものを「戻せる」棚に置く**

なので `resolveAssetPath` を「そのレシピがシーンを書き換えるステップを
持つときだけ控える」にした（`adapterWritesScene()`）。
**メニュー実行を履歴から外した判断と、同じ線の上に乗せる。**

### F35-2. 「カタログが無い」を「型が無い」と言ってはいけない

レシピが指す型やメニューは、`component-types.json` / `menu-items.json` と
突き合わせて確かめる。素直に書くと「カタログに無ければ `not-found`」になるが、
**一度もUnityを起こしていない状態でそれをやると全部が「見つかりません」になる**。
ユーザーはレシピのtypoを疑って延々探すことになる。

参照ごとの状態を3値（`found` / `not-found` / `unverified`）にして、
`not-found` が1つでもあれば `unresolved`、`unverified` しか無ければ
`ok` のまま件数を添える形にした。画面は「確かめていません」と出す。

**実測で確かめた**（`dev/l4-load.mts`。Unityを起こさない）:

| 置いたもの | カタログ無し | カタログ有り（その型は載せない） |
|---|---|---|
| 正しいレシピ（載せた型） | `ok` / 未確認1件 | `ok` |
| 配布した既定レシピ | `ok` / 未確認1件 | **`unresolved`** |

配布レシピが**そのまま `unresolved` の実物のテストケースになっている**
（そのツールが入っていないプロジェクトで開くと、理由付きで出る）。

### F35-3. `set-property` に「型で既存のコンポーネントを指す」を作らない

レシピの `set-property` が指せるのは**同じレシピの中の `add-component`
ステップだけ**にした。「型で指す」を許すと、`[DisallowMultipleComponent]` は
普遍ではないので**同じ型が2つ付いている時にどちらか決められない**。
先頭を選ぶ実装は `plan.md`「絶対に守ること」7の
**「別のコンポーネントに書き込む」**を静かに踏む。

なお、ステップの間で添字がずれても**黙って別の場所に書くことはない**——
`expectedTypeId` が必須（D24）なので、ずれたら `stale_view` で止まる。
**この設計が安全なのはD24があるからで、L4単体の手柄ではない。**

### F35-4. 4分類は実測した（`dev/l4-load.mts` / `dev/l4-routes.mts`）

`plan.md` の要求は3分類だが、「読めなかった理由」を
**文法として壊れている（`parse-error`）**と**形が違う（`invalid`）**に割った。
直し方が違う——前者はエディタが赤線を引くが、後者は引かないので、
こちらが場所を言うしかない。

| わざと置いたもの | 結果 |
|---|---|
| `schemaVersion: 99` ＋ 今の版に無いop | `invalid` / **版だけを理由に出す**（他の文句を並べない） |
| 3行目のカンマ落ち | `parse-error` / **行4:3** |
| `writes: "none"` なのに `add-component` がある | `invalid` / `declared "none" but the steps need at least "scene"` |
| `componentFromStep` が後ろを指す | `invalid` / `must point at an earlier "add-component" step` |
| `typeId` が単純名 | `invalid` / `typeId must be "Namespace.Type, AssemblyName"` |

`POST /api/jobs` の入口も測った。**キューにもUnityにも触る前に断る**:
読めないレシピ→400 `tool_adapter_not_runnable` / 無いレシピ→404 /
idに `../known-tools` と書く→400（zodが弾く）。

### F35-5. 本物のUnityで通した（`dev/l4-e2e.mts`。本番と同じキュー経路）

配布した既定レシピ（コンポーネントを1つ足して真偽値を2つ立てる）を
検証用プロジェクトに適用:

```
completed（1.0秒）/ 3ステップすべて ok
  add-component  258ms → componentIndex 3
  set-property   150ms
  set-property   151ms
  createdAssets: [] / addedSceneRoots: [] / exceededDeclaration: false
```

Inspectorで確かめると
`ModularAvatarMergeAnimator: deleteAttachedAnimator=True / matchAvatarWriteDefaults=True`。

★**F15-4の穴が、コードを1行も足さずに塞がった。** あのツールは
`Reset()` で既定値を入れない作りなので、L1で足しただけでは両方 `false` のまま
載っていた。それを埋めるのに必要だったのは分岐ではなく**データ1ファイル**だった。

### F35-6. 「レシピ全体に1つの戻り点」は本当だった（`dev/l4-revert.mts`）

3ステップ走ったあとの履歴は**1件**で、`assetPath` はシーン、`changed=true`。
そのエントリ1件を巻き戻したら、検証用プロジェクトの `git status` は
元からある `.cs.meta` 4件だけに戻った。**シーンの差分は消えた。**

子ジョブを積まずに1ジョブの中で順に叩くことにした理由は
デッドロック回避（concurrency=1）だったが、**控えが1つで済むこと**の方が
効き目が大きい。ステップごとにジョブを割っていたら、控えが3つできて
「どこまで戻せばいいのか」が分からなくなっていた。

### F35-7. 途中で落ちたレシピの扱い（実装した内容。**まだ実測していない**）

`ok` にならないレシピは入口で断るので、途中失敗は
「実行中に前提が変わった」場合にしか起きない。そのときは:

- **残りのステップを走らせない**（足せていないものに書き込む操作が並ぶため）
- 結果に `completedSteps` / `failedStep` を入れ、画面は
  「N件まで適用し、ステップMで止まりました」＋**「巻き戻していません」**を出す
- **ジョブも失敗にする**（結果は載っているのに一覧で成功に見えるのを避ける）

~~★この経路は実測していない。~~ → **実測した。F35-7' 以降に書く。**

### F35-7'. 途中で落ちたレシピを実際に走らせた（`dev/l4-partial.mts`）

わざと壊す仕掛けは、パッケージを消すまでもなかった。
**ローダはプロパティ名の実在まで見ない**（見るにはUnityが要る）ので、
3ステップ目の `path` に存在しない名前を書けば、レシピは `ok` のまま実行され、
Unityの中で落ちる。落ち方を2種類通した。

**A) 3ステップ目で落ちる**

```
ジョブの状態: failed（1.0秒）
  1. add-component  ok=true  componentIndex=3
  2. set-property   ok=true
  3. set-property   ok=false  「プロパティが見つかりません: thisPropertyDoesNotExist」
結果: 完了2/3ステップ / 落ちたのは3番目 / 申告超え=false
```

Inspectorで現物を見ると
`ModularAvatarMergeAnimator: deleteAttachedAnimator=True / matchAvatarWriteDefaults=False`。
★**巻き戻していないことが現物で確かめられた。** 1つ目のフラグだけが立っている、
というのは設計どおりの中途半端さで、これが見えることに意味がある。

**B) 1ステップ目で落ちる**（対象のGameObjectが消えている場合を模した）

形は正しいが実在しない `GlobalObjectId` を渡す。`completedSteps=0`、
`exceededDeclaration=false`——**何も書いていないのに書いたとは言わない。**

履歴は5件中、A の2回だけが `changed=true`。B は控えは取られているが
`changed=false` で残る（実行前に控えを取る作りなので当然で、これは正しい）。
A の部分適用は履歴のエントリ**1件**で丸ごと戻り、`git status` は
元からある `.cs.meta` 4件だけに戻った。

### F35-8. ★**失敗したジョブは結果を返さない。** 逃げ道が本命だった

測って初めて気づいた。`routes/jobs.ts` は

```ts
result: state === "completed" ? job.returnvalue : undefined,
```

としている（BullMQ自体、例外を投げたジョブの `returnvalue` を残さない）。
つまり**レシピが途中で落ちたとき、結果はジョブからは絶対に取れない。**

`GET /api/tool-adapters/run-result` を「画面を開き直した後のため」の
控えのつもりで用意していたが、実際には**失敗時に「どこまで進んだか」を
読む唯一の経路**だった。ワーカーが `throw` する**前に**ファイルへ書いているので
（`jobs/worker.ts`）結果として成立している——が、これは偶然そうなっていただけで、
順序を入れ替えると静かに壊れる。**先に書いてから投げること。**

### F35-9. ★総数を「試したステップの数」で数えていた（直した）

`ToolAdapterRunResult.steps` には**試したステップしか入らない**。
そこから総数を数えていたので:

```
（3ステップのレシピが1つ目で落ちた場合）
  lastTotalSteps: 1   ← 嘘。このレシピは3ステップある
```

画面も同じ値を使っていた（`ToolAdaptersPanel.tsx`）ので、
**「0/1ステップ適用」と出る**。1ステップのレシピに見え、
残り2つが存在したことが消える。落ちたときにしか出ない表示で、
しかも落ちたときこそ読まれる場所だった。

`totalSteps` をレシピから取って結果に焼き込むように直した
（`adapter-run.ts` で `adapter.steps.length` を実行開始時に固定）。
直した後の実測は `lastTotalSteps: 3 / lastCompletedSteps: 0`。

### F35-10. 逃げ道が**前回の結果**を出しうる（直した）

F35-8で分かったとおり、失敗時に画面は `run-result` を読む。
しかしこれは「最後に書かれた結果」を返すだけで、**どのジョブのものか
言っていなかった**。ワーカーに届く前に落ちた実行（Redisが落ちた等）では
ファイルが消されないまま残るので、**前回の成功が今回の結果として出る**。
「失敗したのに成功が出る」は、黙って何も出さないより悪い。

結果に `jobId` を焼き込み、画面は**自分のジョブのものだと確かめてから**
出すようにした。Quest対応で踏んだ「前回の結果を今回のものとして読む」と
同じ罠が、ジョブの成否をまたぐ形でもう一度出てきたということ。

### F36. 独立レビューをやり直した（3体中1体だけ返った）

L4を実装した時は3体とも即座にセッション上限で落ちて、設計の穴探しを
自分で1周しただけだった。時間をおいて投げ直したところ、**画面とAPIの契約**を
見ていた1体だけが返り、**16件**挙げてきた（残り2体はまた上限で落ちた。
ローダと実行時は**まだ独立レビューを受けていない**）。

返ってきた1体は、こちらが直後に直したばかりの2件（F35-9の総数、F35-10の
`jobId` 照合）を**独立に同じ形で**挙げてきた。同じ穴に別経路で辿り着いたので、
あの2つは見間違いではなかったと思ってよい。

16件をコードに当てて全部再現した。直したのは12件:

| 何が起きるか | 直し方 |
|---|---|
| ★`"schemaVersion": 0` で**理由が1つも出ない行**になる。版違いの判定を「値が0より大きいか」でやっていたため | 値ではなく `versionMismatch` の旗で判定する |
| ★「巻き戻していません」が `completedSteps > 0` でしか出ない。メニュー実行は**生成物を数えた後に**失敗を投げるので、「何も適用していません」と「Assetsに増えました」が同じ枠に並ぶ | 生成物・増えたルートも条件に入れる |
| ★蓄積した警告が**消える**。バッジをモード横断の `??` で引いていたので、batchで立った警告が、guiで1回きれいに走っただけで下がる。証拠が増えるほど画面が静かになる | 今のモードの記録だけで引き、モードを画面に出す |
| 失敗理由が**英語のまま**出る。`failureMessage` にbackendが組み立てた英文が必ず入るので、訳のキーが存在するのに一度も使われていなかった | コードを訳して出す。値も一緒に運ぶ（`failureParams`） |
| 同じ行の中で**ステップ番号が食い違う**。見出しは1始まり、文中は0始まり | `CodedError` 側を1始まりに揃える |
| 置き場が**読めない**とき「まだ1つも置いていません」と出る | ENOENTとそれ以外を分け、`ok:false` と理由を返す |
| 増えたシーンのルートを**測って持っているのに出していない** | 出す |
| 絞り込みが0件のとき**空の箱**が出る | 「一致しません」を出す |
| 開いた直後が**真っ白**（読み込み中の表示が無い）。連打すると多重fetch | 読み込み中の表示と、重ね実行の防止 |
| `GET /run-result` の404が**埋まらないプレースホルダ**（`{step}`/`{op}`）を出す | 専用のコードを足す |
| 申告の食い違いの文に**enumが生**で入る（「申告は「scene」でしたが」） | 文中用の言い方を別に持つ |
| 成功時の一行だけ**CSSクラスが存在しない**（`menuResultOk`）。囲みの中でここだけ素の本文サイズになる | クラスを足す |

**直さなかった4件**と理由:

- `adapters.no_target`（押せないボタンの先にあるので到達しない）…
  **消さない。** ボタンの `disabled` 条件が変わった時に効く保険で、
  消すと「その時は静かに通る」ようになる
- 日本語の文言に `**` が残っている件 … このVault以外でも既に同じ書き方が
  1箇所ある（`hierarchy.component.removed_override`）。L4のぶんは平文に直したが、
  **既存の1件は触っていない**（L4の変更に関係の無い差分を混ぜないため）
- `run-result` を開き直した後にも読む件 … **実装しない方を選んだ。**
  どのジョブのものか分からない結果を画面に置くと、今の操作の結果に見える。
  代わりに「そのつもりだ」と書いてあったコメントを実態に合わせて直した
- SSEが一瞬切れると、**まだ走っているレシピを失敗として出す**（`lib/jobs.ts`）…
  ★これは本物だが**L4だけの問題ではない**（全パネル共通）。レシピはべき等でないので
  「失敗に見えたのでもう一度押す」と**コンポーネントが2つ付く**。別項目として残す

#### F36-1. 実測（`dev/l4-review-fixes.mts`。Unity不要）

本物の `~/.unibridge/tool-data` を触らずに、一時ディレクトリを
`UNIBRIDGE_TOOL_DATA_DIR` で見せて確かめた。カタログは**片方だけ**置いて
（`component-types.json` のみ）`unverified` を作った。

```
ok=true / mode=batch / 7件
  bad-shape    invalid      issues 1件: steps Required
  fine         ok
  mixed        unresolved   無い参照 1件 / 確かめていない 1件
  not-json     parse-error  行1:3
  v-negative   invalid      版が違う（読んだ値=-1）
  v-zero       invalid      版が違う（読んだ値=0）      ← ここが直った
置き場を chmod 000 → ok=false / EACCES（「まだ無い」と言わない）
```

`mixed` は **not-found と unverified が同じレシピに同居**する形。
無いものを並べたうえで「確かめていないものもあります」を添えるようになった。

#### F36-2. 直した後にもう一度Unityで通した

`dev/l4-partial.mts` を再実行。3ステップ目で落ちる経路は変わらず
`完了2/3ステップ`、Inspectorで `deleteAttachedAnimator=True /
matchAvatarWriteDefaults=False`、履歴1件で巻き戻して検証用プロジェクトは
元の `.cs.meta` 4件だけに戻った。

★**訳の経路だけは実測できていない。** 今回Unityが返した失敗は
`CodedError` ではない（Unityの例外がそのまま上がる）ので `failureCode` が空で、
`tCode` を通らない。キーと差し込みだけ別に確かめた——
`ステップ 2（set-property）の結果がUnityから返ってきませんでした` /
`Step 3 failed: A/B (errors)` のように**両方の言語で埋まる**ことは確認済みだが、
**実行中に本当にこの経路を通した実測は無い**。

### F37. ブラウザ確認の前に踏んだ罠（作業環境）

画面確認の仕掛けを探そうとして `npx puppeteer --version` を叩いたら、
**Chromiumを588MB落としてディスクを使い切った**。全ツールが
ENOSPCで動かなくなり、ユーザーに消してもらうまで復帰できなかった。

★L1でやった画面確認は **`puppeteer-core`**（ブラウザを同梱しない方）を
**既にあるChromeにCDPで繋いで**使っている。`puppeteer` を入れてはいけない。


## F38. L4を**ブラウザで触った**。画面でしか出ない不具合が10件（2026-08-24）

L1〜L3と同じやり方（**`puppeteer-core` を、別プロファイルで立てた
Chrome CanaryにCDPで繋ぐ**。`puppeteer` は入れない＝F37）で、
redis → backend(:3001) → Next.js(:3000) → 常駐Unity(batch) の通しで押した。

**本物の `~/.unibridge/tool-data` は触っていない。** `UNIBRIDGE_TOOL_DATA_DIR` で
一時ディレクトリを見せ、配布レシピの控えに加えて**わざと壊した5本**を置いた
（JSONが壊れている／`steps` が無い／`schemaVersion: 0`／申告が下限を下回る／
このプロジェクトに無い型とメニューを指す）。ハーネスは
`packages/backend/dev/browser/`（`01-open.mjs` 〜 `12-*.mjs`）。

**4つの状態は画面でも正しく出た**（`ok` / `unresolved` / `invalid` / `parse-error`）。
F36で直した12件のうち、画面で確かめられるものは全部直っていた——
`schemaVersion: 0` の行に理由が出る／置き場が読めないときに「まだ1つも
置いていません」と言わない／絞り込みが0件で「一致するレシピがありません」／
「巻き戻していません」が出る。**その先で7件出た。**

### F38-1. ★★レシピの行が**パネルを横に突き破る**。実行ボタンが画面の外に出る

いちばん重い。**配布している既定レシピ1本だけでも起きる**（＝レシピを
1つも書いていない人が、パネルを開いた最初の瞬間に踏む）。

実測（パネル幅721px、dockviewの右下に置いた普通の大きさ）:

```
パネル       clientWidth 721 / scrollWidth 1870   ← 横スクロールバーが出る
ma-merge…の行 clientWidth 697 / scrollWidth 1858
```

原因は2つあり、**どちらも「短いラベル用の部品を長文に使った」**:

1. `entry.description` に `.addComponentGroup` を当てている。この class は
   Add Componentの一覧のグループ名（「Modular Avatar」等）用で
   **`white-space: nowrap`**。レシピの説明は zod で **2000字まで**許していて、
   配布レシピの説明は既に**138字**ある。折り返さないので行が1160px伸び、
   `.menuItemBadges` は `flex-shrink: 0` なので**バッジと「実行」が
   パネルの外へ押し出される**。しかも `.menuItemLabel` 側は
   `text-overflow: ellipsis` なので、**大事な方（レシピ名）が「途中で…」に
   潰れて、説明文が全幅を取る**という優先順位の逆転が起きている
2. バッジだけでも溢れる。蓄積した警告が3つ立った行（申告より広い／Assetsに
   作った／Play Modeに入った）は、説明が短くても **815px > 697px**。
   ★**危ないレシピほど「実行」が画面の外に出る**

`ui.module.css:2559` に「（短いラベル用の `.addComponentGroup` は nowrap なので
使えない）」というコメントが**既にある**（`menuResultFootnote` を足した時のもの）。
同じ罠を、同じファイルの中で二度踏んでいる。

### F38-2. ★`unresolved` の理由が**1文字ずつ縦に**折れる

`<li>` は `display:flex`（横並び）で、その第1子 `.menuItemMain` も
`display:flex` の**横並び**。`WhyNotRunnable` が返す `<p>` と `<ul>` を
**その横並びの中に置いている**ので、残り幅に潰されて

```
ス
テ
ッ
プ
1
s
o
m
e
.
```

のように縦一列になる。L2のメニュー一覧では `.menuItemMain` の中身が
短い `<span>` 2つだけなので、この形が破綻していなかった。
**「読めなかった理由を出す」がこのパネルの一番大事な仕事**なのに、
その理由がいちばん読めない形で出ている。

### F38-3. ★失敗すると**同じことを2回、しかも1回目は生のスタックトレース**で出す

途中で落ちるレシピ（3ステップ目のプロパティ名が存在しない）を押した結果:

```
┌ 予期しないエラー ───────────────────────────────┐
│ step 3 (set-property): Unity failed to run the operation: [Error]  │
│ [UnibridgeTools] ApplyGameObjectEdit failed: System.Exception:      │
│ プロパティが見つかりません: thisPropertyDoesNotExist                 │
│   at UnibridgeTools.ApplyGameObjectEdit () [0x00152] in /Users/…/    │
│ UnibridgeTools.cs:2457 — 2 step(s) already applied, not rolled back  │
└─────────────────────────────────────────────┘
  3 ステップのうち 2 件まで適用し、ステップ3で止まりました
  巻き戻していません。適用済みのぶんはそのまま残っています（…）
```

下の2行が**このパネルが用意した説明**で、上の枠は `awaitJobResult` が投げた
`runError` をそのまま `ErrorNotice` に出したもの。**先に読まれるのは上**。
見出しは「**予期しないエラー**」だが、この失敗は予期されていて、
すぐ下に日本語で説明が並んでいる。C#のファイルパスと行番号まで出る。

### F38-4. ★★訳の経路は**画面でも通っていなかった**（F36-2の答え）

F36-2で「`failureCode` が空なので `tCode` を通らない。実行中に通した実測が無い」
と書いた件。**ブラウザで走らせて確かめた: 通らない。**
ステップの行に出るのは `failureMessage` の英語のままで、

```
ステップ3
Unity failed to run the operation: [Error] [UnibridgeTools] …
```

日本語の画面に英語の一行が出る。F36で直したのは
「`failureCode` があるのに訳していなかった」経路で、
**`failureCode` が空になる経路（＝Unityの例外がそのまま上がる、いちばん普通の失敗）
はそのまま残っている。**

### F38-5. `invalid` の理由も英語のまま出る

```
writes    declared "scene" but the steps need at least "assets"
steps     Required
```

前者は**unibridgeが自分で組み立てている文**（`adapters.ts` の
`minimumWrites` の突き合わせ）、後者はzodの既定メッセージ。
`api-errors.ts` 冒頭の「backendは日本語を持たない。コードを訳すのはfrontend」
という取り決めに対して、`ToolAdapterIssue` は**コードを持っていない**
（`{path, message}` だけ）ので訳しようがない。F18-1（Unity側が日本語を
組み立てていた）の裏返しで、**同じ取り決めの反対側の穴**。

### F38-6. ★断ったのに、**前回の結果が下に残る**

未保存の編集があるまま「実行」を押すと:

```
保存していない編集があります。レシピはコンポーネントを足すので、先に保存してください
3 ステップのうち 2 件まで適用し、ステップ3で止まりました      ← 前回の結果
巻き戻していません。適用済みのぶんはそのまま残っています（…）  ← 前回の結果
```

`run()` の `setResult(null)` は**早期returnの後**にあるので、
`no_target` / `blocked_unsaved` で断ったときは前回の結果が残ったまま。
「断られた」と「2ステップ適用された」が同じ画面に並ぶので、
**今押したぶんが部分適用されたように読める**。F35-10（逃げ道が前回の結果を
出しうる）と同じ形の穴が、別の入口に空いていた。

「読み直す」を押したときも同じで、`load()` は `runError` / `result` を
消さないので、**一覧を読み直しても前回の失敗の枠が残る**。

### F38-7. 絞り込むと「うち実行できないもの」だけ全体の数のまま

```
1 / 7 件   うち実行できないもの 5 件      ← 出ているのは1件（しかも実行できる）
```

`filtered.length / all.length` の隣に `all` から数えた壊れ件数を置いている。
「**うち**」と言っているので、出ている1件のうち5件が壊れている、と読める。

### F38-8. JSONが壊れているとき、**いちばん普通のtypoでは行番号が出ない**

`steps` の配列に末尾カンマを1つ足したファイルを置いたときの表示:

```
broken-json.json をJSONとして読めませんでした:
Unexpected token ']', ..."ule" }, ] } " is not valid JSON
```

「壊れた場所（行・列）まで出す」はこのパネルの売り（`adapters.why_parse_at`）
なのに、**そちらの文面が出ていない**。`locateJsonError` が拾えず0を返したため。

原因はV8のメッセージが**2種類ある**こと（node v26で実測）:

| 壊し方 | メッセージ | 位置 |
|---|---|---|
| オブジェクトの末尾カンマ | `Expected double-quoted property name in JSON at position 11 (line 3 column 1)` | **出る** |
| 閉じ忘れ | `Expected ',' or '}' after property value … at position 10 (line 3 column 1)` | **出る** |
| **配列の末尾カンマ** | `Unexpected token ']', ..."ule" },\n ]\n}" is not valid JSON` | **出ない** |
| 値が壊れている（`tru`） | `Unexpected token '}', "{"a": tru}" is not valid JSON` | **出ない** |

F35-4で試した `not-json`（JSONですらない文字列）はたまたま位置の出る側で、
**レシピで最も踏みやすい「`steps` の末尾カンマ」は出ない側**だった。

ただし後者のメッセージには**元のファイルの抜粋がそのまま入っている**ので、
`raw.indexOf(抜粋)` で場所を突き止められる（上の表の2件とも実測で当たった）。
V8が抜粋の窓をどう取るかには依らない方法なので、
**「この行のあたり」までは嘘をつかずに言える**（列は言わない）。

### F38-9. ★履歴の行に**訳のキーがそのまま**出る（L3とL4の両方）

履歴パネルをブラウザで開いて初めて見えた:

```
history.job.tool-adapter-run: MA Merge Animator を、よく使う設定で足す → Plum
history.job.editor-window-input: L3-c ScrollWheelの実測
```

`HistoryPanel.tsx:492` は `t(\`history.job.${entry.job}\`)` で引いているが、
辞書にあるのは `apply-edit` / `structural-edit` / `upload-execute` /
`history-revert` の**4つだけ**。このブランチで足した2つの job 名
（`tool-adapter-run`＝L4、`editor-window-input`＝L3）は入っていないので、
`t()` がキーをそのまま返す。**ja / en の両方で同じ**。

`dev/` のハーネスは履歴を `listHistory()` で直接読んでいたので、
**訳を通る経路を一度も通っていなかった。**

### F38-10. 巻き戻しは画面から通った（後始末そのもの）

「この操作の直前に戻す」→ 2段階目の「戻す」で 4.2秒。

```
Assets/Scene/base 1.unity を巻き戻しました。Hierarchyを取り直します。プレビューも撮り直します。
巻き戻し: 19:12:36の直前に戻した（2件の変更を破棄）
```

**1回の巻き戻しで、成功1本と部分適用1本の両方が消えた**（同じファイルなので
まとめて戻る＝パネルの説明文どおり）。検証用プロジェクトは
`.cs.meta` 4件だけの「きれいな状態」に戻った。

### F38-11. `UiError` が全部「予期しないエラー」と名乗っていた（L4以外にも効く）

未保存の編集で断られたときの見出しが**「予期しないエラー」**だった。
`ErrorNotice` は `ApiError` 以外を全部 `error.title.unexpected` にしていたため。

`UiError` は**アプリが自分で書いた文面**（`UiError("adapters.blocked_unsaved")`
＝「先に保存してください」）で、`ErrorNotice` 自身がその `key` を訳している。
**訳文を持っているのに「予期しない」と名乗る**のは辻褄が合わない。
`UiError` の口は**21箇所**あるので、L4だけの話ではない。
→ `error.title.known`（「エラー」）を足して分けた。

### F38-12. 直したもの（このF38で挙げた10件すべて）

| 直したもの | どこ |
|---|---|
| 行を縦に積み、説明を折り返し、バッジを折り返す（F38-1 / F38-2） | `ui.module.css` に `.adapterItem*` を新設 ＋ `ToolAdaptersPanel.tsx` |
| 失敗の生の枠を重ねて出さない（F38-3） | `ToolAdaptersPanel.tsx`（結果が自分のジョブのものなら `runError` を下ろす） |
| Unityの例外にもコードを付けて訳す（F38-4） | `adapter-run.ts` ＋ `api-errors.ts` ＋ 辞書2つ。スタックトレースは1行に畳み、常駐が付ける英語の前置きは落とす |
| 断った理由を訳せる形にする（F38-5） | `ToolAdapterIssue` に `code`/`params` を足し、zodのissueを11種のコードへ割り当て |
| 断ったとき・読み直したときに前回の結果を消す（F38-6） | `ToolAdaptersPanel.tsx`（`setResult(null)` を早期returnの手前へ） |
| 「うち実行できないもの」を出ているものから数える（F38-7） | 同上 |
| 位置を言わないV8のメッセージから**行だけ**突き止める（F38-8） | `adapters.ts` の `locateJsonError` ＋ `errorApproximate` ＋ 「◯行目のあたり」の文面 |
| 履歴の2つの job 名を訳す（F38-9） | 辞書2つ（`tool-adapter-run` / `editor-window-input`） |
| `UiError` の見出しを分ける（F38-11） | `ErrorNotice.tsx` ＋ 辞書2つ |

ついでに、**結果の枠が出たらそこまでスクロールする**ようにした（一覧が数行あるだけで
画面の外に落ち、押した直後に何も変わっていないように見えるため）。

直したあとに同じ経路をもう一度通した（`dev/browser/17`〜`19`・`22`）:

```
パネル clientWidth 721 / scrollWidth 721      ← 横に溢れない（1870→721）
行7本すべて はみ出し無し
steps → 「この項目がありません」
writes → 「このレシピの申告は「scene」ですが、ステップの中身は最低でも「assets」です」
broken-json → 「6 行目のあたりでJSONとして読めなくなりました」
落ちたレシピ → 生のエラー枠は**無し**。ステップ3の理由は
              「ステップ 3（set-property）がUnityの中で失敗しました:
                [Error] [UnibridgeTools] ApplyGameObjectEdit failed:
                System.Exception: プロパティが見つかりません: thisPropertyDoesNotExist」
断ったとき → 見出しは「エラー」。前回の結果は残らない
履歴 → 「レシピ: 途中で落ちるレシピ（実測用） → Plum」
```

### F38-13. 実測に使ったもの（後始末込み）

- 一時的な置き場: `UNIBRIDGE_TOOL_DATA_DIR`。**本物の `~/.unibridge/tool-data` は最後まで触っていない**
- 蓄積した警告のバッジ（F38-1の2つ目）を出すために、
  `~/.unibridge/history/plum-avatar-testproj/adapter-outcomes.json` の
  `zz-fails-midway` の `ever*` を3つ立てた。**控えを取ってから書き換え、確認後に戻した**
- ハーネス側で踏んだ自分の罠: 「更新」ボタンはHierarchyにも履歴にもあるので、
  **DOM順で最初のものを押すと別のパネルを更新して「反映されない」ように見える**。
  F18-4（当て先を間違えても画面は正しく動いていた）と同じ形なので、
  **アプリを疑う前に、押したものが何かを確かめる**

## F39. SSEが切れると走っているジョブを「失敗」として出す件を直した（2026-08-24）

F36で「本物だがL4だけの問題ではない」として残した1件。**全パネル共通**なので別項目にしてあった。

### F39-1. 何が起きていたか

`lib/jobs.ts` は、SSEの `error` が飛んだ瞬間に
`job.stream_disconnected`（「ジョブの進捗ストリームが切断されました」）で
rejectしていた。**`error` はジョブの失敗ではなく接続の話**でしかないのに、
画面には「失敗」として出る。

レシピもメニュー実行も**べき等ではない**ので、
「失敗したように見えたのでもう一度押す」が起きると
**コンポーネントが2つ付く**。巻き戻しに至っては、押し直すとさらに前へ戻る。

同じ書き方の写しが**6箇所**あった（`lib/jobs.ts` に2つ、
`HierarchyContext` に3つ、`AutoPreviewContext`・`HistoryPanel`・`UploadPanel`
に各1つ）。`UploadContext` だけは既に保険を持っていた——
数分かかるアップロードで**SSEが無言で死ぬ**ことを実測していたため
（`error` も `done` も飛ばず、ログだけが止まる）。**同じことを他のパネルは知らなかった。**

### F39-2. 直し方

`lib/jobs.ts` に `watchJob` を1つ置いて、全員そこを通すようにした。

- SSEの `error` では**rejectしない**。EventSourceは自分で張り直すし、
  張り直せなくても2秒おきに `GET /api/jobs/:id` を見に行って決着させる
- 正常時は `done` で決まるので、**見に行く経路は使われない**
- 諦めるのは**続けて10回（＝約20秒）状態すら読めなかった時だけ**。
  そのときも「失敗しました」とは言わず、
  **「確かめられませんでした。まだ走っている可能性があります。
  もう一度押す前に、画面を取り直して現物を確かめてください」**と出す
- キューに記録が無い（古い実行は消える）場合は別の文面（`job.record_gone`）

`UploadContext` の側も、`error` で即諦めるのをやめて同じ考え方に揃えた
（**VRChat側には上がっているかもしれない**ので、上げ直させてはいけない）。

写しを潰したので、**L2・L3・L1・履歴・アップロード・プレビューにも同時に効く**。

### F39-3. ★実測（`dev/browser/30-sse-cut.mjs` / `31-sse-cut-recipe.mjs`）

「接続だけが切れて、ジョブは走っている」をそのまま作るために、
**CDPで `*/logs/stream*` だけを遮断**した（`Network.setBlockedURLs`）。
ジョブはbackendで普通に走る。

| 操作 | 結果 |
|---|---|
| Hierarchyの更新（`awaitJobDone`） | 40.7秒待っても**エラー表示なし**。走り切った |
| レシピの実行（`awaitJobResult`） | **3.5秒で「3 ステップすべて適用しました」**。結果まで受け取れている |

★**戻り値まで取れている**のが大事なところ。`done` イベントに載る `result` は
`GET /api/jobs/:id` の `job.returnvalue` と同じものなので、
**SSEを一度も受け取らなくてもレシピの結果の枠が出る**。
直す前はここで「切断されました」だけが出ていた。

ハーネス側の罠を1つ踏んだ: **遮断中は puppeteer の `elementHandle.click()` が
`Runtime.callFunctionOn timed out` で固まる**（30秒待たされる）。
ページの中で `el.click()` を呼ぶ形にすれば起きない。

## F40. ローダと実行時の独立レビューが**両方**返ってきた（2026-08-24）

F36の時点では3体中1体しか返らず、**ローダ（`adapters.ts`）と実行時
（`adapter-run.ts`）には他人の目が入っていなかった**。ブラウザ確認（F38）と
SSE（F39）を直した後の状態で、2体に**1ファイルずつ**投げ直したところ、
**両方とも返ってきた**（それぞれ22件・19件）。

投げ方はF36と同じで、**そのファイルが「守る」と宣言していることを箇条書きで渡し、
それが守れているかを確かめさせる**形にした。実装者の意図の説明も、
他方のレビューの結果も渡していない。

### F40-0. ★挙がったものを**先に再現してから**直した

`dev/tmp/verify1.mts` 〜 `verify7.mts`（使い捨て。本物のモジュールをそのまま呼ぶ）。
**7件が主張どおりそのまま再現**した:

```
日本語のファイル名     一覧は state=ok なのに getToolAdapter は null ＝実行できない
カタログの形が違う     TypeError: Cannot read properties of undefined (reading 'map')
.JSON（大文字）        一覧が [] ＝**完全に無音で消える**
schemaVersion: "2"     versionMismatch=false のまま（版違いの文言に入らない）
typeId: ","            state=ok ＝そのまま実行に進む
BOM付き                「見えない文字」についての英語エラー
権限が無いファイル      「JSONが壊れています」＋ EACCES の英文
```

**1件は再現しなかった**（後述 F40-3）。

### F40-1. ★★ローダで直した9件

| 何が起きるか | 直し方 |
|---|---|
| ★★**日本語・空白入りのファイル名が実行できない。** 一覧には `ok` で出るのに、押すと「レシピが見つかりません」。idはファイル名そのものなのに、`/^[A-Za-z0-9._-]+$/` という**隠れた制約**をファイル名に課していた | 文字種で縛るのをやめ、**守りたいこと（置き場の外へ出ない）を直接見る**。区切りを含まない＋繋いだ先が置き場の直下 |
| ★★**カタログのJSONの形が違うと、レシピ一覧が丸ごと500で消える。** `readCatalog` は壊れたJSONをnullに落とすのに、その1歩先（JSONとしては正しいが `types` が無い）が無防備 | 中身が配列かまで見て、違えば「確かめていない」に落とす |
| ★★**読めなかったレシピの控えを取らない。** `adapterWritesScene` が読めない時 `false`（控えを取らない）に倒れていた。ユーザーがちょうど保存中だと、**巻き戻せない実行が1回できあがる** | 読めないときは控えを取る側へ倒す（余計に控えても同じsha256の記録が1件増えるだけ） |
| ★`.JSON` で保存されたファイルが**完全に無音で消える** | 拡張子の判定を大文字小文字なしに |
| ★権限が無い・ディレクトリだった場合に「**JSONが壊れています**」と出る（JSONは1文字も読んでいない） | `readError` を分け、専用の文面に |
| ★`"schemaVersion": "2"`（引用符付き）が版違いとして扱われない。手書きJSONのよくあるtypo | 型を問わず「1でない値が書いてある」なら版違い。値は**書いてあったまま**見せる（数値の欄だけだと `"2"` が 0 に潰れる） |
| ★`schemaVersion` を**書き忘れた**時に「1であるべきです」と出る（「無い」と「値が違う」を分ける方針が、いちばん最初に書く欄にだけ効いていなかった） | 欠けているなら「この項目がありません」 |
| ★`typeId: ","` の1文字が通る。カタログを作る前は `unverified` → `ok` なので**そのまま実行に進む** | カンマ1つ・両側が空でない、まで絞る |
| ★BOM付きのファイルで「**見えない文字**」についての英語エラーが出る | 剥がす |
| 一覧を先に開いていないと `getToolAdapter` が置き場を作らず、配布レシピすら「見つかりません」 | `ensureToolData()` を呼ぶ |

### F40-2. ★自分が3日前に書いた `locateJsonError` に2件

F38-8で足したばかりの経路。**両方とも自分で踏んでいた**:

1. **正規表現がアンカーされていない。** `/position (\d+)/` は
   **ファイル本文の数字**にも当たる。実測 `["position 12",tru]` は短いので
   V8がファイル全体を文面に埋め込み、**本文の `12` を位置として
   `approximate: false` で断定**していた。「拾えなければ0を返す
   （**でっち上げない**）」と自分で書いた宣言に対する、唯一の
   「確信を持った嘘」の経路。→ `in JSON at position …` と**前置きごと**照合する
2. **抜粋の窓は誤りを跨いでいる。** 窓の先頭で数えれば1行手前、
   末尾で数えれば1行後ろを指す（実測: `]` が8行目のファイルで、
   先頭なら7・末尾なら9）。→ **範囲で返す**ことにした（`7〜9行目のあたり`）。
   直したい文字（末尾カンマ）は落ちた場所の少し手前にあることが多く、
   範囲ならそれも含まれる

### F40-3. 再現しなかった1件と、その扱い

「`invalid` の行にも `steps` が入っていて、型のコメント
（`ok`/`unresolved` のときだけ埋まる）と食い違う」——これは事実だが、
**指摘された実害（`adapterWritesScene` が invalid の steps を根拠にする）は
起きない**。`adapterWritesScene` を安全側に倒した時点で、
`state` を見て `invalid`/`parse-error` は「控えを取る」に落ちるようにしたため。
コメントの側を実態に合わせた。

### F40-4. 実測（Unity不要のぶん）

`dev/tmp/verify1.mts` 〜 `verify8.mts` と、既存の `l4-load` / `l4-routes` /
`l4-review-fixes` を直した後に通した。回帰なし。

**ファイル名の守りを「文字種のホワイトリスト」から
「繋いだ先が置き場の直下か」に変えた**ので、そこは念入りに測った:

```
拒否: ../secret  ../../ub-outside  ..  .  ...  a/../../secret
      /tmp/ub-outside  ..%2fsecret  \..\secret  sub/child  ""  300字
通る: マージアニメーター  my recipe  ma-merge-animator-common  レシピ (1)
```

**外へ出る経路は全部塞がったまま、日本語・空白・括弧のファイル名が使えるようになった。**

## F41. 実行時（`adapter-run.ts`）の独立レビュー（2026-08-24）

同時に投げたもう1体。**19件**。こちらもコードに当てて確かめた。

### F41-1. ★★直した4件（黙って間違ったことをする類）

| 何が起きるか | 直し方 |
|---|---|
| ★★**Play Modeに入ったことを測っているのに使っていない。** 入った直後のステップからは、Unity側が保存しても現物に残らない（`shared/index.d.ts` に自分でそう書いてある）。なのに `completedSteps` は増え続け、画面は「**すべて適用しました**」と出す。**履歴だけが「1バイトも書いていない」と言う**——同じ実行について画面と履歴が反対のことを言っていた | 入ったらそこで止める（専用のコードと文面） |
| ★★**メニューが消したものを1つも拾っていない。** Unity側は `deletedAssets` / `removedSceneRoots` を実測して返しているのに、**増えた方だけ**を読んでいた。単発のメニュー実行の画面では出しているので、**同じ項目をレシピ経由で叩いた時だけ黙る**。消えたアセットは履歴では戻せないので、言わないとどこにも残らない | 減った方も拾って画面に出す |
| ★★**メニュー実行が例外で落ちると、その回の観測が丸ごと消える。** 常駐が応答しない・時間切れの経路は、`daemon.ts` が自分で「**届いた可能性がある処理は再試行しない**」と書いている＝実行された可能性が高い。なのに `createdAssets` が空のままになり、画面は「何も残っていない」という顔で止まる（実際には `Assets/` に生成物が残りうる） | 投げる前に結果ファイルを読んで観測を拾う（呼ぶ前に消してあるので、在るなら今回のもの） |
| ★★**同じ型を2枚足したレシピで、D24（添字と一緒に型を送る）が素通りする。** 間にメニュー実行が入って前方の1枚が消えると、並びが繰り上がって**型は一致したまま別のコンポーネントを指す**。「`[DisallowMultipleComponent]` は普遍ではないので型で指すのは却下」と決めたはずが、そこへ退化していた | メニュー実行を1つでも通したら、それより前に覚えた添字を**信用しない**。後続の `set-property` は理由を言って止める（レシピを分けるか、メニューより前に設定してください） |

### F41-2. ★直した5件

- **backend側で落ちたものを「Unityの中で失敗しました」と言っていた**（F38-4で
  自分が足した経路）。同じtryの中に `edits.json` の書き込みとログ（Redis）がある。
  ENOSPC・EACCESで落ちたのにUnityのログを見に行かせることになる
  → コードを分けた（`tool_adapter_step_local_failed`）
- **結果ファイルの書き出しが `finally` で守られていない。**
  `runToolAdapter` は最後に `onLog` を叩くので、そこで落ちると
  **適用済みなのに結果が1件も残らない**。前回分は消してあるので画面の
  逃げ道も404になり、「Unityに届く前に落ちた」の枝に落ちる（実際は適用済み）。
  **宣言4がいちばん守りたかった状況そのものが抜けていた** → `finally` にした
- **`stale_view` に落とすと、Unityが言った中身が消える。**
  `CodedError` はmessageを英文で上書きするので、
  `componentIndex 4 は X のはずでしたが、現在は Y です` という**唯一の手がかり**が
  消えていた。しかも汎用の文言は「一覧を取り直して」で、レシピの添字は
  画面の一覧ではなく同じ実行の中で採れたもの＝**実行できない助言**
  → レシピ用のコードを作り、中身を添える
- **レシピ経由のメニュー実行が、メニュー側の記録に載らない。**
  D10''の記録は「次に押す前の判断材料」なのに、
  **レシピで初めて叩かれた危険な項目が、メニューのパネルでは「未実行」のまま**
  警告なしで並んでいた → 入口が違っても同じ項目は同じ観測に足す
- **`newComponentIndex` が `-1` でも受け入れていた**（C#は検査せずに書ける）。
  後続が「範囲外」の `stale_view` になり、上記の的外れな助言に合流する
  → その場で止める

### F41-3. 直していないもの（理由つき）

- **`computeExceeded` と `stepsWriteScene` が反対の判断をする**
  （メニューだけのレシピを、前者は「シーンを書き換えた」と数え、
  後者は「控えを取らない」と決める）… **本物**だが、直すと
  「メニューだけのレシピでも控えを取る」＝`menus/outcomes.ts` の冒頭で
  「戻せないものを戻せる棚に置くな」と決めた線を跨ぐ。**別の判断が要る**ので
  ここでは触らず、課題として残す
- **`menu-run.json` に `jobId` が無い**（レシピと単発実行が同じファイルを使う）…
  本物。ただし**L4だけの問題ではない**（F36で残したSSEの件と同じ形）ので、
  L2側の課題として立てる
- **64ステップ×1ステップ最大11分＝理論上10時間**、中断の口が無い …
  本物だが、キュー全体の話（アップロードも同じ）
- **`z.object` が非strictで、typoしたキーが無音で捨てられる** …
  **直す価値はあるが、既存のレシピを壊しうる**（今まで通っていたものが
  `invalid` になる）。版を上げるときに一緒にやる

### F41-4. ★実測はUnityのライセンス切れで途中まで

`dev/l4-partial.mts` を通そうとしたら、**Unityが起動しなかった**:

```
No valid Unity Editor license found. Please activate your license.
[UnityDaemon] ライセンスの紐付けが食い違っています: Legacy.MachineBinding5:
  License value (c0:95:6d:42:ec:5a) != Current context (ae:34:a1:a5:25:bd)
```

**F30-2と同じ。** macOSがプライベートWi-Fiアドレスを回すと機械紐付けが外れる。
**unibridge自身は正しく検出して型（`unity_license_unbound`）で説明している**
——ここは動いている。

したがって**F41で直したぶんは、Unityを起こす経路の実測がまだ無い**:

- Play Modeで止まること
- 消えたアセットを拾って画面に出すこと
- メニューが落ちた時に観測を拾えること
- メニューを跨いだ添字を断ること

★Unity Hubを開いてライセンスを取り直したら、`dev/l4-partial.mts` と
`dev/l4-e2e.mts` を通し直すこと。Unity不要のぶん（ローダ・ルート・
一覧の4分類・パストラバーサル）は全部通してある。

## F42. ライセンスの紐付けが外れる件を、2つのコマンドで確定させた（2026-08-25）

F0・F30-2に続き**3回目**。毎回「Unity Hubを開けば直る」で済ませていたが、
今回は開いても直らず、**どこが食い違っているのかを確定させた**。

### F42-1. ★決め手になる2つのコマンド

```sh
networksetup -getmacaddress en0
#   → Ethernet Address: c0:95:6d:42:ec:5a (Device: en0)   ← **ハードウェア本来のMAC**

system_profiler SPAirPortDataType | grep "MAC Address"
#   → MAC Address: ae:34:a1:a5:25:bd                      ← **今使われているMAC**
```

ライセンス側の値は `c0:95:6d:42:ec:5a`。つまり
**ライセンスはハードウェア本来のMACに紐付いていて、Wi-Fiがプライベートアドレスを
使っているせいで食い違っている**。

★**`ifconfig` では区別が付かない。** `ifconfig en0` が見せるのは
**今使われている方**（`ae:…`）だけで、ハードウェア本来の値は出ない。
`networksetup -getmacaddress` だけが本来の値を答える。
（なお **Claude Codeのシェルからは `ifconfig` のMACが全部 `02:00:00:00:00:00` に
伏せられて読めない**。`networksetup` と `system_profiler` は読める）

### F42-2. 見分け方（アドレスの1バイト目）

| | |
|---|---|
| `c0:95:6d:…` | 1バイト目の第2ビットが0＝**ベンダーが焼いた本物** |
| `ae:34:…` | 第2ビットが1（ローカル管理ビット）＝**OSが作ったプライベートアドレス** |

`ae` / `36` / `76` / `4e` のように**2桁目が 2/6/a/e** で終わるものは全部この類。
上の `ifconfig` の一覧では、en0以外もほとんどがこの形をしている。

### F42-3. ★「オフにしたつもり」で外れていなかった

macOS 15以降、プライベートWi-Fiアドレスの選択肢は
**「オフ」/「固定」/「変更」の3つ**で、**「固定」でもプライベートアドレスのまま**
（回らなくなるだけ）。しかも**ネットワークごとの設定**なので、
自宅で切っていても別のネットワークに繋ぐと復活する。

→ **今つないでいるネットワークで「オフ」**にすると本来のMACに戻り、
**今あるライセンスがそのまま通る**（Unity側の操作は不要）。

### F42-4. エディタを先に開いても効かない（むしろ困る）

ライセンスの紐付けは**マシン単位**なので、GUIで開いても食い違いは解消しない。
そのうえ**同じプロジェクトを開いたままにすると、Unityの排他ロックで
unibridgeの常駐がそのプロジェクトを開けなくなる**。

## F43. ライセンスが直ったので、F41で直したぶんをUnityで実測した（2026-08-25）

F42で紐付けが戻ったので、`dev/l4-partial.mts` / `dev/l4-e2e.mts` と、
今回書いた `dev/l4-menu-index.mts` を通した。

### F43-1. 回帰は無い（既存の2本）

| ハーネス | 結果 |
|---|---|
| `l4-e2e` | 3/3ステップ、`deleteAttachedAnimator=True` / `matchAvatarWriteDefaults=True`。新しい `deletedAssets` / `removedSceneRoots` も結果に入っていて空 |
| `l4-partial` | 完了2/3、ステップ3で停止、Inspectorで1つ目のフラグだけ `True`、履歴1件で巻き戻して `.cs.meta` 4件に復帰 |

**20件直した後も、前と同じ振る舞いのまま。**

### F43-2. ★★メニューを跨いだ添字を、本当に断った（`dev/l4-menu-index.mts`）

F41-1の4つ目（同じ型2枚＋メニュー実行でD24が退化する）に入れた門の実測。
`add-component` → `run-menu-item` → `set-property` と並べたレシピを走らせた。

メニュー項目は **`FaceEmo/Debug/ResetLocale`** を選んだ——
**シーンもAssetsも触らない**（表示言語の設定を戻すだけ）ので、
「メニューが走った」という事実だけを作れる。

```
ステップ1(add-component):  ok=true
ステップ2(run-menu-item):  ok=true
ステップ3(set-property):   ok=false / code=tool_adapter_index_untrusted / params={"step":3}

完了2/3ステップ / 落ちたのは3番目
観測: Assets増0 / Assets減0 / ルート増0 / ルート減0 / PlayMode=false
申告=assets / 申告超え=false
```

★**3ステップ目はUnityに一度も届いていない**（門はbackend側にある）。
届く前に断っているので、**別のコンポーネントに書き込む機会そのものが無い**。

**ローダは通す**（`state: ok`）のも狙いどおり。この並びが常に間違いなのではなく、
**添字を跨いで使うことだけ**が危ないので、止めるのは実行時が正しい。

### F43-3. メニュー側の記録にも載った（F41-2の実測）

```
FaceEmo/Debug/ResetLocale … 載っている（1回 / mode=batch）
```

レシピ経由で叩いた項目が、**メニューのパネルの警告材料にもなる**ようになった。
直す前はレシピ側の記録（idがキー）にしか残らず、
**レシピで初めて叩かれた項目がメニューの一覧では「未実行」のまま**だった。

### F43-4. まだ測れていない3つ

門を入れた4つのうち、**残り3つはUnity側に「そういう状況」を作れないと測れない**:

- **Play Modeで止まる** … Play Modeに入るメニュー項目が要る（検証プロジェクトに無い）
- **消えたアセットを拾う** … `Assets` からファイルを消すメニュー項目が要る
- **メニューが落ちた時に観測を拾う** … 常駐を実行中に落とす必要がある

いずれも**コードの上では通る形になっている**が、実測は無い。
`av3emulator` を入れればPlay Modeの経路は作れる（context.md 2章の種類D）。

---

## F44. F43-4の「測れていない3つ」を測りに行った（2026-08-25）

### F44-0. なぜ `av3emulator` ではなく自前のプローブにしたか

F43-4には「`av3emulator` を入れればPlay Modeの経路は作れる」と書いたが、**入れなかった**。

av3emulatorは「**Play Modeに入った状態で使う**」ツールで、
**メニュー項目からPlay Modeに入る導線があるとは限らない**。
入れてから「使える項目が無い」と分かる可能性がある。しかも検証プロジェクトの
パッケージ構成はL1〜L4の実測すべての土台なので、測るためだけに増やすと
**以降の測定が前と同じ条件でなくなる**。

測りたいのは「Play Modeに入るメニューを踏んだ時の**こちら**の振る舞い」であって
av3emulatorの振る舞いではない。だから `probe/UnibridgeProbeL4.cs` に
最小のメニュー項目を6つ用意した（他のプローブと違い、**他社ツールの名前は1つも出てこない**）。

### F44-1. ★消えたものを拾った（`dev/l4-observations.mts`）

レシピは**メニュー4つだけ**（`add-component` を1つも含まない）:

```
1. Unibridge Probe L4/Create Throwaway Asset   → Assets/zz-probe-l4-throwaway.anim を作る
2. Unibridge Probe L4/Delete Throwaway Asset   → それを消す
3. Unibridge Probe L4/Create Scene Root        → シーンに zz-probe-l4-root を足す
4. Unibridge Probe L4/Remove Scene Root        → それを消す
```

結果（4/4ステップ完了）:

```
Assets増  = ["Assets/zz-probe-l4-throwaway.anim"]
Assets減  = ["Assets/zz-probe-l4-throwaway.anim"]
ルート増  = ["zz-probe-l4-root"]
ルート減  = ["zz-probe-l4-root"]
申告=assets / 申告超え=false
```

F41で足した `absorbObservations()` の `deletedAssets` / `removedSceneRoots` が
**両方とも実際に載った**。以前は `addedSceneRoots` しか読んでおらず、
「消えた」側は画面に出るはずのフィールドが常に空だった。

**作る→消すを別ステップに分ける必要がある。** `RunMenuItem` は1回の実行の前後で
`Assets/` の**直下だけ**を数える（`SnapshotAssetsTopLevel()`）ので、
同じ項目の中で作って消すと前後が同じになり、何も観測されない。
サブフォルダに作っても数えられない。

### F44-2. 踏んだ罠2つ（ハーネス側）

**(a) メニュー一覧のルートは `/items` で、`/` ではない。**
`/` を叩くと本文が空で返り、`items` が `undefined` になる。
プローブの項目が**0件に見えた**ので「Unityがコンパイルしていない」と誤読しかけたが、
`menu-items.json` を直接見たら6件とも載っていた。

**(b) ★`/run-result` はジョブの身元を持たない。**
上の(a)でレシピが `unresolved` になり、ジョブは**拒否された**（`rejected`）。
それなのにハーネスは `/run-result` を読んで**前回（`l4-menu-index`）の結果**を
今回の結果として表示した——「完了2/3ステップ / `tool_adapter_index_untrusted`」という、
今回のレシピには存在しないステップ構成が出た。

F41-3で `menu-run.json` に `jobId` が無いことを積み残しにしてあるが、
**`tool-adapter-run.json` も同じ**。拒否・失敗のあとに古い結果を読む経路が実在する。
ハーネス側は「走らせる前に結果ファイルを消す」「レシピが `ok` でなければ止める」の
2つで塞いだが、**製品側は塞いでいない**（次の版で `jobId` を入れる）。

> ★**訂正（2026-08-25、F45で実装しに行って分かった）。**
> 上の「`tool-adapter-run.json` も同じ」は**間違い**。
> `ToolAdapterRunResult` は最初から `jobId` を持っていて（`adapter-run.ts:170`）、
> 画面も `fallback.jobId === jobId` で突き合わせてから出している
> （`ToolAdaptersPanel.tsx:418`。F35-10 で入れたもの）。
> **身元を見ていなかったのはハーネスだけ**で、製品のレシピ側は塞がっていた。
> 「拒否されたのに前回の結果が出た」のはハーネスの症状であって、
> それをそのまま製品の症状として書いてしまっていた。
> **実際に身元を持っていなかったのは `menu-run.json` の側だけ**（→ F45）。

### F44-3. ★★Play Modeで本当に止まった（`dev/l4-playmode.mts`）

レシピは2ステップ。1つ目でPlay Modeに入り、2つ目は走らないはず:

```
ステップ1: Unibridge Probe L4/Enter Play Mode
ステップ2: Unibridge Probe L4/Create Scene Root
```

結果（`UNITY_DAEMON_MODE=batch`。**batchmodeでもPlay Modeには入れた**）:

```
[UnibridgeTools] …Enter Play Mode を実行しました（execute-menu-item / 戻り値=True / 14ms）
[Warning] [UnibridgeTools] このメニューはPlay Modeに入りました。以降の編集は保存されません
[ToolAdapters] zz-probe-playmode: ステップ1（run-menu-item）で止まりました。
               0件は適用済みで、巻き戻していません

完了0/2ステップ / 落ちたのは1番目
  ステップ1(run-menu-item): ok=false / code=tool_adapter_play_mode / params={"step":1}
playModeEntered=true
```

**2つ目は走らなかった。** F41で足した門が、実際にPlay Modeに入った時に効いた。

検出の仕組みは `playModeAfter = isPlaying || isPlayingOrWillChangePlaymode`。
`EditorApplication.isPlaying = true` は**そのフレームの終わり**に効くので、
メニューから戻った直後に見ているのは `isPlayingOrWillChangePlaymode` のほう。
つまり**実際にPlay Modeが始まる前に**気づいて止めている。

### F44-4. ★副産物: batchmodeでPlay Modeに入ると、常駐Unityが応答しなくなる

プローブには「入ったら即座に抜ける」安全網（`playModeStateChanged` +
`SessionState` でドメインリロードを跨ぐ）を仕込んであったが、**効かなかった**。
門が止めた**次の**リクエストで:

```
[UnityDaemon] 終了させます（応答しなくなったため） (pid=12496)
[UnityDaemon] 正常終了しなかったため強制終了します (pid=12496)
[UnityDaemon] 起動します (port=53062, …)
[UnityDaemon] 起動しました (14.0秒, pid=13375)
```

**`daemon.ts` の凍結監視が自分で気づいて、殺して、立て直した。**
その後の `hierarchy-dump` は普通に完了している。

これは門の正しさを二重に裏づける。Play Modeに入った時点で
**この常駐はもう使えない**（14秒かけて作り直すしかない）ので、
「残りのステップを続ける」選択肢はそもそも成立していなかった。
止めずに進んでいたら、2つ目以降は**応答しない常駐に投げ続けて**、
凍結監視が起きるまで待たされた上で「適用しました」と言っていたことになる。

### F44-5. ★`ProjectSettings/` は何も観測していない

L4のプローブを走らせた後、検証プロジェクトに**申告していない差分**が出た:

```
 M ProjectSettings/ProjectSettings.asset   legacyClampBlendShapeWeights: 0 → 1
 M ProjectSettings/QualitySettings.asset   realtimeGICPUUsage: 25 → 50 （×6）
```

中身はUnity自身が既定値を書き直しただけ（レシピが触った値ではない）。
問題はそこではなく、**`exceededDeclaration` がこれを一切見ていない**こと。

`SnapshotAssetsTopLevel()` が数えるのは `Assets/` の直下だけで、
`ProjectSettings/` も `Packages/` も `ProjectSettings/Packages/` も範囲外。
つまり `writes: "assets"` と申告したレシピが `ProjectSettings/` を書き換えても
**申告超えにならない**。D26の「申告と観測を突き合わせる」は、
**`Assets/` の直下という狭い窓から覗いているだけ**だと明示しておく。

どのステップで出たのかは切り分けていない（Play Mode入りが最有力。
Unityは再生に入るときに設定を再直列化する）。切り分けにはUnityの起動が
もう1往復要るのと、**どのステップかに関わらず窓の狭さは変わらない**ので、
ここでは範囲の話として記録するに留める。

### F44-6. 残る1つ「メニューが落ちた時に観測を拾う」は、**ほぼ到達しない経路**だと分かった

コードを追い直したところ、salvage（`catch` の中で `menu-run.json` を読む）に
入れる条件がかなり狭い:

- メニューの中で例外が出た → `RunMenuItem` の**内側**の `try` が拾い、
  `failureCode = "menu_threw"` を**書いた上で**正常応答する。`catch` には来ない
- メニューが固まった／常駐が死んだ → `WriteMenuRunResult()` まで到達していないので、
  **`menu-run.json` はそもそも無い**。拾うものが無い

`catch` かつ結果ファイルが在るのは「**結果を書いた後、完了を返す前に**
転送が切れた」ときだけ——ミリ秒単位の窓。
状況を作るには常駐をその窓で殺す必要があり、狙って当てられない。

**測れないので測っていない**が、コードの上では
`readResult()` が `null` を返せば何もしないので、外した側に倒れている（安全側）。
拾えるはずのものを拾い損ねる可能性は残るが、**そこに `createdAssets` が
残っている確率自体が低い**ことが分かったので、F43-4に書いた優先度は下げてよい。

---

## F45. 積み残しの `jobId` を入れに行ったら、半分は最初から入っていた（2026-08-25）

F44-2bで「結果ファイルがジョブの身元を持っていない」と書いたので、
`tool-adapter-run.json` と `menu-run.json` の両方に入れるつもりで着手した。

### F45-1. ★レシピ側は塞がっていた。**症状はハーネスのものだった**

`ToolAdapterRunResult` は最初から `jobId` を持っている（`adapter-run.ts:170`。
`worker.ts:547` が `String(job.id)` を渡している）。画面も、失敗時に
`/run-result` を読む枝で **`fallback.jobId === jobId` を確かめてから出す**
（`ToolAdaptersPanel.tsx:418`）。F35-10で入れたものがそのまま効いていた。

**身元を見ずに読んでいたのはハーネス（`l4-observations.mts`）だけ。**
「拒否されたのに前回の結果が出た」を製品の症状として書いたのが誤りだった。

> **教訓**: 実測中に踏んだ症状を積み残しに書くとき、
> **それがハーネスの症状か製品の症状かを分けて書く**。
> ハーネスは製品の経路を通ってはいるが、**画面が持っている防御を持っていない**。

### F45-2. ★本当に身元が無かったのは `menu-run.json` の側

こちらは**Unityが書いている**（`UnibridgeMenus.cs:525`）ので、
backendのジョブidを知りようがない。渡すなら引数を1つ増やして
Unity側にも受け口を足すことになる——L4以降「Unityにコードを足さない」で
通してきたので、**読んだ直後にbackendが焼き込む**形にした
（`worker.ts` の `stampJobIdOnMenuRun`）。

いま画面が壊れているわけではない。`MenusPanel` は
**ジョブの完了を待ってからしか読まない**ので、ワーカーが実行前に消した
今回のファイルしか見えない。壊れるのは
**レシピ側と同じように「失敗時にも読む」枝を足した瞬間**で、
そのとき何の警告も出ずに前回の結果が出る。

- `MenuRunResult.jobId` を追加（**Unityは書かない**ことを型のコメントに明記）
- `worker.ts`: `menu-run` の後・記録の前に焼き込む。**失敗させない**
  （身元が付かなければ読む側が使わないだけで、実行はもう終わっている）
- `MenusPanel`: `runResult.jobId !== job.id` なら結果を出さず `menus.result_not_mine`
- レシピ（L4）の中のメニュー実行が書いたものは `jobId` が空のまま。
  **これも「確かめられない」側に倒れる**ので、そのままでよい

### F45-3. なぜ「ワーカーで消す」だけでは足りないのか

結果ファイルを消しているのは**ワーカーの中**（`worker.ts` の各 case の頭）。
ジョブが**ワーカーに届く前に断られる**と、消す者が誰もいない。
F44-2bで踏んだのはまさにこれで、レシピが `unresolved` のまま投入されて
`rejected` になり、**前回の実行のファイルがそのまま残っていた**。

だから「投入時に消す」ではなく「**読む側が身元を照合する**」に倒す。
消す側をいくら増やしても、消し損ねた経路が1つでもあれば同じ症状が出る。
照合なら、**消し損ねていても古い結果は使われない**。

---

## F46. `.strict()` を先送りにした理由は、数えたら外れていた（2026-08-25）

積み残しに「レシピのスキーマを `.strict()` にする（**いま通っているレシピが
無効になるので、次の版で**）」と書いてあった。入れる前に数えたところ、
**そもそも壊れるレシピが無かった**。

### F46-1. レシピは1本しか無く、未知のキーを持っていない

`tool-data/adapters/` に在るのは `ma-merge-animator-common.json` の1本だけ
（`~/.unibridge/tool-data/adapters/` も同じ実体）。
根も各ステップも既知のキーしか書いていないので、`.strict()` を入れても `ok` のまま。

> **教訓**: 「壊れるものがあるから次の版で」と書くときは、**その時に数える**。
> 数えずに書いた先送りは、後から読むと根拠のある判断に見えてしまう。

### F46-2. 黙って捨てる方が危ない

既定のzodは知らないキーを**落として通す**。必須キーの打ち間違いは
「この項目がありません」になるので気づけるが、**存在しないキーを足した場合は
何も起きない**——`"continueOnError": true` や `"optional": true` のような、
書いた人が「効いている」と思っている指定が、一行の警告も無く無視される。

レシピは他人のプロジェクトを書き換えるものなので、
**「書いたのに効かない」を静かに通す方が、断るより危ない**。

### F46-3. 断り方も画面の言葉にした

zodの `unrecognized_keys` を `default` に落とすと、
`Unrecognized key(s) in object: 'optional'` という**英文がそのまま画面に出る**
（F38-5で塞いだ穴と同じ形）。`tool_adapter_issue_unknown_key` を足して、
**どのキーが余計なのか**まで訳文に差し込むようにした。

### F46-4. 実測（`dev/l5-strict-schema.mts`。**Unityも Redisも要らない**）

```
==== 1. いま在るレシピが壊れていないか ====
  ma-merge-animator-common: ok … ★読めた

==== 2. 知らないキーを足したら断るか ====
  状態: invalid
    steps.0: tool_adapter_issue_unknown_key / {"keys":"optional"}
    (根): tool_adapter_issue_unknown_key / {"keys":"continueOnError"}
  結果: ★断った
        理由の件数=2（想定どおり）
        zodの英文に落ちたもの=0件
```

**根とステップの両方**で拾えている。`steps.0` のようにどのステップかも出る。

---

## F47. 観測窓を広げるのは「窓を広げる」だけでは終わらない（2026-08-25、着手前の分析）

積み残しの最後、「`exceededDeclaration` が見ているのは `Assets/` の直下だけ」
（F44-5）に手を付けようとして、**窓を広げるだけでは意味が無い**ことが分かった。
実装には入っていない。

### F47-1. ★申告の語彙に「`Assets` の外」が無い

```ts
const WRITES_RANK: Record<ToolAdapterWrites, number> = { none: 0, scene: 1, assets: 2 };
```

`assets` が**天井**。`writes` は `none` / `scene` / `assets` の3つしかない。
だから `ProjectSettings/` を書き換えたことを観測できるようにしても、
`assets` と申告したレシピは**永遠に「申告超え」にならない**。
観測だけ増えて、判定は何も変わらない。

窓を広げるなら、同時にどちらかを決めることになる:

- **(a) 天井を足す**（`project` のような段を `assets` の上に作る）。
  `writes` の enum・`minimumWrites()`・訳文・スキーマの版が動く。
  既存レシピは `scene`/`assets` のままなので壊れないが、**語彙を増やす判断**になる。
  「`ProjectSettings` を書き換えると約束するレシピ」に意味があるのか、という問いが残る
- **(b) 判定には混ぜず、観測として別に出す**（「`Assets` の外にも変化があった」）。
  語彙は動かない。申告は「作者が約束できること」に限る、という立場

**(b)の方が小さく、たぶん正しい。** 申告は作者の約束であって、
`ProjectSettings` を書き換える約束に意味があるとは思えない。
ただし**どちらを選ぶかで作るものが変わる**ので、ここは決めずに置く。

### F47-2. ついでに見つけた: 判定は「増えたもの」しか見ていない

```ts
const observed =
  result.createdAssets.length > 0 ? "assets"
  : result.addedSceneRoots.length > 0 || result.completedSteps > 0 ? "scene"
  : "none";
```

`deletedAssets` と `removedSceneRoots` が**入っていない**。
F44-1で「消えたものを拾えた」と確かめたのに、
拾った値は**判定には使われていない**（結果には出るので画面には見える）。

`writes: "scene"` と申告したレシピが `Assets/` のファイルを**消した**場合、
`createdAssets` は空なので `observed` は `scene` 止まりで、申告超えにならない。
**消すのは作るより戻しにくい**ので、ここは作る側と同じに扱うべきに見える。
これも上の(a)/(b)と同じ場所を触るので、まとめて決めるのがよい。

### F47-3. 走査のコストは問題にならなさそう（ただし別物の測定）

検証プロジェクトでの件数と、再帰列挙にかかった時間:

| 範囲 | 件数（`.meta` 除く） | 実測 |
|---|---|---|
| `Assets/` 直下（いまの窓） | 7 | — |
| `Assets/` 配下ぜんぶ | 256 | 約30ms |
| `+ ProjectSettings/` | +26 | 同上 |
| `+ Packages/` | +3580 | 約35ms |

1回の実行で前後2回撮るので、全部入れても**70ms程度**。
`Packages/` の3580件を足しても5msしか増えていないので、
件数に対しては十分に緩い（1件あたり約1.4µs）。

> ★**これは `find` をmacOSのページキャッシュが温まった状態で回した値**であって、
> Unityの `Directory.GetFileSystemEntries` を再帰させた値ではない。
> 桁の見当を付けるためのもので、**採用するなら実際のC#側で測り直すこと**。

---

## F48. 観測窓を広げた。ただし「判定」は元から動いていなかった（2026-08-25）

F47で(a)/(b)の判断を仰ぎ、**(b)「判定に混ぜず、観測として別に出す」**で進めた。

### F48-1. ★直下しか見ていなかったので、**既にあるフォルダの中は完全に盲点**だった

`SnapshotAssetsTopLevel()` は `Directory.GetFileSystemEntries("Assets")` の
1段だけ。新しいフォルダを作る処理は直下に現れるので拾えていたが、
**`Assets/Scene/` のような既存フォルダに書かれたもの**は何も観測されない。
bakeが2回目以降に同じ生成先へ書くケースが、まさにこれに当たる。

再帰（`SearchOption.AllDirectories`）に変えた。`.meta` は引き続き数えない。
`GetFiles` ではなく `GetFileSystemEntries` のままにしてある——
**空のフォルダが増えた場合、中身が無いので `GetFiles` では見えない**。

### F48-2. `Assets` の外は別の欄にした

`ProjectSettings/` と `Packages/` を `createdOutside` / `deletedOutside` へ。
**申告の判定には入れない**（理由はF47-1）。Unity側でも警告を1行出す——
F44-5では `ProjectSettings/` に差分が残っていたのに、
**それが分かったのは `git status` を見たからで、unibridgeは何も言っていなかった**。

多いときは200件で切る（`ObservationLimit`）。bakeは数百件作ることがあり、
そのまま並べると結果のJSONも画面のリストも読めなくなる。
**切ったことは `*Total` で分かる**ので隠れない。

### F48-3. ★★判定（`exceededDeclaration`）は**構造上いつも false**

F47-2で「判定が消えた方を見ていない」と書いたので直した
（`deletedAssets` / `removedSceneRoots` も数える）。
直してから気づいたが、**この判定はそもそも true になりようがない**:

| レシピの中身 | 申告の下限 | 観測されうる最大 | 超えるか |
|---|---|---|---|
| `run-menu-item` を含む | `assets` | `assets`（語彙の天井） | **ない** |
| 含まない（`add-component` 等） | `scene` | `scene` | **ない** |

申告が下限を**下回るとローダが `invalid` にして実行させない**ので、
実行に到達したレシピは必ず「申告 ≧ 下限 ≧ 観測」になる。
実測でも、入れ子の生成と削除を両方観測した上で `申告超え=false` だった。

つまり `exceededDeclaration` は**D26の意図（申告と実測の突き合わせ）を
果たしていない**。意味を持たせるなら、比べる相手を
「申告 vs 観測」から「**下限 vs 観測**」に変える必要がある——
`writes: "assets"` と広めに申告したレシピが実際にはシーンしか触らなかった、
のような**過大申告**を言う方向。

> **今回入れた「消えた方も数える」は無害だが、効果も無い。**

#### ★決着: 変えない（2026-08-25、持ち主の判断）

**「下限 vs 観測」には変えない。** 理由:

- `writes` は「**この実行で何が起きたか**」ではなく、
  **「起こりうる書き込み範囲」を安全側に申告するもの**。
  今回の実測結果と一致しないのは、仕様どおりの正しい振る舞いである
- したがって**過大申告を警告する必要はない**。広めに申告した人を責める形になり、
  この関数のコメントが元々戒めていた「**狭く申告して黙っている方が得**」を
  自分で招くことになる
- **D26の目的は、各観測結果を具体的に表示・保存できていれば満たされる。**
  `createdAssets` / `deletedAssets` / `createdOutside` / `deletedOutside` /
  `addedSceneRoots` / `removedSceneRoots` は、結果ファイルにも画面にも出ている

**`exceededDeclaration` が現構成では常に false になることは、既知の事実として
記録するに留める。** バグではないので直さない。
この関数と、それを読む画面側の枝（`adapters.result_exceeded`）を
**消すか作り直すかは将来の別課題**とする。
コード側（`adapter-run.ts` の `computeExceeded`）にも同じ趣旨を書いてある——
後から読んだ人が「常に false ＝バグ」と読んで直しにこないように。

### F48-4. 実測（`dev/l4-observe-wide.mts`）

プローブに4項目を足した（`Create/Delete Nested Asset`、`Create/Delete Outside File`）。
入れ子は `Assets/Scene/`（**元から在るフォルダ**）、外は `ProjectSettings/`。

```
  観測:
    Assets増      = ["Assets/Scene/zz-probe-l4-nested.anim"]
    Assets減      = ["Assets/Scene/zz-probe-l4-nested.anim"]
    Assets外・増  = ["ProjectSettings/zz-probe-l4-outside.txt"]
    Assets外・減  = ["ProjectSettings/zz-probe-l4-outside.txt"]
    申告=assets / 申告超え=false

  結果1: 増=★拾えた / 減=★拾えた      （既にあるフォルダの中）
  結果2: 増=★拾えた / 減=★拾えた      （Assets の外）
  結果3: ★false のまま                  （判定には混ぜていない）
```

Unity側の警告も出た:
`[UnibridgeTools] Assets の外にも変化がありました（ProjectSettings/zz-probe-l4-outside.txt）。**申告の判定には含めていません**が、元に戻すかは git で確かめてください`

**今回は `ProjectSettings/` に差分が残らなかった。** F44-5で残ったのは
Play Modeに入った回で、通常のメニュー実行では起きないらしい——
F44-5に「どのステップかは切り分けていない（Play Mode入りが最有力）」と
書いた見立てを補強する材料になった。
