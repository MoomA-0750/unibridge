import type { MessageKey } from "./i18n";

// Claude の道具の名前を、画面で読める言葉にする（Claude パネルの道具の行と、右上の状態の一覧で使う）

/** 道具の名前を、画面で読める言葉にする（知らないものは名前のまま） */
export function toolKey(name: string): MessageKey | null {
  const short = name.replace(/^mcp__unibridge__/, "");
  switch (short) {
    case "get_status":
    case "list_scenes":
    case "list_prefabs":
    case "get_hierarchy":
    case "get_inspector":
    case "set_property":
    case "add_prefab":
    case "delete_gameobject":
    case "remove_component":
    case "list_menu_items":
    case "run_menu_item":
    case "save_scene":
    case "list_history":
    case "Read":
    case "Glob":
    case "Grep":
    case "Bash":
    case "Edit":
    case "Write":
    case "NotebookEdit":
    case "WebFetch":
    case "WebSearch":
    case "ExitPlanMode":
    case "browser_open":
    case "browser_read":
    case "browser_click":
    case "browser_type":
    case "browser_key":
    case "browser_scroll":
    case "browser_back":
    case "browser_screenshot":
    case "scene_screenshot":
    case "preview_clips":
    case "check_clipping":
    case "measure_fit":
    case "audit_avatar":
    case "list_downloads":
    case "extract_download":
    case "place_download":
    case "import_download":
    case "get_clip_values":
    case "read_values":
    case "set_values":
    case "upload_avatar":
    case "upload_status":
    case "check_mobile":
    case "add_component":
    case "edit_gameobjects":
    case "read_animator":
    case "edit_animator":
    case "switch_build_target":
    case "preview_textures":
    case "unity_log":
    case "list_packages":
    case "search_packages":
    case "install_packages":
    case "remove_package":
    case "update_all_packages":
    case "booth_search":
    case "booth_item":
    case "booth_library":
    case "booth_download":
    case "x_search":
    case "x_post":
      return `assistant.tool.${short}` as MessageKey;
    default:
      return null;
  }
}

/** 道具の要約（「名前: 引数」）から引数の部分だけを取る */
export function toolDetail(summary: string): string {
  return summary.includes(": ") ? summary.slice(summary.indexOf(": ") + 2) : "";
}
