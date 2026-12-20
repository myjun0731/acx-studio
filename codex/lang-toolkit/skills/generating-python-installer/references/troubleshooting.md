# FAQ and Field Troubleshooting

## FAQ

### Q1: Nothing happens when double-clicking the program after installation?
1. Open CMD and run the exe manually to see the error message
2. Check whether the VC++ runtime is missing
3. Check whether the Nuitka build succeeded

### Q2: The installer is too large?
**How to optimize**:
1. Compile with 32-bit Python (saves 20-30%)
2. Apply the reference project's module exclusion list
3. Enable the Anti-Bloat plugin
4. Run the dist folder slimming script
5. Analyze DLLs and remove unnecessary large files

### Q3: False positives from antivirus software?
**Solutions**:
- Submit to major antivirus vendors for whitelisting
- Buy a code-signing certificate (recommended: Sectigo, DigiCert)
- Avoid UPX compression

### Q4: "Windows protected your PC" appears during installation?
- Both EV and OV certificates now need to build SmartScreen reputation gradually (EV no longer gets immediate trust)
- Consider Azure Artifact Signing, or distribute through the Microsoft Store

## Field Troubleshooting Log (updated 2026-02-07)

- **After installation, python3xx.dll is reported missing**: you must use Nuitka `--standalone`; confirm the dll exists in dist; do not build a single-file version.
- **Nothing happens when clicked after installation**: GUI startup may be blocked by heavy dependencies; defer importing heavy dependencies until "start export"; add logging to investigate.
- **Nuitka + MinGW errors on non-ASCII paths**: copy the source to an ASCII directory before compiling; set `PYTHONIOENCODING=utf-8`.
- **Inno Setup warns that `x64` is deprecated (only when a 64-bit build needs 64-bit install mode)**: change it to `ArchitecturesInstallIn64BitMode=x64compatible`; 32-bit builds don't need this.
- **`--disable-console` is deprecated**: use `--windows-console-mode=disable` instead.
- **`_nuitka_temp.exe` appears in dist**: exclude it in [Files].
