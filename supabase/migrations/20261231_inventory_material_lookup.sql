-- V.619: PostgREST embeds balances using material_id alone. The existing
-- (organization_id,warehouse_id,material_id) key still owns uniqueness.
-- This small-table migration must not queue behind a warehouse write.
-- Rollback only this performance index: DROP INDEX public.erp_inventory_balances_material_lookup;
DO $index$
BEGIN
  IF pg_relation_size('public.inventory_balances') > 16777216 THEN
    RAISE EXCEPTION 'Table grew beyond the small-table release plan';
  END IF;
  LOCK TABLE public.inventory_balances IN SHARE MODE NOWAIT;
  CREATE INDEX IF NOT EXISTS erp_inventory_balances_material_lookup
    ON public.inventory_balances (material_id);
END
$index$;
