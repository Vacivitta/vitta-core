-- ============================================================
-- Jobs do pg_cron da V2 (aplicar como supabase_admin, uma vez por ambiente)
-- Uso:
--   psql ... -v app_url='https://vittadesk.com.br' -v cron_secret='...' \
--     --single-transaction -f 07-crons-v2.sql
-- Idempotente: remove o job de mesmo nome antes de recriar.
-- ============================================================

SELECT set_config('mig.app', :'app_url', false);
SELECT set_config('mig.secret', :'cron_secret', false);

DO $$
DECLARE app text := current_setting('mig.app'); secret text := current_setting('mig.secret');
  cmd text := $f$SELECT net.http_post(url := %L, headers := jsonb_build_object('Authorization', %L, 'Content-Type', 'application/json'), body := '{}'::jsonb)$f$;
  job text;
BEGIN
  -- 'v2-automacoes-v2' é o nome antigo deste job; o runbook agenda 'automacoes-v2'.
  -- Os dois saem, para o motor nunca rodar duas vezes por minuto.
  FOREACH job IN ARRAY ARRAY['automacoes-v2', 'v2-automacoes-v2', 'v2-meta-eventos', 'v2-agentes-monitor', 'v2-webhooks-saida'] LOOP
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = job) THEN
      PERFORM cron.unschedule(job);
    END IF;
  END LOOP;

  -- Motor de automação V2: retoma aguardamentos, gatilhos de data e lead_verificado
  PERFORM cron.schedule('automacoes-v2', '* * * * *',
    format(cmd, app || '/api/cron/automacoes-v2', 'Bearer ' || secret));

  -- Fila da Meta Conversions API (backoff interno de 5min a 24h)
  PERFORM cron.schedule('v2-meta-eventos', '*/5 * * * *',
    format(cmd, app || '/api/cron/meta-eventos', 'Bearer ' || secret));

  -- Webhooks de saída (backoff interno de 1, 5 e 30 min)
  PERFORM cron.schedule('v2-webhooks-saida', '* * * * *',
    format(cmd, app || '/api/cron/webhooks-saida', 'Bearer ' || secret));

  -- Monitor de IA: analisa conversas paradas (só age onde IA_ATIVA estiver ligada)
  PERFORM cron.schedule('v2-agentes-monitor', '*/15 * * * *',
    format(cmd, app || '/api/cron/agentes-monitor', 'Bearer ' || secret));
END $$;
