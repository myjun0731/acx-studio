# data-db

ACX Studio 1.0.0

데이터·DB 스킬·에이전트: PostgreSQL·MySQL 스키마 설계·쿼리 튜닝·마이그레이션·대량 적재·ClickHouse·Redis 스킬 9개, DB 설계·최적화·리뷰 에이전트 4개, 이관 점검 동적 워크플로 4개.

## 스킬

- [clickhouse-io](skills/clickhouse-io/SKILL.md)
- [data-throughput-accelerator](skills/data-throughput-accelerator/SKILL.md)
- [database-migration](skills/database-migration/SKILL.md) — 서로 다른 플랫폼이나 ORM 간 데이터 이관, 변환, 전환과 복구 계획에 사용합니다.
- [database-migrations](skills/database-migrations/SKILL.md) — 기존 서비스에서 스키마를 단계별로 변경하거나 인덱스를 추가하고 데이터를 배치로 채울 때 사용합니다.
- [mysql-patterns](skills/mysql-patterns/SKILL.md)
- [postgres-patterns](skills/postgres-patterns/SKILL.md)
- [postgresql-table-design](skills/postgresql-table-design/SKILL.md)
- [redis-patterns](skills/redis-patterns/SKILL.md)
- [sql-optimization-patterns](skills/sql-optimization-patterns/SKILL.md)

## 워크플로

- [db-diff](workflows/db-diff.js)
- [migration-readiness](workflows/migration-readiness.js)
- [migration-verify](workflows/migration-verify.js)
- [sql-db-audit](workflows/sql-db-audit.js)
