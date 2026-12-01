-- 003_drop_anon_policy_maintenance_fees.sql
-- 목적: public.maintenance_fees 테이블에 남아 있는 "모두 허용" RLS 정책을 삭제하고 RLS 활성화 상태를 유지합니다.
-- 주의: 다른 테이블이나 스키마 전체, Data API 설정은 변경하지 않습니다.

-- 1. 기존 "모두 허용" 정책 삭제
DROP POLICY IF EXISTS "Allow all operations for anon" ON public.maintenance_fees;

-- 2. RLS가 계속 켜져 있도록 유지
ALTER TABLE public.maintenance_fees ENABLE ROW LEVEL SECURITY;

-- 3. (확인용) maintenance_fees 테이블에 다른 정책이 남아 있는지 조회
SELECT policyname, permissive, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'maintenance_fees';
