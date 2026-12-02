# VittaDesk (vitta-core)

CRM e atendimento por WhatsApp da Vacivitta, em Next.js 16 sobre o Supabase auto-hospedado na VPS.

- **Produção:** https://vittadesk.com.br. A imagem `ghcr.io/vacivitta/vitta-core` é gerada pelo GitHub Actions a cada push na `main` e publicada pelo Coolify na VPS (`docs/migracao-vps/runbook.md`).
- **Banco, autenticação, Realtime e arquivos:** Supabase auto-hospedado na VPS (serviço `supabase-vitta-core` no Coolify). Não há projeto no supabase.com nem na Vercel.
- **Desenvolvimento:** `npm run dev` (porta 3000) ou `npm run dev:teste`, que usa o ambiente de teste descartável da VPS (`docs/ambiente-de-teste.md`).
- **Testes:** `npm test`, `npm run typecheck`, `npm run lint` e `npm run test:db` (Linux + Docker).

Arquitetura, regras do banco e convenções: `CLAUDE.md`.
