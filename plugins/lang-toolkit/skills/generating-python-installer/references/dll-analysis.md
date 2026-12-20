# DLL Dependency Analysis Tool

## 6. DLL Dependency Analysis Tool

**Save as `analyze_dlls.py` (used to find the biggest space consumers)**:

```python
"""
DLL dependency analysis tool
Based on the reference project's DLL management strategy; helps identify the biggest space consumers and suggests optimizations
"""
import sys
from pathlib import Path

def analyze_dlls(dist_path: str):
    """Analyze the DLL dependencies in the dist directory"""
    dist_dir = Path(dist_path)

    if not dist_dir.exists():
        print(f"[ERROR] Directory does not exist: {dist_path}")
        return

    print("=" * 70)
    print("DLL dependency analysis (reference project strategy)")
    print("=" * 70)

    # Collect all DLLs
    dll_files = list(dist_dir.rglob("*.dll"))

    if not dll_files:
        print("\nNo DLL files found")
        return

    # Sort by size
    dll_data = [(dll, dll.stat().st_size) for dll in dll_files]
    dll_data.sort(key=lambda x: x[1], reverse=True)

    total_size = sum(size for _, size in dll_data)

    print(f"\nTotal DLL count: {len(dll_files)}")
    print(f"Total DLL size: {total_size / 1024 / 1024:.2f} MB\n")

    # Reference project comparison
    print("[Reference comparison] Reference project's DLLs:")
    print("  - Total count: 71")
    print("  - Total size: 93.23 MB")
    print("  - Largest: libopenblas (26.85 MB), opengl32sw (15.25 MB)\n")

    # Analyze DLLs larger than 3MB
    large_dlls = [(dll, size) for dll, size in dll_data if size > 3 * 1024 * 1024]

    if large_dlls:
        print("=" * 70)
        print("WARNING:  DLLs larger than 3MB (focus here)")
        print("=" * 70)

        for dll, size in large_dlls:
            size_mb = size / 1024 / 1024
            relative_path = dll.relative_to(dist_dir)
            name_lower = dll.name.lower()

            print(f"\n{size_mb:8.2f} MB  {dll.name}")
            print(f"           Location: {relative_path.parent}")

            # Optimization suggestions
            suggestions = get_optimization_suggestion(name_lower)
            if suggestions:
                for suggestion in suggestions:
                    print(f"            {suggestion}")

    # Check for redundant DLLs
    print("\n" + "=" * 70)
    print(" Redundancy check")
    print("=" * 70)

    # Check for debug builds (match only known debug runtimes; release DLLs ending in d, such as libiomp5md.dll, must not be deleted)
    known_debug = {'ucrtbased', 'vcruntime140d', 'vcruntime140_1d', 'msvcp140d'}
    stems = {dll.stem.lower() for dll, _ in dll_data}
    debug_dlls = [dll for dll, _ in dll_data
                  if dll.stem.lower() in known_debug
                  or (dll.stem.lower().startswith('qt5') and dll.stem.lower().endswith('d')
                      and dll.stem.lower()[:-1] in stems)]
    if debug_dlls:
        print(f"\nWARNING:  Found {len(debug_dlls)} suspected debug-build DLLs (verify before deleting):")
        for dll in debug_dlls:
            print(f"  - {dll.name}")
    else:
        print("\nPASS: No debug-build DLLs found (already optimized)")

    # VC++ Runtime
    vc_runtimes = [dll for dll, _ in dll_data if 'vcruntime' in dll.name.lower() or 'msvcp' in dll.name.lower()]
    if vc_runtimes:
        print(f"\n[VC++ Runtime libraries] Found {len(vc_runtimes)}:")
        for dll in vc_runtimes:
            size_mb = dll.stat().st_size / 1024 / 1024
            print(f"  - {dll.name} ({size_mb:.2f} MB)")
        print("   These are required; the reference project includes them too")

    # Full DLL list
    print("\n" + "=" * 70)
    print(" Full DLL list (sorted by size, top 20)")
    print("=" * 70)
    print(f"\n{'Size (MB)':>10}  {'File name':<30}  Location")
    print("-" * 70)

    for dll, size in dll_data[:20]:
        size_mb = size / 1024 / 1024
        relative_path = dll.relative_to(dist_dir)
        location = str(relative_path.parent) if relative_path.parent != Path('.') else "root"
        print(f"{size_mb:10.2f}  {dll.name:<30}  {location}")

    if len(dll_data) > 20:
        remaining_size = sum(size for _, size in dll_data[20:]) / 1024 / 1024
        print(f"... {len(dll_data) - 20} more DLLs, {remaining_size:.2f} MB in total")


def get_optimization_suggestion(dll_name: str) -> list:
    """Give optimization suggestions based on the DLL name"""
    suggestions = []

    if "openblas" in dll_name or "mkl" in dll_name:
        suggestions.append("Math library; the reference project's libopenblas is 26.85 MB")
        suggestions.append("If you don't need high-performance computing, consider a lighter build")

    elif "opencv" in dll_name or "ffmpeg" in dll_name:
        suggestions.append("OpenCV-related; the reference project's opencv_videoio_ffmpeg is 18.48 MB")
        suggestions.append("Consider opencv-python-headless")

    elif "qt5" in dll_name or "qt6" in dll_name or "pyside" in dll_name:
        suggestions.append("Qt library; the reference project's Qt5Core is 5.13 MB")
        suggestions.append("Unneeded modules can be excluded (WebEngine, 3D, Charts)")

    elif "opengl" in dll_name and "sw" in dll_name:
        suggestions.append("OpenGL software renderer; the reference project kept it (15.25 MB)")
        suggestions.append("Usually safe to delete (hardware rendering is used)")

    elif "d3dcompiler" in dll_name:
        suggestions.append("DirectX compiler; 3.53 MB in the reference project")

    elif "mfc140" in dll_name:
        suggestions.append("MFC library; 4.89 MB in the reference project")

    return suggestions


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: python analyze_dlls.py <dist directory path>")
        print("Example: python analyze_dlls.py dist/main.dist")
        sys.exit(1)

    analyze_dlls(sys.argv[1])
```

**Usage**:
```bash
python analyze_dlls.py dist/main.dist   # directory name = main module name + .dist
```
