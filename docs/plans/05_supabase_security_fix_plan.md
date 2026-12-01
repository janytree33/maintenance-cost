# 05. 관리비 앱 Supabase 보안 정리 및 서버 API 전환 계획

## 1. 배경 및 목적
- 공유 Supabase 프로젝트(`qapmjkowevzwjyiqsnuz`)의 `public.maintenance_fees` 테이블이 브라우저의 공개 키(`anon`)만으로 직접 읽기·수정·삭제가 가능했던 문제를 해결합니다.
- 2026-12-01 기준 `anon`, `authenticated` 권한이 회수되어 현재 앱이 데이터를 조회·저장하지 못하는 상태입니다.
- 다른 앱(근태, 음료 투표 등)에 전혀 영향을 주지 않고, `maintenance_fees` 접근을 서버 API로 이전하여 보안과 기능을 모두 복구합니다.

## 2. 핵심 보안 원칙
- `anon`, `authenticated`에 `maintenance_fees` 권한을 다시 부여하지 않습니다.
- `SUPABASE_SECRET_KEY`(`service_role` 또는 `sb_secret_...`)는 서버(Cloudflare Pages Functions) 환경변수에서만 사용하며, 브라우저 코드·Git·로그·채팅에 절대 노출하지 않습니다.
- 범용 DB 프록시를 만들지 않고, 오직 `maintenance_fees` 테이블의 필요한 작업(목록 조회, 명세서 upsert)만 허용하고 입력값을 엄격히 검증합니다.
- 모든 서버 API는 미들웨어와 API 핸들러 양쪽에서 로그인 세션을 이중 검증합니다.

## 3. 단계별 수정 계획

### 1) 공용 인증 모듈 신설 (`functions/_lib/auth.js`) 및 미들웨어 강화 (`functions/_middleware.js`)
- **서명 + 만료 시간 검증 토큰**: 쿠키(`ace7_auth`)에 발급 시각(`iat`), 만료 시각(`exp`, 30일), 무작위 값(`nonce`)을 포함한 JSON을 Base64URL 인코딩하고 HMAC-SHA256으로 서명합니다.
- 서명 키는 `AUTH_SECRET`(권장)과 `SITE_PASSWORD`를 조합해 파생하여, 비밀번호 변경 시 기존 세션이 모두 자동 무효화되고 만료 후 쿠키 재사용도 서버에서 차단합니다.
- 쿠키 옵션: `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000`
- **로그인 시도 횟수 제한**: 동일 IP 기준 10분 내 5회 실패 시 15분간 `429 Too Many Requests`로 차단하고 800ms 지연을 유지합니다.
- `verifySessionRequest(request, env)` 공용 함수를 제공해 미들웨어와 각 API 엔드포인트에서 동일하게 세션을 검증합니다.

### 2) 전용 서버 API 신설 (`functions/api/maintenance-fees.js`) 및 기존 API 보강 (`functions/api/ask-ai.js`)
- `GET /api/maintenance-fees`: `maintenance_fees` 테이블의 전체 내역을 `billing_month` 내림차순으로 조회해 반환합니다.
- `POST /api/maintenance-fees`: 명세서 1건(`id`, `billing_month`, `room_number`, `fee_items`)을 입력받아 엄격히 검증한 뒤 기존 존재 여부를 확인하고 `upsert` 수행 후 `{ ok: true, isUpdate, id }`를 반환합니다.
- `functions/api/ask-ai.js`: 핸들러 진입부에서도 `verifySessionRequest`로 세션을 이중 검증합니다.

### 3) 브라우저 직접 호출 제거 (`public/index.html`, `public/js/app.js`)
- `public/index.html`에서 `@supabase/supabase-js` CDN 스크립트를 제거합니다.
- `public/js/app.js`에서 `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `supabaseClient`를 제거하고, `loadHistory()`와 `parseAndSaveHTML()`이 각각 `GET /api/maintenance-fees`, `POST /api/maintenance-fees`를 호출하도록 전환합니다.
- API 응답이 `401`이면 페이지를 새로고침해 로그인 화면으로 이동합니다.

### 4) RLS 정리 SQL 작성 (`supabase/migrations/003_drop_anon_policy_maintenance_fees.sql`)
- `maintenance_fees` 테이블에 남아 있을 수 있는 `"Allow all operations for anon"` 등 모두 허용 RLS 정책을 제거하고 `RLS ENABLE` 상태를 유지하는 SQL을 작성해 사용자 승인 후 실행할 수 있도록 안내합니다.

## 4. 필요한 Cloudflare Pages 환경변수
- `SITE_PASSWORD` (기존 유지)
- `GEMINI_API_KEY` (기존 유지)
- `SUPABASE_URL` (신규, 서버 전용)
- `SUPABASE_SECRET_KEY` (신규, 서버 전용 — secret key)
- `AUTH_SECRET` (권장, 미설정 시 `SITE_PASSWORD` 기반 파생키 동작)
