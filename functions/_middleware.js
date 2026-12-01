// functions/_middleware.js
// 관리비 앱 접속 제한 및 세션 인증 미들웨어
// - 모든 페이지와 /api/* 요청을 한꺼번에 보호합니다.
// - 비밀번호는 Cloudflare Pages 환경변수 SITE_PASSWORD에서 읽습니다.
// - 서명 + 만료 시각(30일)이 포함된 HttpOnly; Secure; SameSite=Lax 쿠키를 사용합니다.
// - 로그인 실패 횟수가 누적되면 일정 시간 요청을 차단(429)합니다.

import {
  buildLogoutCookie,
  buildSessionCookie,
  checkLoginRateLimit,
  constantTimeEqual,
  createSessionToken,
  getClientIp,
  recordLoginFailure,
  resetLoginFailures,
  verifySessionRequest,
} from "./_lib/auth.js";

/** 로그인 화면 HTML 생성 */
function loginPage(message, status = 200, extraHeaders = {}) {
  const html = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>관리비 · 로그인</title>
<link rel="stylesheet" href="https://design.janytree.com/v5/jt-tokens.css">
<link rel="stylesheet" href="https://design.janytree.com/v5/jt-utilities.css">
<style>
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
         background: var(--color-bg-layout); color: var(--color-text); font-family: var(--font-base); font-size: var(--fs-base); }
  .card { width: 100%; max-width: 360px; margin: var(--space-4); padding: var(--space-6);
          background: var(--color-bg-container); border: 1px solid var(--color-border); border-radius: var(--r-lg);
          display: flex; flex-direction: column; gap: var(--space-4); box-sizing: border-box; }
  h1 { margin: 0; font-size: var(--fs-lg); }
  p { margin: 0; color: var(--color-text-secondary); font-size: var(--fs-sm); }
  label { font-size: var(--fs-sm); font-weight: 600; }
  input { width: 100%; box-sizing: border-box; }
  button { width: 100%; }
  input:focus-visible, button:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }
  .err { color: var(--color-error-text); }
</style>
</head>
<body>
  <form class="card" method="post" action="/__auth/login">
    <h1>관리비 대시보드</h1>
    <p>허락된 사람만 볼 수 있어요. 비밀번호를 넣어 주세요.</p>
    ${message ? `<p class="err" role="alert">${message}</p>` : ""}
    <label for="pw">비밀번호</label>
    <input id="pw" class="jt-input" type="password" name="password" autocomplete="current-password" required autofocus>
    <button class="jt-btn" type="submit">들어가기</button>
  </form>
</body>
</html>`;
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

export async function onRequest(context) {
  const { request, env, next } = context;
  const url = new URL(request.url);
  const password = env.SITE_PASSWORD;

  // 비밀번호 환경변수가 설정되지 않았으면 전체 차단
  if (!password) {
    if (url.pathname.startsWith("/api/")) {
      return new Response(
        JSON.stringify({ error: "관리자 설정이 필요해요 (SITE_PASSWORD 환경 변수)." }),
        { status: 503, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }
      );
    }
    return new Response("관리자 설정이 필요해요 (SITE_PASSWORD 환경 변수).", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  // 로그인 처리
  if (url.pathname === "/__auth/login" && request.method === "POST") {
    const clientIp = getClientIp(request);
    const rateCheck = checkLoginRateLimit(clientIp);
    if (!rateCheck.allowed) {
      const waitMinutes = Math.max(1, Math.ceil(rateCheck.retryAfterSeconds / 60));
      return loginPage(
        `비밀번호를 여러 번 틀려 잠시 제한되었어요. 약 ${waitMinutes}분 뒤에 다시 시도해 주세요.`,
        429,
        { "Retry-After": String(rateCheck.retryAfterSeconds) }
      );
    }

    const form = await request.formData();
    const input = String(form.get("password") || "");

    if (!constantTimeEqual(input, String(password))) {
      await new Promise((r) => setTimeout(r, 800));
      const failure = recordLoginFailure(clientIp);
      if (failure.blocked) {
        const waitMinutes = Math.max(1, Math.ceil(failure.retryAfterSeconds / 60));
        return loginPage(
          `비밀번호를 5회 틀려 약 ${waitMinutes}분간 로그인이 제한됩니다.`,
          429,
          { "Retry-After": String(failure.retryAfterSeconds) }
        );
      }
      return loginPage(
        `비밀번호가 맞지 않아요. (남은 시도: ${failure.remainingAttempts}회)`,
        401
      );
    }

    resetLoginFailures(clientIp);
    const token = await createSessionToken(env);
    return new Response(null, {
      status: 303,
      headers: {
        Location: "/",
        "Set-Cookie": buildSessionCookie(token),
        "Cache-Control": "no-store",
      },
    });
  }

  // 로그아웃 처리
  if (url.pathname === "/__auth/logout") {
    return new Response(null, {
      status: 303,
      headers: {
        Location: "/",
        "Set-Cookie": buildLogoutCookie(),
        "Cache-Control": "no-store",
      },
    });
  }

  // 세션 검증
  const sessionResult = await verifySessionRequest(request, env);
  if (sessionResult.ok) {
    return next();
  }

  // 미인증 요청 차단: API는 JSON 401/503, 일반 경로는 로그인 화면 401
  if (url.pathname.startsWith("/api/")) {
    return new Response(JSON.stringify({ error: sessionResult.error }), {
      status: sessionResult.status,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }

  return loginPage("", 401);
}
