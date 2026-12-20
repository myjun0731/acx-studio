# 출처 (Attribution)

이 플러그인의 외부 출처 요소는 두 곳에서 왔다. ECC(https://github.com/affaan-m/ECC, MIT License, © 2026 Affaan Mustafa)와
wshobson/agents(https://github.com/wshobson/agents, MIT License, © 2024 Seth Hobson)다.
`workflows/`의 워크플로 4개는 act 자체 저작물이라 여기 적지 않는다.

- 각 스킬의 SKILL.md frontmatter `metadata.origin`을 보존한다. `origin`이 `ECC`가 아닌 스킬(community 등)은
  ECC 저장소에 기여된 원 저작자를 아래 목록에 함께 적는다.
- ECC 하네스 전용 참조(커맨드·에이전트·훅·메모리·런타임)를 걷어내거나 "있으면 적용"으로 바꾼 내용은 스킬별로 적는다.
- 재배포 시 본 표기를 유지할 것.

## ECC

### 가져온 스킬 (W2, 0.1.0)

ECC 커밋 `4adeee6732a12d1540f49a4d50a38ce8c97f9a53`에서 선별 내재화했다.

- clickhouse-io, redis-patterns

#### 변경한 내용
- clickhouse-io: 예시의 오류를 고쳤다. ReplacingMergeTree `ORDER BY`에서 timestamp 제외(중복 제거 키는 ORDER BY 전체), `AggregateFunction(count)`·`sumState(toUInt64(...))`처럼 상태 타입을 테이블 정의와 맞춤, 리텐션 쿼리의 가입일을 사용자별로 따로 계산, JS 클라이언트에 `date_time_input_format: 'best_effort'`, pg `connect()` 후 `LISTEN`(NOTIFY는 유실될 수 있다는 주석), 정렬 키는 카디널리티가 낮은 열부터, `FINAL` 회피 설명을 정확하게.
- redis-patterns: Bloom filter와 HyperLogLog 행을 나눔, 관리가 멈춘 `redlock-py` 대신 유지되는 Redlock 구현 안내, Streams 소비자 예시에 `BUSYGROUP`만 무시하는 그룹 생성, 재시작 뒤 자기 pending 재처리·`XAUTOCLAIM`·MAXLEN으로 잘린 항목 처리 추가, 클러스터 예시를 redis-py의 `ClusterNode`·`require_full_coverage`로.
- 위에 적은 곳 말고는 원본 그대로.

### dev-toolkit에서 옮겨 온 요소 (분류 개편 B2)

아래 요소는 dev-toolkit이 ECC에서 내재화해 두었던 것을 분류 개편 B2 단계에서 이 플러그인으로 옮겼다.
옮기면서 내용은 바꾸지 않았다. 출처·변경 기록은 dev-toolkit의 고지를 그대로 이어 받는다.

- 스킬: mysql-patterns, postgres-patterns, database-migrations (ECC 커밋 `4adeee6732a12d1540f49a4d50a38ce8c97f9a53`)
- 스킬: data-throughput-accelerator (dev-toolkit 3차 추가, 출처 ECC)
- 에이전트: database-reviewer (ECC 커밋 `4adeee6732a12d1540f49a4d50a38ce8c97f9a53`)

#### 변경한 내용
- mysql-patterns, postgres-patterns, database-migrations의 `SKILL.md`, data-throughput-accelerator의 `SKILL.md`,
  에이전트 database-reviewer: 위 커밋과 비교해 수정했다. act에 없는 ECC 스킬·훅·명령 참조를 빼거나 act 이름으로 바꾸고,
  바뀐 API·제품명과 예제 코드 오류를 바로잡았다. 자세한 내용은 CHANGELOG.
- `database-migrations/examples/`는 원본 그대로다.

## wshobson/agents

wshobson/agents 커밋 `34e50fee32114afd9475f25d81492712f08cb71c`(2026-11-23)에서 선별 내재화했다(dev-toolkit 0.10.0에 추가).
분류 개편 B2 단계에서 dev-toolkit에서 이 플러그인으로 옮겼고, 옮기면서 내용은 바꾸지 않았다.

- 에이전트: sql-pro, database-architect, database-optimizer
- 스킬: postgresql-table-design, sql-optimization-patterns, database-migration (각각 `SKILL.md` + `references/details.md`)

### 변경한 내용
- 에이전트의 `name:`에서 원본의 플러그인 접두사를 제거했다
  (`database-design-database-architect` → `database-architect`,
  `database-migrations-database-optimizer` → `database-optimizer`). `sql-pro`는 원본부터 접두사가 없었다.
- 본문을 고친 에이전트: database-architect(서비스가 끝난 FaunaDB를 빼는 등 제품 목록 갱신, act에 없는 에이전트 참조를
  `architect`·`database-reviewer`·`sql-pro`로), sql-pro(MemSQL·VoltDB를 현재 이름으로). database-optimizer 본문은 원본 그대로.
- 스킬 frontmatter에 `metadata.origin: wshobson/agents`를 추가했다.
- 본문을 고친 스킬 파일: postgresql-table-design, sql-optimization-patterns, database-migration의
  `SKILL.md`와 `references/details.md` 모두(잘못된 SQL·예제 코드와 PostgreSQL 동작 설명 정정, 롤백 예시 보강).

### 비고
- 원본은 같은 에이전트를 여러 플러그인에 중복 수록한다. `database-architect`는 `database-design`,
  `database-optimizer`는 `database-migrations` 변형을 가져왔다(변형 간 차이는 `name:`/`model:`뿐).
- `skills/database-migration`(단수)은 ECC에서 온 `skills/database-migrations`(복수)와 이름이 비슷하다.
  전자는 ORM(Sequelize/TypeORM/Prisma) 마이그레이션 중심, 후자는 범용 스키마 마이그레이션 패턴이다. 이름은 둘 다 유지한다.

### 원본 라이선스

```
MIT License

Copyright (c) 2024 Seth Hobson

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

ECC의 MIT 원문은 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)에 있다.

## 컨텍스트 축소 (ADR-046, 2026-12)
설명(description)을 300자 이하로 줄였다(의미는 유지하고 예시 나열·세부 옵션만 덜어냄): data-throughput-accelerator, database-architect, database-migrations, database-optimizer.
본문의 긴 예시·변형·표를 문장 수정 없이 `references/`로 옮기고 본문에 목차를 남겼다: database-migrations.
