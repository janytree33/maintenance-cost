// functions/_lib/auth.js
// 관리비 앱 공용 인증·세션·시도 제한 모듈
// - 서명 + 만료 시각(exp) + 난수(nonce)를 포함한 세션 토큰을 발급하고 검증합니다.
// - 로그인 시도 횟수 제한(동일 IP 기준 10분 내 5회 실패 시 15분 차단)을 적용합니다.

export const AUTH_COOKIE_NAME = "ace7_auth";
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30일

const LOGIN_WINDOW_MS = 10 * 60 * 1000; // 10분
const LOGIN_MAX_ATTEMPTS = 5;           // 최대 5회 실패 허용
const LOGIN_BLOCK_MS = 15 * 60 * 1000;  // 15분 차단
const MAX_TRACKED_IPS = 1000;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

// 워커 인스턴스 내 로그인 실패 기록 (IP -> { count, firstFailedAt, blockedUntil })
const failedLoginMap = new Map();

/** 문자열 상수 시간 비교 (타이밍 공격 방지) */
export function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bytesA = textEncoder.encode(a);
  const bytesB = textEncoder.encode(b);
  if (bytesA.length !== bytesB.length) return false;
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

function toBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(str) {
  const normalized = str.replace(/-/g, "+").replace(/_/g, "/");
  const padding = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  const binary = atob(normalized + padding);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * 서명용 HMAC 키 파생
 * - AUTH_SECRET이 있으면 함께 결합하고, SITE_PASSWORD도 포함시켜
 *   비밀번호가 변경되면 기존 모든 세션 쿠키가 즉시 무효화되도록 합니다.
 */
async function getHmacKey(env) {
  const password = String(env.SITE_PASSWORD || "");
  const authSecret = String(env.AUTH_SECRET || "");
  const material = `ace7-session-key-v2:${authSecret}:${password}`;
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(material));
  return crypto.subtle.importKey(
    "raw",
    digest,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
}

/** 만료 시간과 난수가 포함된 서명된 세션 토큰 발급 */
export async function createSessionToken(env) {
  const nowSec = Math.floor(Date.now() / 1000);
  const nonceBytes = new Uint8Array(16);
  crypto.getRandomValues(nonceBytes);
  const nonce = [...nonceBytes].map((b) => b.toString(16).padStart(2, "0")).join("");

  const payloadObj = {
    v: 2,
    iat: nowSec,
    exp: nowSec + SESSION_MAX_AGE_SECONDS,
    nonce,
  };
  const payloadB64 = toBase64Url(textEncoder.encode(JSON.stringify(payloadObj)));
  const hmacKey = await getHmacKey(env);
  const sigBuffer = await crypto.subtle.sign("HMAC", hmacKey, textEncoder.encode(payloadB64));
  const sigB64 = toBase64Url(new Uint8Array(sigBuffer));

  return `${payloadB64}.${sigB64}`;
}

/** 세션 토큰 서명 및 만료 시각 검증 */
export async function verifySessionToken(token, env) {
  if (!token || typeof token !== "string") return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;

  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return false;

  try {
    const hmacKey = await getHmacKey(env);
    const expectedSigBuffer = await crypto.subtle.sign("HMAC", hmacKey, textEncoder.encode(payloadB64));
    const expectedSigB64 = toBase64Url(new Uint8Array(expectedSigBuffer));

    if (!constantTimeEqual(sigB64, expectedSigB64)) {
      return false;
    }

    const payloadJson = textDecoder.decode(fromBase64Url(payloadB64));
    const payload = JSON.parse(payloadJson);

    if (!payload || payload.v !== 2) return false;
    if (typeof payload.exp !== "number" || typeof payload.iat !== "number") return false;

    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.exp <= nowSec) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function readCookie(request, name) {
  const raw = request.headers.get("Cookie") || "";
  for (const part of raw.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex === -1) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    if (key === name) {
      return trimmed.slice(eqIndex + 1).trim();
    }
  }
  return "";
}

export function buildSessionCookie(token) {
  return `${AUTH_COOKIE_NAME}=${token}; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}; HttpOnly; Secure; SameSite=Lax`;
}

export function buildLogoutCookie() {
  return `${AUTH_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
}

/** 요청의 로그인 세션을 검증합니다 (미들웨어 및 개별 API 이중 방어용) */
export async function verifySessionRequest(request, env) {
  if (!env.SITE_PASSWORD) {
    return {
      ok: false,
      status: 503,
      error: "관리자 설정이 필요해요 (SITE_PASSWORD 환경 변수).",
    };
  }

  const cookieToken = readCookie(request, AUTH_COOKIE_NAME);
  const valid = await verifySessionToken(cookieToken, env);
  if (!valid) {
    return {
      ok: false,
      status: 401,
      error: "로그인이 필요해요.",
    };
  }

  return { ok: true };
}

/** 클라이언트 식별용 IP 추출 */
export function getClientIp(request) {
  const cfIp = request.headers.get("CF-Connecting-IP");
  if (cfIp) return cfIp.trim();
  const xff = request.headers.get("X-Forwarded-For");
  if (xff) return xff.split(",")[0].trim();
  return "unknown";
}

function cleanupRateLimitMap(now) {
  if (failedLoginMap.size <= MAX_TRACKED_IPS) return;
  for (const [ip, entry] of failedLoginMap.entries()) {
    const expiredBlock = entry.blockedUntil && entry.blockedUntil <= now;
    const expiredWindow = now - entry.firstFailedAt > LOGIN_WINDOW_MS;
    if (expiredBlock || expiredWindow) {
      failedLoginMap.delete(ip);
    }
  }
}

/** 로그인 시도 제한 여부 확인 */
export function checkLoginRateLimit(clientIp) {
  const now = Date.now();
  const entry = failedLoginMap.get(clientIp);
  if (!entry) return { allowed: true, retryAfterSeconds: 0 };

  if (entry.blockedUntil && entry.blockedUntil > now) {
    const retryAfterSeconds = Math.ceil((entry.blockedUntil - now) / 1000);
    return { allowed: false, retryAfterSeconds };
  }

  // 차단이나 기록 기간이 만료되었으면 초기화
  if (entry.blockedUntil && entry.blockedUntil <= now) {
    failedLoginMap.delete(clientIp);
    return { allowed: true, retryAfterSeconds: 0 };
  }
  if (now - entry.firstFailedAt > LOGIN_WINDOW_MS) {
    failedLoginMap.delete(clientIp);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

/** 로그인 실패 기록 및 제한 도달 시 차단 설정 */
export function recordLoginFailure(clientIp) {
  const now = Date.now();
  cleanupRateLimitMap(now);

  const existing = failedLoginMap.get(clientIp);
  if (!existing || now - existing.firstFailedAt > LOGIN_WINDOW_MS) {
    const nextEntry = { count: 1, firstFailedAt: now, blockedUntil: 0 };
    failedLoginMap.set(clientIp, nextEntry);
    return {
      blocked: false,
      remainingAttempts: LOGIN_MAX_ATTEMPTS - 1,
      retryAfterSeconds: 0,
    };
  }

  existing.count += 1;
  if (existing.count >= LOGIN_MAX_ATTEMPTS) {
    existing.blockedUntil = now + LOGIN_BLOCK_MS;
    failedLoginMap.set(clientIp, existing);
    return {
      blocked: true,
      remainingAttempts: 0,
      retryAfterSeconds: Math.ceil(LOGIN_BLOCK_MS / 1000),
    };
  }

  failedLoginMap.set(clientIp, existing);
  return {
    blocked: false,
    remainingAttempts: LOGIN_MAX_ATTEMPTS - existing.count,
    retryAfterSeconds: 0,
  };
}

/** 로그인 성공 시 실패 기록 초기화 */
export function resetLoginFailures(clientIp) {
  failedLoginMap.delete(clientIp);
}
