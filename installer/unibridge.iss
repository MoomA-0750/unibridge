; unibridge の Windows インストーラー（Inno Setup 6）。管理者なしで %LOCALAPPDATA%\Programs\unibridge へ入れる。
; 組み方は scripts/package/build-win.ps1（これを直に呼ばない）。
;   ISCC /DStage=<組んだ木> /DOutDir=<出力先> /DAppVer=<版> /DBuildId=<組んだ日時> /DCommit=<commit> unibridge.iss
; 設定・データは入れた場所の外（%APPDATA%\unibridge・%LOCALAPPDATA%\unibridge・~\.unibridge）にあるので、
; 上書き更新・アンインストールでは消えない。

#ifndef Stage
  #error "Stage（組んだ木）を /DStage= で渡す"
#endif
#ifndef OutDir
  #define OutDir "."
#endif
#ifndef AppVer
  #define AppVer "0.1.5"
#endif
#ifndef BuildId
  #define BuildId "0"
#endif
#ifndef Commit
  #define Commit "unknown"
#endif

[Setup]
AppId={{6F0B3C55-2E1D-4C8B-9A61-5B0E7D3A2C19}
AppName=unibridge
AppVersion={#AppVer}
AppVerName=unibridge {#AppVer} ({#BuildId} {#Commit})
AppPublisher=unibridge
DefaultDirName={autopf}\unibridge
DefaultGroupName=unibridge
DisableProgramGroupPage=yes
DisableDirPage=auto
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir={#OutDir}
OutputBaseFilename=unibridge-setup-{#AppVer}-{#BuildId}
Compression=lzma2/normal
SolidCompression=yes
WizardStyle=modern
UninstallDisplayIcon={app}\unibridge.exe
UninstallDisplayName=unibridge
; 走っているアプリは PrepareToInstall で自分から止める（仕事中なら確かめる）。Restart Manager には任せない
ShowLanguageDialog=no
; 前に入れたときの言語を引き継がない（いつも Windows の表示言語に合わせる）
UsePreviousLanguage=no
CloseApplications=no
RestartApplications=no

[Languages]
; Windows の表示言語が日本語なら日本語、それ以外は英語（先頭の en が既定）。言語を選ぶ窓は出さない
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "ja"; MessagesFile: "compiler:Languages\Japanese.isl"

[CustomMessages]
ja.AutoStart=Windows にサインインしたときに unibridge を起動する
en.AutoStart=Start unibridge when I sign in to Windows
ja.Extra=追加の設定:
en.Extra=Additional options:
ja.SettingsIcon=unibridge の設定
en.SettingsIcon=unibridge settings
ja.Busy=unibridge は処理中です（インポート・アップロード・Claude の返答など）。%n%n「はい」で処理を中止してインストールを続けます。「いいえ」でインストールを中止します（処理が終わってからもう一度実行してください）。
en.Busy=unibridge is busy (import, upload, Claude reply, etc.).%n%nYes: stop the work and continue. No: cancel the installation (run it again after the work finishes).
ja.BusyAbort=unibridge が処理中のため、インストールを中止しました。
en.BusyAbort=Installation was cancelled because unibridge is busy.
ja.StopFailed=実行中の unibridge を終了できませんでした。タスクトレイの unibridge を終了してから、もう一度実行してください。
en.StopFailed=Could not stop the running unibridge. Quit unibridge from the system tray and try again.
ja.Launch=unibridge を起動する
en.Launch=Launch unibridge

[Tasks]
Name: "autostart"; Description: "{cm:AutoStart}"; GroupDescription: "{cm:Extra}"
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:Extra}"; Flags: unchecked

[InstallDelete]
; 上書き更新で前の版の残り（消えたファイル）が混ざらないよう、配る木は丸ごと入れ直す（実行時に書く物はここに無い）
Type: filesandordirs; Name: "{app}\node"
Type: filesandordirs; Name: "{app}\redis"
Type: filesandordirs; Name: "{app}\packages"
Type: filesandordirs; Name: "{app}\frontend"
Type: filesandordirs; Name: "{app}\unity-editor"
Type: filesandordirs; Name: "{app}\tool-data"

[Files]
Source: "{#Stage}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{autoprograms}\unibridge"; Filename: "{app}\unibridge.exe"
Name: "{autoprograms}\{cm:SettingsIcon}"; Filename: "{app}\unibridge.exe"; Parameters: "--settings"
Name: "{autodesktop}\unibridge"; Filename: "{app}\unibridge.exe"; Tasks: desktopicon

[Registry]
; 自動起動。値の名前はアプリの設定の窓（AppSettings.SetAutoStart）と同じ。消すのは下の [Code]（ここを指しているときだけ）
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "unibridge"; ValueData: """{app}\unibridge.exe"""; Tasks: autostart

[Run]
Filename: "{app}\unibridge.exe"; Description: "{cm:Launch}"; Flags: postinstall nowait skipifsilent

[UninstallDelete]
; 実行中に画面（Next）が書くキャッシュなど
Type: filesandordirs; Name: "{app}"

[Code]
const
  RunKey = 'Software\Microsoft\Windows\CurrentVersion\Run';

{ この場所の unibridge.exe に「止まって」と頼む（--only-this-root: 別の場所に入った unibridge は止めない）。
  戻り値: '' = 止めた／動いていなかった　それ以外 = やめる理由 }
function StopRunning(Silent: Boolean): String;
var
  Exe: String;
  Code: Integer;
begin
  Result := '';
  Exe := ExpandConstant('{app}\unibridge.exe');
  if not FileExists(Exe) then Exit;
  if not Exec(Exe, '--quit --only-this-root', '', SW_HIDE, ewWaitUntilTerminated, Code) then Exit;
  if Code = 2 then
  begin
    if Silent or (MsgBox(CustomMessage('Busy'), mbConfirmation, MB_YESNO) <> IDYES) then
    begin
      Result := CustomMessage('BusyAbort');
      Exit;
    end;
    Exec(Exe, '--quit --force --only-this-root', '', SW_HIDE, ewWaitUntilTerminated, Code);
  end;
  { 0 = 止めた、1 = 動いていない、3 = 別の場所の unibridge（触らない） }
  if Code = 0 then Sleep(3000)
  else if (Code <> 1) and (Code <> 3) then Result := CustomMessage('StopFailed');
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := StopRunning(WizardSilent());
end;

function InitializeUninstall(): Boolean;
var
  Msg: String;
begin
  Msg := StopRunning(UninstallSilent());
  Result := Msg = '';
  if not Result then MsgBox(Msg, mbError, MB_OK);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  V: String;
begin
  { 自動起動の値は、この場所を指しているときだけ消す（別の場所の unibridge の自動起動は残す） }
  if CurUninstallStep = usPostUninstall then
    if RegQueryStringValue(HKCU, RunKey, 'unibridge', V) then
      if Pos(Lowercase(ExpandConstant('{app}\unibridge.exe')), Lowercase(V)) > 0 then
        RegDeleteValue(HKCU, RunKey, 'unibridge');
end;
