# Context — 通常のアバター改変をWebUIだけで最後まで通す

依頼（2026-10-05 夜間）:
> 新規プロジェクトの作成、アセットのインポート、シーン作成、諸々の配置から衣装変え、
> modular avatarのセットアップ、faceemoの起動から表情作成というように、通常のアバター改変で、
> 人々は何をどういう流れでやってどういうツールを使うか調べて、それら一連の作業を実際にやってみて、
> それがWebUI上で不自由なく実行できることを確認してください、またそれができない場合
> それができることを目標としてください

## 1. 人々がやっている流れ（調査。出典は末尾）

| # | 手順 | Unity上で触るもの | 生まれるもの |
|---|---|---|---|
| 1 | プロジェクト作成 | VCC/ALCOM → テンプレ「Avatars 2022」 | 空のプロジェクト＋VRChat SDK |
| 2 | パッケージ追加 | VCC/ALCOM の Manage Project で「+」（MA・lilToon・FaceEmo・AAO・Gesture Manager） | `Packages/` |
| 3 | unitypackage のインポート | ダブルクリック or `Assets > Import Package > Custom Package...` → 全部チェックのまま Import。順番は シェーダー → アバター本体 → 衣装 | `Assets/<作者>/...` |
| 4 | シーン | **大半は新規シーンを作らない**（既定のSampleSceneかアバター同梱シーン） | — |
| 5 | アバター配置 | Project の `.prefab` を Hierarchy へドラッグ。**unpackしない** | シーンにPrefabインスタンス |
| 6 | 衣装配置 | 衣装 prefab を**アバターのルートの子へ**ドラッグ | 子のPrefabインスタンス |
| 7 | Setup Outfit | 衣装を右クリック → `Modular Avatar > Setup Outfit`（MenuItem `GameObject/Modular Avatar/Setup Outfit`、`SetupOutfit.SetupOutfitUI(GameObject)`） | 衣装Armatureに MA Merge Armature、衣装ルートに MA Outfit Root / MA Mesh Settings、ボーン名の正規化、Aポーズ合わせ |
| 8 | 元の服を消す | GameObject のチェックを外す / Delete / EditorOnly タグ | — |
| 9 | 素体の食い込み対策 | Body の SkinnedMeshRenderer → BlendShapes（shrink系） | — |
| 10 | 衣装のON/OFF（任意） | 右クリック → `Modular Avatar/Create Toggle` | MA Object Toggle / Menu Item / Menu Installer |
| 11 | FaceEmo 作成 | 上部メニュー `FaceEmo/New Menu` → FaceEmo オブジェクトのInspectorから起動 → MainWindow | シーンに FaceEmo オブジェクト |
| 12 | 表情作成 | パターン追加 → 表情追加・条件（手・ジェスチャー）→ サムネイルから新規Clip → 表情エディタでシェイプキー | `.anim` |
| 13 | Apply to Avatar | FaceEmo MainWindow の ApplyButton → 確認ダイアログ | アバター直下に FaceEmoPrefab（MA Merge Animator / Menu Installer / Parameters）、`Assets/Suzuryg/FaceEmo/Generated/<日時>/` |
| 14 | 確認・アップロード | Gesture Manager で Play / SDK Control Panel → Build & Publish | — |

FaceEmo は MA が入っていないと起動しない（`FaceEmoLauncher.CanLaunch`）。
FaceEmo の Apply は **UI Toolkit のボタンからしか呼べない**（外から叩くならリフレクション）。

## 2. 素材（このマシンにあるもの）

- アバター: `~/Downloads/Plum_v1.0.1/Plum_v.1.0.1.unitypackage`（あまとうさぎ「Plum」）。
  `Plum.prefab` / `Plum_kisekae.prefab` / `Kaihen_prefab/Plum_kaihen*.prefab` を含む
- **別売りの衣装は無い。** 代わりに `Plum.fbx` から服のレンダラ（FX/Costume の名前）と
  Armature だけを残したプレハブを作り、別GUID・別パスで `E2E_Outfit.unitypackage` に
  書き出して使う（本物の衣装と同じ「Armature＋SkinnedMesh」の構造。作り方は findings.md）

## 出典

- MA 衣装チュートリアル: https://modular-avatar.nadena.dev/ja/docs/tutorials/clothing
- MA ソース: https://github.com/bdunderscore/modular-avatar（`Editor/SetupOutfit.cs`、`Editor/Inspector/Menu/ToggleCreatorShortcut.cs`）
- FaceEmo チュートリアル: https://suzuryg.github.io/face-emo/ja/docs/tutorials/simple-menu/
- FaceEmo ソース: https://github.com/suzuryg/face-emo（`Editor/AppMain/FaceEmoLauncher.cs`、`Editor/Detail/AV3/FxGenerator.cs`）
- 全体の流れ: https://note.com/ototolia/n/n6529a9ee9023 / https://daisuki-vrc.com/modularavatar-kisekae / https://qiita.com/qb96messy/items/473a97e75cd59c216078
