-- Candidata 101 — estado 'superseded' para ajustes contables.
-- Contraauditoría 7531516197 B2: una revisión acumulativa nueva reemplaza las
-- pendientes nunca aplicadas del mismo order+asset; esas filas quedan
-- 'superseded' (duraderas, auditables, jamás aplicables).
ALTER TABLE institutional_dca_accounting_adjustments
  DROP CONSTRAINT IF EXISTS institutional_dca_accounting_adjustments_evidence_status_check;
ALTER TABLE institutional_dca_accounting_adjustments
  ADD CONSTRAINT institutional_dca_accounting_adjustments_evidence_status_check
  CHECK (evidence_status IN ('confirmed','pending_conversion','pending_review','superseded'));
