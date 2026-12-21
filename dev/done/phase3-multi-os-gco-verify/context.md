# Phase 3「複数OS完全対応の仕上げ」タスク2: linux-host実機検証

## 位置づけ

`dev/done/phase3-multi-os/`（タスク1、windows-host上で実施した静的コード監査＋修正）の続き。
タスク1は「windows-host(Windows)上では linux-host 実機で動かせないため、憶測で直さず要検証項目として残す」
という方針を取っており、本タスクはその**残項目を linux-host(Fedora Linux 44) 実機で実際に確認する**もの。

## 実行環境（このセッションで構築したもの）

linux-host = `linux-host` / Fedora Linux 44 / kernel 6.19.10 / **QEMU-KVM仮想マシン**（virtio-gpu）。

| 項目 | 状態 |
|---|---|
| Unity Editor 2022.3.22f1 | 既に導入済み `~/Unity/Hub/Editor/2022.3.22f1/Editor/Unity`（windows-hostと同一バージョン） |
| Unity Hub | 既に導入済み `/usr/bin/unityhub` |
| `xvfb-run` / `Xvfb` | 既に導入済み `/usr/bin/` |
| Node.js | 既に導入済み v22.22.2 |
| pnpm 11.18.0 | **本セッションで導入**（`corepack`が同梱されていなかったため `npm install -g --prefix ~/.local pnpm`。sudo不要・`~/.local/bin`はPATH上） |
| vrc-get 1.9.2 | **本セッションで導入**（GitHub Releasesのmusl静的ビルドを`~/.local/bin/vrc-get`へ。cargo未導入のためRustツールチェーンは入れていない） |
| Redis | **本セッションで導入**（dockerが無く**podmanのみ**。`podman run -d --name unibridge-redis -p 6379:6379 docker.io/library/redis:7-alpine`） |
| `packages/backend/.env` | **本セッションで作成**（Linuxパス。gitignore済みなのでコミットされない） |
| 検証用プロジェクト | **本セッションで作成** `~/Documents/git-cloned/gco-testproj` |

### windows-hostとの重要な差分

- **docker が無い（podmanのみ）**。ルート`package.json`の`docker:up`（`docker compose up -d`）は
  linux-hostではそのままでは動かない。今回はpodmanで直接コンテナを起動して回避した。
  `podman-compose`も未導入。**コード側の対応は行っていない**（後述）
- **Unityのライセンスが未アクティベート**（`No ULF license found` / `Pro License: NO`）。
  それでも `-batchmode -executeMethod` は正常に完走することを実測で確認した
- **`/tmp` が tmpfs、`/home` が btrfs で別ファイルシステム**。タスク1のEXDEV修正が
  linux-hostでは実際に必要（詳細は findings.md）

## 検証用プロジェクトについて（最終形）

セッション後半でユーザーが linux-host に実アバター `sample-avatar` をクローンしたため、
**windows-host の `phase0-testproj` と同じ流儀**（`.git`を除いてコピーし`git init`し直した
使い捨てプロジェクト）で `~/Documents/git-cloned/sample-avatar-testproj` を作成し、
こちらを主たる検証対象とした。

- 185MB / 追跡ファイル7069件 / Unity 2022.3.22f1（linux-hostのEditorと一致）
- VRChat Avatars SDK 3.10.4・Modular Avatar・lilToon・FaceEmo 等 11パッケージ
- `Assets/Editor/UnibridgeTools.cs` 配置済み、初回コミット済み
- シーン3つ（`Assets/Scene/base.unity` が本体）

これにより「実アバターでの描画検証」「Unity冷起動の実測」という
**Phase 0以来の積み残しも本セッションで解消できた**（findings.md 7節）。

セッション前半に作った素のプロジェクト `gco-testproj` も対照用として残してある。

## 検証用プロジェクトについて（セッション前半・素のプロジェクト）

windows-hostの`phase0-testproj`（sample-avatarのコピー）に相当するものがlinux-hostには無い。
実アバターアセットはlinux-host上に存在しないため、`gco-testproj`は
**Unityの`-createProject`で作った素のプロジェクトに、`unity-editor/UnibridgeTools.cs`と
テスト用シーン生成スクリプトを置いたもの**とした。

シーン`Assets/Scenes/TestScene.unity`の構成（アバターの階層を模した最小構成）:

```
Main Camera
Directional Light
TestAvatar
├── Body (Capsule / MeshFilter, MeshRenderer, CapsuleCollider)
├── Armature
│   └── Hips
│       └── Head (Sphere)
└── HiddenPart (非アクティブ ← 非アクティブ表示の確認用)
```

`UnibridgeTools.cs`はVRCSDKの型に直接依存しない設計なので、SDK未導入のこの
プロジェクトでもコンパイル・実行できる（実際にコンパイルエラー0で完走）。

**限界**: 実アバター（SkinnedMeshRenderer中心・多数のマテリアル・VRCAvatarDescriptor）
での描画は検証できていない。ジオメトリ描画・自動フレーミング・階層ダンプの
パイプラインが Linux で通ることの確認に留まる。

## 結論

タスク1が挙げた**実機検証待ち3項目はすべて「修正不要」で決着**した。
`-force-vulkan`を外す必要は無く、ALCOM設定パスの推測も正しく、vrc-getのPATH解決も
そのまま機能する。実アバターでの描画・VPM・Git・Hierarchy・Inspectorも
Linux上で一通り動作することを確認した。**多OS対応としてのコード変更は無い**（検証のみ）。

ただし実アバターを使った検証の副産物として、**多OS対応とは無関係な既存バグを1件発見**した
（Hierarchyダンプが`JsonUtility`のネスト深さ制限で深さ11以上を静かに切り捨てる）。
1セッション1タスクの方針に従い今回は修正せず、次タスクの最有力候補として申し送る。

詳細な実測ログと判断根拠は `findings.md`、チェックリストは `tasks.md` を参照。
