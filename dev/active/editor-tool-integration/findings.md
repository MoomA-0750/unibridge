# Findings — プロジェクトに入っているエディタ拡張を unibridge から使う

実測で分かったことを、区切りごとに追記していく。決定事項は `plan.md`、着手前の事実は `context.md`。

---

## F0. 実測は Unity のライセンスで止まっている（2026-08-20）

`-batchmode -executeMethod` での起動が **`No valid Unity Editor license found.`** で即終了する。
プローブ（`probe/UnibridgeProbe.cs`）は書けているが、まだ1項目も走っていない。

### 原因（`~/Library/Logs/Unity/Unity.Licensing.Client.log` で特定）

```
Legacy.MachineBinding5: License value (c0:95:6d:42:ec:5a) != Current context (86:4a:2d:a6:c1:23)
Legacy MachineBinding validation failed
… Found 0 entitlements
```

- ライセンス `~/Library/Unity/licenses/UnityEntitlementLicense.xml` は**期限内**
  （`UpdateDate 2026-09-13`、Unity Personal）。切れたわけではない。
- 失敗しているのは**マシン紐付け**。ライセンスは `Legacy.MachineBinding5` として
  Wi-Fi の MAC アドレス `c0:95:6d:42:ec:5a` を焼き込んでいる。
- `networksetup -listallhardwareports` が返す **en0 本来のMACは `c0:95:6d:42:ec:5a`**
  （`c0:95:6d` はAppleのOUI）。ところが現在の `ifconfig en0` は `86:4a:2d:a6:c1:23` で、
  第2ニブルにローカル管理ビットが立った**ランダムMAC**。
- つまり **macOS の「プライベートWi-Fiアドレス」がローテートし、
  ライセンスの紐付け先とズレた**。8/14には `Found 2 entitlements` で通っていた。
- 併せて `Token not found in cache` も出ており、サインインの資格情報が無いので
  ライセンスの**再発行による自動復旧もできない**。

### 直し方

| | 内容 | 持続性 |
|---|---|---|
| A | 対象のWi-Fiネットワークで「プライベートWi-Fiアドレス」をオフにする。en0が `c0:95:6d:42:ec:5a` に戻り、**今あるライセンスがそのまま通る**（サインイン不要） | ローテートに影響されなくなる |
| B | Unity Hub にサインインし直してライセンスを再発行する | 次のローテートで**また壊れる** |

**Aが本筋。** どちらもGUI操作なのでCC側からは実施できない。

### これは unibridge 自身の問題でもある

- 常駐Unityは**同じ理由で、2週間おきに無言で起動しなくなる**。しかも失敗は
  「ライセンスが無い」という、機能の不具合と見分けのつかない形で出る。
- 対策として、起動失敗時に Unity のログから
  `Legacy MachineBinding validation failed` / `No valid Unity Editor license found`
  を拾い、**「ライセンスのマシン紐付けが外れた」という専用のエラーコードで返す**必要がある。
  `api-errors.ts` に `unity_license_unbound` を足す（`plan.md` L0 に追加すべき項目）。

---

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

## 未測定（Unityが起動でき次第）

`tasks.md` 1章のうち、F1で片付いた `/ping` 以外は全部残っている。最優先は変わらず
**NDMF Manual bake 直後に同じシーンを開き直して、bake結果が残るか消えるか（D26）**。
プローブの S13 がこれを測る（bake → ルート差分 → `OpenScene(同じパス, Single)` → 再度ルート差分）。
