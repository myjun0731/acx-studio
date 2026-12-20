# Real-World Reference Case

## Real-World Reference Case (production PySide2 desktop app, 323 MB, includes OpenCV / Playwright)

### Project Overview
- **Total size**: 323 MB
- **Packaging tool**: PyInstaller 4.7 (32-bit)
- **Main dependencies**: PySide2 (22.52 MB), OpenCV (62.38 MB), Playwright (76.74 MB)
- **Python version**: Python 3.8 (32-bit)
- **DLL count**: 71, totaling 93.23 MB

### Key Optimization Strategies
1. PASS: **Use 32-bit Python** → 20-30% smaller
2. PASS: **Standard library compressed into base_library.zip** → 0.74 MB
3. PASS: **Lean module exclusion** → no pytest/unittest/setuptools
4. PASS: **Lean Qt plugins** → keep only the necessary plugins

### Size Breakdown

| Component | Size | Share | Optimization suggestion |
|------|------|------|---------|
| playwright | 76.74 MB | 23.8% | Remove if not needed |
| OpenCV | 62.38 MB | 19.3% | Use opencv-python-headless |
| PySide2 | 22.52 MB | 7.0% | Exclude WebEngine/3D/Charts |
| Other dependencies | 161.36 MB | 49.9% | - |

### Expected Results Comparison

| Project type | Raw Nuitka | Optimized | Reference project (measured) |
|---------|------------|--------|----------------|
| Tkinter + standard library | 150-250 MB | **80-120 MB** | - |
| PyQt/PySide | 200-400 MB | **120-250 MB** | 323 MB (includes OpenCV etc.) |
| With numpy/pandas | 300-600 MB | **180-350 MB** | - |
