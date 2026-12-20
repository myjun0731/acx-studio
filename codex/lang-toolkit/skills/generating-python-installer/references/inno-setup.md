# VC++ Runtime and Inno Setup Template

## VC++ Runtime Handling Options

### Option 1: Statically link libpython (does not solve the VC++ runtime)
```bash
nuitka --static-libpython=yes ...
```
> This option only statically links the Python library itself (default `auto`, enabled only when known to work); it does **not** bundle the VC++ runtime into the program. For a clean system missing the VC++ runtime, use Option 2.

### Option 2: Bundle the runtime installer (recommended for commercial releases)
Add to the Inno Setup script:

```iss
; WARNING: The VC++ runtime architecture must match the Python/Nuitka build architecture.
; This skill recommends 32-bit Python, so it bundles vc_redist.x86.exe by default;
; if you compile with 64-bit Python, change both occurrences below to vc_redist.x64.exe.
; Keep the redistributable outside dist\ (build_optimized.bat deletes dist\ on every build).
; {#SourcePath} is the folder of the .iss script, with a trailing backslash.
[Files]
Source: "{#SourcePath}redist\vc_redist.x86.exe"; DestDir: "{tmp}"; Flags: deleteafterinstall

[Run]
Filename: "{tmp}\vc_redist.x86.exe"; Parameters: "/quiet /norestart"; StatusMsg: "Installing runtime libraries..."; Flags: waituntilterminated
```

> Download: [Microsoft Visual C++ Redistributable](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist)

## Inno Setup Script Template (ultimate commercial edition)

```iss
; =====================================================================
;  WARNING: Commercial-grade Python installer script (Inno Setup 7.0.2+; see the [Languages] note for 6.x)
;  Features: LZMA2 extreme compression | Simplified Chinese UI | Full metadata | Residue-free uninstall
;  Reference: reference project (323 MB, LZMA2 compression)
; =====================================================================

; --- 1. Parameter definitions ---
#define MyAppName        "{{APP_NAME}}"
#define MyAppVersion     "{{APP_VERSION}}"
#define MyAppPublisher   "{{PUBLISHER}}"
#define MyAppURL         "{{APP_URL}}"
#define MyAppExeName     "{{EXE_NAME}}"
#define MySourceDir      "{{SOURCE_DIR}}"
#define MyOutputDir      "{{OUTPUT_DIR}}"
;#define MyIconPath      "{{ICON_PATH}}"

[Setup]
; --- Identity ---
AppId={{APP_GUID}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}
AppUpdatesURL={#MyAppURL}

; --- Install path and privileges ---
DefaultDirName={autopf}\{#MyAppName}
DefaultGroupName={#MyAppName}
DisableDirPage=no
DisableProgramGroupPage=no
PrivilegesRequired=admin

; --- Output settings ---
OutputDir={#MyOutputDir}
OutputBaseFilename=Setup_{#MyAppName}_v{#MyAppVersion}

; --- Visual experience ---
WizardStyle=modern
#ifdef MyIconPath
SetupIconFile={#MyIconPath}
UninstallDisplayIcon={app}\{#MyAppExeName}
#endif

; ---  Core compression (based on the reference project) ---
Compression=lzma2/ultra64
SolidCompression=yes
LZMAUseSeparateProcess=yes

; --- Architecture ---
; Note: set this only for 64-bit Python builds. This skill recommends 32-bit Python —
; for 32-bit builds keep it commented out, so the app installs as 32-bit and matches the vc_redist.x86.exe bundled above.
; Uncomment only when compiling with 64-bit Python.
;ArchitecturesInstallIn64BitMode=x64compatible

[Languages]
; ChineseSimplified.isl ships with Inno Setup 7.0.2 and later. On 6.5.0 to 7.0.1, download it from
; https://jrsoftware.org/files/istrans/ into the compiler's Languages folder first, or ISCC stops with a missing-file error.
Name: "chinesesimplified"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"

[Files]
Source: "{#MySourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[UninstallDelete]
; Do not use a "{app}\*" wildcard delete: if the user installs into an existing/shared directory, data gets deleted by mistake (Inno officially advises against it).
; Inno automatically uninstalls the files it installed; list only directories the program generates at runtime here.
Type: filesandordirs; Name: "{app}\logs"
Type: filesandordirs; Name: "{app}\cache"

[Icons]
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"
Name: "{group}\Uninstall {#MyAppName}"; Filename: "{uninstallexe}"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchProgram,{#MyAppName}}"; Flags: nowait postinstall skipifsilent
```
