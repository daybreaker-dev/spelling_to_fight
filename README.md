# RUNE DUEL 온라인 테스트 1차

## 업로드할 파일
- `index.html`: 게임 화면
- `server.js`: 온라인 방 및 플레이어 위치 동기화 서버
- `package.json`: 서버 실행에 필요한 패키지 정보

## 브라우저만으로 배포하기
1. GitHub에서 새 저장소(Repository)를 만듭니다.
2. 저장소의 Add file → Upload files를 선택합니다.
3. 이 폴더 안의 파일 4개를 업로드하고 Commit changes를 누릅니다.
4. Render에서 New → Web Service를 선택하고 GitHub 저장소를 연결합니다.
5. 설정은 다음과 같이 입력합니다.
   - Language: Node
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Instance Type: Free
6. Deploy를 누르고 배포가 끝나면 생성된 `onrender.com` 주소를 엽니다.

## 테스트
- 두 브라우저에서 같은 주소를 엽니다.
- 기본 방 코드 `arena`를 사용합니다.
- 한 브라우저에서 이동하면 다른 브라우저에 상대 캐릭터가 표시되는지 확인합니다.

## 한계
현재는 2인 접속과 위치/방향/기본 애니메이션 동기화를 확인하는 1차 테스트입니다. 마법 발사체, 피격, 체력, 마나, 승패 판정은 아직 온라인 동기화되지 않습니다.
