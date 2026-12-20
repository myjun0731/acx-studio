# 제3자 고지 (Third-party notices)

## ECC (Everything Claude Code)
- 출처: https://github.com/affaan-m/ECC
- 가져온 커밋: `4adeee6732a12d1540f49a4d50a38ce8c97f9a53`
- 라이선스: MIT (아래 원문)

### 가져온 파일
- 스킬(`skills/<이름>/` 아래 전체): `production-audit`, `search-first`, `orch-pipeline`, `orch-add-feature`, `orch-change-feature`, `orch-fix-defect`, `orch-refine-code`, `orch-build-mvp`, `brownfield-retrospective`, `story-lifecycle`(+ `scripts/ledger.js`), `issue-review`, `growth-log`, `module-governance`, `docs-governance`(+ `references/artifact-role-contract.md`, `scripts/audit-docs.py`·`markdown_links.py`·`module_audit.py`), `product-capability`, `context-and-decisions`(+ `LICENSE`, `references/source.md`, `templates/context.example.md`), `opensource-pipeline`
- 에이전트 본문: `agents/opensource-forker.md`·`opensource-sanitizer.md`·`opensource-packager.md` → `skills/opensource-pipeline/references/{forker,sanitizer,packager}-protocol.md`
- 문서: `docs/examples/product-capability-template.md` → `skills/product-capability/templates/product-capability-template.md`
- `context-and-decisions`는 Matt Pocock의 domain-modeling 스킬(https://github.com/mattpocock/skills, MIT, © 2026 Matt Pocock)을 ECC가 각색한 것이다. 원 라이선스는 `skills/context-and-decisions/LICENSE`.
- 변경 내용은 ATTRIBUTION.md

### 원본 라이선스

```
MIT License

Copyright (c) 2026 Affaan Mustafa

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
