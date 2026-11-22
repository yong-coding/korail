# 코레일 예매 도우미 — 외부 전달용 소스

Chrome 확장프로그램과 macOS Hammerspoon 연결에 필요한 실행 파일만 포함합니다.
버전: 1.5.1. 별도 npm 설치 없이 실행할 수 있습니다.

0. 소스 zip으로 다운로드
1. ZIP을 풀고 manifest.json이 들어 있는 korail 폴더를 고정된 위치에 저장합니다.
2. Chrome의 chrome://extensions에서 개발자 모드를 켜고 해당 폴더를 로드합니다.
3. Hammerspoon을 /Applications에 설치하고 macOS 손쉬운 사용 권한을 허용합니다.
4. 터미널에서 korail 폴더로 이동한 뒤 아래 명령을 실행합니다.
   /usr/bin/python3 native/install.py --extension-id 실제Chrome확장ID
   실제Chrome확장ID는 자신의 chrome://extensions에 표시된 ID로 바꿉니다.
   /usr/bin/python3이 실행 가능한 환경이 필요합니다.
5. Hammerspoon 콘솔에서 hs.reload()를 실행합니다.
6. 확장프로그램과 코레일 탭을 새로고침하고 사이드 패널을 다시 엽니다.
7. 제목 옆 ❓ 버튼의 내장 가이드에서 상세 설치·상태 확인·긴급 중지 설정을 확인합니다.

완료 알림(선택): 예약 완료·결과 확인 필요·차단 시 휴대폰으로 알림을 받을 수 있습니다.
계정이나 앱 비밀번호 없이 ntfy 주제 이름 하나로 동작하며, 텔레그램 봇도 지원합니다.
패널 상단의 🔔 버튼(또는 내장 가이드)에서 설정 절차를 확인할 수 있습니다.
ntfy 앱에서 패널의 주제를 구독한 뒤 '휴대폰으로 결과 받기'를 켜고 테스트 버튼으로 확인합니다.
텔레그램은 봇과 대화를 시작한 뒤 '채팅 ID 자동 찾기'를 누르면 ID를 직접 입력할 필요가 없습니다.
알림은 ntfy.sh 또는 api.telegram.org 로 확장프로그램이 직접 보냅니다.

다른 Mac이나 폴더에서는 확장 ID가 달라질 수 있으므로 반드시 자신의 ID로 다시 등록합니다.
설치 프로그램이 해당 Mac의 Hammerspoon 설정과 Native Messaging 등록 파일을 생성합니다.
개인 ~/.hammerspoon 설정이나 기존 NativeMessagingHosts 등록 파일을 따로 복사하지 않습니다.

테스트, node_modules, package.json, package-lock.json, 기존 배포 ZIP, 테스트 기록은 제외했습니다.
실사이트 자동 예매 성공은 미검증입니다. 결제는 직접 진행합니다.
