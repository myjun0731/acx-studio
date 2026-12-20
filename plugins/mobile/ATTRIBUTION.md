# 출처 (Attribution)

이 플러그인의 스킬은 ECC(https://github.com/affaan-m/ECC, MIT License, © 2026 Affaan Mustafa)
커밋 `4adeee6732a12d1540f49a4d50a38ce8c97f9a53`에서 선별 내재화한다.

- 각 스킬의 SKILL.md frontmatter `metadata.origin`을 보존한다. `origin`이 `ECC`가 아닌 스킬(community 등)은
  ECC 저장소에 기여된 원 저작자를 아래 목록에 함께 적는다.
- ECC 하네스 전용 참조(커맨드·에이전트·훅·메모리·런타임)를 걷어내거나 "있으면 적용"으로 바꾼 내용은 스킬별로 적는다.
- 재배포 시 본 표기를 유지할 것.

## 가져온 스킬 (W3, 0.1.0)

- android-clean-architecture, compose-multiplatform-patterns, kotlin-coroutines-flows, dart-flutter-patterns, flutter-dart-code-review

### 변경한 내용
- dart-flutter-patterns: ECC 규칙 파일(`rules/dart/`) 안내 삭제.
- 2.1.0 개발 중 예시·설명을 현재 버전에 맞게 고친 스킬: android-clean-architecture, compose-multiplatform-patterns, dart-flutter-patterns, flutter-dart-code-review, kotlin-coroutines-flows.

## 에이전트 (ECC 내재화, 0.2.0)
flutter-reviewer, dart-build-resolver — 출처 ECC@`4adeee6`(`agents/`), MIT
- 두 에이전트의 description은 원본 그대로.
- 각 파일의 "Prompt Defense Baseline"(간접 프롬프트 주입 방어) 섹션은 그대로 둔다.
- 본문을 고친 에이전트: dart-build-resolver(build_runner 2.7.0부터 `--delete-conflicting-outputs`가 기본 동작이라, 강제 재생성은 `build_runner clean` 후 `build`. macOS·Xcode가 필요한 `flutter build ipa` 줄과 "iOS Build Troubleshooting"(CocoaPods) 절은 사용자 결정으로 지우고, iOS 빌드는 이 저장소 범위 밖이라는 한 줄을 넣었다), flutter-reviewer(Flutter 3.50+의 `material_ui`·`cupertino_ui` 패키지 안내, Kotlin 함수인 `requireNotNull`을 Dart의 `ArgumentError.checkNotNull`로, `security-reviewer` 인계는 "dev-toolkit 플러그인이 설치돼 있으면"으로 하고 없으면 CRITICAL로 보고하고 멈춘다).
- dev-toolkit `review-changes` 워크플로가 Dart 변경을 flutter-reviewer로 보낸다(미설치 시 제네릭 리뷰).

## 이 저장소에서 뺀 항목 (2.1.0)

Apple 플랫폼(iOS·macOS) 개발용 항목 — 사용자 결정으로 제거. 아래 ECC 유래 항목을 이 저장소에서 지웠다(대부분 Xcode·Apple 프레임워크를 전제하지만, 모두가 macOS에서만 도는 것은 아니다). 위 출처 표기와 THIRD_PARTY_NOTICES.md의 라이선스 문구는 그대로 둔다.

- 스킬 7개: swiftui-patterns, swift-actor-persistence, swift-concurrency-6-2, swift-protocol-di-testing, liquid-glass-design, foundation-models-on-device, ios-icon-gen(스크립트 `generate_icons.swift`·`iconify_gen.sh` 포함, 원 기여자 origin `community`)
- 에이전트 2개: swift-reviewer, swift-build-resolver
- 지우기 전에 이 저장소에서 고쳤던 내용(ios-icon-gen 스크립트 보안·동작 수정, swift-actor-persistence 손상 파일 처리, swift-reviewer description·`swift format` 안내 등)도 함께 빠졌다. 필요하면 git 기록이나 ECC 원본을 본다.

## 컨텍스트 축소 (ADR-046, 2026-12)
설명(description)을 300자 이하로 줄였다(의미는 유지하고 예시 나열·세부 옵션만 덜어냄): dart-flutter-patterns, flutter-dart-code-review.
본문의 긴 예시·변형·표를 문장 수정 없이 `references/`로 옮기고 본문에 목차를 남겼다: flutter-dart-code-review.
