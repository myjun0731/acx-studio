# 출처 (Attribution)

- 원본: https://github.com/santiago-vargas-de-kruijf/claude-overkill
- 가져온 커밋: `60c7bbbab99669e3fc39e60cdf4f05d473ab194c` (`plugins/overkill` 하위)
- 라이선스: MIT, Copyright (c) 2026 Santiago Vargas de Kruijf — 원문은 같은 폴더의 `LICENSE`
- 2.1.0부터 외부 저장소를 가리키지 않고 act 안의 사본을 배포한다(act 단독 동작). 업스트림 변경은 자동으로 들어오지 않으므로, 필요하면 원본과 대조해 다시 가져온다.
- 변경: SKILL.md description의 플래그 설명 문장을 "Supports `--max`, `--advanced`, and `--current` flags (see How to Use)."로 줄였다(1,088자 → 1,024자 이하, 플래그 설명은 본문 How to Use에 그대로 있음). 본문은 예시 두 곳만 고쳤다: Redis 중복 제거 예시를 키별 `SET dedup:<id> 1 NX EX <ttl>`로(원본의 `SADD`+키 단위 `EXPIRE`는 원소별 TTL이 되지 않음), Roaring Bitmaps 예시를 64비트 Roaring·근사 상수 시간으로 정정. 나머지는 원본 그대로. plugin.json `description`과 README 첫 단락은 원본 영어 설명을 한국어로 옮겼다(뜻은 그대로).
