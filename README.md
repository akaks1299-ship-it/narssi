# 온습도 모니터링 (narssi)

> 집 안팎의 온습도를 매시간 자동으로 모아 그래프로 보여 주는 작은 대시보드입니다.
> Tuya 센서 값과 창원 날씨를 GitHub Actions가 한 시간마다 수집해 Firestore에 저장하고, 정적 HTML 페이지(GitHub Pages)가 그 기록을 읽어 보여 줍니다. 온도·습도·배터리가 기준을 벗어나면 텔레그램으로 알려 줍니다.

- **대시보드**: <https://akaks1299-ship-it.github.io/narssi/>
- **수집기**: GitHub Actions `.github/workflows/collect.yml` (매시 13분) 또는 수동 실행(`workflow_dispatch`)
- **구성**: Node.js 20 ESM(`collect.js`) · Firebase Admin/Firestore · Tuya OpenAPI · Open-Meteo · Chart.js 대시보드

![온습도 대시보드](docs/screenshots/01-dashboard.png)

## 목차

- [동작 흐름](#동작-흐름)
- [대시보드 기능](#대시보드-기능)
- [수집기 동작](#수집기-동작)
- [데이터 구조](#데이터-구조)
- [설정](#설정)
- [파일 구조](#파일-구조)
- [실행 방법](#실행-방법)

## 동작 흐름

```mermaid
flowchart LR
  subgraph GH["GitHub Actions (매시 13분)"]
    C["collect.js"]
  end
  TUYA["Tuya OpenAPI<br/>센서 온도·습도·배터리"] --> C
  OM["Open-Meteo<br/>창원 현재 날씨"] --> C
  C -->|"readings/{YYYY-MM-DDTHH}"| FS[("Cloud Firestore")]
  C -->|"새로 생긴 경고만"| TG["Telegram Bot"]
  FS -->|"읽기"| WEB["index.html 대시보드<br/>GitHub Pages"]
```

1. 매시간 GitHub Actions가 `node collect.js`를 실행합니다.
2. `DEVICES`에 등록된 Tuya 기기마다 상태 API를 호출해 온도·습도·배터리를 읽고, Open-Meteo에서 창원 현재 기온·상대습도를 읽습니다.
3. 그 시간의 문서(`readings/{한국시간 YYYY-MM-DDTHH}`)를 Firestore에 덮어씁니다.
4. 직전 문서의 경고 목록과 비교해 **이번에 새로 생긴 문제**만 텔레그램으로 보냅니다.

## 대시보드 기능

`index.html`(정적 웹페이지)이 Firestore의 `readings`를 읽어 표시합니다.

- **맨 위 요약**: 창원 바깥 현재 온도·습도와 마지막 기록 시각.
- **기기 카드**: 기기별 현재 온도·습도, 바깥 대비 차이, 이슬점, `결로 주의`(이슬점이 바깥 온도보다 높고 실내가 바깥보다 3° 이상 따뜻할 때), `습도 높음`(70% 이상), `🔋 배터리 %`(20% 이하 경고). 기기 카드를 누르면 그래프·표에서 그 기기를 숨기거나 다시 표시합니다.
- **그래프**: 기간(`오늘 · 7일 · 30일 · 1년`) 또는 날짜 범위(시작일~종료일), 지표(`온도 · 습도`) 전환. 각 기기는 고정 색 실선, `창원 외부`는 파란 점선입니다.
- **하루 단위 이동**: `◀` / 날짜 / `▶` 버튼으로 어제·그제 기록을 하루씩 오갑니다(오늘 이후로는 이동하지 않음). 날짜를 누르면 오늘로 돌아옵니다.
- **통계 표**: 선택한 기간의 기기별·바깥 최저/최고/평균.
- **시간대별 기록 표**: 기록 시각별 각 기기와 창원 외부 값(최신순).
- **CSV 저장**: 현재 조회한 기록을 UTF-8(BOM) CSV로 내려받습니다.
- 다크 모드(`prefers-color-scheme`)와 모바일 화면에 맞춰 표시됩니다.

![그래프·통계·시간대별 기록](docs/screenshots/02-chart-records.png)

## 수집기 동작

`collect.js`는 환경변수로 받은 설정만으로 동작합니다.

| 단계 | 내용 |
| --- | --- |
| 기기 읽기 | 기기마다 `/v1.0/iot-03/devices/{id}/status` → `/v1.0/devices/{id}/status` → `/v2.0/cloud/thing/{id}/shadow/properties` 순서로 시도해 첫 성공 응답을 사용합니다. |
| 값 정규화 | 온도는 `va_temperature · temp_current · temperature` 코드를 찾아 **10으로 나눠** ℃로, 습도는 그대로, 배터리는 `battery_percentage`를 씁니다. 모두 없으면 `t·h·b`를 `null`로 저장합니다. |
| 날씨 | Open-Meteo 현재값(`temperature_2m`, `relative_humidity_2m`, `timezone=Asia/Seoul`)을 최대 3회 재시도합니다. 날씨가 실패해도 센서 값은 저장합니다. |
| 빈 값 보호 | 모든 기기 값이 비어 있으면 저장하지 않고 종료 코드 1로 끝냅니다. |
| 경고 판정 | `ALERTS`의 `tHigh · tLow · hHigh · battLow` 기준과 기기 오프라인(`t == null`)을 검사해 경고 키 목록을 만듭니다. |
| 알림 | 직전 저장 문서의 `alerts`에 없던 경고만 텔레그램(`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`)으로 보냅니다. 같은 문제로 매시간 반복 알림이 가지 않습니다. |
| 저장 | 문서 ID는 한국시간 기준 `YYYY-MM-DDTHH`(예: `2026-12-20T02`)이며 같은 시간에 다시 돌면 덮어씁니다. |

## 데이터 구조

Firestore 컬렉션 `readings`의 문서 하나가 한 시간의 기록입니다.

```jsonc
// readings/2026-12-20T02
{
  "ts": "Timestamp",
  "devices": {
    "d0": { "name": "I 1층 거실", "t": 17.8, "h": 42, "b": 87 },
    "d1": { "name": "II 2층 거실", "t": 11.8, "h": 60, "b": 64 }
  },
  "weather": { "t": -0.4, "h": 38 },
  "alerts": ["II 2층 거실|tL"]   // 없으면 []
}
```

- `d0`, `d1`… 키는 `DEVICES` 배열 순서를 따릅니다. 같은 순서로 이름을 바꾸지 않으면 기존 기록과 그래프 색이 어긋나므로, 기기를 추가·삭제할 때는 순서를 유지하세요.
- 대시보드의 `fixName()`은 `III 실외`와 `II 2층 거실`의 표시 이름을 서로 바꿔 보여 줍니다(초기 `DEVICES` 이름이 뒤바뀌어 등록됐던 것을 화면에서 보정한 것). `DEVICES` 원본을 바로잡으면 이 함수를 지워도 됩니다.

## 설정

### GitHub Secrets (Actions용)

`.github/workflows/collect.yml`이 아래 시크릿을 환경변수로 넘깁니다.

| 이름 | 필수 | 설명 |
| --- | --- | --- |
| `TUYA_ACCESS_ID` | ✔ | Tuya IoT 플랫폼 Access ID |
| `TUYA_ACCESS_SECRET` | ✔ | Tuya IoT 플랫폼 Access Secret |
| `TUYA_BASE_URL` | 선택 | Tuya API 주소(비우면 `https://openapi.tuyaus.com`) |
| `DEVICES` | ✔ | 수집할 기기 배열 JSON. 예: `[{"id":"기기ID","name":"I 1층 거실"}]` |
| `FIREBASE_SERVICE_ACCOUNT` | ✔ | Firebase 서비스 계정 키 JSON 문자열 |
| `ALERTS` | 선택 | 경고 기준 JSON. 예: `{"tHigh":30,"tLow":5,"hHigh":75,"battLow":20}` |
| `TELEGRAM_BOT_TOKEN` | 선택 | 텔레그램 알림용 봇 토큰 |
| `TELEGRAM_CHAT_ID` | 선택 | 텔레그램 알림 받을 채팅 ID |

- `LAT`, `LON` 환경변수를 주면 날씨 좌표를 바꿀 수 있고, 기본값은 창원(35.22, 128.57)입니다. 워크플로에 넘기려면 `env:`에 추가하세요.
- 텔레그램 값이 없으면 알림만 건너뛰고 저장은 계속합니다.

### 대시보드

- `config.js`의 `firebaseConfig`에 Firebase 웹 앱 설정(`apiKey`, `authDomain`, `projectId`)을 넣습니다. `index.html`이 `./config.js`를 그대로 import 합니다.
- 대시보드는 로그인 없이 `readings`를 읽으므로, Firestore 보안 규칙에서 `readings` **읽기**를 허용해야 합니다. 쓰기는 서비스 계정(Admin SDK)만 하므로 클라이언트 쓰기는 막아 두는 것을 권장합니다.

## 파일 구조

```text
narssi/
├─ collect.js                    # 매시 실행 수집기 (Tuya + Open-Meteo → Firestore, 경고 시 텔레그램)
├─ config.js                     # 대시보드용 Firebase 웹 설정
├─ index.html                    # 온습도 대시보드 (정적 HTML + Chart.js + Firebase JS SDK)
├─ package.json                  # 의존성: @tuya/tuya-connector-nodejs, firebase-admin
├─ .github/workflows/collect.yml # GitHub Actions 워크플로 (cron "13 * * * *", workflow_dispatch)
└─ docs/screenshots/             # 이 README에 쓰인 스크린샷
```

## 실행 방법

### 대시보드 로컬에서 보기

`index.html`은 ES 모듈로 `config.js`를 불러오므로 정적 서버로 열어야 합니다.

```bash
python3 -m http.server 8080
# http://localhost:8080/
```

GitHub Pages는 `main` 브랜치 루트를 그대로 서빙하므로, `index.html`·`config.js`를 수정해 푸시하면 바로 반영됩니다.

### 수집기 직접 실행

```bash
npm install
DEVICES='[{"id":"...","name":"I 1층 거실"}]' \
TUYA_ACCESS_ID=... TUYA_ACCESS_SECRET=... TUYA_BASE_URL=... \
FIREBASE_SERVICE_ACCOUNT="$(cat service-account.json)" \
ALERTS='{"tHigh":30,"tLow":5,"hHigh":75,"battLow":20}' \
node collect.js
```

GitHub Actions에서 수시로 돌리려면 저장소의 **Actions → collect → Run workflow**(`workflow_dispatch`)를 사용합니다.
