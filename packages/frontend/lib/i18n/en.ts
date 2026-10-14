/**
 * 英語の辞書。
 *
 * **キーの正は `ja.ts`。** ここは `Record<keyof typeof ja, string>` で受けるので、
 * 足りないキーがあると `tsc --noEmit` が落ちる。
 */

import type { ja } from "./ja";

export const en: Record<keyof typeof ja, string> = {
  // 共通
  "common.loading": "Loading…",
  "common.retry": "Retry",
  "common.cancel": "Cancel",
  "common.close": "Close",
  "common.select_project_first": "Select a project first.",

  // ヘッダ
  "header.current": "Current:",
  "header.no_project": "No project selected",
  "header.back_to_projects": "Projects",

  // パネルの名前
  "panel.project": "Projects",
  "panel.files": "Project",
  "panel.vpm": "Packages (VPM)",
  "panel.git": "Git",
  "panel.preview": "Scene",
  "panel.hierarchy": "Hierarchy",
  "panel.inspector": "Properties",
  "panel.upload": "Upload",
  "panel.history": "History",
  "panel.logs": "Console",
  "menubar.label": "Menu bar",
  "menubar.save_label": "Save from the menu",
  "menubar.file.new_scene": "New Scene",
  "menubar.file.open_scene": "Open Scene",
  "menubar.file.save": "Save",
  "menubar.file.upload": "Upload to VRChat…",
  "menubar.file.projects": "Back to Projects",
  "menubar.edit.history": "History (Undo)",
  "menubar.edit.settings": "Settings…",
  "menubar.assets.import": "Import Package…",
  "menubar.assets.refresh": "Refresh",
  "menubar.component.add": "Add Component…",
  "menubar.window.menu_list": "Menu List",
  "menubar.window.rebuild": "Reload Menus",
  "menubar.confirm_again": "\"{name}\" entered Play Mode last time. Choose it again to run it.",
  "menubar.close_result": "Close",
  "editor_windows.window_gone": "This window has been closed in Unity.",
  "editor_windows.close_tab": "Close this tab",
  "hierarchy.search": "Search",
  "hierarchy.search_none": "Nothing matches",
  "hierarchy.prefab_prefix": "Prefab:",
  "hierarchy.menu.create": "Create",
  "hierarchy.menu.scene": "Scene menu",
  "hierarchy.menu.place_prefab": "Place Prefab",
  "hierarchy.menu.place_prefab_under": "Place Prefab under {name}",
  "hierarchy.menu.place_prefab_here": "Place Prefab Here",
  "hierarchy.menu.save_scene": "Save Scene",
  "hierarchy.menu.open_prefab": "Open Prefab",
  "hierarchy.menu.back_to_scene": "Back to Scene",
  "hierarchy.menu.activate": "Set Active",
  "hierarchy.menu.deactivate": "Set Inactive",
  "hierarchy.menu.properties": "Properties",
  "hierarchy.menu.delete": "Delete",
  "gizmo.tools": "Tools",
  "gizmo.tool.view": "View",
  "gizmo.tool.move": "Move",
  "gizmo.tool.rotate": "Rotate",
  "gizmo.tool.scale": "Scale",
  "gizmo.applying": "Applying…",
  "gizmo.unsaved_edits": "Save or discard the edits in Properties first",
  "gizmo.job_label": "{name}: {what}",
  "upload.thumbnail_capture_failed": "Could not take the thumbnail picture",
  "upload.info_only.title": "Update only the info (no build)",
  "upload.info_only.open": "Review the update…",
  "upload.info_only.help": "Sends the name, description, tags, visibility and thumbnail above to the linked avatar, without building or uploading the avatar itself (under a minute). Empty fields keep the current value.",
  "upload.info_only.nothing": "Nothing to send: fill in the fields above, or choose a thumbnail.",
  "upload.info_only.keep": "(keep the current one)",
  "upload.info_only.thumb_preview": "A picture of the Scene view, taken right before sending",
  "upload.info_only.target": "This changes \"{name}\" ({id}) on VRChat.",
  "upload.info_only.confirm": "Update on VRChat",
  "upload.info_only.running": "Updating…",
  "upload.info_only.done": "Updated.",
  "upload.info_only.unchanged": "Nothing changed (the values were already the same).",
  "upload.info_only.open_vrchat": "Open on VRChat",
  "upload.info_only.failed": "Could not update the avatar on VRChat",
  "job.compile_errors": "Unity could not start because the project's scripts have compile errors. Fix this first: {error}",
  "job.compile_errors_more": "Unity could not start because the project's scripts have compile errors. Fix this first: {error} (and {more} more)",
  "play.group": "Play Mode",
  "play.play": "Play",
  "play.stop": "Stop playing",
  "play.pause": "Pause",
  "play.step": "Step one frame",
  "play.entering": "Entering Play Mode…",
  "play.exiting": "Leaving Play Mode…",
  "play.banner": "Playing. Changes made now disappear when you stop playing, and scenes cannot be saved.",
  "play.banner_paused": "Paused in Play Mode. Changes made now disappear when you stop playing, and scenes cannot be saved.",
  "play.failed": "Could not change Play Mode: {error}",
  "editor_windows.popup": "Popup",
  "lock.lock": "Lock: stop following the selection",
  "lock.unlock": "Unlock: follow the selection again",
  "inspector_head.active": "Active",
  "inspector_head.name": "Name",
  "inspector_head.tag": "Tag",
  "inspector_head.layer": "Layer",
  "inspector_head.transform": "Transform",
  "inspector_head.position": "Position",
  "inspector_head.rotation": "Rotation",
  "inspector_head.scale": "Scale",
  "inspector_head.unity_view": "Unity's own view",
  "inspector_head.unity_view_hint": "Show the top part (name, tag, Transform and so on) as Unity draws it too",
  "files.icon_size": "Icon size",
  "files.view": "View",
  "files.view_list": "List",
  "files.view_icons": "Icons",
  "settings.preview_mode.heading": "Scene view",
  "settings.preview_mode.stream": "Live stream",
  "settings.preview_mode.snapshot": "One picture at a time",
  "settings.preview_mode.note_stream": "The Scene view keeps moving, like Unity. Uses more data on a phone.",
  "settings.preview_mode.note_snapshot": "A new picture is taken after each change (or with Capture). Lighter on slow connections.",
  "viewgizmo.label": "View orientation",
  "viewgizmo.+x": "View from +X (right)",
  "viewgizmo.-x": "View from -X (left)",
  "viewgizmo.+y": "View from above",
  "viewgizmo.-y": "View from below",
  "viewgizmo.+z": "View from +Z (front of an avatar)",
  "viewgizmo.-z": "View from -Z (back of an avatar)",
  "viewgizmo.persp": "Persp",
  "viewgizmo.iso": "Iso",
  "viewgizmo.to_persp": "Switch to perspective",
  "viewgizmo.to_iso": "Switch to orthographic (Iso)",
  "panel.game": "Game",
  "game.alt": "Game view",
  "game.no_camera": "There is no camera in the scene. Add one (GameObject > Camera) to see the Game view.",
  "modal.from_unity": "Unity",
  "modal.untitled": "Confirm",
  "modal.hide": "Answer later",
  "modal.banner": "Unity is showing a dialog (other actions wait until it is answered).",
  "modal.open": "Show the dialog",
  "modal.close": "Close it (cancel)",
  "upload.checks.title": "Validations",
  "upload.checks.run": "Run the VRChat SDK checks",
  "upload.checks.rerun": "Check again",
  "upload.checks.running": "Checking… (about 1.5 minutes)",
  "upload.checks.not_yet": "Shows the same problems and performance rank as the VRChat SDK's Builder tab.",
  "upload.checks.stale": "The scene has changed since this check.",
  "upload.checks.blocking": "{count} error(s) will stop the upload.",
  "upload.checks.no_items": "No problems found.",
  "upload.checks.auto_fix": "Auto Fix",
  "upload.checks.fix_note": "Auto Fix does the same as the button in the VRChat SDK. History can put the scene back, but not changes to assets such as animations or texture import settings.",
  "upload.checks.basis_pc": "PC limits",
  "upload.checks.basis_mobile": "Quest / mobile limits",
  "upload.checks.stats_all": "Show all {count} performance items",
  "upload.checks.stats_less": "Show only the items to improve",
  "upload.checks.failed": "The VRChat SDK checks failed",
  "upload.checks.level.error": "Error",
  "upload.checks.level.warning": "Warning",
  "upload.checks.level.info": "Info",
  "upload.checks.level.link": "Link",
  "upload.blueprint.title": "Blueprint ID",
  "upload.blueprint.no_target": "Choose the avatar above (or use Find in scene)",
  "upload.blueprint.no_pipeline": "This avatar has no Pipeline Manager",
  "upload.blueprint.none": "None (uploads as a new avatar)",
  "upload.blueprint.copy": "Copy",
  "upload.blueprint.remote_name": "({name})",
  "upload.blueprint.copied": "Copied",
  "upload.blueprint.detach": "Detach",
  "upload.blueprint.help_attached": "The next upload overwrites this avatar on VRChat. Detach to upload as a new avatar.",
  "upload.blueprint.help_new": "To update an avatar you uploaded before, pick it from your avatars below.",
  "upload.blueprint.fetch": "Load my avatars from VRChat",
  "upload.blueprint.refresh": "Reload my avatars",
  "upload.blueprint.fetching": "Loading from VRChat…",
  "upload.blueprint.show_list": "Show my avatars ({count})",
  "upload.blueprint.hide_list": "Hide",
  "upload.blueprint.use": "Use this ID",
  "upload.blueprint.linked": "Linked",
  "upload.blueprint.list_failed": "Could not load your avatars from VRChat",
  "upload.blueprint.attach_label": "{name}: Blueprint ID {id}",
  "upload.blueprint.detach_label": "{name}: detach Blueprint ID",
  "panel.assistant": "Claude",
  "browser.keyboard_toggle": "Show or hide the keyboard",
  "panel.downloads": "Files",
  "downloads.root": "Downloads",
  "downloads.place_label": "Location",
  "downloads.current_mark": "(selected)",
  "downloads.add_to": "Add to project",
  "downloads.import_to": "Import…",
  "downloads.pick_place": "Choose where to add \"{name}\" (project and folder)",
  "downloads.pick_import": "Choose the project to import \"{name}\" into",
  "downloads.add_here": "Add to {place}",
  "downloads.import_here": "Import into {name}",
  "downloads.import_selects": "This selects the project and imports it with Unity.",
  "downloads.cancel": "Cancel",
  "downloads.added": "Added {name} to {project} ({path})",
  "import.title": "Import {name}",
  "import.reading": "Reading the contents…",
  "import.summary": "{picked} of {total} selected ({fresh} NEW, {changed} changed, {same} unchanged).",
  "import.changed": "Changed",
  "import.changed_title": "Differs from the file in the project (importing replaces it)",
  "import.moved": "Elsewhere",
  "import.nothing_new": "Everything matches what is already in the project. Select items to re-import them.",
  "import.into": "Into: {project}",
  "import.preparing": "Preparing…",
  "import.waiting": "Waiting",
  "import.active": "Importing {count} items ({seconds}s)",
  "import.starting": "Starting Unity ({seconds}s)",
  "import.completed": "Imported",
  "import.failed": "Failed",
  "import.done": "Finished importing {name}.",
  "import.all": "Select all",
  "import.none": "Select none",
  "import.start": "Import",
  "import.background": "Close (import continues)",
  "downloads.extract": "Extract",
  "downloads.extracted": "Extracted {name}",
  "downloads.in_zip": "Viewing inside the zip (extract it to import or put individual files in the project)",
  "downloads.empty": "Nothing downloaded yet. Files you download in the Browser appear here",
  "downloads.empty_folder": "This folder is empty",
  "downloads.delete_confirm": "Press again to delete",
  "panel.browser": "Browser",
  "browser.back": "Back",
  "browser.forward": "Forward",
  "browser.reload": "Reload",
  "browser.address_placeholder": "URL or search words",
  "browser.starting": "Starting the browser…",
  "browser.keyboard": "Text input for the browser",
  "browser.downloads_button": "Downloads",
  "browser.downloads_empty": "Nothing downloaded yet",
  "browser.download_failed": "Failed",
  "browser.downloads": "Downloads (saved on the server)",
  "browser.import": "Import",
  "browser.place": "Put in project",
  "browser.delete": "Delete",
  "browser.importing": "Importing {name}…",
  "browser.imported": "Imported {name}",
  "browser.placed": "Put {name} in the project ({path})",
  "assistant.empty": "Ask Claude about this Unity project, or ask it to do something. Changes it makes are recorded in History, so you can undo them there.",
  "assistant.example1": "What is on the avatar right now? List the outfit parts.",
  "assistant.example2": "Hide the original dress on Plum.",
  "assistant.example3": "Which menu sets up the outfit, and can it run now?",
  "assistant.example4": "Find Milk Tea Twintails in my BOOTH library, download it and import it into the project",
  "assistant.sessions": "Conversation",
  "assistant.session_new": "(new conversation)",
  "assistant.sessions_empty": "No conversations yet.",
  "assistant.running": "Replying",
  "assistant.message_count": "{count} messages",
  "assistant.session_untitled": "(untitled)",
  "assistant.other_running": "Another conversation \u201c{title}\u201d is replying (only one can run at a time).",
  "assistant.show": "Show",
  "assistant.tool.browser_open": "Opened a page",
  "assistant.tool.browser_read": "Read the page",
  "assistant.tool.browser_click": "Clicked on the page",
  "assistant.tool.browser_type": "Typed into the page",
  "assistant.tool.browser_key": "Pressed a key on the page",
  "assistant.tool.browser_scroll": "Scrolled the page",
  "assistant.tool.browser_back": "Went back a page",
  "assistant.tool.browser_screenshot": "Looked at the page",
  "assistant.tool.list_downloads": "Looked at the downloads",
  "assistant.tool.extract_download": "Extracted a zip",
  "assistant.tool.place_download": "Put a download in the project",
  "assistant.tool.import_download": "Imported a download",
  "assistant.placeholder": "Ask or request something (Enter to send, Shift+Enter for a new line)",
  "assistant.send": "Send",
  "assistant.stop": "Stop",
  "assistant.new": "New conversation",
  "assistant.thinking": "Claude is working…",
  "assistant.cancelled": "Stopped.",
  "assistant.failed": "Claude could not finish: {detail}",
  "assistant.note": "Claude reads and changes this project like Claude Code. Changes to the scene are recorded in History; uploading is done from the Upload panel.",
  "assistant.mode.label": "Permission mode",
  "assistant.mode.manual": "Ask every time",
  "assistant.mode.acceptEdits": "Accept edits",
  "assistant.mode.auto": "Auto",
  "assistant.mode.plan": "Plan",
  "assistant.permission.ask": "Claude wants to do this:",
  "assistant.permission.allow": "Allow",
  "assistant.permission.deny": "Deny",
  "assistant.permission.allowed": "Allowed",
  "assistant.permission.denied": "Denied",
  "assistant.tool.not_done": "(not done)",
  "assistant.tool.Bash": "Ran a command",
  "assistant.tool.Edit": "Edited a file",
  "assistant.tool.Write": "Wrote a file",
  "assistant.tool.NotebookEdit": "Edited a notebook",
  "assistant.tool.WebFetch": "Read a web page",
  "assistant.tool.WebSearch": "Searched the web",
  "assistant.tool.ExitPlanMode": "Proposed a plan",
  "assistant.tool.get_status": "Checked Unity",
  "assistant.tool.list_scenes": "Listed scenes",
  "assistant.tool.list_prefabs": "Listed prefabs",
  "assistant.tool.get_hierarchy": "Read the hierarchy",
  "assistant.tool.get_inspector": "Read the inspector",
  "assistant.tool.set_property": "Changed a property",
  "assistant.tool.add_prefab": "Placed a prefab",
  "assistant.tool.delete_gameobject": "Deleted a GameObject",
  "assistant.tool.remove_component": "Removed a component",
  "assistant.tool.list_menu_items": "Listed menu items",
  "assistant.tool.run_menu_item": "Ran a menu item",
  "assistant.tool.save_scene": "Saved the scene",
  "assistant.tool.list_history": "Read the history",
  "assistant.tool.Read": "Read a file",
  "assistant.tool.Glob": "Looked for files",
  "assistant.tool.Grep": "Searched files",
  "panel.settings": "Settings",

  "panel_menu.button": "Panels",
  "panel_tab.fallback": "Panel",
  "panel_tab.close": "Close {name}",
  "panel_tab.float": "Float",
  "panel_tab.dock": "Dock back",

  // エラー表示
  "error.title.api": "API error (HTTP {status})",
  "error.title.offline": "Cannot reach the backend",
  "error.title.unexpected": "Unexpected error",
  "error.title.known": "Error",
  "error.unreachable":
    "Could not reach the backend ({path}). Check that the backend is running.",

  "error.with_hint": "{message} ({hint})",

  "error.hint.409": "The project may not be open",
  "error.hint.404": "Not found",
  "error.hint.502": "The backend cannot reach an external service (Gitea, etc.)",
  "error.hint.500": "The backend failed to process the request",

  // backendが返すエラーコード
  "error.project_not_selected": "No project is selected",
  "error.assistant_busy": "Claude is still answering. Wait for it to finish, or stop it",
  "error.project_not_found": "Project not found",
  "error.project_not_open": "The project is not open",
  "error.not_a_git_repo": "Not a git repository",
  "error.already_git_repo": "{path} is already under git",
  "error.outer_repo_tracks_project":
    "The outer repository {root} already tracks this project's files. Creating a repository here would leave the same files tracked by two repositories at once",
  "error.hierarchy_not_dumped":
    "The hierarchy has not been dumped yet. Run a refresh first.",
  "error.inspector_not_dumped":
    "The inspector has not been dumped yet. Select a GameObject.",
  "error.structural_edit_no_result":
    "No result from the structural edit (it has not run yet, or Unity exited before writing the result)",
  "error.parse_failed": "Failed to parse {file}: {detail}",
  "error.history_snapshot_missing": "There is no snapshot for this operation",
  "error.unknown_phase": "Unknown phase: {phase}",
  "error.unknown_build_target": "Unknown buildTarget: {target}",
  "error.phase_result_missing": "No result for {phase} yet",
  "error.login_in_progress": "A VRChat login is already in progress",
  "error.login_not_waiting_for_code": "The login is not waiting for a code",
  "error.no_target_gameobject":
    "No target GameObject was given (select one in the hierarchy)",
  "error.prefab_root_not_deletable": "The prefab root itself cannot be deleted",
  "error.no_target_prefab": "No target prefab instance was given",
  "error.layout_save_failed": "Could not save the layout to {path}: {detail}",
  "error.bad_scope": "scope must be manage or editor",
  "error.bad_body": "Could not read the request body",
  "error.vrcget_missing": "vrc-get was not found. {hint}",
  "error.layout_name_required": "Enter a name for the layout",
  "error.layout_name_too_long": "That name is too long (up to {max} characters)",
  "error.layout_empty": "The layout has no content",
  "error.layout_too_large": "The layout is too large ({kb}KB)",
  "error.layout_duplicate": "“{name}” already exists",
  "error.layout_duplicate_advice":
    "“{name}” already exists. Use a different name, or overwrite that one",
  "error.layout_limit":
    "You can save up to {max} layouts. Delete one you no longer need",
  "error.layout_not_found": "That layout is gone",

  // 設定パネル
  "settings.vpm.heading": "VPM repositories",
  "settings.vpm.note":
    "Where packages come from. Packages from a repository that is not listed here cannot be compared against the latest version, so they show up as \u201ccannot check for updates\u201d. Repositories already registered in ALCOM/VCC appear here as-is (the settings file is shared).",
  "settings.vpm.source.builtin": "built-in",
  "settings.vpm.unregister": "Remove",
  "settings.vpm.url_placeholder":
    "Repository URL (e.g. https://vpm.anatawa12.com/vpm.json)",
  "settings.vpm.name_placeholder": "Display name (optional)",
  "settings.vpm.add": "Add",
  "settings.vpm.checking": "Checking the repository (fetching its JSON)\u2026",
  "settings.vpm.add_failed": "Could not add the repository",

  "settings.theme.heading": "Theme",
  "theme.system": "Match device",
  "theme.light": "Light",
  "theme.dark": "Dark",
  "settings.shape.heading": "Shape",
  "shape.flat": "Flat (divided by lines)",
  "shape.islands": "Islands (rounded panels with gaps)",
  "settings.palette.heading": "Colors",
  "palette.linear": "Linear",
  "palette.geist": "Geist",
  "palette.shadcn": "shadcn",
  "palette.github": "GitHub",
  "palette.catppuccin": "Catppuccin",
  "palette.nord": "Nord",
  "palette.rosepine": "Rosé Pine",
  "palette.unibridge": "Previous colors",
  "settings.device_only":
    "Saved on this device (this browser) only. You can choose differently on your phone and your PC.",

  "settings.language.heading": "Language",
  "language.system": "Match device",
  "language.ja": "\u65e5\u672c\u8a9e",
  "language.en": "English",

  // キーボードショートカット
  "settings.shortcuts.heading": "Keyboard shortcuts",
  "settings.shortcuts.note":
    "Cmd+number is not available (browsers on macOS reserve it for their own tabs and will not let the page take it), so panel switching uses Ctrl.",
  "shortcut.save": "Save the Inspector changes",
  "shortcut.discard": "Discard the Inspector changes (press twice)",
  "shortcut.tree": "Move around and expand the Hierarchy tree",
  "shortcut.search": "Jump to the search box of the panel you are in",
  "shortcut.panels": "Switch panels",
  "shortcut.keys.save": "Ctrl / Cmd + S",
  "shortcut.keys.discard": "Esc",
  "shortcut.keys.tree": "\u2191 \u2193 \u2190 \u2192",
  "shortcut.keys.search": "/ or Ctrl / Cmd + F",
  "shortcut.keys.panels": "Ctrl + 1\u20139",
  "shortcut.hint.save": "Ctrl / Cmd + S also saves",
  "shortcut.hint.esc_again": "Press Esc again to discard {count} change(s)",

  "settings.controls.heading": "Preview camera controls",
  "controls.simple": "Simple",
  "controls.unity": "Unity-like",
  "controls.hint.simple":
    "Drag to orbit / wheel or pinch to zoom / Shift or two fingers to pan",
  "controls.hint.unity":
    "Alt+drag to orbit / right-drag to look around / middle-drag to pan / WASD to move",
  "settings.controls.touch_note":
    "With touch, either choice gives you one finger to orbit and two fingers to zoom and pan (modifier keys and WASD are not available).",

  "settings.projects.heading": "Projects and Unity",
  "settings.storage.heading": "Where unibridge keeps its data",
  "settings.daemon.heading": "Resident Unity",
  "settings.daemon.enabled":
    "Unity exits automatically after {minutes} minutes without activity, freeing its memory. It also exits when packages are updated or the project changes.",
  "settings.daemon.disabled":
    "Keeping Unity resident is disabled. Unity is restarted for every operation (about 25 seconds each).",
  "settings.daemon.default_suffix": " (default)",

  "settings.tools.heading": "Package manager",
  "settings.tools.vrcget_missing":
    "vrc-get was not found. Listing, updating and installing packages, and registering VPM repositories, will not work until vrc-get is installed (instructions are above).",
  "settings.tools.registry_location": "Repositories are registered here (shared with ALCOM/VCC):",

  "settings.readonly_note.before":
    "The values above cannot be changed from this screen. To change them, edit the backend\u2019s",
  "settings.readonly_note.after": "and restart the backend.",
  "settings.readonly.not_found": "not found",
  "settings.readonly.origin_default": "default",

  "settings.item.projectsRoot": "Where projects are looked for",
  "settings.item.projectsRoot.note":
    "Unity projects directly under this directory appear in the list. Changing it replaces the whole project list and breaks the links to history and thumbnails.",
  "settings.item.unityEditorPath": "Unity Editor",
  "settings.item.configDir": "Settings and data",
  "settings.item.stateFile": "Selected project, etc.",
  "settings.item.historyDir": "Operation history",
  "settings.item.thumbnailsDir": "Thumbnails",

  // vrc-getの導入の案内
  "vrcget.title": "vrc-get was not found",
  "vrcget.why":
    "Listing, updating and installing packages, and registering VPM repositories, all go through vrc-get. unibridge cannot stand in for it, so this screen will not work until vrc-get is installed.",
  "vrcget.how": "Install it in one of these two ways.",
  "vrcget.releases_before": " binary on your PATH (or in ",
  "vrcget.releases_after": ")",
  "vrcget.shared_note":
    "Repositories already registered in ALCOM/VCC work as-is once vrc-get is installed (the settings file is shared).",
  "vrcget.rechecking": "Checking\u2026",
  "vrcget.recheck": "I installed it \u2014 check again",
  "vrcget.still_missing":
    "Still not found. Check that it is on the PATH of the machine running the backend (if you are viewing this from a phone, it needs to be installed on the backend machine, not the phone).",

  // プレビュー
  "preview.no_scenes": "No scenes found",
  "preview.capturing": "Capturing\u2026",
  "preview.capture": "Capture",
  "preview.stream_stop": "Stop stream",
  "preview.stream_start": "Stream",
  "preview.frame_content": "Frame content",
  "preview.focus_selected": "Zoom to {name}",
  "preview.focusing_selected": "Zooming…",
  "preview.focused_on": "Framed on \"{name}\" — use \"Frame content\" to see everything again",
  "preview.capturing_activity": "Capturing\u2026",
  "preview.alt": "Preview",
  "preview.not_captured": "Nothing captured yet.",
  "preview.starting_stream": "Starting the stream\u2026",
  "preview.auto_recapture": "Re-capture automatically after edits",
  "preview.paused": " \u2014 paused while not visible",
  "preview.stats": " \u2014 {fps}fps, {kbps}KB/s",
  "preview.measuring": " \u2014 measuring\u2026",

  // ログパネル
  "log.source.vpm": "Packages",
  "log.source.upload": "Upload",
  "log.source.project": "Project",
  "log.source.history": "History",
  "log.source.system": "Server",
  "log.search": "Search logs",
  "log.errors_only": "Errors and warnings only",
  "log.clear": "Clear",
  "log.dropped":
    "Older lines dropped: {dropped} (the limit is {capacity} lines).",
  "log.gaps": "Some lines from before the reconnect are missing.",
  "log.disconnected": "The log stream is disconnected (it will reconnect automatically).",
  "log.empty": "No logs yet. They appear here as you work with Unity and packages.",
  "log.no_match": "No logs match the filter (of {total} lines).",

  // プロジェクトパネル
  "project.count": "Projects: {count}",
  "project.reload": "Reload",

  // 新規作成
  "project.create.button": "New project",
  "project.create.name_placeholder": "Folder name (letters, digits, . _ - only)",
  "project.create.kind_avatar": "Avatar",
  "project.create.kind_world": "World",
  "project.create.submit": "Create",
  "project.create.creating": "Creating\u2026",
  "project.create.note":
    "Creating a project takes a few minutes (30 seconds to about 6 minutes, depending on the machine). Unity closes while it runs; unsaved scenes are saved first.",
  "project.create.done": "Created {name} and selected it.",
  "project.create.failed": "Could not create the project",
  "project.none":
    "No Unity projects were found under PROJECTS_ROOT. Check the backend\u2019s PROJECTS_ROOT setting (only directories containing Assets/ are listed).",
  "project.current": "current",
  "project.switching": "switching\u2026",
  "project.will_prepare": "prepared when selected",
  "project.has_git": "git",
  "project.no_git": "no git",
  "project.updated": "updated {date}",
  "project.tools_failed.before":
    "The Unity-side script could not be installed automatically, so this project cannot be opened in Unity. Check the backend logs for the reason, or copy unibridge\u2019s",
  "project.tools_failed.middle": "to",
  "project.tools_failed.after": "by hand.",
  "project.open_in_unity": "Open in Unity",
  "project.upload_tools_missing":
    "could not be installed, so uploading to VRChat is unavailable (everything else works).",
  "project.not_found": "Project not found: {id}",
  "project.editing_in_unity": "Editing in Unity:",

  // 常駐Unityの状態
  "unity.stopped": "stopped",
  "unity.starting": "starting\u2026",
  "unity.stopping": "stopping\u2026",
  "unity.running": "running",
  "unity.unknown": "unknown",
  "unity.title_running": "Unity is running for {name}",
  "unity.title": "Resident Unity status",
  "unity.gui_badge_title":
    "The resident editor is running in GUI mode. In this mode, editor extensions installed in the project can run on their own and modify files, independently of anything you do in unibridge.",

  // ファイル・実行中の表示
  "files.empty": "This directory is empty.",
  "files.project_root": "Project root",
  "files.upload": "Upload",
  "files.download": "Download",
  "files.adding": "Adding {name}…",
  "files.refreshing": "Loading {name} into Unity…",
  "files.refresh_failed": "Could not load the files into Unity",
  "files.added": "Added {name} ({path})",
  "files.menu.open": "Open",
  "files.menu.create": "Create",
  "files.menu.rename": "Rename",
  "files.menu.duplicate": "Duplicate",
  "files.menu.copy": "Copy",
  "files.menu.cut": "Cut",
  "files.menu.paste": "Paste",
  "files.menu.copy_path": "Copy path",
  "files.menu.delete": "Delete",
  "files.create.folder": "Folder",
  "files.create.script": "C# Script",
  "files.create.material": "Material",
  "files.create.animation_clip": "Animation",
  "files.create.animator_controller": "Animator Controller",
  "files.create.avatar_mask": "Avatar Mask",
  "files.creating": "Creating…",
  "files.new_folder_name": "New Folder",
  "files.new_asset_name": "New Asset",
  "files.renaming": "Renaming {name}…",
  "files.moving": "Moving {name}…",
  "files.copying": "Copying {name}…",
  "files.moved": "Moved {name} ({path})",
  "files.copied": "Copied {name} ({path})",
  "files.deleting": "Deleting {name}…",
  "files.deleted": "Deleted {name} (it is in the system trash)",
  "files.path_copied": "Copied the path: {path}",
  "files.op_failed": "The operation failed",
  "files.delete_title": "Delete {name}?",
  "files.delete_note": "It goes to the system trash (you can restore it from there). Anything using this asset loses the reference.",
  "files.create.folder_new": "New folder",
  "downloads.delete_note": "It goes to the system trash (you can restore it from there). For project assets, the .meta goes with it.",
  "files.import": "Import",
  "files.duplicate": "Duplicate",
  "files.duplicating": "Duplicating {name}…",
  "files.duplicated": "Duplicated {name} ({newName})",
  "files.duplicate_failed": "Could not duplicate the file",
  "files.importing": "Importing {name}…",
  "files.imported": "Imported {name}",
  "files.importing_many": "Importing {name}… ({n} / {total})",
  "files.imported_many": "Imported {count} packages from {name}",
  "error.zip_unreadable": "Could not read {path} as a zip: {reason}",
  "error.nothing_selected": "Nothing in {path} was selected to import",
  "error.zip_has_no_unitypackage": "{path} contains no .unitypackage",
  "files.import_failed": "Could not import {name}",
  "activity.open_logs": "Open logs",
  "activity.running": "Running\u2026",
  "activity.watch_logs": "Watch progress in the logs",
  "activity.see_logs": "See details in the logs",

  // レイアウトのメニュー
  "layout.menu.button": "Layout",
  "layout.menu.title_applied": "In use: {name}",
  "layout.menu.title": "Saved layouts",
  "layout.applied_prefix": "In use:",
  "layout.applied_note":
    "Rearranging panels does not change what is saved until you press Overwrite.",
  "layout.none_applied": "Default layout (no saved layout in use)",
  "layout.empty": "No layouts saved yet.",
  "layout.confirm_delete": "Delete \u201c{name}\u201d?",
  "layout.delete": "Delete",
  "layout.delete_cancel": "Cancel",
  "layout.in_use": "in use \u00b7 ",
  "layout.width_unknown": "width unknown",
  "layout.width": "width {width}px",
  "layout.overwrite": "Overwrite",
  "layout.overwrite_title": "Replace this layout with the current arrangement",
  "layout.delete_aria": "Delete {name}",
  "layout.delete_title": "Delete this layout",
  "layout.name_placeholder": "Name the current arrangement and save",
  "layout.save": "Save",
  "layout.reset": "Back to the default layout",
  "layout.saved": "Saved \u201c{name}\u201d",
  "layout.overwritten": "Overwrote \u201c{name}\u201d with the current arrangement",
  "layout.deleted": "Deleted \u201c{name}\u201d (the current arrangement is unchanged)",
  "layout.grid_unreadable": "Could not read the current layout",
  "layout.apply_failed": "Could not apply the layout: {detail}",
  "layout.reject.unreadable": "Could not read this layout",
  "layout.reject.empty": "This layout has no panels in it",
  "layout.reject.unknown_panels": "It contains panels this screen does not have ({types})",

  // Gitパネル
  "git.status.modified": "modified",
  "git.status.added": "added",
  "git.status.deleted": "deleted",
  "git.status.renamed": "renamed",
  "git.status.untracked": "untracked",
  "git.status.staged": "staged",
  "git.status.conflict": "conflict",
  "git.status.other": "other",
  "git.init.done": "Created a git repository (branch: {branch}).",
  "git.init.gitignore_created": "A .gitignore was created too.",
  "git.init.gitignore_kept": "A .gitignore already existed, so it was left alone.",
  "git.init.no_commit_yet": "There is no first commit yet.",
  "git.committed": "Committed: {hash}",
  "git.no_project": "No project selected",
  "git.not_a_repo": "Not a git repository",
  "git.branch": "Branch: {branch}",
  "git.remotes": " / remotes: {names}",
  "git.creating": "Creating\u2026",
  "git.init.here": "Create a repository for this project",
  "git.init.button": "Create a git repository",
  "git.not_managed": "This project is not under git.",
  "git.init.note_kept":
    "Runs git init. A .gitignore already exists, so it is used as-is.",
  "git.init.note_create":
    "Runs git init and creates a .gitignore for Unity and VRChat.",
  "git.init.note_no_first_commit":
    "It does not create a first commit — pick what goes in from the list below.",
  "git.no_changes": "No changed files.",
  "git.select_all": "Select all",
  "git.selected_count": "{selected} of {total} selected",
  "git.commit_message": "Commit message",
  "git.commit_selected": "Commit selected ({count})",
  "git.branches": "Branches",
  "git.branch_current": "current",
  "git.branch_remote": "remote",
  "git.project_not_selected":
    "No project is selected. Pick one in the projects panel and its changes will show up here.",

  // 外側にリポジトリがある時
  "git.outer.warn.before":
    "This project has no repository of its own. It is showing the outer",
  "git.outer.warn.after":
    ", so the list below also includes files from outside the project.",
  "git.outer.tracked.before":
    "This project\u2019s files are already tracked by the outer repository, so a repository cannot be created here (the same files would end up tracked by two repositories at once, and this project\u2019s",
  "git.outer.tracked.after": "would not apply to the outer one).",
  "git.outer.ignored":
    "The outer repository is set to ignore this project, so creating a repository here does not affect it.",
  "git.outer.plain.before":
    "The outer repository does not track this project\u2019s files yet, so you can create one. Note that afterwards,",
  "git.outer.plain.strong":
    " from the outer repository this project becomes a single empty container",
  "git.outer.plain.middle":
    " (anyone who clones the outer repository will not get these files).",
  "git.outer.plain.add_before":
    "Also, until you make the first commit here, running",
  "git.outer.plain.add_after": "in the outer repository will fail.",

  // その他
  "capture.failed": "The capture job failed",
  "job.stream_disconnected": "The job progress stream was disconnected",
  "job.lost_track":
    "Lost the connection before the result was known. The job may still be running \u2014 reload the view and check before pressing again",
  "job.record_gone":
    "No record of that job was found (old records are discarded). Reload the view to see what happened",
  "panel_host.not_ready": "The screen is not ready yet",

  // VPMパネル
  "vpm.health.folder-missing": "missing on disk",
  "vpm.health.folder-empty": "empty",
  "vpm.health.no-package-json": "not recognized",
  "vpm.health.version-mismatch": "version mismatch",
  "vpm.health.no-registry": "cannot check updates",
  "vpm.failed": "The operation failed",
  "vpm.summary": "{installed} installed / {updatable} updatable",
  "vpm.summary.unresolved": " / {count} unmatched",
  "vpm.summary.problems": " / {count} with problems",
  "vpm.update_registries": "Update registries",
  "vpm.update_all": "Update all",
  "vpm.view.installed": "Installed",
  "vpm.view.catalog": "Add",
  "vpm.package_id_placeholder": "Package ID (e.g. com.vrchat.avatars)",
  "vpm.install": "Install",
  "vpm.unresolved_hint":
    "Cannot check updates for {count} (their repository is not registered).",
  "vpm.open_settings": "Add a repository in Settings",
  "vpm.problems_title": "Packages with problems: {count}",
  "vpm.problems_hint":
    "The manifest already lists them as installed, so pressing \u201cInstall\u201d will not fix this. Remove them first and install again (the registry that publishes the package must be registered).",
  "vpm.removing": "Removing {id}\u2026",
  "vpm.installing": "Applying {id}\u2026",
  "vpm.refreshing": "Updating repository information\u2026",
  "vpm.none_installed": "No packages are installed.",
  "vpm.update_available": "update available",
  "vpm.update": "Update",
  "vpm.remove": "Remove",

  // 「追加」（カタログ）
  "vpm.catalog.installed_n": "Packages added: {count}.",
  "vpm.catalog.installed_deps": "Came along as dependencies: {ids}.",
  "vpm.catalog.install_failed": "The install failed",
  "vpm.catalog.partial": "Packages added: {count}.",
  "vpm.catalog.search": "Search by name, ID or description",
  "vpm.catalog.all_registries": "All repositories",
  "vpm.catalog.count_unknown": " (unreadable)",
  "vpm.catalog.count": " ({count})",
  "vpm.catalog.installing": "Installing packages\u2026 ({count})",
  "vpm.catalog.empty": "No packages found in the registered repositories.",
  "vpm.catalog.no_match": "No packages match.",
  "vpm.catalog.no_match_uninstalled": "No uninstalled packages match.",
  "vpm.catalog.already_installed": "Already installed",
  "vpm.catalog.install_selected": "Install {count} selected",
  "vpm.catalog.selected_names": "Selected: {names}",
  "vpm.catalog.clear_selection": "Clear selection",
  "vpm.catalog.badge_installed": "Installed",
  "vpm.catalog.badge_prerelease": "Pre-release only",

  "vpm.catalog.show_installed": "Show installed too",
  "vpm.catalog.unreadable":
    "Could not read {names}. The list below does not include packages from that repository ({detail}).",

  // アップロード（共通の進行の知らせ）
  "upload.platform_join": " and ",
  "upload.notice.preparing":
    "Starting the pre-flight check (read-only \u2014 nothing is created on VRChat). It takes about 30 seconds, including starting Unity\u2026",
  "upload.no_result": "Unity did not return a result",
  "upload.estimate": "about {minutes} minutes",
  "upload.notice.overwrite":
    "Overwriting \u201c{name}\u201d on {platforms}. Building and uploading takes {estimate}\u2026",
  "upload.notice.create":
    "Creating a new avatar on {platforms}. Building and uploading takes {estimate}\u2026",
  "upload.failed": "The upload failed",
  "upload.notice.cancelled": "Upload cancelled (nothing was created on VRChat)",

  // 履歴パネル
  "history.job.apply-edit": "Value edit",
  "history.job.structural-edit": "Structural change",
  "history.job.upload-execute": "Upload",
  "history.job.upload-fix": "Auto Fix",
  "history.job.history-revert": "Revert",
  "history.job.tool-adapter-run": "Recipe",
  "history.job.editor-window-input": "Editor window input",
  "history.job.scene-save": "Scene save",
  "history.job.menu-run": "Menu command",
  "history.job.asset-duplicate": "Asset duplicate",
  "history.job.package-import": "Package import",
  "history.job.fbx-import": "FBX import",
  "history.job.scene-create": "Scene creation",
  "history.job.upload-update-info": "Avatar info update",
  "history.detail.apply-edit": "Edited properties ({count})",
  "history.detail.add-prefab": "Added a prefab: {path}",
  "history.detail.delete-gameobject": "Deleted a GameObject",
  "history.detail.revert-removed-gameobject": "Restored one hidden GameObject",
  "history.detail.revert-removed-component": "Restored one hidden component",
  "history.detail.scene-save": "Saved the scene (menu result)",
  "history.detail.upload-execute": "Uploaded to VRChat ({targets})",
  "history.detail.upload-fix": "VRChat SDK Auto Fix: {issues} (only the scene can be reverted)",
  "history.detail.history-revert":
    "Reverted to just before {at} (changes discarded: {count})",
  "history.detail.lost_record": "an operation no longer recorded",
  "history.unknown_file": "(file unknown)",
  "history.revert_job_failed": "The revert job failed",
  "history.blocked": "Cannot revert: {reason}",
  "history.revert_button": "Revert to just before this",
  "history.revert_confirm_title": "This restores {file} to just before this operation.",
  "history.revert_confirm_before":
    "This operation and every later change to this file will be lost \u2014",
  "history.revert_confirm_strong": " {count} in total",
  "history.revert_confirm_after": " (reverting works one file at a time).",
  "history.revert_keeps_snapshot":
    "The current state is kept as this revert\u2019s snapshot, so you can come back to it from the revert entry.",
  "history.warn_drifted":
    "The current {file} contains changes made outside unibridge (there is no snapshot for them, so they are lost too).",
  "history.warn_chain_broken":
    "Some of the changes being lost span edits made outside unibridge.",
  "history.reverting": "Reverting\u2026",
  "history.revert": "Revert",
  "history.fact.target": "File",
  "history.fact.target_unknown": "could not be determined",
  "history.fact.operation": "Operation",
  "history.fact.job": "Job",
  "history.fact.job_line": "#{id} ({state})",
  "history.fact.job_ok": "succeeded",
  "history.fact.job_failed": "failed",
  "history.fact.before": "Before",
  "history.fact.after": "After",
  "history.edits_truncated": "(some edits are not shown)",
  "history.deleted_target": "Deleted: {id}",
  "history.reverted_target": "Restored: {id} (prefab instance: {instance})",
  "history.instance_root": "(root)",
  "history.failure_reason": "Reason for failure: {reason}",
  "history.download_snapshot": "Download the file as it was before this operation",
  "history.no_snapshot": "No snapshot: {reason}",
  "history.no_snapshot_reason_unknown": "no reason was recorded",
  "history.reverted_notice": "Reverted {path}.",
  "history.reverted_refetch": "The hierarchy will be re-fetched.",
  "history.reverted_recapture": "The preview will be re-captured too.",
  "history.reverted_no_recapture":
    "Auto re-capture is off, so the preview will not be re-captured.",
  "history.reverted_manage_screen":
    "This screen does not re-fetch the preview or hierarchy (press Refresh on the Unity editing screen, or reopen it).",
  "history.loading": "Fetching\u2026",
  "history.refresh": "Refresh",
  "history.newest_first": "Newest first",
  "history.count": " \u00b7 {count} (limit {max})",
  "history.intro_before":
    "Every value edit, prefab addition, GameObject deletion and upload snapshots the scene or prefab as it was just before. Open a row and you can",
  "history.intro_strong1": " revert to that point",
  "history.intro_middle": ". ",
  "history.intro_strong2": "Reverting works one file at a time",
  "history.intro_after":
    ", so reverting to just before an operation also discards every later change to that file.",
  "history.empty": "Nothing recorded yet.",
  "history.badge.failed": "failed",
  "history.badge.unchanged": "file unchanged",
  "history.badge.no_snapshot": "no snapshot",
  "history.badge.chain_broken": "changed outside unibridge just before this",
  "history.badge.drifted_after": "changed outside unibridge after this",

  "app.description": "Remote web client for editing Unity avatars",

  // Hierarchy / Inspector
  "hierarchy.job.hierarchy_dump_failed": "The hierarchy dump job failed",
  "hierarchy.job.inspector_failed": "The inspector dump job failed",
  "hierarchy.job.add_prefab_failed": "The add-prefab job failed",
  "hierarchy.job.delete_failed": "The delete-GameObject job failed",
  "hierarchy.job.restore_component_failed": "The restore-component job failed",
  "hierarchy.job.restore_gameobject_failed": "The restore-GameObject job failed",
  "hierarchy.job.save_failed": "The save job failed",

  "inspector.ref_not_selected": "No reference is selected for {name}",
  "inspector.not_a_number": "{where} is not a number (\"{raw}\")",
  "inspector.not_an_integer": "{where} must be an integer (\"{raw}\")",
  "inspector.axis_of": "{axis} of {name}",
  "inspector.filter": "Filter",
  "inspector.no_candidates": "No candidates found",
  "inspector.current_value": "{value} (current value)",
  "inspector.not_listed": "{count} more are not listed (display limit)",
  "inspector.search_by_name": "Search by name",
  "inspector.changed_only": "Changed only",
  "inspector.count_all": "{total} shown",
  "inspector.count_shown": "{shown} of {total}",
  "inspector.kept_for_edit": "not in the filter (has unsaved changes)",
  "inspector.no_selection":
    "Select a GameObject in the Hierarchy panel to see its properties here.",

  "hierarchy.type.scene": "Scene",
  "hierarchy.no_scenes": "No scenes found",
  "hierarchy.no_prefabs": "No prefabs found",
  "hierarchy.loading": "Fetching\u2026",
  "hierarchy.refresh": "Refresh",
  "hierarchy.fetching":
    "Fetching the hierarchy (under a second if Unity is already running; about 20 seconds if it has to start)\u2026",
  "hierarchy.revert_reloading": "Re-fetching the hierarchy after the revert\u2026",
  "hierarchy.scene_label": "Scene: {path}",
  "hierarchy.prefab_label": "Prefab: {path}",
  "hierarchy.not_dumped": "The hierarchy has not been fetched yet. Press Refresh.",

  // シーンの新規作成
  "hierarchy.scene.new": "New scene",
  "hierarchy.scene.creating": "Creating\u2026",
  "hierarchy.scene.placeholder": "Assets/Scenes/Main.unity",
  "hierarchy.scene.none_hint":
    "This project has no scenes. Create one to start using the hierarchy, preview and upload.",
  "hierarchy.scene.created": "Created {path}.",
  "hierarchy.scene.create_failed": "The scene creation job failed",

  "hierarchy.removed.title": "Hidden by the prefab ({count})",
  "hierarchy.removed.note_before":
    "Only things that still exist in the prefab but are marked as not shown here are listed (things deleted outright, or whose addition was undone, do not appear \u2014 revert those from the history panel).",
  "hierarchy.removed.note_after_before": "Restoring from here restores",
  "hierarchy.removed.note_strong": " only that one item",
  "hierarchy.removed.note_after":
    ", and later changes are kept (reverting from history rewinds the whole file, losing later changes with it).",
  "hierarchy.removed.kind_component": "Component",
  "hierarchy.removed.kind_gameobject": "GameObject",
  "hierarchy.removed.attached_to": "Was attached to: {path}",
  "hierarchy.removed.parent_was": "Original parent: {path}",
  "hierarchy.removed.source": "Source: {path}",
  "hierarchy.removed.unknown": "(unknown)",
  "hierarchy.removed.restoring": "Restoring\u2026",
  "hierarchy.removed.restore": "Restore",

  "hierarchy.add.label": "Add a prefab under {name}",
  "hierarchy.unsaved_scene": "{name} has unsaved changes (they are lost when Unity closes)",
  "hierarchy.unsaved_scene.job_label": "Save {name}",
  "hierarchy.active.job_off": "Disable {name}",
  "hierarchy.active.job_on": "Enable {name}",
  "hierarchy.add.label_root": "Add a prefab at the top level",
  "hierarchy.add.job_label_root": "Add {prefab} at the top level",
  "hierarchy.add.deselect": "Deselect to add at the top level",
  "hierarchy.add.select_prefab": "Select a prefab",
  "hierarchy.add.adding": "Adding\u2026",
  "hierarchy.add.add": "Add",
  "hierarchy.add.job_label": "Add {prefab} under {parent}",
  "hierarchy.add.done": "Added {name}",
  "hierarchy.add.done_not_found":
    "Added {name}, but it could not be found in the hierarchy, so the inspector could not be opened",

  "hierarchy.delete.label": "Delete {name}",
  "hierarchy.delete.confirm":
    "This deletes {name} and everything under it. To get it back, return to just before this operation from the History panel",
  "hierarchy.delete.deleting": "Deleting\u2026",
  "hierarchy.delete.confirm_button": "Yes, delete it",
  "hierarchy.delete.button": "Delete",
  "hierarchy.delete.job_label": "Delete {name}",
  "hierarchy.delete.done_added_override": "Deleted {name} (undid the addition)",
  "hierarchy.delete.done_removed_override":
    "Deleted {name}. It still exists in {path}; all that changed is an override saying not to show it here (other places using the same prefab are unaffected)",
  "hierarchy.delete.done": "Deleted {name}",
  "hierarchy.delete.done_no_parent":
    "{message} \u2014 but the parent to select afterwards could not be found in the hierarchy, so the selection was cleared",

  "hierarchy.restore.job_label": "Restore {what} to {where}",
  "hierarchy.restore.done":
    "Restored {name} to {where} (just this one \u2014 other changes are untouched)",
  "hierarchy.restore.done_not_found":
    "Restored {name} to {where}, but it could not be found in the hierarchy, so the inspector could not be opened",

  "hierarchy.unsaved.add":
    "Unsaved changes: {count}. Save or discard them before adding",
  "hierarchy.unsaved.delete":
    "Unsaved changes: {count}. Save or discard them before deleting",
  "hierarchy.unsaved.restore":
    "Unsaved changes: {count}. Save or discard them before restoring",


  // --- Components (L1) ---
  "hierarchy.unsaved.add_component":
    "There are {count} unsaved changes. Save or discard them before adding a component.",
  "hierarchy.unsaved.remove_component":
    "There are {count} unsaved changes. Save or discard them before removing a component.",
  "hierarchy.unsaved.array_op":
    "There are {count} unsaved changes. Save or discard them before changing list elements.",

  "hierarchy.job.component_types_failed": "The component catalog job failed",
  "hierarchy.job.add_component_failed": "The add-component job failed",
  "hierarchy.job.remove_component_failed": "The remove-component job failed",

  "hierarchy.component.add_job_label": "Add {type} to {name}",
  "hierarchy.component.remove_job_label": "Remove {type} from {name}",
  "hierarchy.component.array_job_label": "Change list elements of {path} on {name}",

  "hierarchy.component.added": "Added {type}",
  "hierarchy.component.added_with":
    "Added {type} (it depends on {also}, which was added as well)",
  "hierarchy.component.no_reset":
    "Default values may not have been filled in \u2014 this component only initialises itself when added from Unity's own inspector. Check its values.",

  "hierarchy.component.removed": "Removed {type}",
  "hierarchy.component.removed_override":
    "Removed {type} from this scene. **It is still in the prefab asset ({path})** \u2014 only an override saying \"do not show it here\" was added, so other places using the same prefab are unaffected.",

  "hierarchy.component.refused_required_by":
    "{type} could not be removed: {by} depends on it (remove that first)",
  "hierarchy.component.refused_not_removable": "{type} cannot be removed",
  "hierarchy.component.refused": "{type} could not be removed: {detail}",

  "hierarchy.component.array_inserted": "Added one element",
  "hierarchy.component.array_deleted": "Deleted element {index}",

  "inspector.array_count": "{count}",  // 単複を辞書で分けられないので数だけ出す（[15] / [15 / 3 changed]）
  "inspector.array_changed": "{count} changed",
  "inspector.array_truncated": "some are not shown (display limit)",
  "inspector.add_component": "Add Component",
  "inspector.add_component_search": "Filter by type name",
  "inspector.add_component_loading": "Building the catalog\u2026 (one Unity round trip)",
  "inspector.add_component_refresh": "Rebuild the catalog",
  "inspector.add_component_count": "{shown} / {total}",
  "inspector.add_component_none": "No component matches",
  "inspector.add_component_excluded":
    "{count} types are not listed (abstract, editor-only, or hidden by their author)",
  "inspector.add_component_requires": "{list} will be added as well",
  "inspector.add_component_multiple": "Only one per GameObject",
  "inspector.remove_component": "Remove",
  "inspector.open_in_unity": "Open in Unity's Inspector",
  "inspector.own_screen":
    "This component has its own screen in Unity (buttons and settings). Open it in Unity's Inspector to use them",
  "inspector.remove_component_confirm": "Really remove",
  "inspector.array_insert": "+ Add element",
  "inspector.array_delete": "\u2212 Delete this element",
  "inspector.scene_ref_pick": "Pick from Hierarchy",
  "inspector.scene_ref_none": "Clear reference",
  "inspector.scene_ref_current": "Current: {name}",

  "hierarchy.save.job_label": "Edit properties of {name} ({count})",
  "hierarchy.save.saving": "Saving\u2026 (about 20 seconds if Unity has to start)",
  "hierarchy.save.button": "Save changes ({count})",
  "hierarchy.save.discard": "Discard",
  "hierarchy.save.discard_confirm": "Discard for real",
  "hierarchy.inspector_loading":
    "Fetching {name}\u2026 (about 20 seconds if Unity has to start)",

  "hierarchy.revert.dropped":
    ". {count} unsaved changes were discarded because they applied to the pre-revert values",
  "hierarchy.revert.done_deselected":
    "Re-fetched the hierarchy after reverting {path}. The selected GameObject is gone, so the selection was cleared{dropped}",
  "hierarchy.revert.done": "Re-fetched the hierarchy after reverting {path}{dropped}",

  // アップロードの同意ダイアログ
  "upload.dialog.title_overwrite": "Overwriting an avatar",
  "upload.dialog.title_new": "Uploading a new avatar",
  "upload.dialog.target": "Target",
  "upload.dialog.target_scene": " ({path})",
  "upload.dialog.account": "Account",
  "upload.dialog.destination": "Uploading to",
  "upload.dialog.order": " (uploaded one at a time, in the order {order})",
  "upload.dialog.quest_before": "Quest builds require switching build target.",
  "upload.dialog.quest_strong1":
    " Only the first Android build in this project",
  "upload.dialog.quest_middle":
    " costs extra time for re-importing assets (later switches cost nothing extra). Also,",
  "upload.dialog.quest_strong2": " Quest has strict shader limits",
  "upload.dialog.quest_before_code": ", and materials other than ",
  "upload.dialog.quest_after":
    " (lilToon and the like) will stop the build at validation.",
  "upload.dialog.overwrite_warn":
    "This overwrites an existing avatar. It cannot be undone.",
  "upload.dialog.avatar_name": "Avatar name",
  "upload.dialog.no_name": "(no name)",
  "upload.dialog.version": "Version",
  "upload.dialog.version_current": "currently ver {version}",
  "upload.dialog.version_note": " (uploading creates a new version)",
  "upload.dialog.updated_at": "Last updated",
  "upload.dialog.updated_unknown": "unknown",
  "upload.dialog.updated_line": "{local} (UTC: {utc})",
  "upload.dialog.release_status": "Visibility",
  "upload.dialog.status_public": "public",
  "upload.dialog.status_private": "private",
  "upload.dialog.status_unset": "not set",
  "upload.dialog.name": "Name",
  "upload.dialog.keep_name": "unchanged (stays {name})",
  "upload.dialog.name_missing": "not entered",
  "upload.dialog.description": "Description",
  "upload.dialog.keep": "unchanged",
  "upload.dialog.none": "none",
  "upload.dialog.keep_status_before": "unchanged (stays ",
  "upload.dialog.keep_status_after": ")",
  "upload.dialog.tags": "Tags",
  "upload.dialog.thumbnail": "Thumbnail",
  "upload.dialog.thumb_keep_unavailable":
    "unchanged (not available when creating a new avatar)",
  "upload.dialog.thumb_keep_strong": "will not change",
  "upload.dialog.thumb_keep_note": " (the current image stays)",
  "upload.dialog.thumb_specified": "the image you chose",
  "upload.dialog.thumb_path": " ({path})",
  "upload.dialog.thumb_latest_preview": "a picture of the Scene view taken right before uploading",
  "upload.dialog.thumb_replaced": " will replace it",
  "upload.dialog.thumb_used": " will be used",
  "upload.dialog.thumb_first_only": " (sent only with {platform})",
  "upload.dialog.agreement_label":
    "VRChat SDK copyright agreement (original text)",
  "upload.dialog.agreement_translation": "",
  "upload.dialog.agreement_translation_note": "",
  "upload.dialog.agree_check": "I agree to the terms above",
  "upload.dialog.overwrite_check":
    "I confirm that \u201c{name}\u201d (ver {version}) will be overwritten",
  "upload.dialog.missing_name":
    "Creating a new avatar requires a name. Cancel, enter a name in the upload panel, and try again.",
  "upload.dialog.missing_thumbnail":
    "\u201cKeep the thumbnail\u201d is only available when overwriting (this avatar is new). Cancel, pick a thumbnail image in the upload panel, and try again. Going ahead anyway makes Unity run for about three minutes and then stop with missing_thumbnail.",
  "upload.dialog.cancel": "Cancel",
  "upload.dialog.agree_overwrite": "Agree and overwrite",
  "upload.dialog.agree_upload": "Agree and upload",
  "upload.dialog.estimate_suffix": " (about {minutes} min)",

  // アップロードの失敗の案内
  "upload.err.unsupported_build_target":
    "The build target is not one VRChat supports (Windows / Android). This is most likely a bug in unibridge — please report it with the job log.",
  "upload.err.scene_not_found":
    "Check the scene path. You can confirm it exists in the file browser.",
  "upload.err.scene_unsaved":
    "The scene has unsaved changes. Save it and try again (going ahead makes Unity open a save dialog and stop responding).",
  "upload.err.no_target":
    "The target avatar was not found. Put a GameObject with a VRCAvatarDescriptor in the scene and save, or if you named a target, pick it again with “Find in scene” in the panel (a target given by name can only be resolved at the scene root; nested avatars must be picked with “Find in scene”).",
  "upload.err.ambiguous_target":
    "The scene has more than one avatar. Choose which one to upload under “Target avatar” in the panel and try again (if it is not listed, or is nested, “Find in scene” will find it).",
  "upload.err.no_descriptor":
    "The GameObject you picked is not an avatar (it has no VRCAvatarDescriptor).",
  "upload.err.no_pipeline_manager":
    "The GameObject you picked has no PipelineManager. It may not be a VRChat avatar.",
  "login.title": "Log in to VRChat",
  "login.username": "Username or email",
  "login.password": "Password",
  "login.note": "This is the same as logging in from the VRChat SDK Control Panel. The login is saved in this project's Unity; unibridge does not store your password.",
  "login.submit": "Log in",
  "login.logging_in": "Logging in… (about 30 seconds)",
  "login.code_totp": "6-digit code from your authenticator app",
  "login.code_email": "Code sent to your email",
  "login.code_invalid": "That code was not accepted. Enter it again.",
  "login.code_submit": "Verify",
  "login.checking_code": "Checking the code…",
  "login.cancel": "Cancel",
  "login.cancelled": "The login was cancelled.",
  "login.done": "Logged in as {name}. Running the pre-flight check again.",
  "login.failed": "Could not log in: {detail}",
  "login.retry": "Try again",
  "upload.fix.title": "Problems found by the VRChat SDK checks",
  "upload.fix.fixable": "(can be fixed automatically)",
  "upload.fix.button": "Fix automatically ({count})",
  "upload.fix.running": "Fixing… (about 2 minutes)",
  "upload.fix.note": "This is the same as “Auto Fix” in the VRChat SDK Control Panel. It changes things such as texture import settings.",
  "upload.fix.done": "Fixed {count}.",
  "upload.fix.none_left": "No problems left. Running the pre-flight check again.",
  "upload.fix.job_failed": "The automatic fix failed",
  "upload.err.validation_failed": "The VRChat SDK will not build the avatar as it is. Problems that can be fixed automatically can be fixed with the button above; fix the others in the avatar and try again.",
  "upload.err.not_logged_in":
    "This project is not logged in to VRChat (the login is kept per Unity project). Log in below; the pre-flight check runs again afterwards.",
  "upload.err.cannot_publish":
    "This account cannot publish avatars. Check your VRChat trust rank and account status.",
  "upload.err.remote_not_found":
    "There is no avatar on VRChat matching the scene’s Blueprint ID (it may have been deleted). To upload as a new avatar, clear the Blueprint ID on the target’s PipelineManager.",
  "upload.err.not_owner":
    "You cannot overwrite someone else’s avatar. To create a new one, clear the Blueprint ID.",
  "upload.err.overwrite_not_allowed":
    "The upload ran without a confirmed overwrite. Start over from the pre-flight check and agree to the overwrite on the confirmation screen.",
  "upload.err.blueprint_mismatch":
    "The avatar shown on the confirmation screen and the one now in the scene do not match. Start over from the pre-flight check and confirm which avatar you are overwriting.",
  "upload.err.not_agreed":
    "The copyright agreement was not accepted. Start over from the pre-flight check and accept it on the confirmation screen.",
  "upload.err.missing_name":
    "Creating a new avatar requires a name. Enter one and try again.",
  "upload.err.missing_thumbnail":
    "Creating a new avatar requires a thumbnail. Capture once in the preview panel and that image is used as the thumbnail.",
  "upload.err.builder_unavailable":
    "Could not obtain the VRChat SDK builder. Check the SDK version and the state of the project.",
  "upload.err.agreement_failed":
    "Sending the agreement to the VRChat API failed. Wait a moment and try again.",
  "upload.err.build_failed":
    "Building the avatar failed. If it is a VRChat SDK validation failure the reason is shown above (if not, check the log below). Fix it in Unity and try again. If it failed on Quest (Android), suspect the material shaders first: VRChat on Quest only accepts VRChat/Mobile/* shaders (lilToon, Standard and so on are rejected). You can swap the material in the inspector to a Quest-ready one and retry. Quest-specific limits on polygon count and material count can also be the cause.",
  "upload.err.upload_failed":
    "The build succeeded but sending it to VRChat failed. The thumbnail is the usual cause, so check that first (observed case 1: “This file was already uploaded” — the exact same image was sent again; if you are overwriting without changing the image, choose “keep the thumbnail (overwrite only)”, and if you want to replace it, re-capture the preview or pick another image. Observed case 2: a 4096×4096 image is rejected by VRChat — scale it down to around 1200×900). If that does not help, check your connection and try again. When creating a new avatar, Unity deletes the reserved record, so no empty avatar is left behind. When overwriting, the order is info → thumbnail → avatar, so a failure can leave the name, description, tags and visibility already applied (observed).",
  "upload.err.timeout":
    "Unity exceeded its time limit. The backend deletes the reserved avatar record. Wait a moment and try again.",
  "upload.err.internal_error":
    "Something unexpected happened. Please report it with the log below.",
  "upload.err.fallback": "Check the log below.",
  "upload.err.no_result":
    "Unity exited before returning a result. The job log may say why. If a reserved avatar record was left behind, the backend deletes it automatically.",
  "upload.login_help":
    "Uploading needs a VRChat login. It is kept per Unity project, so each project asks once. After logging in, the check continues.",
  "upload.err.title_prepare": "The pre-flight check failed",
  "upload.err.title_execute": "The upload failed",
  "upload.err.code_suffix": " ({code})",
  "upload.err.candidates": "Candidates: {names}",
  "upload.err.author": "This avatar\u2019s author: {name}",
  "upload.err.reprepare": "Start over from the pre-flight check",

  // アップロードパネル
  "upload.seconds": "{value}s",
  "upload.hierarchy_failed": "Fetching the hierarchy failed",
  "upload.target.auto": "Automatic (used when the scene has exactly one avatar)",
  "upload.target.from_scene": "found in scene",
  "upload.target.from_unity": "candidate from Unity",
  "upload.preparing": "Checking\u2026",
  "upload.confirm_button": "Review the upload",
  "upload.destination": "Upload to",
  "upload.no_destination": "Choose at least one platform to upload to.",
  "upload.order_note":
    ", one at a time (Unity is restarted for each platform, so it takes correspondingly longer).",
  "upload.order_note_strong":
    " If an earlier one fails, it stops there and the rest are not run.",
  "upload.quest_note_before": "On Quest, materials must use",
  "upload.quest_note_after":
    " shaders or the build stops at validation (lilToon and the like are rejected). Also, only the first Android build in this project costs extra time for re-importing assets (measured: about 66 seconds for the test avatar; later builds cost nothing extra).",
  "upload.target_avatar": "Target avatar",
  "upload.target_note": " ({note})",
  "upload.scanning": "Scanning\u2026",
  "upload.scan": "Find in scene",
  "upload.target_help":
    "Pick which avatar to upload when the scene has more than one (with exactly one it is chosen automatically). \u201cFind in scene\u201d lists the avatars in the scene.",
  "upload.scanning_hierarchy": "Fetching the hierarchy\u2026",
  "upload.scanned_count": "Avatars found in this scene: {count}",
  "upload.name": "Avatar name",
  "upload.name_placeholder":
    "Required for a new avatar (leave empty when overwriting to keep the current name)",
  "upload.description": "Description",
  "upload.description_placeholder":
    "Leave empty for no description on a new avatar, or to keep the current one when overwriting",
  "upload.release_status": "Visibility",
  "upload.status_unspecified":
    "Unspecified (new avatars are private; overwrites keep the current setting)",
  "upload.tags": "Tags",
  "upload.tags_placeholder":
    "Separated by commas or spaces (empty keeps the current tags when overwriting)",
  "upload.thumbnail": "Thumbnail",
  "upload.thumb_use_preview": "Take a picture of the Scene view right before uploading",
  "upload.thumb_no_preview":
    "There is no preview image yet. A new avatar needs a thumbnail, so capture once in the preview panel or point to an image file.",
  "upload.thumb_use_file": "Use an image file",
  "upload.thumb_keep": "Keep the current one (overwrite only)",
  "upload.thumb_keep_note_before":
    "No thumbnail is sent. The current image on VRChat stays as it is.",
  "upload.thumb_keep_note_strong":
    " Sending the same image again is rejected by VRChat (\u201cThis file was already uploaded\u201d), so choose this when overwriting without changing the image.",
  "upload.thumb_keep_note_after":
    " It cannot be used for a new avatar (a thumbnail is required).",
  "upload.thumb_path_placeholder":
    "Assets/Thumbnails/avatar.png (a leading / means an absolute path on the host)",
  "upload.thumb_path_resolved": "Path passed to Unity: {path}",
  "upload.thumb_project_path_pending": "The project path is not available yet",
  "upload.thumb_enter_path": "Enter a path",
  "upload.thumb_size": "Image size: {w}\u00d7{h}",
  "upload.thumb_oversized":
    "Too large. VRChat will not accept it and the upload fails at the very end (measured: 4096\u00d74096 failed). Scale it to around 1200\u00d7900, or use a preview capture (1280\u00d7720).",
  "upload.thumb_not_sent": "No thumbnail is sent (the current image stays)",
  "upload.thumb_alt": "Thumbnail to be sent",
  "upload.thumb_outside_project":
    "Images outside the project cannot be previewed here (they are still passed to Unity)",
  "upload.thumb_pick_to_preview": "Pick an image and it appears here",
  "upload.remote_current":
    "Current values for \u201c{name}\u201d from the pre-flight check (ver {version}).",
  "upload.remote_current_strong": " Empty fields keep these values as they are.",
  "upload.remote_current_after": " Import them only if you want to change them.",
  "upload.remote_none": "(none)",
  "upload.remote_unknown": "(unknown)",
  "upload.import_name_desc": "Import the name and description into the fields",
  "upload.import_note":
    "Visibility is not imported (unspecified means unchanged \u2014 pick one only if you want to change it).",
  "upload.confirm_help":
    "\u201cReview the upload\u201d checks the target avatar and your login, then shows a confirmation screen (read-only \u2014 nothing is created on VRChat; about 30 seconds). The actual upload starts only after you agree there.",
  "upload.starting_unity": "Starting Unity\u2026 (about a minute, since it runs with its GUI)",
  "upload.building": "Building: {status}",
  "upload.uploading": "Uploading {percent}%: {status}",
  "upload.result_done": "{label}: uploaded",
  "upload.result.avatar": "Avatar",
  "upload.result.avatar_value": "{name} (ver {version})",
  "upload.result.size": "Size",
  "upload.result.elapsed": "Time",
  "upload.result.elapsed_value": "{total} total (build {build} / upload {upload})",
  "upload.blueprint_saved":
    "The new Blueprint ID was saved into the scene ({id}). From now on this overwrites the same avatar. Saving rewrites a large part of the scene YAML, so the diff in the Git panel will be big.",

  "upload.result_skipped": "{label}: not run",
  "upload.result_skipped_note":
    "An earlier platform failed, so this one was not run. Fix the cause and try again.",

  "error.revert_no_snapshot": "There is no snapshot for this operation \u2014 {detail}",
  "error.revert_snapshot_gone":
    "The snapshot file is gone (it fell off the end of the retention limit)",
  "error.revert_file_missing":
    "The target file is missing right now ({path}). Restoring it would regenerate its .meta and change the GUID",
  "error.revert_already_at_state": "The file is already in this state",
  "error.gitea_owner_repo_unresolved":
    "No owner/repo was given, and it could not be detected from the git remote",
  "error.gitea_token_missing": "GITEA_TOKEN is not set",
  "error.project_dir_exists": "{name} already exists",
  "error.invalid_project_name":
    "{name} cannot be used as a folder name (letters, digits, . _ - only)",
  "error.project_create_no_assets":
    "Unity finished but there is no Assets folder in {path}",
  "error.project_create_no_scene": "Unity finished but {path} was not created",
  "error.bad_scene_path":
    "{path} is not a usable scene path (must be under Assets/ and end with .unity)",
  "error.scene_exists": "{path} already exists",
  "error.bad_package_path": "{path} is not a .unitypackage inside the project",
  "error.package_not_found": "{path} does not exist",
  "error.unity_project_locked":
    "Another Unity (pid {pid}) already has this project open. Close it and try again",
  "error.stale_view":
    "What you are looking at no longer matches Unity " +
    "(the component order or the menu contents changed). " +
    "Reload the list and try again",
  "error.component_required_by": "Another component depends on this one",
  "error.component_not_removable": "This component cannot be removed",
  "error.component_remove_refused": "Unity refused to remove this component",
  "error.prefab_mode_unsupported":
    "This operation is not available on prefab assets yet (scene only)",
  "error.component_types_not_listed": "The component catalog has not been built yet",
  "error.unity_license_unbound":
    "Unity has no valid license on this machine right now. " +
    "This usually means the license's machine binding no longer matches " +
    "(macOS rotates the private Wi-Fi address, which is part of the binding). " +
    "Open Unity Hub once and let it re-issue the license, then try again",
  "error.project_create_sdk_missing":
    "vrc-get reported success but {id} is not in Packages/",
  "error.vrcget_repo_list_failed": "Could not get the repository list from vrc-get",
  "error.registry_fetch_failed": "Failed to fetch the registry ({status}): {url}",
  "error.unity_start_failed": "Failed to start Unity (no pid)",
  "error.revert_outside_project": "That points outside the project: {path}",
  "error.revert_blocked": "Cannot revert: {reason}",
  "error.revert_entry_gone":
    "There is no record of that operation (it may have fallen off the retention limit)",
  "error.revert_no_asset_path": "Cannot revert: the target file is unknown \u2014 {detail}",
  "error.revert_stale_view":
    "What you are looking at is out of date ({path} changed after it was shown). Refresh the history and check what you would lose before trying again",
  "error.revert_sha_mismatch":
    "The restored file does not match the record (expected {expected}, got {actual})",
  "error.revert_reread_failed": "Could not re-read the restored file: {path}",

  "error.vpm_folder_missing":
    "{path} is missing. vpm-manifest.json says {version}, but nothing is installed there",
  "error.vpm_unreadable": "Could not read {path}: {detail}",
  "error.vpm_folder_empty":
    "{path} is empty. vpm-manifest.json says {version}, but Unity does not see a package there",
  "error.vpm_no_package_json":
    "{path} has no package.json (or it is broken). Unity does not recognize this folder as a package",
  "error.vpm_version_mismatch":
    "vpm-manifest.json says {manifestVersion} but {path}/package.json says {diskVersion}",
  "error.vpm_stray_folder":
    "Packages/{name} is a folder without a package.json (and it is not in vpm-manifest.json). Unity warns about it on every start",
  "error.vpm_no_registry":
    "Not found in any registry, so it cannot be compared against the latest version (its repository may not be registered)",

  // --- Menu items (L2) ---
  "panel.menus": "Menus",
  "panel.editorWindows": "Window List",
  "panel.unityInspector": "Inspector",
  "panel.unityWindow": "Window",
  "panel.toolAdapters": "Recipes",
  "editor_windows.count": "{count} window(s) open",
  "editor_windows.refresh": "Reload",
  "editor_windows.capture": "Capture",
  "editor_windows.open": "Open",
  "editor_windows.not_capturable":
    "This window is docked, so it cannot be captured (only floating windows can)",
  "editor_windows.shot_alt": "Unity window",
  "editor_windows.blank": "The window is open but nothing has been drawn in it yet",
  "editor_windows.no_meta":
    "The image came through but its metadata did not. Capture it again",
  "editor_windows.type_count": "{shown} type(s) shown (of {total})",
  "editor_windows.types_not_listed": "The list of openable types has not been built yet",
  "editor_windows.list_types": "List types",
  "editor_windows.filter_placeholder": "Filter by type or assembly",
  "editor_windows.target": "Pin target",
  "editor_windows.target_none": "Nothing is selected in the hierarchy",
  "editor_windows.target_result": "Pinned {name} (locked {locked})",
  "editor_windows.target_empty": "It was locked, but the window is not showing anything",
  "editor_windows.press_hint":
    "Click the image to press that spot, or drag across it to drag (to move a slider, etc.). Nothing happening is not a failure - there may simply be nothing to press there",
  "editor_windows.input_result": "Sent {sent}, {used} were taken ({ms}ms)",
  "editor_windows.input_none":
    "None were taken. There may be nothing to press at that spot",
  "editor_windows.input_opened": "{count} window(s) opened as a result",
  "editor_windows.input_failed": "Could not send the input",
  "editor_windows.view_native": "Show as controls",
  "color_picker.color": "Color",
  "color_picker.alpha": "Alpha",
  "color_picker.hex": "Hex",
  "color_picker.apply": "Apply",
  "select.bar": "Selection",
  "select.count": "{count} selected",
  "select.all": "Select all",
  "select.done": "Done",
  "select.start": "Select",
  "select.items": "{count} items",
  "hierarchy.delete.done_many": "Deleted {count} GameObjects",
  "native.object_picker": "Select an object",
  "editor_windows.view_image": "Show as image",
  "editor_windows.scroll_up": "Scroll up",
  "editor_windows.scroll_down": "Scroll down",
  "editor_windows.open_note":
    "Opening the same type twice gives you two windows (Unity does not de-duplicate them here)",
  // GUI is "an environment where the tools act on their own" (F28-8). No tool names here.
  "editor_windows.gui_writes_intro":
    "While the editor runs in GUI mode, editor extensions installed in the project can act on their own and modify files, independently of anything you do in unibridge.",
  "editor_windows.gui_writes_check": "Show what changed",
  "editor_windows.gui_writes_found":
    "{count} change(s) have appeared since the snapshot taken at {since}. This does not mean a tool wrote them — your own edits through unibridge are mixed in. Check them before you commit.",
  "editor_windows.gui_writes_none":
    "Nothing has changed since the snapshot taken at {since} ({preexisting} file(s) were already modified at that point and are outside this comparison)",
  "editor_windows.gui_writes_not_git":
    "There is no snapshot to compare against (the project is not under git, or the pre-launch state could not be recorded). Nothing here can tell you if a file was rewritten.",
  "editor_windows.gui_writes_other_project":
    "A different project is open than the one the snapshot was taken for. No comparison is possible.",
  "editor_windows.mode_batch": "Normal mode. Tool windows can be opened and used as they are. If a window cannot be handled this way, Unity switches to GUI mode on its own",
  "editor_windows.mode_gui": "GUI mode. You can capture and click windows",
  "editor_windows.mode_to_gui": "Reopen in GUI mode",
  "editor_windows.mode_to_batch": "Back to the normal mode",
  "editor_windows.mode_switching_saving": "Reopening Unity in the other mode (scenes with unsaved changes are saved first)…",
  "editor_windows.mode_save_label": "Save {name} (before switching the mode)",
  "error.bad_unity_mode": "The mode is not valid",
  "error.bad_asset_path": "Only files under Assets can be duplicated ({path})",
  "error.asset_not_found": "No such file: {path}",
  "error.unity_mode_unsaved_scenes":
    "Save the scenes with unsaved changes before switching ({scenes}). Switching reopens Unity and the changes would be lost",
  "editor_windows.type_placeholder": "Text to type (sent where you last clicked)",
  "editor_windows.type_send": "Type",
  "editor_windows.modal_open": "The tool is waiting for an answer. Answer in the window shown below (other operations wait until you do)",
  "editor_windows.modal_stuck": "The tool is waiting for an answer, but its dialog is docked and cannot be captured. Closing it cancels the operation",
  "editor_windows.modal_escape": "Close the dialog (cancel)",
  "editor_windows.prefloat_hint": "If you float {type} in advance, the tool uses that window next time, so you can capture and answer it",
  "editor_windows.prefloat": "Float 3 in advance",
  "editor_windows.gui_writes_not_gui":
    "The editor is in batch mode, so nothing runs on its own.",
  "editor_windows.gui_writes_error": "Could not read git status",
  "menus.empty": "The menu catalog has not been built yet",
  "menus.build": "Build the list",
  "menus.updating_for": "Updating the list for {name}…",
  "menus.rebuild": "Rebuild the list",
  "menus.building": "Building the list...",
  "menus.target": "Target: {name}",
  "menus.target_none": "No target (nothing is selected in the hierarchy)",
  "menus.filter_placeholder": "Filter menu items",
  "menus.count": "{shown} / {total}",
  "menus.no_match": "No matching items",
  "menus.run": "Run",
  "menus.run_confirm": "Really run",
  "menus.running": "Running...",
  "menus.disabled": "Not available for this selection",
  "menus.checked": "on",
  "menus.checked_unreliable":
    "Toggle states cannot be confirmed here (do not trust what is shown)",
  "menus.warn_creates_assets": "created files under Assets last time",
  "menus.warn_adds_roots": "added objects to the scene last time",
  "menus.warn_play_mode": "entered Play Mode last time",
  "menus.result_unsaved_dirty":
    "This result is not saved to the scene yet. It is lost if you open another scene or leave it idle for a while. Saving any other edit also keeps it (generated assets stay either way)",
  "menus.save_scene": "Save to scene",
  "menus.saving_scene": "Saving…",
  "menus.scene_saved": "Saved to {path}",
  "menus.save_scene_failed": "Could not save the scene",
  "menus.save_scene_label": "Save the result of {menu}",
  "menus.result_ran": "Ran it",
  "menus.result_elapsed": "{ms}ms",
  "menus.result_errors": "{count} errors during the run",
  "menus.result_return_value_note":
    "Unity reported success, but that only means the menu item could be invoked",
  "menus.result_added_roots": "Added to the scene: {names}",
  "menus.result_created_assets": "Added under Assets: {paths}",
  "menus.result_deleted_assets": "Removed from Assets: {paths}",
  "menus.result_truncated": "Showing {shown} of {total} (the rest are not listed)",
  "menus.result_outside": "Something outside Assets changed too: {paths}",
  "menus.result_outside_note":
    "This is not counted against the declared writes. Check git before deciding whether to revert",
  "menus.result_not_saved":
    "The scene was not saved. Opening another scene discards this, but editing anything else from here saves it into the scene (the generated assets stay either way)",
  "menus.result_play_mode":
    "It entered Play Mode. Edits will not be saved until you leave it",
  "menus.fail.menu_disabled": "Not available for the current selection",
  "menus.fail.menu_not_executed": "It did not run (Unity could not invoke the menu item)",
  "menus.fail.menu_threw": "It was invoked but failed partway through",
  "menus.fail.domain_reload": "A script reload interrupted it",
  "menus.focus": "Select",
  "menus.focusing": "Framing it...",
  "menus.focus_no_id": "This object cannot be targeted (Unity has no usable ID for it)",
  "menus.focus_failed.unresolved":
    "Could not frame it. This object has not been saved, so it cannot be targeted after Unity restarts or after a script reload",
  "menus.focus_failed.no-renderers": "Could not frame it (there is nothing to draw under this object)",
  "menus.show_stack": "Details",
  "menus.hide_stack": "Close",
  "menus.blocked_unsaved":
    "There are unsaved edits. Save or discard them before running this",
  "menus.job_failed": "Could not run the menu item",
  "menus.result_not_mine":
    "Could not confirm this result belongs to the run you just started (a result from another run is still on disk)",
  "menus.items_job_failed": "Could not build the menu catalog",
  "menus.no_records_in_mode":
    "Nothing has been run in {mode} mode yet ({other} record(s) exist for the other mode, but they do not carry over — the same item behaves differently). Missing warning badges mean \u201cno record\u201d, not \u201csafe\u201d",
  "menus.mode_stale":
    "This catalog was built in {listed} mode but Unity is in {current} mode now. Both what looks runnable and what actually happens can differ. Rebuild it",
  "error.menu_items_not_listed": "The menu catalog has not been built yet",
  "error.menu_run_no_result": "No menu run result is available",
  "error.editor_window_not_gui":
    "Editor windows need the resident Unity Editor running in GUI mode (it is {mode} now)",
  "error.editor_window_unity_busy":
    "Unity is busy with another operation. Editor windows are unavailable until it finishes",
  "error.editor_windows_not_listed": "The editor window list has not been built yet",
  "error.editor_window_type_required": "Give the type of the editor window to open",
  "error.editor_window_no_result": "Unity reported success but returned no window",
  "error.editor_window_stale_generation":
    "The resident editor has been restarted since that screenshot. Capture the window again before clicking it",
  "error.editor_window_input_required": "Give at least one input event to send",
  "error.editor_window_failed": "The editor window operation failed: {detail}",

  // Recipes (L4). The reasons a recipe could not be read are the important part
  // here: the person who wrote it is the only one who can debug it.
  "adapters.target": "Target: {name}",
  "adapters.target_none": "No target (nothing is selected in the Hierarchy)",
  "adapters.reload": "Reload",
  "adapters.empty": "No recipes yet. Drop a JSON file into {dir} and it will show up here",
  "adapters.dir": "Folder: {dir}",
  "adapters.filter_placeholder": "Filter recipes",
  "adapters.count": "{shown} of {total}",
  "adapters.broken_count": "{count} cannot be run",
  "adapters.steps": "{count} steps",
  "adapters.step_n": "Step {n}",
  "adapters.run": "Run",
  "adapters.run_confirm": "Press again to run",
  "adapters.running": "Running the recipe...",
  "adapters.no_target": "Select the target GameObject in the Hierarchy first",
  "adapters.blocked_unsaved":
    "You have unsaved edits. This recipe adds components, so save them first",
  "adapters.job_failed": "The recipe failed to run",
  "adapters.loading": "Reading recipes…",
  "adapters.dir_unreadable":
    "The recipe folder could not be read ({dir}). This is not \"none placed yet\" — " +
    "it could not be reached: {detail}",
  "adapters.no_match": "No matching recipes",
  "adapters.mode": "Current mode: {mode} (the warnings below are records from this mode)",
  "adapters.writes_none": "Declared: writes nothing",
  "adapters.writes_scene": "Declared: writes the scene",
  "adapters.writes_assets": "Declared: may create assets",
  // For use inside a sentence (the badge wording starts with "Declared: ")
  "adapters.writes_word_none": "writes nothing",
  "adapters.writes_word_scene": "writes the scene",
  "adapters.writes_word_assets": "may create assets",
  "adapters.state_unresolved": "Not usable in this project",
  "adapters.state_invalid": "Written incorrectly",
  "adapters.state_parse-error": "Broken JSON",
  "adapters.why_unresolved":
    "What this recipe points at was not found in this project " +
    "(it may have been written for another project, or the package is not installed):",
  "adapters.why_version":
    "This version of unibridge cannot read it (the recipe says schemaVersion {found}). " +
    "Rewrite the recipe or update unibridge",
  "adapters.why_parse_at": "{file} stops being valid JSON at line {line}, column {column}",
  "adapters.why_parse": "{file} could not be read as JSON: {detail}",
  "adapters.why_unreadable":
    "{file} could not be read \u2014 this is not about the JSON inside, the file itself is inaccessible: {detail}",
  "adapters.why_parse_between":
    "{file} stopped being valid JSON somewhere between lines {line} and {lineEnd}: {detail}",
  "adapters.why_parse_near":
    "{file} stopped being valid JSON somewhere around line {line}: {detail}",
  "adapters.why_unresolved_also_unverified":
    "This recipe also has {count} reference(s) that have not been checked " +
    "(the catalogs were never built — it does not mean they are missing)",
  "adapters.unverified": "{count} unverified",
  "adapters.unverified_hint":
    "The component and menu catalogs have not been built yet, so whether what this " +
    "recipe points at exists has not been checked (this does not mean it is missing)",
  "adapters.warn_exceeded": "Has written more than it declared",
  "adapters.warn_creates_assets": "Has created assets",
  "adapters.warn_play_mode": "Has entered Play Mode",
  "adapters.result_ok": "Applied all {total} steps",
  "adapters.result_partial":
    "Applied {done} of {total} steps, then stopped at step {step}",
  "adapters.result_not_rolled_back":
    "Nothing was rolled back. What was already applied is still there " +
    "(if the recipe writes the scene, you can restore it from the history)",
  "adapters.result_also_added":
    "These came along because of dependencies, without being asked for: {names}",
  "adapters.result_exceeded":
    "This recipe declared \"{declared}\", but it actually wrote more than that",
  "adapters.result_created_assets": "Created under Assets: {paths}",
  "adapters.result_added_roots": "New scene roots: {names}",
  "adapters.result_outside": "Something outside Assets changed too: {paths}",
  "adapters.result_outside_note":
    "This is not counted against the declared writes. Check git before deciding whether to revert",
  "adapters.result_deleted_assets": "Deleted from Assets: {paths}",
  "adapters.result_removed_roots": "Removed from the scene: {names}",
  "adapters.result_assets_not_revertable":
    "Assets created here are outside the history. Delete them yourself if you want them gone",
  "adapters.result_play_mode": "Play Mode was entered. Edits made now will not be saved",
  "error.tool_adapter_not_found": "No recipe named {id} was found",
  "error.tool_adapter_not_runnable":
    "The recipe {id} cannot be run right now ({state}). Check the list for the reason",
  "error.tool_adapter_step_no_result": "Step {step} ({op}) returned no result from Unity",
  "error.tool_adapter_step_failed": "Step {step} failed: {menuPath} ({reason})",
  "error.tool_adapter_no_run_result": "No recipe has been run yet",
  "error.tool_adapter_step_unity_failed":
    "Step {step} ({op}) failed inside Unity: {detail}",
  "error.tool_adapter_step_local_failed":
    "Step {step} ({op}) failed before it reached Unity (this is on the unibridge side; nothing will appear in Unity's log): {detail}",
  "error.tool_adapter_stale_index":
    "The component moved while this recipe was running, so the step was refused before it could write to the wrong one: {detail}",
  "error.tool_adapter_index_untrusted":
    "Step {step} cannot run: a menu item ran earlier in this recipe, so the component positions recorded before it can no longer be trusted. Split the recipe, or set the properties before running the menu item",
  "error.tool_adapter_play_mode":
    "Stopped at step {step}: Unity entered Play Mode, so any further edits would not be saved",

  "error.tool_adapter_issue_required": "This field is missing",
  "error.tool_adapter_issue_type": "Expected {expected} but found {received}",
  "error.tool_adapter_issue_literal": "This must be {expected}",
  "error.tool_adapter_issue_enum": "This must be one of {options} (found {received})",
  "error.tool_adapter_issue_op": "Unknown step type. It must be one of {options}",
  "error.tool_adapter_issue_too_small": "This needs at least {minimum}",
  "error.tool_adapter_issue_too_big": "This allows at most {maximum}",
  "error.tool_adapter_issue_type_id":
    "Write the type as \"Namespace.Type, AssemblyName\" (a bare type name cannot be told apart from another type with the same name)",
  "error.tool_adapter_issue_unknown_key":
    "Unknown field(s): {keys} (a typo, or a setting this version does not support)",
  "error.tool_adapter_issue_shape": "This does not match the expected shape ({detail})",
  "error.tool_adapter_issue_writes":
    "This recipe declares \"{declared}\" but its steps need at least \"{needed}\"",
  "error.tool_adapter_issue_component_from_step":
    "Step {step} must point at an earlier add-component step (it points at {got})",
};
