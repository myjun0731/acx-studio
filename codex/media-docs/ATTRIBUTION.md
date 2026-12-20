# 출처 (Attribution)

이 플러그인의 스킬은 ECC(https://github.com/affaan-m/ECC, MIT License, © 2026 Affaan Mustafa)
커밋 `4adeee6732a12d1540f49a4d50a38ce8c97f9a53`에서 선별 내재화한다.

- 각 스킬의 SKILL.md frontmatter `metadata.origin`을 보존한다. `origin`이 `ECC`가 아닌 스킬(community 등)은
  ECC 저장소에 기여된 원 저작자를 아래 목록에 함께 적는다.
- ECC 하네스 전용 참조(커맨드·에이전트·훅·메모리·런타임)를 걷어내거나 "있으면 적용"으로 바꾼 내용은 스킬별로 적는다.
- 재배포 시 본 표기를 유지할 것.

## 가져온 스킬 (W3, 0.1.0)

- manim-video(+ assets), ui-demo, frontend-slides(+ scripts, STYLE_PRESETS.md·animation-patterns.md·html-template.md·viewport-base.css)
- **frontend-slides 스크립트는 네트워크를 쓴다**: `scripts/export-pdf.sh`가 임시 폴더(`mktemp -d`)에 버전을 고정한 `npm install playwright@<버전>`(기본값은 스크립트의 `PLAYWRIGHT_VERSION`)과 `npx playwright install chromium`을 실행한다. `extract-pptx.py`는 `python-pptx`가 필요하다.
- **remotion-video-creation은 제외했다**(확정): ECC가 remotion-dev/skills에서 가져온 스킬인데 원 저장소에 라이선스가 없어(기본 저작권 보호) 재배포 근거가 확인되지 않는다.

### 변경한 내용
- manim-video: description의 "wider ECC video stack" → "a video editor or compositing tool". 관련 스킬 `remotion-video-creation`·`content-engine`(act 미보유) 대신 일반 안내와 `ui-demo`. 같은 플러그인에 있는 `video-editing` 참조는 유지했다.
- frontend-slides: "Related ECC Skills" → "Related Skills", 각 스킬이 있는 act 플러그인 표기.

## W5 추가 (0.1.0에 포함 — 외부 서비스 필요)
- fal-ai-media(fal.ai MCP·`FAL_KEY`, 과금), videodb(+ scripts/ws_listener.py, VideoDB API 키), video-editing(+ assets/fusion: ITO Production v1·ITO V28 Fusion 프리셋), nutrient-document-processing(Nutrient DWS API — 문서가 외부로 업로드됨), google-workspace-ops(Google 연동), blender-motion-state-inspection(로컬 Blender)
- 각 스킬 제목 아래 `> **Requires:**` 줄로 필요 조건을 적었다.
- 변경: fal-ai-media·video-editing — 제외된 `content-engine`·`tasteforge-video`·`taste-*` 참조 삭제/일반화. videodb — Codex 경로 안내 삭제(`${CLAUDE_SKILL_DIR}`는 그대로). blender — 무의미한 `tools:` 키 삭제.
- videodb `ws_listener.py` 검토: 출력 폴더 `0o700`, 기본 위치는 XDG 상태 디렉터리, 셸 실행 없음. 이후 동작을 고쳤다: 연결이 끊기거나 종료할 때 `videodb_ws_id`를 지워 죽은 ID가 남지 않게, ID 파일은 임시 파일 후 바꿔 끼우기(Windows에서 파일이 열려 있으면 잠시 재시도), 재연결마다 `WS_ID=`를 다시 출력, websockets의 `ConnectionClosed`·`OSError`도 재시도 대상, Python 3.8에서 돌도록 `anext()` 대신 `__anext__()`, Windows 신호 처리(`signal.signal`·`SIGBREAK`)와 `atexit` 정리 추가, 사용 예시의 정지 명령을 `XDG_STATE_HOME` 기준으로.
- 2.1.0 개발 중 본문(예시 코드·API·명령)을 현재 버전에 맞게 고친 스킬: fal-ai-media(모델 ID·파라미터, Chatterbox·MMAudio, 커뮤니티 패키지 안내), frontend-slides(SKILL.md·STYLE_PRESETS.md·animation-patterns.md·html-template.md·viewport-base.css·scripts 2개), nutrient-document-processing(createRedactions·applyRedactions, `/sign` 엔드포인트, applyInstantJson), ui-demo(`process.exitCode`), video-editing(`@remotion/media`, `-nostdin`, `-fps_mode`, Claude 전용 표현 + `assets/fusion/*/README.md`의 GlowSize 주의), videodb(SKILL.md와 `reference/` 10개: Editor API, `search_type`, `force` 설명 등 + 위 `ws_listener.py`).
- video-editing의 macOS 전용 Lua 설치기 2개(`install_ito_production_v1.lua`·`install_ito_v28.lua`, `~/Library/...` 경로 고정)는 사용자 결정으로 이 저장소에서 지웠다. 그래서 두 `provenance.json`도 바뀌었다: 설치기 해시를 `files`에서 새 `removed_files` 블록(해시·사유)으로 옮겼다. `assets/fusion/*/README.md`와 SKILL.md는 설치기 대신 Windows·Linux·macOS 사용자 Macros 폴더에 손으로 복사하는 안내로 바꿨다.
- 위 목록에 없는 파일(manim-video `assets/`, Fusion `.setting`, blender·google-workspace-ops·manim-video SKILL.md 등)은 위에 적은 변경 말고는 원본 그대로.

## 결함 조치 (2026-12)
- videodb `scripts/ws_listener.py`(위 W5 기록 이후 변경): 정지는 `ws_listener.py --stop <폴더>`로 한다(디렉터리 잠금으로 생존을 판정하고 PID 파일의 프로세스를 끝낸 뒤 ID·PID 파일 정리, Windows 포함). `videodb_ws.lock` OS 잠금으로 폴더당 리스너 하나만 돌고 두 번째는 종료 코드 1. 출력 폴더(`VIDEODB_EVENTS_DIR`·`XDG_STATE_HOME`)는 셸 환경으로만 정하고 `.env` 값은 무시한다(`.env`는 API 키 용도). 사용자가 지정한 기존 폴더에는 chmod를 걸지 않는다. 시작 시 이전 `videodb_ws_id`를 지우고 `--clear`는 연결 전에 처리한다. 60초 넘게 유지된 연결이 닫히면 재시도 예산을 초기화하고, 재시도를 다 쓰면 종료 코드 1. 콘솔 코드 페이지에 없는 문자는 대체 문자로 출력한다.
- videodb SKILL.md·`reference/capture.md`·`reference/capture-reference.md`: 정지 안내를 `kill "$(cat .../videodb_ws_pid)"`에서 `ws_listener.py --stop`으로 바꿨고, 이벤트 읽기 예시에 출력 폴더는 셸 환경으로만 정해진다는 주의(`load_dotenv()` 전에 계산)를 달았다.

## 컨텍스트 축소 (ADR-046, 2026-12)
설명(description)을 300자 이하로 줄였다(의미는 유지하고 예시 나열·세부 옵션만 덜어냄): frontend-slides, video-editing, videodb.
