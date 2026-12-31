; x.erp Windows 安装包（Inno Setup 6）。由 windows\build-windows.ps1 调用，传入 AppVersion / StageDir / OutDir
#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif

[Setup]
AppId={{6A7E2C51-3B9D-4F0A-9E21-58C4D7B0A3F2}
AppName=x.erp
AppVersion={#AppVersion}
AppVerName=x.erp {#AppVersion}
AppPublisher=x.erp
AppPublisherURL=https://github.com/wartw/x.erp
AppSupportURL=https://github.com/wartw/x.erp/issues
DefaultDirName={autopf}\x.erp
DisableProgramGroupPage=yes
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir={#OutDir}
OutputBaseFilename=xerp-{#AppVersion}-windows-x64-setup
SetupIconFile={#StageDir}\xerp.ico
UninstallDisplayIcon={app}\xerp.ico
UninstallDisplayName=x.erp
VersionInfoDescription=x.erp 安裝程式
VersionInfoProductName=x.erp
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
CloseApplications=no
ShowLanguageDialog=no

[Languages]
Name: "zh"; MessagesFile: "{#StageDir}\ChineseTraditional.isl"

[Files]
Source: "{#StageDir}\app\win-admin-recovery.js"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#StageDir}\app\security-config.js"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#StageDir}\app\ledger-paths.js"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#StageDir}\app\xerp-service.ps1"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#StageDir}\app\node.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#StageDir}\app\*"; DestDir: "{app}"; Excludes: "win-admin-recovery.js,security-config.js,ledger-paths.js,xerp-service.ps1,node.exe"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#StageDir}\xerp.ico"; DestDir: "{app}"; Flags: ignoreversion

; Fork: older versions used Simplified Chinese names. Remove those shortcuts and the old guide on upgrade, so nothing
; shows twice. Shortcuts to a web address are .url files.
[InstallDelete]
Type: files; Name: "{autoprograms}\x.erp\打开 x.erp.url"
Type: files; Name: "{autoprograms}\x.erp\打开 x.erp.lnk"
Type: files; Name: "{autoprograms}\x.erp\数据目录.lnk"
Type: files; Name: "{autoprograms}\x.erp\使用说明.lnk"
Type: files; Name: "{autoprograms}\x.erp\卸载 x.erp.lnk"
Type: files; Name: "{app}\使用说明.txt"

[Dirs]
Name: "{commonappdata}\XERP"

[Icons]
Name: "{autoprograms}\x.erp\開啟 x.erp"; Filename: "http://127.0.0.1:{code:GetPort}/"; IconFilename: "{app}\xerp.ico"
Name: "{autoprograms}\x.erp\資料存放位置"; Filename: "{commonappdata}\XERP"
Name: "{autoprograms}\x.erp\使用說明"; Filename: "{app}\使用說明.txt"
Name: "{autoprograms}\x.erp\解除安裝 x.erp"; Filename: "{uninstallexe}"
Name: "{autodesktop}\x.erp"; Filename: "http://127.0.0.1:{code:GetPort}/"; IconFilename: "{app}\xerp.ico"; Tasks: desktopicon

[Tasks]
Name: "desktopicon"; Description: "在桌面建立捷徑"; GroupDescription: "捷徑："

[Run]
Filename: "http://127.0.0.1:{code:GetPort}/"; Description: "開啟 x.erp"; Flags: postinstall shellexec nowait skipifsilent; Check: ServiceStarted

[UninstallDelete]
Type: filesandordirs; Name: "{app}\app-updates"

[UninstallRun]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\xerp-service.ps1"" -Action uninstall -AppDir ""{app}"""; Flags: runhidden waituntilterminated; RunOnceId: "StopXerp"

[Code]
var
  ModePage: TInputOptionWizardPage;
  CfgPage: TInputQueryWizardPage;
  RecoveryPage: TWizardPage;
  RecoverySummaryMemo: TNewMemo;
  TargetAdminLabel: TNewStaticText;
  TargetAdminCombo: TNewComboBox;
  RecoveryPwdLabel: TNewStaticText;
  RecoveryPwdEdit: TPasswordEdit;
  RecoveryPwdConfirmLabel: TNewStaticText;
  RecoveryPwdConfirmEdit: TPasswordEdit;
  RecoveryConfirmCheck: TNewCheckBox;
  HasExistingData, Started: Boolean;
  InspectDone, InspectOk: Boolean;
  RecoveryMinPwdLen: Integer;
  PendingSecretDir: String;
  InspectSummaryText: String;
  InspectErrorText: String;
  InspectDefaultUser: String;
  InspectActiveAdmins: String;

function ServiceStarted(): Boolean;
begin
  Result := Started;
end;

function DataDir(): String;
begin
  Result := ExpandConstant('{commonappdata}\XERP');
end;

function DetectExistingData(): Boolean;
begin
  Result := FileExists(DataDir() + '\erp.db')
    or FileExists(DataDir() + '\registry.db')
    or DirExists(DataDir() + '\companies');
end;

function IsRecoveryMode(): Boolean;
begin
  Result := HasExistingData and (ModePage <> nil) and (ModePage.SelectedValueIndex = 1);
end;

function GetPort(Param: String): String;
begin
  Result := Trim(CfgPage.Values[0]);
end;

function GetKvValue(const Lines: TArrayOfString; const KeyName: String): String;
var
  I, EqPos: Integer;
  Prefix: String;
begin
  Result := '';
  Prefix := KeyName + '=';
  for I := 0 to GetArrayLength(Lines) - 1 do
  begin
    if Pos(Prefix, Lines[I]) = 1 then
    begin
      EqPos := Length(Prefix);
      Result := Copy(Lines[I], EqPos + 1, MaxInt);
      Exit;
    end;
  end;
end;

// Fork: xerp-service.ps1 must stay ASCII, so its own errors are English. Show them in Chinese; keep other text as it is.
function ErrorTextTw(const ErrCode, Raw: String): String;
var
  I: Integer;
begin
  Result := Raw;
  for I := 1 to Length(Raw) do
    if Ord(Raw[I]) > 127 then Exit;
  if ErrCode = 'NOT_LOCAL_ADMIN' then Result := '需要這台電腦的 Windows 管理員權限。'
  else if ErrCode = 'INVALID_USERNAME' then Result := '管理員帳號的格式不正確。'
  else if ErrCode = 'SECRET_MISSING' then Result := '找不到暫存密碼檔案。'
  else if ErrCode = 'ACL_VERIFY_FAILED' then Result := '暫存密碼檔案的權限檢查沒有通過。'
  else if ErrCode = 'CLEANUP_FAILED' then Result := '無法清除暫存密碼檔案。'
  else if ErrCode = 'SERVICE_RUNNING' then Result := 'x.erp 服務還在執行。'
  else if (ErrCode = 'RUNTIME_MISSING') or (Raw = 'recovery runtime missing') then Result := '找不到密碼重設程式，請重新下載安裝檔。'
  else if Raw <> '' then Result := '發生錯誤：' + Raw;
end;

procedure ClearRecoveryInputs();
begin
  if RecoveryPwdEdit <> nil then RecoveryPwdEdit.Text := '';
  if RecoveryPwdConfirmEdit <> nil then RecoveryPwdConfirmEdit.Text := '';
  if RecoveryConfirmCheck <> nil then RecoveryConfirmCheck.Checked := False;
end;

function CleanupSecretPath(const PsScript, TargetPath: String): Boolean;
var
  Code: Integer;
begin
  Result := True;
  if TargetPath = '' then Exit;
  if (PsScript = '') or (not FileExists(PsScript)) then
  begin
    Result := (not DirExists(TargetPath)) and (not FileExists(TargetPath));
    Exit;
  end;
  Code := -1;
  Result := Exec('powershell.exe',
    '-NoProfile -ExecutionPolicy Bypass -File "' + PsScript + '" -Action cleanup-secret -SecretPath "' + TargetPath + '"',
    '', SW_HIDE, ewWaitUntilTerminated, Code) and (Code = 0) and (not DirExists(TargetPath)) and (not FileExists(TargetPath));
end;

procedure PopulateAdminsCombo(const CsvAdmins, DefaultUser: String);
var
  Rest, Item: String;
  CommaPos, DefaultIdx, Idx: Integer;
begin
  TargetAdminCombo.Items.Clear;
  Rest := CsvAdmins;
  DefaultIdx := -1;
  Idx := 0;
  while Rest <> '' do
  begin
    CommaPos := Pos(',', Rest);
    if CommaPos > 0 then
    begin
      Item := Trim(Copy(Rest, 1, CommaPos - 1));
      Rest := Copy(Rest, CommaPos + 1, MaxInt);
    end else
    begin
      Item := Trim(Rest);
      Rest := '';
    end;
    if Item <> '' then
    begin
      TargetAdminCombo.Items.Add(Item);
      if (DefaultUser <> '') and (CompareText(Item, DefaultUser) = 0) then
        DefaultIdx := Idx;
      Idx := Idx + 1;
    end;
  end;
  if TargetAdminCombo.Items.Count > 0 then
  begin
    if DefaultIdx >= 0 then TargetAdminCombo.ItemIndex := DefaultIdx
    else TargetAdminCombo.ItemIndex := 0;
  end;
end;

procedure ExtractInspectRuntime();
begin
  if not FileExists(ExpandConstant('{tmp}\win-admin-recovery.js')) then
    ExtractTemporaryFile('win-admin-recovery.js');
  if not FileExists(ExpandConstant('{tmp}\security-config.js')) then
    ExtractTemporaryFile('security-config.js');
  if not FileExists(ExpandConstant('{tmp}\ledger-paths.js')) then
    ExtractTemporaryFile('ledger-paths.js');
  if not FileExists(ExpandConstant('{tmp}\xerp-service.ps1')) then
    ExtractTemporaryFile('xerp-service.ps1');
  if not FileExists(ExpandConstant('{tmp}\node.exe')) then
    ExtractTemporaryFile('node.exe');
end;

procedure RunDataInspection();
var
  OutFile, PsScript, Params: String;
  Lines: TArrayOfString;
  Code, SummaryCount, I: Integer;
  Buf, LineVal: String;
begin
  InspectDone := True;
  InspectOk := False;
  InspectErrorText := '';
  InspectSummaryText := '';
  InspectDefaultUser := '';
  InspectActiveAdmins := '';
  RecoveryMinPwdLen := 12;
  TargetAdminCombo.Items.Clear;

  try
    ExtractInspectRuntime();
  except
    InspectErrorText := '無法取出檢查程式，請確認暫存資料夾的權限。';
    RecoverySummaryMemo.Text := InspectErrorText;
    Exit;
  end;

  OutFile := ExpandConstant('{tmp}\xerp-inspect.txt');
  PsScript := ExpandConstant('{tmp}\xerp-service.ps1');
  DeleteFile(OutFile);
  Params := '-NoProfile -ExecutionPolicy Bypass -File "' + PsScript + '" -Action inspect-data -AppDir "' + ExpandConstant('{tmp}') + '" -DataDir "' + DataDir() + '" -OutFile "' + OutFile + '"';
  Code := -1;
  if not Exec('powershell.exe', Params, '', SW_HIDE, ewWaitUntilTerminated, Code) then
  begin
    InspectErrorText := '無法啟動資料檢查程式。';
    RecoverySummaryMemo.Text := InspectErrorText;
    Exit;
  end;
  if not LoadStringsFromFile(OutFile, Lines) then
  begin
    InspectErrorText := '讀不到資料檢查結果（錯誤代碼 ' + IntToStr(Code) + '）。';
    RecoverySummaryMemo.Text := InspectErrorText;
    Exit;
  end;
  DeleteFile(OutFile);

  RecoveryMinPwdLen := StrToIntDef(GetKvValue(Lines, 'MIN_PWD_LEN'), 12);
  if RecoveryMinPwdLen < 12 then RecoveryMinPwdLen := 12;
  InspectDefaultUser := GetKvValue(Lines, 'DEFAULT_USER');
  InspectActiveAdmins := GetKvValue(Lines, 'ACTIVE_ADMINS');
  InspectErrorText := ErrorTextTw('', GetKvValue(Lines, 'ERROR'));
  InspectOk := (GetKvValue(Lines, 'OK') = '1') and (GetKvValue(Lines, 'INTEGRITY_OK') = '1') and (InspectActiveAdmins <> '');

  SummaryCount := StrToIntDef(GetKvValue(Lines, 'SUMMARY_COUNT'), 0);
  Buf := '';
  for I := 1 to SummaryCount do
  begin
    LineVal := GetKvValue(Lines, 'SUMMARY_' + IntToStr(I));
    if LineVal <> '' then
    begin
      if Buf <> '' then Buf := Buf + #13#10;
      Buf := Buf + LineVal;
    end;
  end;
  if Buf = '' then
  begin
    if InspectErrorText <> '' then Buf := '檢查異常：' + InspectErrorText
    else Buf := '讀不到檢查結果。';
  end;
  InspectSummaryText := Buf;
  RecoverySummaryMemo.Text := InspectSummaryText;
  RecoveryPwdLabel.Caption := '新管理員密碼（至少 ' + IntToStr(RecoveryMinPwdLen) + ' 碼，輸入時不顯示）：';
  PopulateAdminsCombo(InspectActiveAdmins, InspectDefaultUser);
  TargetAdminCombo.Enabled := InspectOk and (TargetAdminCombo.Items.Count > 0);
  RecoveryPwdEdit.Enabled := InspectOk;
  RecoveryPwdConfirmEdit.Enabled := InspectOk;
  RecoveryConfirmCheck.Enabled := InspectOk;
end;

procedure InitializeWizard();
var
  AfterCfgId: Integer;
begin
  HasExistingData := DetectExistingData();
  InspectDone := False;
  InspectOk := False;
  RecoveryMinPwdLen := 12;
  PendingSecretDir := '';

  if HasExistingData then
  begin
    ModePage := CreateInputOptionPage(wpSelectDir, '偵測到現有資料',
      '請選擇安裝方式。預設為正常升級，不會更改原本的帳號和密碼。',
      '現有資料的位置：' + DataDir() + '。' + #13#10 +
      '正常升級或取消安裝，都不會重設密碼，也不會影響現有資料和登入狀態。',
      True, False);
    ModePage.Add('正常升級（保留原使用者名稱和密碼）');
    ModePage.Add('保留資料並重設管理員密碼（忘記管理員密碼時才使用，需由這台電腦的 Windows 管理員確認）');
    ModePage.SelectedValueIndex := 0;
    AfterCfgId := ModePage.ID;
  end else
    AfterCfgId := wpSelectDir;

  CfgPage := CreateInputQueryPage(AfterCfgId, '服務設定',
    'x.erp 會在背景執行，開機自動啟動，不用登入 Windows 也能使用。',
    '同一網路的其他電腦，用瀏覽器開啟「http://本機IP:連接埠」即可使用。' + #13#10 +
    '資料存放在 ' + DataDir() + '，解除安裝或升級都不會刪除。');
  CfgPage.Add('服務連接埠：', False);
  CfgPage.Add('管理員密碼（帳號 admin，至少 6 碼，建議 12 碼以上）：', True);
  CfgPage.Add('再次輸入密碼：', True);
  CfgPage.Values[0] := GetPreviousData('Port', '8686');
  if HasExistingData then
  begin
    CfgPage.Edits[1].Enabled := False; CfgPage.Edits[2].Enabled := False;
    CfgPage.PromptLabels[1].Caption := '管理員密碼：正常升級會沿用原本的帳號和密碼';
    CfgPage.PromptLabels[2].Caption := '';
    CfgPage.Edits[2].Visible := False;
  end;

  if HasExistingData then
  begin
    RecoveryPage := CreateCustomPage(CfgPage.ID, '保留資料並重設管理員密碼',
      '只重設所選的管理員帳號，其他帳號、角色、單據、庫存、附件和備份都會保留。');

    RecoverySummaryMemo := TNewMemo.Create(RecoveryPage);
    RecoverySummaryMemo.Parent := RecoveryPage.Surface;
    RecoverySummaryMemo.Left := 0;
    RecoverySummaryMemo.Top := 0;
    RecoverySummaryMemo.Width := RecoveryPage.SurfaceWidth;
    RecoverySummaryMemo.Height := ScaleY(92);
    RecoverySummaryMemo.ReadOnly := True;
    RecoverySummaryMemo.ScrollBars := ssVertical;
    RecoverySummaryMemo.Text := '正在檢查現有的公司與管理員帳號…';

    TargetAdminLabel := TNewStaticText.Create(RecoveryPage);
    TargetAdminLabel.Parent := RecoveryPage.Surface;
    TargetAdminLabel.Left := 0;
    TargetAdminLabel.Top := RecoverySummaryMemo.Top + RecoverySummaryMemo.Height + ScaleY(8);
    TargetAdminLabel.Caption := '要重設的管理員帳號（已停用的帳號不會列出，也不會被重新啟用）：';

    TargetAdminCombo := TNewComboBox.Create(RecoveryPage);
    TargetAdminCombo.Parent := RecoveryPage.Surface;
    TargetAdminCombo.Left := 0;
    TargetAdminCombo.Top := TargetAdminLabel.Top + TargetAdminLabel.Height + ScaleY(3);
    TargetAdminCombo.Width := RecoveryPage.SurfaceWidth;
    TargetAdminCombo.Style := csDropDownList;

    RecoveryPwdLabel := TNewStaticText.Create(RecoveryPage);
    RecoveryPwdLabel.Parent := RecoveryPage.Surface;
    RecoveryPwdLabel.Left := 0;
    RecoveryPwdLabel.Top := TargetAdminCombo.Top + TargetAdminCombo.Height + ScaleY(8);
    RecoveryPwdLabel.Caption := '新管理員密碼（至少 12 碼，輸入時不顯示）：';

    RecoveryPwdEdit := TPasswordEdit.Create(RecoveryPage);
    RecoveryPwdEdit.Parent := RecoveryPage.Surface;
    RecoveryPwdEdit.Left := 0;
    RecoveryPwdEdit.Top := RecoveryPwdLabel.Top + RecoveryPwdLabel.Height + ScaleY(3);
    RecoveryPwdEdit.Width := RecoveryPage.SurfaceWidth;
    RecoveryPwdEdit.Password := True;

    RecoveryPwdConfirmLabel := TNewStaticText.Create(RecoveryPage);
    RecoveryPwdConfirmLabel.Parent := RecoveryPage.Surface;
    RecoveryPwdConfirmLabel.Left := 0;
    RecoveryPwdConfirmLabel.Top := RecoveryPwdEdit.Top + RecoveryPwdEdit.Height + ScaleY(8);
    RecoveryPwdConfirmLabel.Caption := '再次輸入新密碼：';

    RecoveryPwdConfirmEdit := TPasswordEdit.Create(RecoveryPage);
    RecoveryPwdConfirmEdit.Parent := RecoveryPage.Surface;
    RecoveryPwdConfirmEdit.Left := 0;
    RecoveryPwdConfirmEdit.Top := RecoveryPwdConfirmLabel.Top + RecoveryPwdConfirmLabel.Height + ScaleY(3);
    RecoveryPwdConfirmEdit.Width := RecoveryPage.SurfaceWidth;
    RecoveryPwdConfirmEdit.Password := True;

    RecoveryConfirmCheck := TNewCheckBox.Create(RecoveryPage);
    RecoveryConfirmCheck.Parent := RecoveryPage.Surface;
    RecoveryConfirmCheck.Left := 0;
    RecoveryConfirmCheck.Top := RecoveryPwdConfirmEdit.Top + RecoveryPwdConfirmEdit.Height + ScaleY(10);
    RecoveryConfirmCheck.Width := RecoveryPage.SurfaceWidth;
    RecoveryConfirmCheck.Height := ScaleY(34);
    RecoveryConfirmCheck.Caption := '我是這台電腦的 Windows 管理員，並確認只重設所選管理員的密碼。舊的登入狀態會全部失效，重設前會自動備份。';
    RecoveryConfirmCheck.Checked := False;
  end;
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := False;
  if (RecoveryPage <> nil) and (PageID = RecoveryPage.ID) then
    Result := not IsRecoveryMode();
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if HasExistingData and (CurPageID = CfgPage.ID) then
  begin
    if IsRecoveryMode() then
      CfgPage.PromptLabels[1].Caption := '管理員密碼：下一步會確認管理員身分並設定新密碼'
    else begin
      CfgPage.PromptLabels[1].Caption := '管理員密碼：正常升級會沿用原本的帳號和密碼';
      ClearRecoveryInputs();
    end;
  end;
  if (RecoveryPage <> nil) and (CurPageID = RecoveryPage.ID) then
  begin
    if not InspectDone then
      RunDataInspection();
  end;
end;

procedure RegisterPreviousData(PreviousDataKey: Integer);
begin
  SetPreviousData(PreviousDataKey, 'Port', GetPort(''));
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  P: Integer;
  TargetUser: String;
begin
  Result := True;
  if (ModePage <> nil) and (CurPageID = ModePage.ID) then
  begin
    if ModePage.SelectedValueIndex = 0 then
      ClearRecoveryInputs();
  end;
  if CurPageID = CfgPage.ID then
  begin
    P := StrToIntDef(Trim(CfgPage.Values[0]), 0);
    if (P < 1024) or (P > 65535) then
    begin
      MsgBox('連接埠必須在 1024 到 65535 之間，一般使用預設的 8686 即可。', mbError, MB_OK);
      Result := False; Exit;
    end;
    if not HasExistingData then
    begin
      if Length(CfgPage.Values[1]) < 6 then
      begin
        MsgBox('管理員密碼至少 6 碼（建議 12 碼以上）。', mbError, MB_OK);
        Result := False; Exit;
      end;
      if CfgPage.Values[1] <> CfgPage.Values[2] then
      begin
        MsgBox('兩次輸入的密碼不一致。', mbError, MB_OK);
        Result := False; Exit;
      end;
    end;
  end;
  if (RecoveryPage <> nil) and (CurPageID = RecoveryPage.ID) then
  begin
    if (not IsAdmin) and (not IsAdminInstallMode) then
    begin
      MsgBox('保留資料並重設管理員密碼需要本機 Windows 管理員權限，請在安裝檔上按右鍵，選「以系統管理員身分執行」。', mbError, MB_OK);
      Result := False; Exit;
    end;
    if (not InspectOk) or (TargetAdminCombo.ItemIndex < 0) then
    begin
      MsgBox('現有資料沒有通過檢查，或沒有可重設的管理員帳號，因此無法重設。' + #13#10 + InspectErrorText, mbError, MB_OK);
      Result := False; Exit;
    end;
    if (Trim(RecoveryPwdEdit.Text) = '') or (Length(RecoveryPwdEdit.Text) < RecoveryMinPwdLen) then
    begin
      MsgBox('新密碼太短或全是空白，請至少輸入 ' + IntToStr(RecoveryMinPwdLen) + ' 碼的密碼。', mbError, MB_OK);
      Result := False; Exit;
    end;
    if RecoveryPwdEdit.Text <> RecoveryPwdConfirmEdit.Text then
    begin
      MsgBox('兩次輸入的新密碼不一致。', mbError, MB_OK);
      Result := False; Exit;
    end;
    if not RecoveryConfirmCheck.Checked then
    begin
      MsgBox('請先勾選確認項目，確認你是這台電腦的 Windows 管理員，並了解舊的登入狀態會全部失效。', mbError, MB_OK);
      Result := False; Exit;
    end;
    TargetUser := TargetAdminCombo.Text;
    if MsgBox('即將保留資料並重設管理員密碼：' + #13#10 +
      '帳號：' + TargetUser + #13#10 +
      '重設前會自動備份全部資料庫。重設後，這個帳號舊的登入狀態會全部失效。已停用的帳號不會被重新啟用。' + #13#10 +
      '確定要繼續嗎？', mbConfirmation, MB_YESNO or MB_DEFBUTTON2) <> IDYES then
    begin
      Result := False; Exit;
    end;
  end;
end;

// 升级前先停掉正在运行的服务，否则 node.exe 被占用无法覆盖
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
  Old: String;
begin
  Result := '';
  if RegQueryStringValue(HKLM, 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{6A7E2C51-3B9D-4F0A-9E21-58C4D7B0A3F2}_is1', 'InstallLocation', Old) then
    if FileExists(AddBackslash(Old) + 'xerp-service.ps1') then
      Exec('powershell.exe', '-NoProfile -ExecutionPolicy Bypass -File "' + AddBackslash(Old) + 'xerp-service.ps1" -Action stop -AppDir "' + RemoveBackslash(Old) + '"', '', SW_HIDE, ewWaitUntilTerminated, Code);
end;

function PerformAdminRecovery(var BackupDirOut, ErrorOut: String; var RolledBackOut, CleanupOkOut: Boolean): Boolean;
var
  PsScript, DirOutFile, ResultFile, SecretDir, SecretFile, TargetUser: String;
  DirLines, ResLines, PwdLines: TArrayOfString;
  Code: Integer;
  CleanupOk: Boolean;
begin
  Result := False;
  BackupDirOut := '';
  ErrorOut := '';
  RolledBackOut := False;
  CleanupOkOut := False;
  PsScript := ExpandConstant('{app}\xerp-service.ps1');
  DirOutFile := ExpandConstant('{tmp}\xerp-secret-dir.txt');
  ResultFile := ExpandConstant('{tmp}\xerp-recovery-result.txt');
  DeleteFile(DirOutFile);
  DeleteFile(ResultFile);

  // 1. 创建仅 Administrators/SYSTEM 可读写的临时目录
  Code := -1;
  if (not Exec('powershell.exe',
      '-NoProfile -ExecutionPolicy Bypass -File "' + PsScript + '" -Action prepare-secret-dir -DataDir "' + DataDir() + '" -OutFile "' + DirOutFile + '"',
      '', SW_HIDE, ewWaitUntilTerminated, Code)) or (Code <> 0) or (not LoadStringsFromFile(DirOutFile, DirLines)) or (GetArrayLength(DirLines) = 0) then
  begin
    ClearRecoveryInputs();
    ErrorOut := '無法建立受保護的暫存資料夾，請確認你有系統管理員權限，並檢查資料夾權限。';
    Exit;
  end;
  DeleteFile(DirOutFile);
  SecretDir := Trim(DirLines[0]);
  PendingSecretDir := SecretDir;
  SecretFile := AddBackslash(SecretDir) + 'pwd.tmp';

  // 2. 写入临时密文并立刻清空向导内存输入框
  SetArrayLength(PwdLines, 1);
  PwdLines[0] := RecoveryPwdEdit.Text;
  TargetUser := TargetAdminCombo.Text;
  if not SaveStringsToUTF8FileWithoutBOM(SecretFile, PwdLines, False) then
  begin
    PwdLines[0] := '';
    ClearRecoveryInputs();
    if CleanupSecretPath(PsScript, SecretDir) then
      PendingSecretDir := '';
    ErrorOut := '無法寫入暫存密碼檔案，已停止重設。';
    Exit;
  end;
  PwdLines[0] := '';
  ClearRecoveryInputs();

  // 3. 调用停服恢复（PowerShell 读取后立即覆零删除临时文件，通过 stdin 传入 node，绝不写入日志）
  Code := -1;
  Exec('powershell.exe',
    '-NoProfile -ExecutionPolicy Bypass -File "' + PsScript + '" -Action recover-admin -AppDir "' + ExpandConstant('{app}') + '" -DataDir "' + DataDir() + '" -Username "' + TargetUser + '" -SecretFile "' + SecretFile + '" -ResultFile "' + ResultFile + '"',
    '', SW_HIDE, ewWaitUntilTerminated, Code);

  // 双重清理受保护临时目录并强制校验成功（P1-W6：清理失败绝不报成功）
  CleanupOk := CleanupSecretPath(PsScript, SecretDir) and (not DirExists(SecretDir)) and (not FileExists(SecretFile));
  if CleanupOk then
    PendingSecretDir := '';
  CleanupOkOut := CleanupOk;

  if LoadStringsFromFile(ResultFile, ResLines) then
  begin
    BackupDirOut := GetKvValue(ResLines, 'BACKUP_DIR');
    ErrorOut := ErrorTextTw(GetKvValue(ResLines, 'CODE'), GetKvValue(ResLines, 'ERROR'));
    RolledBackOut := (GetKvValue(ResLines, 'ROLLED_BACK') = '1');
    if GetKvValue(ResLines, 'CLEANUP_OK') = '0' then
      CleanupOkOut := False;
    Result := (Code = 0) and (GetKvValue(ResLines, 'OK') = '1') and CleanupOkOut;
    if not CleanupOkOut then
    begin
      Result := False;
      ErrorOut := '無法確認暫存密碼檔案已完全刪除，因此沒有完成重設，服務也暫不啟動。';
    end;
  end else
  begin
    Result := False;
    CleanupOkOut := False;
    if not CleanupOk then
      ErrorOut := '讀不到重設結果，也無法確認暫存密碼已刪除（錯誤代碼 ' + IntToStr(Code) + '）。'
    else
      ErrorOut := '讀不到重設結果（錯誤代碼 ' + IntToStr(Code) + '）。';
  end;
  DeleteFile(ResultFile);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Lines: TArrayOfString;
  Code: Integer;
  BackupDir, ErrMsg, PsScript: String;
  Recovered, RolledBack, CleanupOk: Boolean;
begin
  if CurStep = ssPostInstall then
  begin
    PsScript := ExpandConstant('{app}\xerp-service.ps1');
    if IsRecoveryMode() then
    begin
      Recovered := PerformAdminRecovery(BackupDir, ErrMsg, RolledBack, CleanupOk);
      if not Recovered then
      begin
        if RolledBack and CleanupOk and (PendingSecretDir = '') and (not FileExists(DataDir() + '\.admin-recovery-state.json')) and (not FileExists(DataDir() + '\.deployment-migration-state.json')) then
        begin
          // 已确认回滚成功且无残留事务状态文件：按原账号密码重启升级后的服务，避免业务中断，但明确提示密码未变
          Code := -1;
          Started := Exec('powershell.exe', '-NoProfile -ExecutionPolicy Bypass -File "' + PsScript + '" -Action install -AppDir "' + ExpandConstant('{app}') + '" -DataDir "' + DataDir() + '" -Port ' + GetPort(''), '', SW_HIDE, ewWaitUntilTerminated, Code);
          Started := Started and (Code = 0);
          SuppressibleMsgBox('管理員密碼重設失敗，已自動還原全部資料庫，原本的密碼和資料都沒有改變。' + #13#10 +
            '原因：' + ErrMsg + #13#10 +
            '備份資料夾：' + BackupDir, mbError, MB_OK, IDOK);
        end else
        begin
          Started := False;
          SuppressibleMsgBox('管理員密碼重設失敗，且無法確認已自動還原並清除暫存檔（.admin-recovery-state.json / .deployment-migration-state.json / .recovery-tmp-*）。為避免影響擴大，服務暫不啟動。' + #13#10 +
            '原因：' + ErrMsg + #13#10 +
            '請不要刪除資料。請聯絡系統管理員執行 recover-rollback，或查看備份資料夾：' + BackupDir + ' 以及記錄檔 ' + DataDir() + '\install.log，確認後再啟動。', mbError, MB_OK, IDOK);
        end;
        Exit;
      end;
      Code := -1;
      Started := Exec('powershell.exe', '-NoProfile -ExecutionPolicy Bypass -File "' + PsScript + '" -Action install -AppDir "' + ExpandConstant('{app}') + '" -DataDir "' + DataDir() + '" -Port ' + GetPort(''), '', SW_HIDE, ewWaitUntilTerminated, Code);
      Started := Started and (Code = 0);
      if not Started then
        SuppressibleMsgBox('x.erp 服務無法啟動，請查看安裝記錄檔 ' + DataDir() + '\install.log 和服務記錄檔資料夾 ' + DataDir() + '\logs，排除問題後重新執行安裝程式。', mbError, MB_OK, IDOK)
      else
        SuppressibleMsgBox('管理員密碼已重設，資料全部保留，舊的登入狀態都已失效。' + #13#10 +
          '重設前的備份存放在：' + BackupDir, mbInformation, MB_OK, IDOK);
      Exit;
    end;

    Code := -1;
    Started := Exec('powershell.exe', '-NoProfile -ExecutionPolicy Bypass -File "' + PsScript + '" -Action install -AppDir "' + ExpandConstant('{app}') + '" -DataDir "' + DataDir() + '" -Port ' + GetPort(''), '', SW_HIDE, ewWaitUntilTerminated, Code);
    Started := Started and (Code = 0);
    if not Started then
      SuppressibleMsgBox('x.erp 服務無法啟動，請查看安裝記錄檔 ' + DataDir() + '\install.log 和服務記錄檔資料夾 ' + DataDir() + '\logs，排除問題後重新執行安裝程式。', mbError, MB_OK, IDOK);
  end;

  // 首次安装：先创建空密码文件并收紧 ACL，再写入管理员密码并二次校验 ACL；任何失败均中止并清理
  if (CurStep = ssInstall) and (not HasExistingData) then
  begin
    ForceDirectories(DataDir());
    if not FileExists(ExpandConstant('{tmp}\xerp-service.ps1')) then
      ExtractTemporaryFile('xerp-service.ps1');
    Code := -1;
    if (not Exec('powershell.exe', '-NoProfile -ExecutionPolicy Bypass -File "' + ExpandConstant('{tmp}\xerp-service.ps1') + '" -Action prepare-init-password -DataDir "' + DataDir() + '"', '', SW_HIDE, ewWaitUntilTerminated, Code)) or (Code <> 0) then
      RaiseException('無法保護初始密碼檔案，安裝已停止。請以系統管理員身分執行，並檢查資料夾權限。');
    SetArrayLength(Lines, 1); Lines[0] := CfgPage.Values[1];
    if not SaveStringsToUTF8FileWithoutBOM(DataDir() + '\admin-password.txt', Lines, False) then
    begin
      Lines[0] := '';
      if not CleanupSecretPath(ExpandConstant('{tmp}\xerp-service.ps1'), DataDir() + '\admin-password.txt') then
        RaiseException('管理員密碼寫入失敗，也無法確認暫存檔已清除，安裝已停止。請刪除資料夾裡的 admin-password.txt 後再試一次。');
      RaiseException('管理員密碼寫入失敗，安裝已停止。請檢查資料夾權限。');
    end;
    Lines[0] := '';
    Code := -1;
    if (not Exec('powershell.exe', '-NoProfile -ExecutionPolicy Bypass -File "' + ExpandConstant('{tmp}\xerp-service.ps1') + '" -Action protect-init-password -DataDir "' + DataDir() + '"', '', SW_HIDE, ewWaitUntilTerminated, Code)) or (Code <> 0) then
    begin
      if not CleanupSecretPath(ExpandConstant('{tmp}\xerp-service.ps1'), DataDir() + '\admin-password.txt') then
        RaiseException('無法保護初始密碼檔案，也無法確認暫存檔已清除，安裝已停止。請刪除資料夾裡的 admin-password.txt 後再試一次。');
      RaiseException('無法保護初始密碼檔案，安裝已停止，暫存檔也已清除。');
    end;
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usPostUninstall then
    MsgBox('x.erp 已解除安裝。資料仍保留在 ' + ExpandConstant('{commonappdata}\XERP') + '，重新安裝就能繼續使用。確定不需要時，可自行刪除這個資料夾。', mbInformation, MB_OK);
end;

procedure DeinitializeSetup();
var
  PsScript: String;
begin
  ClearRecoveryInputs();
  if PendingSecretDir <> '' then
  begin
    PsScript := ExpandConstant('{app}\xerp-service.ps1');
    if not FileExists(PsScript) then
      PsScript := ExpandConstant('{tmp}\xerp-service.ps1');
    if CleanupSecretPath(PsScript, PendingSecretDir) and (not DirExists(PendingSecretDir)) then
      PendingSecretDir := ''
    else
      Log('DeinitializeSetup warning: temporary secret directory cleanup was not confirmed: ' + PendingSecretDir);
  end;
  DeleteFile(ExpandConstant('{tmp}\xerp-inspect.txt'));
  DeleteFile(ExpandConstant('{tmp}\xerp-secret-dir.txt'));
  DeleteFile(ExpandConstant('{tmp}\xerp-recovery-result.txt'));
end;
