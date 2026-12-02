# Archive 데스크톱 앱

`../Archive-HTML.html`을 원본으로 쓰고, exe로 만들 때만 `ui/` 폴더로 나눠서 넣습니다.
새로 설치하면 예시 데이터 없이 빈 작업공간으로 시작합니다.

## 폴더 구성

| 구분 | 위치 | 업데이트할 때 |
|---|---|---|
| 앱 | `%LOCALAPPDATA%\Programs\Archive\` (`resources\ui\index.html, app.js, style.css`) | 통째로 교체 |
| 데이터 | `문서\Archive 데이터\workspace.json` | 건드리지 않음 |
| 이미지 | `문서\Archive 데이터\attachments\` (내용으로 만든 이름, 같은 이미지는 1개만) | 건드리지 않음, 자동으로 지우지 않음 |
| 백업 | `문서\Archive 데이터\backups\` | 실행할 때 하루 1개 자동 생성 (최근 30일 보관), 변환·가져오기 전 백업은 지우지 않음 |
| PC별 앱 설정 | `%APPDATA%\Archive\config.json` | 건드리지 않음 |

`config.json`에는 이 PC에서만 쓰는 값이 들어갑니다: 데이터 폴더 위치, Windows 시작 시 자동 실행, 닫아도 트레이에 남기기, 전역 단축키.

## 데스크톱 전용 기능 (항상 exe에 포함됨)

이 기능들은 `main.js`, `preload.js`, `sticky.html`, `sticky.js`, `preload-sticky.js`에 들어 있어서 `npm run dist`로 만드는 모든 exe에 자동으로 들어갑니다. 따로 켜는 빌드 옵션은 없습니다.

| 기능 | 기본값 | 바꾸는 곳 |
|---|---|---|
| Windows 시작 시 자동 실행 (트레이에서 조용히 시작, `--hidden`) | 켜짐 | 앱 > 설정 > 데스크톱 앱 |
| 창의 X를 눌러도 트레이(시계 옆)에 남기기. 완전 종료는 트레이 아이콘 > 종료 | 켜짐 | 앱 > 설정 > 데스크톱 앱 |
| 빠른 메모 스티커 띄우기 (어디서든) | `Ctrl+Alt+A` | 앱 > 설정 > 데스크톱 앱 |
| 빠른 메모 목록 열기 (지금 모니터 맨 앞으로) | `Ctrl+Alt+S` | 앱 > 설정 > 데스크톱 앱 |
| 달력(월) 바로 열기 | `Ctrl+Alt+H` | 앱 > 설정 > 데스크톱 앱 |

- 단축키가 다른 프로그램과 겹치면: 앱을 켤 때 Windows 알림으로 알려주고, 설정 화면에 경고가 나옵니다. 설정에서 바꿀 때 겹치는 조합은 저장되지 않습니다.
- 스티커에 적은 메모는 앱의 **빠른 메모**로 저장됩니다(`workspace.json`의 `quickMemos`). 메모를 누르면 빈칸을 채워 할 일/일정으로 옮길 수 있습니다.
- 자동 실행 등록은 설치된 exe에서만 합니다(개발 실행이나 테스트에서는 등록하지 않음).
- **사내 웹 (테스트):** 메뉴의 '사내 웹'은 회사 웹페이지를 앱 안의 **별도 화면(WebContentsView)**에 띄웁니다.
  - 이 화면에는 preload가 없어서 웹페이지가 Archive 데이터나 파일에 접근할 수 없습니다.
  - sandbox로 실행되고, 로그인·쿠키는 따로 저장됩니다(`persist:intranet`).
  - http/https만 열립니다. 카메라·마이크·위치·알림 요청은 거절합니다.
  - 새 창 링크는 같은 화면에서 열립니다.

## 이미지 저장 (데이터 형식 v2, 1.2.0부터)

- 노트·LOT·단계 메모·계획/프로젝트 노트의 이미지는 `attachments` 폴더에 파일로 저장되고, 노트에는 `archive-img://attachments/<이름>`만 남습니다.
- 1.1.x 이하에서 업데이트하면 **처음 실행할 때 자동으로** 옮깁니다: ① 이미지가 든 전체 사본을 `backups\workspace-before-v2-…json`에 저장 → ② 이미지를 파일로 저장하고 다시 읽어 바이트 단위로 확인 → ③ 모두 성공했을 때만 `workspace.json`을 v2로 저장. 하나라도 실패하면 데이터를 그대로 두고 다음 실행 때 다시 시도합니다.
- 내보내기(JSON)는 이미지를 파일 안에 다시 넣어서 다른 PC에서도 보입니다. 가져오기는 이미지를 `attachments`로 옮깁니다.
- 데이터를 다른 PC로 옮길 때는 `Archive 데이터` 폴더를 **attachments까지 통째로** 옮기세요.

## 처음 준비 (이 폴더를 새로 받았을 때)

```powershell
npm install
```

## 새 버전 만드는 방법

1. `Archive-HTML.html`을 수정합니다. (브라우저에서 열어 확인 가능)
2. `package.json`의 `"version"`을 올립니다. 예: `1.0.0` → `1.1.0`
3. 데이터 형식이 바뀌었다면 `storage.js`의 `DATA_VERSION`을 올리고 `migrations`에 변환 단계를 추가합니다. (기존 값은 지우지 말고 새 칸만 채우기)
4. 테스트하고 설치 파일을 만듭니다. (`build-ui`가 스크립트 문법 오류를 발견하면 빌드를 멈춥니다)

```powershell
npm test
```

```powershell
npx electron scripts/check-desktop.js
```

```powershell
npm run dist
```

5. `dist\Archive-Setup-<버전>.exe`만 배포합니다. 실행하면 기존 앱 위에 덮어서 설치되고, 데이터는 그대로 남습니다.

`check-desktop.js`는 이 PC에서 트레이와 단축키가 실제로 등록되는지(다른 프로그램과 겹치지 않는지) 몇 초 동안 확인합니다.

### 타이핑 속도 확인 (선택)

하루 이미지 15장 기준으로 1주·1개월·6개월·1년·3년치 더미 데이터를 임시 폴더에 만들고, 실제 exe에서 노트에 글을 쳐서 키 반응·자동 저장 멈춤을 잽니다. 실제 데이터는 건드리지 않습니다.

```powershell
npx electron-builder --win dir --x64
```

```powershell
node scripts/perf-typing.js
```

1.2.0 측정(이 PC): 1년치(노트 1,095개, 이미지 5,475장, workspace.json 4.2MB)에서도 키 반응 약 3ms, 자동 저장 때 멈춤 없음.

## 브라우저에서 쓰던 데이터를 앱으로 옮기기

브라우저에서 `Archive-HTML.html`을 열고 **설정 > 데이터 내보내기**로 JSON을 받은 뒤, 앱의 **설정 > 데이터 가져오기**(또는 **파일 > 데이터 가져오기**)로 불러옵니다.
