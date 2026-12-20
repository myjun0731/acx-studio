# 출처 (Attribution)

이 플러그인의 스킬은 ECC(https://github.com/affaan-m/ECC, MIT License, © 2026 Affaan Mustafa)
커밋 `4adeee6732a12d1540f49a4d50a38ce8c97f9a53`에서 선별 내재화한다.

- 각 스킬의 SKILL.md frontmatter `metadata.origin`을 보존한다. `origin`이 `ECC`가 아닌 스킬(community 등)은
  ECC 저장소에 기여된 원 저작자를 아래 목록에 함께 적는다.
- ECC 하네스 전용 참조(커맨드·에이전트·훅·메모리·런타임)를 걷어내거나 "있으면 적용"으로 바꾼 내용은 스킬별로 적는다.
- 재배포 시 본 표기를 유지할 것.

## 가져온 스킬 (W3, 0.1.0)

- defi-amm-security, evm-token-decimals, nodejs-keccak256 — origin `ECC direct-port adaptation`
- prediction-market-oracle-research, prediction-market-risk-review
- 거래·송금을 실행하는 스킬이 아니라 코드 검토·설계 지침이다.

### 변경한 내용
- defi-amm-security: TWAP 틱 계산을 음수 방향 내림(OracleLibrary.consult와 같게)으로, Uniswap v3-core `FullMath`(pragma <0.8.0, 0.8.x에서 컴파일 안 됨)를 OpenZeppelin `Math.mulDiv`로 바꾸고 `TickMath`에도 같은 주의를 달았다. OZ v5 `Ownable` 생성자 인자 추가, `echidna-test` → `echidna`.
- evm-token-decimals: `decimals()`가 실패하면 18로 가정하던 예시를, 검토된 목록(`KNOWN_DECIMALS`)에 없으면 오류로 멈추는 방식으로 바꿨다.
- nodejs-keccak256: 예시 주소를 올바른 EIP-55 체크섬 표기로, web3.js 절을 "legacy"(2025년 3월 개발 종료·보관)로 표시, ethers 예시에 빠진 `toUtf8Bytes` import 추가.
- prediction-market-risk-review: 특정 데이터 업체(Itô) 이름과 `ITO_API_KEY`를 일반 표현("gated or paid data-provider feeds", "data-provider ... API keys")으로 바꿨다.
- 위에 적은 곳 말고는 원본 그대로.

## 컨텍스트 축소 (ADR-046, 2026-12)
설명(description)을 300자 이하로 줄였다(의미는 유지하고 예시 나열·세부 옵션만 덜어냄): evm-token-decimals, nodejs-keccak256, prediction-market-oracle-research.
