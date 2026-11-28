# Archive 데스크톱 앱

`../Archive-HTML.html`을 원본으로 쓰고, exe로 만들 때만 `ui/` 폴더로 나눠서 넣습니다.
새로 설치하면 예시 데이터 없이 빈 작업공간으로 시작합니다.

## 폴더 구성

| 구분 | 위치 | 업데이트할 때 |
|---|---|---|
| 앱 | `%LOCALAPPDATA%\Programs\Archive\` (`resources\ui\index.html, app.js, style.css`) | 통째로 교체 |
| 데이터 | `문서\Archive 데이터\workspace.json` | 건드리지 않음 |
| 백업 | `문서\Archive 데이터\backups\` | 실행할 때 하루 1개 자동 생성 (최근 30일 보관), 변환·가져오기 전 백업은 지우지 않음 |
| 앱 설정 | `%APPDATA%\Archive\config.json` (데이터 폴더 위치만 저장) | 건드리지 않음 |

## 처음 준비 (이 폴더를 새로 받았을 때)

```powershell
npm install
```

## 새 버전 만드는 방법

1. `Archive-HTML.html`을 수정합니다. (브라우저에서 열어 확인 가능)
2. `package.json`의 `"version"`을 올립니다. 예: `1.0.0` → `1.1.0`
3. 데이터 형식이 바뀌었다면 `storage.js`의 `DATA_VERSION`을 올리고 `migrations`에 변환 단계를 추가합니다. (기존 값은 지우지 말고 새 칸만 채우기)
4. 테스트하고 설치 파일을 만듭니다.

```powershell
npm test
```

```powershell
npm run dist
```

5. `dist\Archive-Setup-<버전>.exe`만 배포합니다. 실행하면 기존 앱 위에 덮어서 설치되고, 데이터는 그대로 남습니다.

## 브라우저에서 쓰던 데이터를 앱으로 옮기기 (한 번만)

1. 브라우저에서 `Archive-HTML.html`을 열고 F12 → Console 탭에 아래를 붙여넣고 Enter를 누릅니다.

```js
indexedDB.open("archive-preview-workspace",1).onsuccess=e=>{e.target.result.transaction("workspace").objectStore("workspace").get("current").onsuccess=r=>{if(!r.target.result){alert("저장된 데이터가 없습니다.");return;}const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([JSON.stringify(r.target.result)],{type:"application/json"}));a.download="archive-browser-data.json";a.click();};};
```

2. 앱에서 **파일 > 데이터 가져오기 (JSON)…** 로 내려받은 파일을 선택합니다. (현재 데이터는 먼저 backups에 보관됩니다)
