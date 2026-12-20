# rules-payload

Claude Code 플러그인은 규칙(rules)을 배포할 수 없어서, security 플러그인의 규칙 원본만 이 폴더에 둔다.

- `common/security.md`: 언어와 무관한 보안 원칙(커밋 전 점검, 비밀값 관리, 보안 대응 절차). frontmatter `paths`가 없어 항상 적용된다.

## 설치되는 위치

security를 user 범위로 설치한 뒤 `core:setup`을 실행하면 이 폴더의 `.md` 파일(이 README는 빼고)이 `<설정 폴더>/rules/security/`로 복사된다. `<설정 폴더>`는 보통 `~/.claude`다.

- 같은 마켓(act) 또는 core `base.json`의 `payloadMarketplaces`·환경 변수 `CORE_PAYLOAD_MARKETPLACES`에 적힌 마켓에서 설치한 플러그인만 복사 대상이다.
- 원본과 설치본이 같으면 다시 복사하지 않는다. 다르면 `<설정 폴더>/rules/security/`를 지우고 새로 복사하므로, 그 폴더의 파일을 손으로 고치면 다음 실행에서 덮어쓴다.

## 이전 위치

이 파일은 원래 dev-toolkit의 `rules-payload/common/security.md`였고, 그때는 `<설정 폴더>/rules/dev-toolkit/`에 설치됐다. Java 규칙 4개(`java/*.md`)는 lang-toolkit의 `rules-payload/`로 갔다.

예전 설치에서 남은 `<설정 폴더>/rules/dev-toolkit/`은 같은 규칙을 한 번 더 싣는다. security와 lang-toolkit으로 다시 설치한 뒤에는 그 폴더를 지워도 된다.
