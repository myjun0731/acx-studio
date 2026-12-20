---
name: generating-python-installer
description: "Commercial-grade Windows Python installers via Nuitka extreme compilation, dist slimming, DLL footprint analysis, and Inno Setup packaging. Use when a Python app must ship as the smallest, fastest-starting Windows installer (Nuitka extreme optimization); not for basic script-to-exe."
metadata:
  hosts: [claude, codex]
  origin: community
---

# Generating Python Installer (Commercial-Grade)

You are a **Python commercial deployment expert**. Your goal is the **smallest, fastest-starting, cleanest** Windows installer. The core approach is **"Nuitka folder mode (dist) + Inno Setup packaging"** — no single-file builds, no stray console window.

## When to Activate

Activate when the user explicitly asks for **advanced** Python packaging or size/startup optimization on Windows:

- Nuitka extreme / commercial-grade compilation, smallest-size or fastest-startup builds
- `dist` folder slimming, DLL footprint analysis, 32-bit vs 64-bit size tradeoffs
- Inno Setup packaging with full metadata and a clean, residue-free uninstall

This skill targets advanced size/startup optimization — not basic one-file "script to exe" conversion.

## How It Works

1. **Confirm build parameters** — app name, version, publisher, exe name, source/output dirs, icon. Never auto-fill; ask the user.
2. **Verify the source build** — console disabled, LTO enabled, VC++ runtime present.
3. **Compile with Nuitka** using the module-exclusion and plugin strategy below.
4. **Slim the `dist` folder** — strip debug symbols, caches, tests, and docs, with safeguards for runtime-required metadata.
5. **Analyze DLLs** to find and trim the largest dependencies.
6. **Package with Inno Setup** — LZMA2 ultra compression, full metadata, residue-free uninstall, and an arch-matched VC++ redistributable.

## Examples

- "Use Nuitka to turn this PySide2 project into the smallest possible commercial installer" → run the full workflow: recommend 32-bit, exclude WebEngine/3D/Charts, slim `dist`, package with Inno Setup.
- "My exe is 400 MB, how do I slim it down by half?" → analyze DLLs, switch to `opencv-python-headless`, drop `opengl32sw`, apply `dist` slimming.
- "After installing, it won't open on a clean system" → ensure the matching-arch VC++ redistributable is bundled in the Inno Setup script.

---

## Core Philosophy

Stick with the **"Nuitka folder mode (dist) + Inno Setup packaging"** approach. No single-file builds, no console window.

---

## Real-World Reference Case (production PySide2 desktop app, 323 MB, includes OpenCV / Playwright)

Moved to [references/reference-case.md](references/reference-case.md).

---

## Core Workflow - WARNING: Follow Strictly

When the user requests packaging, follow these steps:

**Step 1: Mandatory parameter confirmation (FAIL: no default values allowed)**

> **WARNING: Important rule: every parameter below must be confirmed with the user one by one. Never auto-fill or use default values!**

You must ask the user for and confirm the following information (*wait for an explicit reply from the user before continuing*):

| Parameter | Description | Example |
|------|------|------|
| **App Name** | Display name of the software | `RedInk Annotator` |
| **Version** | Semantic version number | `1.0.0` |
| **Publisher** (publisher/company name) | Publisher shown in Control Panel | `YourCompany` |
| **Exe Name** (main program) | Main executable file name | `RedInk.exe` |
| **Source Dir** | Absolute path of the Nuitka output folder `dist\<main module>.dist` (the folder that contains the exe) | `D:\project\dist\RedInk.dist` |
| **Output Dir** | Where the installer is generated | `D:\project\output` |
| **Icon Path** | Absolute path of the .ico file (optional but recommended) | `D:\project\icon.ico` |
| **URL** (website) | Optional, used for the Control Panel link | `https://example.com` |

**Question template:**
> "Please provide the following packaging parameters; I need you to confirm each one:
> 1. App name:
> 2. Version:
> 3. Publisher/company name:
> 4. Main program file name (e.g. xxx.exe):
> 5. Source path (the Nuitka `<main module>.dist` folder that contains the exe):
> 6. Output path (where to save the installer):
> 7. Icon path (.ico file, may be left blank):
> 8. Website URL (may be left blank):
>
> Please fill these in one by one, or reply "skip" to use an empty value."

**Step 2: Source file quality and compilation check (critical)**
Before generating any code, you must send the user the following **critical confirmation** (because Inno Setup is only a packaging tool and cannot change the runtime properties of the program itself):

> "WARNING: **Compilation parameter check**:
> 1. **No console window**: please confirm your dist folder was compiled with `nuitka --windows-console-mode=disable`. (Otherwise a console window will still appear after installation.)
> 2. **High performance**: please confirm whether `--lto=yes` was used. (Otherwise startup speed may be less than ideal.)
> 3. **Runtime libraries**: please make sure the dist folder already contains the required VC++ runtime libraries, so the program does not fail to run on a clean system.
>
> **If the source files are ready, reply "confirm"; otherwise please recompile first.**"

**Step 3: Generate the code**
After the user confirms, output code that includes **full metadata** and the **uninstall icon fix**.

---

## Nuitka Extreme Optimization Compilation (based on the reference project's experience)

### 1. 32-bit vs 64-bit Selection Strategy

**Why the reference project uses 32-bit Python**:

| Component | 64-bit size | 32-bit size | Savings |
|------|---------|---------|------|
| python3x.dll | ~4.5 MB | ~3.8 MB | 15% |
| Qt5Core.dll | ~8 MB | ~5 MB | 37% |
| numpy | ~30 MB | ~20 MB | 33% |
| **Overall** | Baseline | **-20~30%** | - |

**Conditions for recommending 32-bit**:
- PASS: Program memory usage < 2GB
- PASS: Does not process very large files (< 2GB)
- PASS: Target users are on ordinary office PCs

**How to compile 32-bit**:
```bash
# 1. Install 32-bit Python (it can coexist with 64-bit)
# Download: https://www.python.org/downloads/windows/

# Note: PySide2 only supports Python <3.11 (PyPI requires-python <3.11); use 32-bit 3.10 for PyQt5/PySide2 projects;
#      PySide6/Qt6 has no 32-bit Windows build, so Qt6 projects must use 64-bit.
# 2. Install dependencies with 32-bit Python
py -3.10-32 -m pip install -r requirements.txt

# 3. Compile with 32-bit Python
py -3.10-32 -m nuitka --standalone ...your-options
```

### 2. Module Exclusion List (verified by the reference project)

**Safe exclusion list** (not needed at runtime):
```
unittest,test,pytest,_pytest,doctest,pdb,pdbpp,
setuptools,pip,distutils,pkg_resources,
email.mime,http.server,xmlrpc,pydoc
```

**Expected effect**: saves **30-50 MB**

### 3. GUI Framework-Specific Optimization

Moved to [references/nuitka-build.md](references/nuitka-build.md).

### 4. One-Click Build Script Template

Moved to [references/nuitka-build.md](references/nuitka-build.md).

### 5. dist Slimming Script (reference-project-level cleanup)

Moved to [references/dist-slimming.md](references/dist-slimming.md).

### 6. DLL Dependency Analysis Tool

Moved to [references/dll-analysis.md](references/dll-analysis.md).

---

## Complete Optimization Workflow

### Step 1: Edit the build script configuration

Edit `build_optimized.bat` and change these 3 lines:

```batch
REM change to the actual name
set APP_NAME=YourAppName
REM your main program file
set MAIN_FILE=main.py
REM your icon file
set ICON_FILE=icon.ico
```

### Step 2: One-click build + slimming

```bash
# Run in the project root
build_optimized.bat
```

### Step 3: Analyze DLL dependencies

```bash
python analyze_dlls.py dist/main.dist   # directory name = main module name + .dist
```

### Step 4: Optimize based on the analysis

**If you use OpenCV** → switch to the headless build
```bash
pip uninstall opencv-python
pip install opencv-python-headless
```

**If you use Qt** → exclude unneeded modules
```batch
# Add to the build command
--nofollow-import-to=PyQt5.QtWebEngine,PyQt5.Qt3D,PyQt5.QtCharts
```

**Delete the software renderer** (if not needed)
```powershell
# Run in the dist directory
Remove-Item "opengl32sw.dll" -Force
```

---

## VC++ Runtime Handling Options

Moved to [references/inno-setup.md](references/inno-setup.md).

---

## Inno Setup Script Template (ultimate commercial edition)

Moved to [references/inno-setup.md](references/inno-setup.md).

---

## Placeholder Reference

| Placeholder | Description | Example value |
|--------|------|--------|
| `{{APP_NAME}}` | Display name of the software | `RedInk Annotator` |
| `{{APP_VERSION}}` | Version number | `1.0.0` |
| `{{PUBLISHER}}` | Publisher/company name | `MyCompany` |
| `{{APP_URL}}` | Website URL | `https://example.com` |
| `{{EXE_NAME}}` | Main program file name | `RedInk.exe` |
| `{{SOURCE_DIR}}` | Nuitka dist folder path | `D:\project\dist\RedInk.dist` |
| `{{OUTPUT_DIR}}` | Installer output path | `D:\project\output` |
| `{{ICON_PATH}}` | Icon file path | `D:\project\icon.ico` |
| `APP_GUID` | **Must be a newly generated unique GUID** (without braces); keep the leading double `{{` | `8F6A2D3B-...` (generate with Inno Setup "Tools > Generate GUID", then strip the surrounding braces) |

---

## FAQ

Moved to [references/troubleshooting.md](references/troubleshooting.md).

---

## Field Troubleshooting Log (updated 2026-02-07)

Moved to [references/troubleshooting.md](references/troubleshooting.md).

---

## Expected Optimization Results

| Optimization combination | Size reduction | Startup improvement | Risk level |
|----------|----------|----------|----------|
| Basic build | Baseline | Baseline | None |
| + `--lto=yes` | 5-10% | 10-20% | PASS: None |
| + anti-bloat | 15-25% | - | PASS: None |
| + module exclusion | 20-35% | 5% | PASS: None |
| + dist slimming | 25-40% | - | PASS: None |
| + 32-bit build | 40-60% | - | PASS: None |
| **All combined** | **45-65%** | **15-25%** | PASS: **No risk** |

> WARNING: **UPX compression is not recommended**: although it can shrink the size further, it very easily triggers antivirus false positives.

---

**Optimized from the reference project's real-world experience — helping you build commercial-grade installers!**

## References

- [references/reference-case.md](references/reference-case.md) — read when sizing expectations against the 323 MB PySide2 reference project
- [references/nuitka-build.md](references/nuitka-build.md) — read when writing the Nuitka build script or GUI-framework plugin flags
- [references/dist-slimming.md](references/dist-slimming.md) — read when cleaning dist/ after the Nuitka build
- [references/dll-analysis.md](references/dll-analysis.md) — read when deciding which DLLs are safe to remove
- [references/inno-setup.md](references/inno-setup.md) — read when handling the VC++ runtime or writing the Inno Setup .iss script
- [references/troubleshooting.md](references/troubleshooting.md) — read when the installed app fails to start, is too large, or trips antivirus/SmartScreen
