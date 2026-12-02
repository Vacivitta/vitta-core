-- Ações das automações (155): a regra por tempo guarda o motivo de perda e a
-- regra de orçamento guarda o modelo; apagar o motivo ou o modelo deixa NULL
-- (a regra fica, e o app a registra como mal configurada). Prefixo 8155.

INSERT INTO public.tenants (id, nome) VALUES ('00000000-0000-4000-8155-0000000000f0', 'Rede 155');
INSERT INTO public.units (id, tenant_id, nome, tipo) VALUES
  ('00000000-0000-4000-8155-0000000000a0', '00000000-0000-4000-8155-0000000000f0', 'Unidade 155', 'clinica');
INSERT INTO public.funnels (id, nome, unit_id) VALUES
  ('00000000-0000-4000-8155-0000000000d0', 'Funil 155', '00000000-0000-4000-8155-0000000000a0');
INSERT INTO public.motivos_perda (id, funnel_id, unit_id, nome) VALUES
  ('00000000-0000-4000-8155-000000000201', '00000000-0000-4000-8155-0000000000d0', '00000000-0000-4000-8155-0000000000a0', 'Sem retorno');
INSERT INTO public.wa_message_templates (id, unit_id, name, content, template_name) VALUES
  ('00000000-0000-4000-8155-000000000301', '00000000-0000-4000-8155-0000000000a0', 'Acompanhamento', 'Oi {{1}}', 'acompanhamento');
INSERT INTO public.wa_timed_automations (id, unit_id, condition, threshold_hours, action, motivo_perda_id) VALUES
  ('00000000-0000-4000-8155-000000000401', '00000000-0000-4000-8155-0000000000a0', 'no_patient_reply', 168, 'mark_lost',
   '00000000-0000-4000-8155-000000000201');
INSERT INTO public.quote_automations (id, unit_id, quote_status, action, template_id) VALUES
  ('00000000-0000-4000-8155-000000000501', '00000000-0000-4000-8155-0000000000a0', 'enviado', 'none',
   '00000000-0000-4000-8155-000000000301');

DO $$
BEGIN
  DELETE FROM public.motivos_perda WHERE id = '00000000-0000-4000-8155-000000000201';
  IF (SELECT motivo_perda_id FROM public.wa_timed_automations WHERE id = '00000000-0000-4000-8155-000000000401') IS NOT NULL THEN
    RAISE EXCEPTION 'apagar o motivo deveria deixar a regra por tempo sem motivo';
  END IF;

  DELETE FROM public.wa_message_templates WHERE id = '00000000-0000-4000-8155-000000000301';
  IF (SELECT template_id FROM public.quote_automations WHERE id = '00000000-0000-4000-8155-000000000501') IS NOT NULL THEN
    RAISE EXCEPTION 'apagar o modelo deveria deixar a regra de orçamento sem modelo';
  END IF;
END $$;
