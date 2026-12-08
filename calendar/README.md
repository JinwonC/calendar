# 콘텐츠 캘린더

- 저장소: [JinwonC/calendar](https://github.com/JinwonC/calendar)
- 사이트: https://minseo-lyart.vercel.app/calendar/ (Vercel 프로젝트 `calendar`)

인스타그램에 **이미 올린 게시물**(썸네일)과 **앞으로 올릴 계획**(릴스·캐러셀·피드·스토리·광고)을 한 달력에서 보는 페이지예요.

- 페이지: `/calendar/` (비밀번호로 잠겨 있어요)
- 서버 함수
  - `/api/instagram/media?year=2026&month=12`: 게시물, 좋아요·댓글, 조회수·도달·저장·공유, 광고 여부
  - `/api/plans`: 업로드 계획 (Vercel Blob에 저장, 모든 기기에서 공유)

## 지금 설정된 환경변수 (Vercel → Settings → Environment Variables)

| 이름 | 용도 |
|---|---|
| `IG_ACCESS_TOKEN` | Meta 토큰 (`EAA…` 또는 `IGAA…`) |
| `IG_USER_ID` | 인스타 계정 ID. `EAA…` 토큰일 때 필요 |
| `CALENDAR_PASSWORD` | 캘린더 비밀번호. 바꾸려면 값을 수정하고 Redeploy |
| `BLOB_READ_WRITE_TOKEN` | 계획 저장소. Blob 저장소 `minseo-calendar`를 연결하면 자동으로 생겨요 |

## 조회수·광고 표시가 안 나올 때
상단 상태줄에 `조회수·광고 표시 권한 없음`이 보이면 토큰에 권한이 빠진 거예요. 마우스를 올리면 Meta가 준 이유가 보여요.
- 조회수·도달·저장·공유: `instagram_manage_insights` 권한
- 광고 배지: `ads_read` 권한과, 토큰이 볼 수 있는 광고 계정

Meta 앱의 Unified Login 설정(Configuration)에서 권한을 추가하고 토큰을 다시 만든 뒤 `IG_ACCESS_TOKEN`을 바꾸면 돼요.

## 1단계: 지금 바로 쓰기 (Meta 연결 없이)

배포하면 바로 업로드 계획 캘린더로 쓸 수 있어요.

- `+ 업로드 계획 추가` 또는 날짜 옆 `+` 버튼으로 계획을 추가해요.
- 계획을 누르면 수정·삭제·업로드 완료 체크를 할 수 있어요.
- 날짜 칸을 누르면 그날의 게시물과 계획을 크게 볼 수 있어요.
- 키보드 ← → 로 달을 넘겨요.

계획은 서버(Vercel Blob)에 저장돼서 휴대폰, 컴퓨터 어디서 열어도 같아요. 서버 저장소가 없을 때(로컬 테스트)는 브라우저에만 저장돼요. `백업` 버튼으로 파일로 내보내고 불러올 수도 있어요.

## 2단계: 인스타그램 연결

### 준비물
- 인스타그램 **프로페셔널 계정**(비즈니스 또는 크리에이터)이 필요해요. 개인 계정은 API로 게시물을 가져올 수 없어요.
  설정 방법: 인스타 앱 → 설정 → 계정 유형 및 도구 → 프로페셔널 계정으로 전환

### 토큰 발급 (Instagram 로그인 방식, 페이스북 페이지 불필요)
1. https://developers.facebook.com → 내 앱 → **앱 만들기** → 사용 사례에서 **"Instagram에서 메시지 및 콘텐츠 관리"** 선택
2. 앱 대시보드 → **Instagram → API 설정(Instagram 로그인 사용)**
3. **"액세스 토큰 생성"**에서 본인 인스타 계정을 추가하고 로그인해 토큰을 발급받아요. 이렇게 발급한 토큰은 약 60일 유효한 장기 토큰이에요.
   - 권한은 `instagram_business_basic` 하나면 충분해요.
   - 앱이 **개발 모드**여도 본인(앱 관리자/테스터) 계정은 쓸 수 있어서, **앱 검수가 필요 없어요.**

### Vercel에 넣기
Vercel → 프로젝트 → Settings → Environment Variables

| 이름 | 값 |
|---|---|
| `IG_ACCESS_TOKEN` | 위에서 받은 토큰 |
| `IG_USER_ID` | 비워두기 (페이스북 로그인 방식 토큰을 쓸 때만 인스타 비즈니스 계정 ID 입력) |

저장한 뒤 **Redeploy** 하면 캘린더 상단에 `● 인스타그램 연결됨`이 표시돼요.

### 토큰 갱신 (약 60일마다)
만료 전에 아래 주소를 브라우저에서 한 번 열면 새 토큰이 나와요. 그 값으로 `IG_ACCESS_TOKEN`을 바꾸고 다시 배포하세요.

```
https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=기존토큰
```

## 알아둘 점
- 게시물 목록은 서버에서 5분간 캐시돼요. 방금 올린 게시물은 몇 분 뒤에 보일 수 있어요.
- **광고 여부**는 Instagram API로는 알 수 없어요. 광고 게시물은 계획에 `광고` 태그로 표시해 두세요. 자동으로 표시하려면 나중에 Marketing API(`ads_read`)를 따로 연결해야 해요.
- 게시물 썸네일은 인스타에 이미 공개된 사진이지만, 페이지 주소를 아는 사람은 누구나 볼 수 있어요. 숨기고 싶다면 Vercel의 Deployment Protection(비밀번호 보호)을 켜세요.
