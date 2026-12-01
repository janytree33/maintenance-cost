// functions/api/maintenance-fees.js
// 관리비 데이터(public.maintenance_fees) 전용 서버 API
// - 브라우저의 Supabase 직접 호출을 대체하며, 서버 환경변수(SUPABASE_SECRET_KEY)만 사용합니다.
// - 임의의 테이블명/쿼리를 허용하는 범용 프록시가 아니라 maintenance_fees 조회/저장만 수행합니다.
// - 모든 요청에서 로그인 세션을 이중 검증합니다.

import { verifySessionRequest } from "../_lib/auth.js";

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: JSON_HEADERS });
}

function getSupabaseConfig(env) {
  const url = String(env.SUPABASE_URL || "").trim().replace(/\/+$/g, "");
  const secretKey = String(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!url || !secretKey) {
    return null;
  }
  return { url, secretKey };
}

function buildSupabaseHeaders(secretKey, extraHeaders = {}) {
  const headers = {
    apikey: secretKey,
    "User-Agent": "Janytree-Maintenance-Server/1.0",
    ...extraHeaders,
  };
  // 레거시 service_role JWT는 Authorization Bearer가 필요하고,
  // 신규 sb_secret_ 불투명 키는 apikey 헤더로만 인증합니다.
  if (!secretKey.startsWith("sb_secret_")) {
    headers.Authorization = `Bearer ${secretKey}`;
  }
  return headers;
}

/** 명세서 입력값 엄격 검증 및 정제 */
function validateMaintenanceFeeInput(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "요청 본문 형식이 올바르지 않습니다." };
  }

  const billingMonth = typeof body.billing_month === "string" ? body.billing_month.trim() : "";
  if (!/^\d{6}$/.test(billingMonth)) {
    return { ok: false, error: "청구 연월(billing_month)은 YYYYMM 6자리 숫자여야 합니다." };
  }
  const monthNum = Number(billingMonth.slice(4, 6));
  if (monthNum < 1 || monthNum > 12) {
    return { ok: false, error: "청구 연월의 월 값이 올바르지 않습니다." };
  }

  const roomNumber = typeof body.room_number === "string" ? body.room_number.trim() : "";
  if (!/^\d{1,10}$/.test(roomNumber)) {
    return { ok: false, error: "호수(room_number)는 숫자 형식이어야 합니다." };
  }

  const expectedId = `${billingMonth}_${roomNumber}`;
  const id = typeof body.id === "string" ? body.id.trim() : "";
  if (id !== expectedId) {
    return { ok: false, error: "식별자(id)가 청구 연월과 호수 조합과 일치하지 않습니다." };
  }

  if (!Array.isArray(body.fee_items) || body.fee_items.length === 0 || body.fee_items.length > 200) {
    return { ok: false, error: "항목 목록(fee_items)은 1개 이상 200개 이하의 배열이어야 합니다." };
  }

  const sanitizedItems = [];
  for (const item of body.fee_items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: "세부 항목 형식이 올바르지 않습니다." };
    }
    const name = typeof item.name === "string" ? item.name.trim() : "";
    const amount = item.amount;
    if (!name || name.length > 100) {
      return { ok: false, error: "세부 항목명은 1~100자의 문자열이어야 합니다." };
    }
    if (!Number.isInteger(amount) || Math.abs(amount) > 1000000000) {
      return { ok: false, error: "세부 항목 금액은 유효한 정수여야 합니다." };
    }
    sanitizedItems.push({ name, amount });
  }

  return {
    ok: true,
    record: {
      id,
      billing_month: billingMonth,
      room_number: roomNumber,
      fee_items: sanitizedItems,
    },
  };
}

/** GET /api/maintenance-fees : 전체 관리비 내역 조회 (billing_month 내림차순) */
export async function onRequestGet(context) {
  const { request, env } = context;

  const auth = await verifySessionRequest(request, env);
  if (!auth.ok) {
    return jsonResponse({ error: auth.error }, auth.status);
  }

  const config = getSupabaseConfig(env);
  if (!config) {
    return jsonResponse({ error: "서버 Supabase 환경변수가 설정되지 않았습니다." }, 500);
  }

  try {
    const endpoint =
      `${config.url}/rest/v1/maintenance_fees` +
      `?select=id,billing_month,room_number,fee_items,created_at,updated_at` +
      `&order=billing_month.desc`;

    const res = await fetch(endpoint, {
      method: "GET",
      headers: buildSupabaseHeaders(config.secretKey, {
        Accept: "application/json",
      }),
    });

    if (!res.ok) {
      console.error("Supabase GET maintenance_fees failed:", res.status);
      return jsonResponse({ error: "데이터 조회 중 오류가 발생했습니다." }, 502);
    }

    const items = await res.json();
    return jsonResponse({ items: Array.isArray(items) ? items : [] }, 200);
  } catch (err) {
    console.error("GET /api/maintenance-fees error:", err?.message || err);
    return jsonResponse({ error: "서버 내부 오류가 발생했습니다." }, 500);
  }
}

/** POST /api/maintenance-fees : 명세서 1건 저장 또는 수정(upsert) */
export async function onRequestPost(context) {
  const { request, env } = context;

  const auth = await verifySessionRequest(request, env);
  if (!auth.ok) {
    return jsonResponse({ error: auth.error }, auth.status);
  }

  const config = getSupabaseConfig(env);
  if (!config) {
    return jsonResponse({ error: "서버 Supabase 환경변수가 설정되지 않았습니다." }, 500);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "유효한 JSON 요청이 아닙니다." }, 400);
  }

  const validation = validateMaintenanceFeeInput(body);
  if (!validation.ok) {
    return jsonResponse({ error: validation.error }, 400);
  }

  const record = validation.record;

  try {
    // 1. 기존 데이터 존재 여부 확인 (신규 저장 / 중복 업데이트 구분용)
    const checkUrl =
      `${config.url}/rest/v1/maintenance_fees` +
      `?select=id&id=eq.${encodeURIComponent(record.id)}&limit=1`;

    const checkRes = await fetch(checkUrl, {
      method: "GET",
      headers: buildSupabaseHeaders(config.secretKey, {
        Accept: "application/json",
      }),
    });

    if (!checkRes.ok) {
      console.error("Supabase existence check failed:", checkRes.status);
      return jsonResponse({ error: "기존 내역 확인 중 오류가 발생했습니다." }, 502);
    }

    const existingRows = await checkRes.json();
    const isUpdate = Array.isArray(existingRows) && existingRows.length > 0;

    // 2. upsert 실행
    const upsertUrl = `${config.url}/rest/v1/maintenance_fees?on_conflict=id`;
    const upsertRes = await fetch(upsertUrl, {
      method: "POST",
      headers: buildSupabaseHeaders(config.secretKey, {
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates,return=minimal",
      }),
      body: JSON.stringify([record]),
    });

    if (!upsertRes.ok) {
      console.error("Supabase upsert failed:", upsertRes.status);
      return jsonResponse({ error: "데이터 저장 중 오류가 발생했습니다." }, 502);
    }

    return jsonResponse({ ok: true, id: record.id, isUpdate }, 200);
  } catch (err) {
    console.error("POST /api/maintenance-fees error:", err?.message || err);
    return jsonResponse({ error: "서버 내부 오류가 발생했습니다." }, 500);
  }
}

/** 허용되지 않은 HTTP 메서드 차단 */
export async function onRequest(context) {
  const method = context.request.method.toUpperCase();
  if (method === "GET") return onRequestGet(context);
  if (method === "POST") return onRequestPost(context);

  const auth = await verifySessionRequest(context.request, context.env);
  if (!auth.ok) {
    return jsonResponse({ error: auth.error }, auth.status);
  }
  return jsonResponse({ error: "허용되지 않은 요청 방식입니다." }, 405);
}
