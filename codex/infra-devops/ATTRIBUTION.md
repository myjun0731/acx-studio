# 출처 (Attribution)

이 플러그인의 스킬은 ECC(https://github.com/affaan-m/ECC, MIT License, © 2026 Affaan Mustafa)
커밋 `4adeee6732a12d1540f49a4d50a38ce8c97f9a53`에서 선별 내재화한다.

- 각 스킬의 SKILL.md frontmatter `metadata.origin`을 보존한다. `origin`이 `ECC`가 아닌 스킬(community 등)은
  ECC 저장소에 기여된 원 저작자를 아래 목록에 함께 적는다.
- ECC 하네스 전용 참조(커맨드·에이전트·훅·메모리·런타임)를 걷어내거나 "있으면 적용"으로 바꾼 스킬은 아래 "변경한 내용"에 분류해 적고, 줄 단위 차이는 고정 커밋과 diff해 확인한다.
- 재배포 시 본 표기를 유지할 것.

## 가져온 스킬 (W3, 0.1.0)

- kubernetes-patterns, terraform-patterns, flox-environments, uncloud
- homelab-network-setup, homelab-network-readiness, homelab-pihole-dns, homelab-vlan-segmentation, homelab-wireguard-vpn
- netmiko-ssh-automation, network-bgp-diagnostics, cisco-ios-patterns, network-config-validation, network-interface-health
  (뒤의 셋은 Tier B였지만 앞의 스킬들이 서로 참조해 W3로 당겨 함께 넣었다)
- 원 기여자: homelab-*·netmiko-ssh-automation·network-*·cisco-ios-patterns — origin `community`. flox-environments — origin `Flox`.

### 변경한 내용
고정 커밋의 `skills/<스킬>/SKILL.md`와 파일별로 비교한 결과다(이 플러그인의 각 스킬은 SKILL.md 한 파일뿐이다).

- upstream과 동일: homelab-network-readiness, homelab-network-setup
- cisco-ios-patterns, network-interface-health: "See Also"의 ECC 에이전트(`network-config-reviewer`·`network-troubleshooter`) 줄만 삭제.
- network-config-validation: 위와 같은 "See Also" 줄 삭제 + 본문 수정.
- 본문 수정: flox-environments, homelab-pihole-dns, homelab-vlan-segmentation,
  homelab-wireguard-vpn, kubernetes-patterns, netmiko-ssh-automation, network-bgp-diagnostics, platform-factory,
  terraform-patterns, uncloud
- 줄 단위 차이는 고정 커밋의 같은 경로 파일과 diff해서 확인한다.

## W4 추가 (0.1.0에 포함)
- platform-factory — origin `community`. 서드파티 `pf` CLI와 그 선택 훅 플러그인(`platform-factory-guard`)을 쓴다(ECC 아님). ECC 표현("ECC 훅과 함께", ECC 샌드박스 등급·정책)을 일반화하고, Node.js 요구 사항 문구와 관련 스킬 참조(다른 플러그인은 설치 시 조건부)를 고쳤다.

## dev-toolkit에서 옮겨 온 스킬 (플러그인 재분류 B2)
스킬: docker-patterns, deployment-patterns, canary-watch, dashboard-builder (출처 ECC, MIT)

dev-toolkit이 ECC에서 내재화했던 스킬을 이 플러그인으로 옮겼다. 출처·라이선스는 위와 같은 ECC(MIT, © 2026 Affaan Mustafa)이고,
dev-toolkit `ATTRIBUTION.md`의 기록(2차 추가: docker-patterns, deployment-patterns, canary-watch / 4차 추가: dashboard-builder)을 이어받는다.

- 원 기여자: dashboard-builder — origin `ECC direct-port adaptation`. canary-watch·deployment-patterns — origin `ECC`. docker-patterns — frontmatter에 origin 없음(ECC 원본).
- 변경한 내용(dev-toolkit에 있을 때 적용된 것, 그대로 유지):
  - docker-patterns: ECC 저장소의 `docker/plugin-setup/` 파일을 전제로 한 "ECC Plugin Setup Harness" 세 하위 섹션을 걷어내고 일반 지침으로 바꿨다.
  - deployment-patterns, canary-watch, dashboard-builder: 고정 커밋 `4adeee6`의 같은 경로 `skills/<스킬>/SKILL.md`와 다르다. 줄 단위 차이는 diff해서 확인한다.
- 이동하면서 스킬 본문의 다른 스킬 참조 토큰(`dev-toolkit:<이름>` → 새 플러그인 이름)만 바뀌었을 수 있다.

## 컨텍스트 축소 (ADR-046, 2026-12)
설명(description)을 300자 이하로 줄였다(의미는 유지하고 예시 나열·세부 옵션만 덜어냄): docker-patterns, flox-environments, homelab-network-readiness, homelab-pihole-dns, homelab-vlan-segmentation, kubernetes-patterns, platform-factory, terraform-patterns.
본문의 긴 예시·변형·표를 문장 수정 없이 `references/`로 옮기고 본문에 목차를 남겼다: kubernetes-patterns.
