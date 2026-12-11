/**
 * 画面に文章として出るエラーの返し方。
 *
 * **backendは日本語を持たない**（S9・`dev/done/i18n/context.md` 5章）。
 * コードと値を返し、**frontendが表示する時点の言語で訳す**。辞書は
 * `packages/frontend/lib/i18n/` の1か所だけに置く。
 *
 * `error` に英語の文章も載せるのは、frontend以外の読み手（curl・`fetch`）と、
 * frontendが知らないコードを受け取った時の落ちどころのため。
 * **ここの英語は辞書ではない。** 画面に出るのはfrontendが訳した方で、
 * この文面が出るのは「コードを知らない」時だけ。
 *
 * ログ行はこの仕組みに載せない（Q30）。Unityとvrc-getの生出力が
 * そのまま混ざる場所なので、訳しても揃わない。
 */

/** frontendの辞書の `error.<code>` と対応する */
export type ApiErrorCode =
  | "project_not_selected"
  | "assistant_busy"
  | "project_not_found"
  | "project_not_open"
  | "project_switched"
  | "not_a_git_repo"
  | "already_git_repo"
  | "outer_repo_tracks_project"
  | "hierarchy_not_dumped"
  | "inspector_not_dumped"
  | "structural_edit_no_result"
  | "stale_view"
  | "component_required_by"
  | "component_not_removable"
  | "component_remove_refused"
  | "prefab_mode_unsupported"
  | "component_types_not_listed"
  | "menu_items_not_listed"
  | "menu_run_no_result"
  | "parse_failed"
  | "history_snapshot_missing"
  | "unknown_phase"
  | "unknown_build_target"
  | "phase_result_missing"
  | "login_in_progress"
  | "login_not_waiting_for_code"
  | "no_target_gameobject"
  | "no_target_prefab"
  | "prefab_root_not_deletable"
  | "layout_save_failed"
  | "bad_scope"
  | "bad_body"
  | "vrcget_missing"
  | "layout_name_required"
  | "layout_name_too_long"
  | "layout_empty"
  | "layout_too_large"
  | "layout_duplicate"
  | "layout_duplicate_advice"
  | "layout_limit"
  | "layout_not_found"
  | "revert_no_snapshot"
  | "revert_snapshot_gone"
  | "revert_file_missing"
  | "revert_already_at_state"
  | "gitea_token_missing"
  | "gitea_owner_repo_unresolved"
  | "project_dir_exists"
  | "invalid_project_name"
  | "project_create_no_assets"
  | "project_create_sdk_missing"
  | "project_create_no_scene"
  | "bad_scene_path"
  | "scene_exists"
  | "bad_package_path"
  | "bad_asset_path"
  | "asset_not_found"
  | "not_text_file"
  | "file_changed_on_disk"
  | "bad_unity_mode"
  | "unity_mode_unsaved_scenes"
  | "editor_window_not_modal"
  | "editor_window_live_busy"
  | "package_not_found"
  | "zip_unreadable"
  | "zip_has_no_unitypackage"
  | "nothing_selected"
  | "vrcget_repo_list_failed"
  | "registry_fetch_failed"
  | "unity_start_failed"
  | "unity_project_locked"
  | "unity_closed_for_limit"
  | "unity_license_unbound"
  | "trash_failed"
  | "unity_compile_error"
  | "revert_outside_project"
  | "revert_blocked"
  | "revert_reply_nothing"
  | "revert_reply_blocked"
  | "revert_reread_failed"
  | "revert_entry_gone"
  | "revert_no_asset_path"
  | "revert_stale_view"
  | "revert_sha_mismatch"
  | "vpm_folder_missing"
  | "vpm_unreadable"
  | "vpm_folder_empty"
  | "vpm_no_package_json"
  | "vpm_version_mismatch"
  | "vpm_stray_folder"
  | "vpm_no_registry"
  | "editor_window_not_gui"
  | "editor_window_unity_busy"
  | "operation_busy"
  | "operation_not_found"
  | "editor_windows_not_listed"
  | "editor_window_type_required"
  | "editor_window_no_result"
  | "editor_window_stale_generation"
  | "editor_window_input_required"
  | "editor_window_failed"
  | "animation_failed"
  | "booth_failed"
  | "booth_login_required"
  | "x_failed"
  | "unity_in_modal"
  | "unity_busy"
  | "lifecycle_forbidden"
  | "stop_blocked"
  | "tool_adapter_not_found"
  | "tool_adapter_not_runnable"
  | "tool_adapter_step_no_result"
  | "tool_adapter_step_failed"
  | "tool_adapter_step_unity_failed"
  | "tool_adapter_step_local_failed"
  | "tool_adapter_stale_index"
  | "tool_adapter_index_untrusted"
  | "tool_adapter_play_mode"
  | "tool_adapter_no_run_result"
  // レシピの書き方が違う理由（F38-5。**訳せる形で返す**ためのコード）
  | "tool_adapter_issue_required"
  | "tool_adapter_issue_type"
  | "tool_adapter_issue_literal"
  | "tool_adapter_issue_enum"
  | "tool_adapter_issue_op"
  | "tool_adapter_issue_too_small"
  | "tool_adapter_issue_too_big"
  | "tool_adapter_issue_type_id"
  | "tool_adapter_issue_shape"
  | "tool_adapter_issue_writes"
  | "tool_adapter_issue_component_from_step"
  | "migration_bundle_too_large"
  | "migration_invalid_bundle"
  | "migration_unsupported_version"
  | "migration_busy_tasks"
  | "migration_invalid_path"
  | "migration_backup_failed"
  | "migration_remote_not_found"
  | "migration_remote_local_only"
  | "migration_remote_verify_failed"
  | "migration_invalid_repo_url";

export type ApiErrorParams = Record<string, string | number>;

const MESSAGES: Record<ApiErrorCode, string> = {
  // 画面が持っている一覧と、Unity側の現物が食い違っている（D24）。
  // componentIndex は誰も何もしていなくてもずれるので、**通常運転で起きる**。
  // 「壊れた」ではなく「取り直して」と読める文面にする
  stale_view: "The view is out of date. Reload the list and try again.",
  // 取り外そうとしたコンポーネントに、他のコンポーネントが依存している。
  // params.by に依存している側の名前が入る（Unityが出した文言から取る）
  component_required_by: "Another component depends on this one.",
  component_not_removable: "This component cannot be removed.",
  // Unityは断ったが、こちらが理由を型に落とせなかった。params.message に原文
  component_remove_refused: "Unity refused to remove this component.",
  // その操作はまだPrefabアセット側に対応していない（付け外しはシーンのみ）
  prefab_mode_unsupported: "This operation is not available in prefab mode yet.",
  component_types_not_listed: "The component catalog has not been built yet.",
  menu_items_not_listed: "The menu catalog has not been built yet.",
  menu_run_no_result: "No menu run result is available.",
  // L3。窓はGUIモードの常駐にしか存在しない。params.mode に今のモード
  editor_window_not_gui:
    "Editor windows need the resident Unity Editor to be running in GUI mode (it is {mode} now).",
  // 同じ種類の操作（VPM・プロジェクトの作成・Git）が走っている。params.label に今の操作
  operation_busy: "Another operation is still running ({label}). Try again when it finishes.",
  operation_not_found: "That operation is no longer recorded.",
  editor_window_unity_busy:
    "Unity is busy with an operation that runs in its own editor. Editor windows are unavailable until it finishes.",
  editor_windows_not_listed: "The editor window list has not been built yet.",
  editor_window_type_required: "Give the type of the editor window to open.",
  editor_window_no_result: "Unity reported success but returned no window.",
  // 常駐が落ちて上がり直すと窓は作り直される。**古い座標のまま押させない**（7.2.2）
  editor_window_stale_generation:
    "The resident editor has been restarted since that screenshot was taken. Capture the window again before clicking it.",
  editor_window_input_required: "Give at least one input event to send.",
  // **理由はUnityの言葉のまま params.detail に載せる。**
  // 「ドックに載っているので撮らない」「内部の作りが読めなかった」の区別は
  // Unity側にしか無く、こちらで型に落とすと文面を二重管理することになる
  editor_window_failed: "The editor window operation failed: {detail}",
  animation_failed: "Could not read the animation data: {detail}",
  // BOOTH が答えない・形が違う。params.detail に状態と URL
  booth_failed: "Could not read BOOTH: {detail}",
  // 買った物はログインが要る。画面のブラウザで BOOTH にログインしてもらう
  booth_login_required: "Log in to BOOTH in the Browser panel first.",
  // X（FxTwitter 越し）が答えない・形が違う。params.detail に状態
  x_failed: "Could not read X: {detail}",
  unity_in_modal: "Unity is showing a dialog. Answer or close it first.",
  unity_busy: "Unity is in the middle of a task. Stop it after the task finishes.",
  // アプリの止まる・更新する口（routes/lifecycle.ts）
  lifecycle_forbidden: "This endpoint can only be called directly from this PC.",
  stop_blocked: "Work is in progress, so it is not safe to stop now.",
  // L4。レシピは**ユーザーが手で置くファイル**なので、無い・読めないは
  // 壊れたのではなく普通に起きる。params.id にファイル名（拡張子なし）
  tool_adapter_not_found: "No recipe named {id} was found.",
  // 一覧では読めていたのに、実行の直前に読み直したら状態が変わっていた
  // （その間に編集された・パッケージが消えた）。params.state にその状態
  tool_adapter_not_runnable: "The recipe {id} cannot be run right now ({state}).",
  // Unityは終了したのに結果ファイルが無い。**成功として扱わない**
  tool_adapter_step_no_result: "Step {step} ({op}) returned no result from Unity.",
  // 呼べたが、その中で失敗していた（メニュー実行の例外など）
  tool_adapter_step_failed: "Step {step} failed: {menuPath} ({reason})",
  // ★Unityの中で例外が出た（**いちばん普通の失敗**）。F38-4まで、この経路だけ
  // コードが空で、画面に英語の一行がそのまま出ていた。
  // params.detail はUnityが言っている中身（訳せないのでそのまま運ぶ）
  tool_adapter_step_unity_failed: "Step {step} ({op}) failed inside Unity: {detail}",
  // ★メニュー実行を跨ぐと componentIndex が信用できない。**黙って別の
  // コンポーネントに書き込むより止める**（同じ型が2枚あると型の照合も素通りする）
  // ★Unityへ届く前に落ちた（ファイル書き込み・ログ等）。**Unityのログを見に
  // 行かせない**ためにコードを分けている
  tool_adapter_step_local_failed:
    "Step {step} ({op}) failed before it reached Unity: {detail}",
  // ★レシピの中で添字がずれた。**汎用の `stale_view` を使い回さない**——
  // あちらの「一覧を取り直して」はレシピでは実行できない助言になる
  tool_adapter_stale_index:
    "The component moved while this recipe was running, so the step was refused before it could write to the wrong one: {detail}",
  tool_adapter_index_untrusted:
    "Step {step} cannot run: a menu item ran earlier in this recipe, so the component positions recorded before it can no longer be trusted. Split the recipe, or set the properties before running the menu item.",
  // ★Play Modeに入ると以降の編集は保存されない。**残らない変更を「適用した」と言わない**
  tool_adapter_play_mode:
    "Stopped at step {step}: Unity entered Play Mode, so any further edits would not be saved.",
  // ステップ個別の失敗とは別。**まだ一度も走っていない**（差し込む値が無い）。
  // `tool_adapter_step_no_result` を流用すると {step}/{op} が埋まらないまま画面に出る
  tool_adapter_no_run_result: "No recipe has been run yet.",
  // --- レシピの書き方が違う理由（F38-5） ------------------------------------
  // **どれも「どう直せばいいか」が分かる文面にする。** レシピを書くのは
  // ユーザー本人で、しかも書いた本人が唯一のデバッガ（plan.md 5章）
  tool_adapter_issue_required: "This field is missing.",
  tool_adapter_issue_type: "Expected {expected} but found {received}.",
  tool_adapter_issue_literal: "This must be {expected}.",
  tool_adapter_issue_enum: "This must be one of {options} (found {received}).",
  tool_adapter_issue_op: 'Unknown step "op". It must be one of {options}.',
  tool_adapter_issue_too_small: "This needs at least {minimum}.",
  tool_adapter_issue_too_big: "This allows at most {maximum}.",
  tool_adapter_issue_type_id:
    'A type must be written as "Namespace.Type, AssemblyName" (a bare type name is ambiguous).',
  tool_adapter_issue_shape: "This does not match the expected shape ({detail}).",
  tool_adapter_issue_writes:
    'This recipe declares "{declared}" but its steps need at least "{needed}".',
  tool_adapter_issue_component_from_step:
    'Step {step} must point at an earlier "add-component" step (it points at {got}).',
  project_not_selected: "No project is selected",
  assistant_busy: "Claude is still answering. Wait for it to finish, or stop it",
  project_not_found: "Project not found",
  project_not_open: "The project is not open",
  project_switched: "Another project was opened while this was waiting",
  not_a_git_repo: "Not a git repository",
  already_git_repo: "{path} is already under git",
  outer_repo_tracks_project:
    "The outer repository {root} already tracks this project's files. " +
    "Creating a repository here would leave the same files tracked by two repositories at once",
  hierarchy_not_dumped: "The hierarchy has not been dumped yet. Run a refresh first.",
  inspector_not_dumped: "The inspector has not been dumped yet. Select a GameObject.",
  structural_edit_no_result:
    "No result from the structural edit (it has not run yet, or Unity exited before writing the result)",
  parse_failed: "Failed to parse {file}: {detail}",
  history_snapshot_missing: "There is no snapshot for this operation",
  unknown_phase: "Unknown phase: {phase}",
  unknown_build_target: "Unknown buildTarget: {target}",
  phase_result_missing: "No result for {phase} yet",
  login_in_progress: "A VRChat login is already in progress",
  login_not_waiting_for_code: "The login is not waiting for a code",
  no_target_gameobject: "No target GameObject was given (select one in the hierarchy)",
  no_target_prefab: "No target prefab instance was given",
  prefab_root_not_deletable: "The prefab root itself cannot be deleted",
  layout_save_failed: "Could not save the layout to {path}: {detail}",
  bad_scope: "scope must be manage or editor",
  bad_body: "Could not read the request body",
  vrcget_missing: "vrc-get was not found. {hint}",
  layout_name_required: "Enter a name for the layout",
  layout_name_too_long: "That name is too long (up to {max} characters)",
  layout_empty: "The layout has no content",
  layout_too_large: "The layout is too large ({kb}KB)",
  layout_duplicate: "\u201c{name}\u201d already exists",
  layout_duplicate_advice:
    "\u201c{name}\u201d already exists. Use a different name, or overwrite that one",
  layout_limit: "You can save up to {max} layouts. Delete one you no longer need",
  layout_not_found: "That layout is gone",
  revert_no_snapshot: "There is no snapshot for this operation \u2014 {detail}",
  revert_snapshot_gone:
    "The snapshot file is gone (it fell off the end of the retention limit)",
  revert_file_missing:
    "The target file is missing right now ({path}). Restoring it would regenerate its .meta and change the GUID",
  revert_already_at_state: "The file is already in this state",
  gitea_token_missing: "GITEA_TOKEN is not set",
  gitea_owner_repo_unresolved:
    "No owner/repo was given, and it could not be detected from the git remote",
  project_dir_exists: "{name} already exists",
  invalid_project_name:
    "{name} cannot be used as a folder name (letters, digits, . _ - only)",
  project_create_no_assets:
    "Unity finished but there is no Assets folder in {path}",
  project_create_sdk_missing:
    "vrc-get reported success but {id} is not in Packages/",
  project_create_no_scene: "Unity finished but {path} was not created",
  bad_scene_path:
    "{path} is not a usable scene path (must be under Assets/ and end with .unity)",
  scene_exists: "{path} already exists",
  bad_package_path: "{path} is not a .unitypackage inside the project",
  bad_asset_path: "Only files under Assets/ can be duplicated ({path})",
  asset_not_found: "No such file: {path}",
  not_text_file: "This is not a text file: {path}",
  file_changed_on_disk: "The file was changed elsewhere after you opened it: {path}",
  bad_unity_mode: "mode must be gui or batch",
  unity_mode_unsaved_scenes:
    "Save the scenes with unsaved changes before switching ({scenes}). Switching closes Unity and the changes would be lost.",
  editor_window_not_modal: "No dialog is open right now",
  editor_window_live_busy: "Another operation is running; the value is sent when you release",
  package_not_found: "{path} does not exist",
  zip_unreadable: "Could not read {path} as a zip: {reason}",
  zip_has_no_unitypackage: "{path} contains no .unitypackage",
  nothing_selected: "Nothing in {path} was selected to import",
  vrcget_repo_list_failed: "Could not get the repository list from vrc-get",
  registry_fetch_failed: "Failed to fetch the registry ({status}): {url}",
  unity_start_failed: "Failed to start Unity (no pid)",
  unity_closed_for_limit:
    "This project's Unity was closed because too many Unity instances were running. Open it again from the editor screen",
  unity_project_locked:
    "Another Unity (pid {pid}) already has this project open. Close it and try again",
  // Unityのライセンスはマシンに紐付いており、その紐付けの1要素がWi-FiのMACアドレス。
  // macOSのプライベートWi-Fiアドレスは定期的に変わるため、**何も壊していなくても
  // 2週間程度で常駐が起動しなくなる**。ログには「起動しなかった」としか出ないので、
  // 機能不具合と区別がつかない。名指しで返す（findings.md F0）
  unity_compile_error:
    "Unity can't start because of a script compile error. Fix the script in the Text panel, or delete it in the Files panel: {detail}",
  trash_failed: "Could not move this to the trash, so nothing was deleted: {path}",
  unity_license_unbound:
    "Unity has no valid license on this machine right now. " +
    "This usually means the license's machine binding no longer matches " +
    "(macOS rotates the private Wi-Fi address, which is part of the binding). " +
    "Open Unity Hub once and let it re-issue the license, then try again",
  revert_outside_project: "That points outside the project: {path}",
  revert_blocked: "Cannot revert: {reason}",
  // Claude の返答ぶんの戻し: その返答は何も書いていない（または書いた物の控えが無い）
  revert_reply_nothing: "This reply made no changes that can be undone.",
  // Claude の返答ぶんの戻し: 同じファイルを、その返答のあとに別の操作が書き換えている
  revert_reply_blocked: "{path} was changed again after this reply ({others}). Undo those from History first.",
  revert_reread_failed: "Could not re-read the restored file: {path}",
  revert_entry_gone:
    "There is no record of that operation (it may have fallen off the retention limit)",
  revert_no_asset_path: "Cannot revert: the target file is unknown \u2014 {detail}",
  revert_stale_view:
    "What you are looking at is out of date ({path} changed after it was shown). Refresh the history and check what you would lose before trying again",
  revert_sha_mismatch:
    "The restored file does not match the record (expected {expected}, got {actual})",
  vpm_folder_missing:
    "{path} is missing. vpm-manifest.json says {version}, but nothing is installed there",
  vpm_unreadable: "Could not read {path}: {detail}",
  vpm_folder_empty:
    "{path} is empty. vpm-manifest.json says {version}, but Unity does not see a package there",
  vpm_no_package_json:
    "{path} has no package.json (or it is broken). Unity does not recognize this folder as a package",
  vpm_version_mismatch:
    "vpm-manifest.json says {manifestVersion} but {path}/package.json says {diskVersion}",
  vpm_stray_folder:
    "Packages/{name} is a folder without a package.json (and it is not in vpm-manifest.json). Unity warns about it on every start",
  vpm_no_registry:
    "Not found in any registry, so it cannot be compared against the latest version (its repository may not be registered)",
  migration_bundle_too_large: "The migration file is too large (max {maxMb}MB).",
  migration_invalid_bundle: "The migration file could not be read as a valid unibridge migration bundle ({detail}).",
  migration_unsupported_version: "Unsupported migration bundle version: {version}.",
  migration_busy_tasks: "Cannot import while other tasks or operations are running. Wait for them to finish and try again.",
  migration_invalid_path: "Refused an unsafe file path in the migration bundle: {path}.",
  migration_backup_failed: "Could not create a backup before importing: {detail}.",
  migration_remote_not_found: "Remote not found in this repository: {remote}.",
  migration_remote_local_only: "Remote {remote} points to a local path and cannot be verified over the network.",
  migration_remote_verify_failed: "Could not verify remote {remote}: {detail}.",
  migration_invalid_repo_url: "Invalid VPM repository URL: {url}.",
};

function fill(template: string, params?: ApiErrorParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in params ? String(params[name]) : whole,
  );
}

/**
 * Unity 側（unity-editor）が投げた失敗のコード。C# の `UnibridgeError` の code に `unity.` を付けたもの。
 * 英語の本文は C# が書く（MESSAGES に置かない）。画面の辞書は `error.unity.<code>`
 */
export type UnityErrorCode = `unity.${string}`;

export type ApiErrorBody<C extends string = ApiErrorCode> = {
  error: string;
  code: C;
  params?: ApiErrorParams;
};

/** `return c.json(apiError("project_not_found"), 404)` の形で使う */
export function apiError(
  code: ApiErrorCode,
  params?: ApiErrorParams,
): ApiErrorBody {
  return { error: fill(MESSAGES[code], params), code, params };
}

/**
 * コードを持つエラー。throwしてルータの `onError` で拾う用。
 *
 * `message` は英語（`MESSAGES` から作る）。ログにもこれが出るので、
 * 日本語で書いてしまうと**backendのログだけ言語が混ざる**。
 */
export class CodedError extends Error {
  constructor(
    readonly code: ApiErrorCode | UnityErrorCode,
    readonly params?: ApiErrorParams,
    /** 英語の本文を外から渡すとき（Unity 側の失敗）。無ければ MESSAGES から作る */
    message?: string,
  ) {
    super(message ?? fill(MESSAGES[code as ApiErrorCode] ?? code, params));
    this.name = "CodedError";
  }

  body(): ApiErrorBody<ApiErrorCode | UnityErrorCode> {
    return { error: this.message, code: this.code, params: this.params };
  }
}

// ---------------------------------------------------------------------------
// 文字列で運ぶときの形（ジョブの失敗の理由・履歴の失敗の理由）
//
// ジョブの失敗は BullMQ が `failedReason`（文字列）にしてしまい、code が落ちる。
// `ub:<code>{<params の JSON>} <英語の本文>` の形にして運び、画面（frontend の
// lib/i18n/coded.ts）が読んで訳す。Unity 側（UnibridgeError.cs）と同じ形。
// curl や Claude が読んでも英語の文として読める。
// ---------------------------------------------------------------------------

/** `ub:<code>{…} <本文>`。code は小文字・数字・_ を . で区切ったもの。JSON は文字列の値だけの平らなもの */
export const CODED_TEXT = /ub:([a-z0-9_]+(?:\.[a-z0-9_]+)*)(\{(?:[^"{}]|"(?:[^"\\]|\\.)*")*\}) ?([^\r\n]*)/;

/** CodedError を文字列で運ぶ形にする。CodedError でなければ今までどおりの本文 */
export function errorText(e: unknown): string {
  if (e instanceof CodedError) return `ub:${e.code}${JSON.stringify(e.params ?? {})} ${e.message}`;
  return e instanceof Error ? e.message : String(e);
}
