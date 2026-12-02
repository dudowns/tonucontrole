# Relatório da Fase 0 — Verificações Prévias e Baseline (TonuControle v3.1)

**Data da auditoria:** 01 de dezembro de 2026  
**Escopo:** Execução exclusiva da **Fase 0** (somente leitura e baseline — zero alterações em código de produção, banco de dados ou deploy).  
**Referência:** `TonuControle — Prompt Definitivo de Execução v3.1`.

---

## 1. Resumo Executivo e Limitações de Acesso (`NÃO VALIDADO`)

A execução local em modo somente leitura permitiu auditar integralmente o código-fonte, os schemas SQL/migrations, as Edge Functions, o `server.js`, o Service Worker, a arquitetura offline (IndexedDB/Sync) e os fluxos de backup, além de rodar toda a suíte automatizada local existente (**134/134 testes aprovados**).

Por outro lado, devido às restrições de acesso e ambiente do container, os seguintes itens permanecem explicitamente **`NÃO VALIDADO`**:

| Item | Motivo da Limitação | Classificação |
| :--- | :--- | :--- |
| Execução real de `tests/rls-verification.sql` e verificação de policies/grants no Supabase remoto | Sem acesso direto (CLI/psql/Dashboard/credentials) ao banco Supabase de produção ou homologação | `NÃO VALIDADO` |
| Validação ao vivo das Edge Functions (`send-push`, `sync-quotes`, `get-cdi`, `insights`) | Sem deploy/invocação contra o projeto Supabase remoto | `NÃO VALIDADO` |
| Capturas e testes responsivos com usuário autenticado nas 9 resoluções (`1920` a `360 px`) | Sem sessão autenticada do usuário e sem binário do Chromium/Playwright instalado no container (`/root/.cache/ms-playwright/b` vazio) | `NÃO VALIDADO` |
| Fluxo real online/offline e atualização de Service Worker na aplicação publicada (`github.io`) | Sem publicação/deploy nem teste interativo em produção | `NÃO VALIDADO` |
| Backup & restauração real ponta a ponta contra tabelas no Supabase remoto | Identificado por **análise estática** (com falhas estruturais comprovadas), porém não executado em banco vivo | `NÃO VALIDADO` (em execução real) |

---

## 2. Baseline de Testes Executados e Inventário de Testes Críticos

### 2.1 Resultados da Bateria Executada (após alterações recentes em `investments.*` e `sw.js`)

| Comando / Suíte | Escopo Real Executado | Resultado | Observações Técnicas / Limitações |
| :--- | :--- | :--- | :--- |
| `npm test` (`node tests/run-tests.js`) | Unit (`unit.test.js`), `computeRealPositions.test.js`, E2E (`e2e.test.js`), Security (`security.test.js`), `global-scope.test.js` | **67/67 PASS** (204 ms) | Boa parte de `unit.test.js` testa réplicas/mocks locais em vez de importar funções reais de produção; `e2e.test.js` testa saúde/estáticos/proxy local sem fluxo autenticado |
| `npm run test:csp` (`node tests/csp.test.js`) | `GET /`, presença de header CSP com nonce, injeção de nonce e `POST /api/csp-report` | **3/3 PASS** | Passa mesmo com `'unsafe-inline'` presente em `script-src` e `style-src` de `security-headers.js` |
| `npm run lint` | `node --check` em 14 arquivos JS | **PASS (exit 0)** | **Lacuna:** não verifica `js/mobile/*.js`, `js/device-router.js`, `js/supabase.js`, `js/sw-register.js`, `js/pagination.js`, `js/validators.js`, `js/post-login-transition.js`, `js/reports/*.js`, `js/data/*.js`, `js/migrations/*.js` nem `sw.js` |
| `node tests/goals-desktop-segunda-etapa.test.js` | Metas Desktop (Segunda Etapa) | **10/10 PASS** | — |
| `node tests/goals-v3-sync.test.js` | Sync fila e contrato Metas V3 | **15/15 PASS** | — |
| `node tests/goals-v3-mobile-sql.test.js` | Integração Mobile Aurora x SQL V3 | **20/20 PASS** | — |
| `node tests/goals-v3-audit-fixes.test.js` | Correções de auditoria Metas V3 | **8/8 PASS** | — |
| `node tests/goals-v3-reapply.test.js` | Idempotência/reaplicação SQL V3 | **6/6 PASS** | — |
| `node tests/homolog-sql-negative-assertions.test.js` | Asserções negativas SQL homologação | **5/5 PASS** | Baseado em análise estática de arquivos SQL |
| **Total Local Consolidado** | **9 suítes locais** | **134/134 PASS** | **0 regressões de execução local identificadas até o momento** |

### 2.2 Inventário: Testes Existentes vs. Testes Críticos Inexistentes

#### Testes Existentes
1. **`tests/unit.test.js` (~45 casos via `run-tests.js`)**: cobre cálculos de transações com mocks, recorrência de contas, esquema IndexedDB mockado (`onupgradeneeded`), validação mockada de JSON de backup (`validateBackupJSON`), helpers financeiros e parsing. *Limitação:* não importa os módulos reais `js/dashboard.js`, `js/bills.js`, `js/transactions.js`, `js/financial-tools.js` (`TonuBackupManager`) nem `js/sync.js`.
2. **`tests/computeRealPositions.test.js`**: valida o motor real de investimentos (`computeRealPositions` — compras, vendas, preço médio, eventos corporativos).
3. **`tests/e2e.test.js`**: valida endpoints públicos locais (`/api/health`, arquivos estáticos, headers e respostas HTTP básicas sem login).
4. **`tests/security.test.js`**: valida headers de `security-headers.js`, rotas básicas de `server.js` e presença de arquivos. *Limitação:* não testa forjamento de JWT em `extractBearerUser()`, não testa XSS nos templates DOM reais e não testa Edge Functions.
5. **`tests/csp.test.js`**: valida `GET /` e `/api/csp-report`.
6. **`tests/global-scope.test.js`**: valida colisão de escopo global entre `js/core.js` e 7 arquivos JS Desktop/Mobile em `vm`.
7. **`tests/goals-*.test.js` (5 arquivos) + `tests/homolog-sql-negative-assertions.test.js`**: cobertura sólida de Metas V3 (Desktop, Mobile, Sync e SQL estático).

#### Testes Críticos Inexistentes (Pendências Mapeadas por Fase)

| Categoria / Teste Inexistente | Módulo Correspondente | Esforço | Fase Necessária | Bloqueante? | Plano de Criação | Prazo Estimado |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Segurança: RLS comportamental (escrita/isolamento entre 2 usuários + anon) cobrindo todas as tabelas** | `tests/rls-verification.sql`, `pages/Tabelas sql/*`, `migrations/*` | Médio (4–6h) | Fase 1 (1.3) | **Sim (para validar Fase 1.3 no banco)** | Expandir `rls-verification.sql` para incluir `user_stats`, `portfolio_snapshots`, `push_subscriptions`, `notification_log`, `profiles`, `monthly_budgets` e tabelas V2/V3 de metas; executar em projeto de homologação | 0,5–1 dia |
| **Segurança: Autenticação & assinatura JWT em `server.js` e Edge Functions (`send-push`, `sync-quotes`, `get-cdi`)** | `server.js`, `supabase/functions/*/index.ts` | Médio (4h) | Fase 1 (1.3) | **Sim (Fase 1)** | Criar `tests/auth-edge-security.test.js` testando rejeição de JWT sem assinatura em `/api/classify` e `/api/insights` + validação estática/unitária de verificação JWT e CORS nas Edge Functions | 0,5 dia |
| **Segurança: CSP estrita sem `'unsafe-inline'` em `script-src` e zero eventos inline (`on*=`)** | `security-headers.js`, `*.html`, `js/*.js` | Médio (3–4h) | Fase 1 (1.1) | **Sim (Fase 1)** | Criar/atualizar `tests/csp-strict.test.js` varrendo todos os HTMLs (desktop e mobile) e JS para garantir 0 atributos `on*=`, presença de meta CSP compatível e ausência de `'unsafe-inline'` em `script-src` | 0,5 dia |
| **Segurança: XSS por contexto nos renderizadores reais (`dashboard`, `transactions`, `bills`, `goals`, `investments`, `settings`, `mobile/*`, `ir-report`)** | `js/security.js`, `js/core.js` e renderizadores | Médio-Alto (6–8h) | Fase 1 (1.2) | **Sim (Fase 1)** | Criar `tests/xss-dom.test.js` com payloads `<img src=x onerror=alert(1)>`, `" onmouseover="alert(1)`, `javascript:alert(1)` aplicados a descrição, meta, categoria, avatar, ticker e erro de API | 1 dia |
| **Integridade: Dinheiro em centavos inteiros em Desktop e Mobile (`0,10 + 0,20`, negativos, totais longos, BR `1.234,56`)** | `js/core.js`, `js/dashboard.js`, `js/transactions.js`, `js/bills.js`, `js/investments.js`, `js/mobile/*` | Médio (4–6h) | Fase 2 (2.1) | **Sim (Fase 2.1)** | Criar `tests/money-cents.test.js` exercitando funções reais extraídas/exportadas (Desktop + Mobile) mais regressões de compra, venda, provento, evento corporativo, CDI/IR/IOF | 0,5–1 dia |
| **Integridade: Investimentos completo (`buildPositions`, `updateSummary`, `buildChartData`, `updateProventosSummary`, `reports/ir-report.js`)** | `js/investments.js`, `js/reports/ir-report.js` | Alto (8–12h) | Fase 2 (2.1) e Fase 5 | **Sim antes de mexer em Investimentos/IR** | Criar `tests/investments-regression.test.js` e `tests/ir-report.test.js` com snapshots determinísticos de carteira, proventos e IR antes de qualquer refatoração | 1,5 dia |
| **Integridade: Fila offline real (`js/sync.js`), backoff, retry, dead-letter e conflito dois dispositivos (exclusão vs edição)** | `js/sync.js` | Alto (10–14h) | Fase 2 (2.3) | **Sim (bloqueia Fase 2.3)** | Criar `tests/sync-conflict-two-devices.test.js` com mock real de `IndexedDB` + transporte Supabase simulando dois dispositivos, falhas após 3 retries, clock skew e tombstone/LWW conforme ADR | 1,5–2 dias |
| **Integridade: Service Worker versão única, precache completo e preservação de IndexedDB offline durante update** | `sw.js`, `js/sw-register.js`, `scripts/build.js` | Médio (4h) | Fase 2 (2.2) | **Sim (Fase 2.2)** | Criar `tests/sw-version-offline.test.js` verificando unicidade de versão no build, presença de 100% dos assets críticos em `RELATIVE_ASSETS` e não-exclusão do `TonuControlePWA_DB` no `activate` | 0,5 dia |
| **Integridade: Backup & restauração reais (Desktop `TonuBackupManager` + Mobile `pages/mobile/settings.html`)** | `js/financial-tools.js`, `pages/mobile/settings.html` | Médio (5h) | Fase 2 / Fase 8 | **Sim antes de alterar Backup/Settings** | Criar `tests/backup-restore.test.js` cobrindo exportação completa (sem `bills` inexistente; incluindo `dividends`, `corporate_events`, `monthly_budgets`, metas) e restauração idempotente compatível com Metas V3 | 0,5–1 dia |
| **Visuais & Acessibilidade: Regressão visual Desktop/Mobile, gráficos, temas claro/escuro, contraste, teclado, `1920..360px`** | `css/*`, `pages/*`, `index*.html`, `js/device-router.js` | Alto (12–16h) | Fases 4 a 8 | **Bloqueante das Fases 4–8 (não bloqueia Fase 1)** | Instalar binário Chromium/Playwright, montar harness com sessão de teste controlada (homologação), capturar todas as telas/modais/gráficos nos 2 temas e rodar checagem axe-core/teclado | 2 dias |
| **Planejamento: Projeção 30/90d, calendário financeiro, orçamento `monthly_budgets`, comparação mensal, contas/transferências** | Futuros módulos Fase 9 + `js/core.js` | Alto (10–14h) | Fase 9 | **Bloqueante apenas da Fase 9** | Criar `tests/planning-projection.test.js`, `tests/planning-budget-comparison.test.js` e testes dedicados de `accounts` na branch isolada da Fase 9.6 | 1,5–2 dias |

---

## 3. Verificação de RLS, SQL, `server.js` e Edge Functions (Somente Leitura)

> **Status de validação em banco vivo:** `NÃO VALIDADO` (todas as constatações abaixo decorrem de **análise estática** dos arquivos SQL, `server.js` e `supabase/functions/`).

### 3.1 Análise de `tests/rls-verification.sql` e Schemas SQL

| Tabela / Artefato | RLS Habilitada no SQL? | SELECT | INSERT | UPDATE + `WITH CHECK` | DELETE | Acesso `anon` | Achados e Riscos |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`user_stats`** (`pages/Tabelas sql/user_stats.sql`) | **NÃO** | Sem policy | Sem policy | Sem policy | Sem policy | Potencialmente aberto conforme default do schema `public` | **CRÍTICO:** Nenhuma instrução `ENABLE ROW LEVEL SECURITY` nem policies no arquivo; ausente de `rls_update_with_check.sql` e de `rls-verification.sql` |
| **`portfolio_snapshots`** (`pages/Tabelas sql/portfolio_snapshots.sql`) | Sim (`ENABLE RLS`) | `auth.uid() = user_id` | `auth.uid() = user_id` | `USING (auth.uid() = user_id)` **SEM `WITH CHECK`** | **Ausente** | Não revogado explicitamente | **ALTO:** `UPDATE` sem `WITH CHECK` permite tentar alterar `user_id` para outro usuário; sem policy `DELETE`; ausente de `rls-verification.sql` |
| **`push_subscriptions`** (`migrations/push_subscriptions.sql`) | Sim (`ENABLE RLS`) | `auth.uid() = user_id` | `auth.uid() = user_id` | `USING` + `WITH CHECK (auth.uid() = user_id)` | `auth.uid() = user_id` | **`GRANT SELECT, INSERT, UPDATE, DELETE ... TO authenticated, anon;` (linha 57)** | **MÉDIO/ALTO:** Concede privilégios de escrita ao papel `anon` (embora RLS filtre `auth.uid()`, viola privilégio mínimo); ausente de `rls-verification.sql` |
| **`notification_log`** (`migrations/notification_log.sql`) | Sim (`ENABLE RLS`) | `auth.uid() = user_id` | Nenhuma policy (intencional: somente `service_role`) | `USING` + `WITH CHECK` | `auth.uid() = user_id` | Sem `GRANT` explícito | **REGRESSÃO PREEXISTENTE OBSERVADA:** Console real reportado anteriormente registrou HTTP **403 (`permission denied for table notification_log`)** por ausência de `GRANT SELECT, UPDATE, DELETE TO authenticated` |
| **`goals`, `goal_deposits`, `goal_withdrawals`, `goal_withdrawal_allocations`, `goal_allocations`** (`migrations/goals_v3_hardening.sql` + V2) | Sim | `TO authenticated` (`auth.uid() = user_id`) | Tabelas filhas protegidas por trigger/RPC; `goals` protegido por trigger | `WITH CHECK` presente | Bloqueado nas filhas; arquivamento via `archive_goal` | `REVOKE ALL FROM anon, PUBLIC` | Sólido no SQL V3, porém **ainda pendente de aplicação/validação no Supabase remoto** (`NÃO VALIDADO`) |
| **`transactions`, `investments`, `dividends`, `corporate_events`, `categories`** (`pages/Tabelas sql/*.sql` + `rls_update_with_check.sql`) | Nos SQLs base individuais **não há RLS**; adicionada/corrigida em `rls_update_with_check.sql` | Sim (em `rls_update_with_check.sql` para `UPDATE`, assumindo RLS ativa no painel) | `NÃO VALIDADO` nos arquivos base | `WITH CHECK` adicionado em `rls_update_with_check.sql` | `NÃO VALIDADO` nos arquivos base | `NÃO VALIDADO` | Fragmentação entre `pages/Tabelas sql/*.sql` e migrações reais no Supabase torna impossível garantir estado do remoto sem leitura direta |
| **`profiles`, `monthly_budgets`** (`pages/Tabelas sql/*.sql`) | **Ausente** nos arquivos SQL locais | Sem policy no arquivo | Sem policy no arquivo | Sem policy no arquivo | Sem policy no arquivo | `NÃO VALIDADO` | Ausentes também de `rls_update_with_check.sql` e de `rls-verification.sql` |
| **Tabela `bills`** | **Tabela não existe** no schema (`is_bill = true` em `transactions`) | — | — | — | — | — | `tests/rls-verification.sql` inclui bloco condicional para `bills`, e os módulos de backup consultam `.from('bills')` |

- **Limitação específica de `tests/rls-verification.sql`:** verifica apenas 7 nomes (`transactions`, `dividends`, `investments`, `corporate_events`, `bills`, `goals`, `categories`), ignora `user_stats`, `portfolio_snapshots`, `push_subscriptions`, `notification_log`, `profiles`, `monthly_budgets` e as tabelas V2/V3 de metas (`goal_deposits`, `goal_withdrawals`, `goal_withdrawal_allocations`), e simula `anon` via `set_config` que precisa rodar diretamente no PostgreSQL.

### 3.2 Edge Functions (`supabase/functions/`) e Backend (`server.js`)

| Componente | Autenticação / JWT | CORS | Uso de `service_role` | Risco | Detalhe Comprovado por Análise Estática |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`supabase/functions/send-push/index.ts`** | **NENHUMA** | `Access-Control-Allow-Origin: '*'` | Usa `SUPABASE_SERVICE_ROLE_KEY` em todas as rotas | **CRÍTICO** | Qualquer pessoa na internet pode chamar `mode: 'save-preferences'` para sobrescrever `preferences` de qualquer `user_id`, enviar notificações arbitrárias (`body.user_id` ou broadcast para **todos** os usuários quando `body.title` é passado sem `user_id`), ou disparar varreduras cron |
| **`supabase/functions/sync-quotes/index.ts`** | **NENHUMA** | `Access-Control-Allow-Origin: '*'` | Usa `SUPABASE_SERVICE_ROLE_KEY` para ler todos os tickers e consultar `BRAPI_TOKEN` | **ALTO** | Endpoint público sem validação de JWT ou segredo de cron permite DoS de cota na BRAPI e disparo não autorizado |
| **`supabase/functions/get-cdi/index.ts`** | **NENHUMA** (dado público BACEN) | `Access-Control-Allow-Origin: '*'` | Não usa | **MÉDIO / BAIXO** | CORS aberto `*`; calcula taxas com `parseFloat` |
| **`supabase/functions/insights/index.ts`** | **Valida Bearer JWT** via `/auth/v1/user` | Lista fechada (`dudowns.github.io`, `localhost`, AI Studio) | Não usa (consulta REST com JWT do usuário + anon key) | **BAIXO** | Única Edge Function com modelo seguro implementado (incluindo rate limit por usuário) |
| **`server.js` (`/api/classify`, `/api/insights`)** | `extractBearerUser()` (linhas 248–278) **apenas decodifica Base64URL e checa `exp`, SEM verificar assinatura criptográfica do JWT** | Helmet + CORS controlado | `fetchUserFinancialSummary()` (linhas 541–555) **prefere `SUPABASE_SERVICE_ROLE_KEY`** quando configurada no `.env` | **CRÍTICO** (se `SUPABASE_SERVICE_ROLE_KEY` estiver definida no ambiente) | Um atacante pode forjar um token `header.{sub:"<victim_uuid>",exp:9999999999}.sig` sem chave privada e ler/gerar insights com dados financeiros de terceiros via `service_role`, além de consumir cota Gemini |

---

## 4. Verificação Responsiva e Inventário de `docs/screenshots/`

### 4.1 Capturas Existentes

Em `docs/screenshots/` constam **14 arquivos PNG** (gerados anteriormente em `375x812` no projeto Mobile Aurora, conforme `docs/redesign-report.md`):
- `dashboard-light.png`, `dashboard-dark.png`
- `transactions-light.png`, `transactions-dark.png`
- `bills-light.png`, `bills-dark.png`
- `investments-light.png`, `investments-dark.png`
- `goals-light.png`, `goals-dark.png`
- `settings-light.png`, `settings-dark.png`
- `bottom-sheet.png`, `modal-confirm.png`

### 4.2 Status das Verificações Solicitadas (9 Resoluções x Telas Autenticadas)

| Resolução | Desktop (Dashboard, Transações, Contas, Metas, Investimentos, Proventos, Configurações, Modais, Gráficos, Navegação) | Mobile Aurora (mesmo escopo) |
| :--- | :--- | :--- |
| `1920 px`, `1600 px`, `1366 px`, `1280 px` (prioritária), `1024 px` (prioritária), `768 px`, `430 px`, `390 px` (prioritária), `360 px` | **`NÃO VALIDADO`** — nenhuma captura Desktop em `docs/screenshots/`; sem sessão autenticada nem binário Chromium instalado no ambiente | **`NÃO VALIDADO`** para `430 / 390 / 360 / 768 px` (capturas antigas cobrem apenas `375x812` de 6 telas + 2 modais e não há captura autenticada gerada nesta Fase 0) |

### 4.3 Problemas Responsivos/Visuais Já Confirmados por Análise Estática
- **Divergência cromática Desktop vs. Mobile:** Mobile Aurora (`docs/design-system-mobile.md`, `css/mobile.css`) utiliza gradiente **Indigo/Violeta (`#4338CA → #7C3AED`)**, enquanto Desktop e Login utilizam **Azul (`#2563EB`)** em conflito com a diretriz **Blue Finance Premium** da Fase 4.
- **Roteamento de dispositivo (`js/device-router.js:14-19` e `index.html:2884-2895`):**
  - Regex inclui `ipad` como mobile;
  - Condição `(isTouch && isSmallScreen)` com `Math.min(window.innerWidth, window.screen.width) <= 820` envia tablets/notebooks touch e janelas desktop estreitas para o fluxo Mobile;
  - Não reage de forma inteligente a `resize` / mudança de orientação.
- **Navegação Mobile (`pages/mobile/*.html`):** bottom-nav atual possui mais destinos do que os 5 consolidados planejados na Fase 6 e header ainda contém ações extras que serão reorganizadas.

---

## 5. Auditoria Completa de `innerHTML` / DOM Sinks, Eventos Inline, Scripts Inline, CSP e Selo E2E

### 5.1 Resumo Quantitativo Exato de Sinks DOM

Varredura completa nos arquivos ativos de produção (`index.html`, `index-mobile.html`, `js/**/*.js`, `pages/**/*.html` exceto `Tabelas sql`) + legado (`pages/preview-pwa.html`):
- **Total de escritas em DOM sinks no repositório:** **360**
  - `innerHTML =` / `innerHTML +=`: **346**
  - `outerHTML =`: **1** (`index-mobile.html:111`)
  - `insertAdjacentHTML(...)`: **13**
  - `document.write(...)`: **0**
  - *(Nota: há ainda **13 leituras** somente-leitura de `.innerHTML` para salvar texto de botão ou implementar `stripHTML`, totalizando 373 ocorrências de token de código + 3 menções em comentários = 376).*
- **Recorte de Produção (`323` escritas, excluindo `37` do arquivo legado `pages/preview-pwa.html`):**
  - **Classe A (Dado controlado pelo usuário / string de texto ou callback direto via `innerHTML`):** **5** ocorrências críticas de uso indevido de `innerHTML` apenas para texto/ítem dinâmico (`index.html:2726`, `js/core.js:206`, `js/core.js:2124`, `js/supabase.js:93`, `pages/mobile/goals.html:3884` — misturam apenas um invólucro mínimo de texto/ícone ou retorno direto de callback, devendo usar `textContent`/nós DOM). *(Classificação estrita: nenhum sink atribui `el.innerHTML = userInput` puro sem invólucro, mas esses 5 casos transportam estritamente mensagens/itens variáveis onde `textContent` é a correção exata.)*
  - **Classe B (HTML estático legítimo / reset vazio `''` / restauração de `originalHtml`/`originalText` salvo / skeletons estáticos):** **193** ocorrências em produção (**157** literais puros + **36** atribuições estáticas via variável local como `originalText`, `_emptyStateHtml()`, `el.dataset.realHtml`, `skeleton` e ternários estáticos) + **37** no legado `pages/preview-pwa.html`.
  - **Classe C (HTML que mistura estrutura estática e dados do usuário/DB/API):** **125** ocorrências em produção, das quais **~68 não aplicam escape completo ou apresentam falha em atributo/URL (`src="${url}"`, `style="...${color}"`, `onclick="...('${id}')"`, `sanitizeString` sem `&amp;` ou ausência total de escape)**.

### 5.2 Deficiência Central Encontrada nos Helpers de Sanitização

- **`js/core.js:633` (`sanitizeString`)**: escapa `<`, `>`, `"`, `'`, `` ` ``, `=`, mas **não escapa `&` (`&amp;`) primeiro**; remove `javascript:` e `on\w+=` por regex simples (contornável com entidades ou espaços/quebras em URLs e corrompe texto legítimo contendo `=` ou `on...=`).
- **`js/core.js:648` (`stripHTML`)**: usa `temp.textContent = str; return temp.innerHTML;`, que escapa `<`, `>`, `&`, mas **NÃO escapa aspas `"` e `'`** — tornando-o **inseguro dentro de atributos HTML** (ex.: `js/goals.js:1541` `title="${stripHTML(g.title)}"`).
- **Ausência de sanitizador estrito de URL (`http:` / `https:` / `data:image/(png|jpeg|webp);base64,`)** nos sinks de avatar (`js/core.js:1415`, `js/settings.js:715`, `pages/mobile/settings.html:851,855,892,897`).

---

### 5.3 Registro Detalhado por Ocorrência (Classes A e C — Todas as 130 Ocorrências de Produção)

| Arquivo | Linha | Função | Origem dos Dados | Tipo de Conteúdo Inserido | Class. | Risco | Recomendação |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `index.html` | 2726 | `showErr` | Mensagem de erro/autenticação (`msg`) | HTML simples + texto de erro | **A/C** | Médio/Alto (XSS se `msg` vier de query/API sem escape) | Substituir texto dinâmico por criação de nó `<span textContent>` |
| `index.html` | 3490 | `restoreBtn` (OAuth) | Variável `provider` | Ícone + nome do provedor | **C** | Baixo (whitelist `'google'/'github'`) | Validar enum estrito de `provider` ou usar `textContent` |
| `js/auth.js` | 606 | `socialLogin` | Variável `provider` | Ícone + nome do provedor | **C** | Baixo (whitelist `'google'/'github'`) | Validar enum estrito + `textContent` |
| `js/core.js` | 206 | `showToast` | Parâmetro `message` (erros API, títulos, usuário) | Wrapper de toast + `message` **sem escape** | **A/C** | **Alto** (qualquer `showToast(err.message)` ou título de meta vira XSS) | Usar `document.createElement` e `textContent` para `message` |
| `js/core.js` | 1415 | `renderAvatarElement` | `photoUrl` (perfil Supabase / `localStorage`) | `<img src="${photoUrl}">` **sem escape/validação de protocolo** | **C** | **Alto** (XSS via atributo `"` ou URL `javascript:`/`onerror`) | Criar `<img>` via DOM API e validar esquema `https://` ou `data:image/*` |
| `js/core.js` | 1686 | `setLoading` | Parâmetro `text` com `sanitizeString` | Spinner + texto sanitizado | **C** | Baixo/Médio | Construir spinner + nó texto (`textContent`) |
| `js/core.js` | 2055 | `VirtualList.mount` | Retorno de `this.renderItem(item)` | Lista de itens via callback | **C** | Médio (depende do caller) | Exigir escape nos callbacks `renderItem` ou `DocumentFragment` |
| `js/core.js` | 2124 | `VirtualList.render` | Retorno de `this.renderItem(this.items[i])` | Item individual via callback | **A/C** | Médio (depende do caller) | Padronizar retorno seguro ou nó DOM |
| `js/core.js` | 2320 | `openShareModal` | Dados da meta/conteúdo compartilhado (`modalHTML`) | Modal de compartilhamento | **C** | Médio (revisar escape interno de `modalHTML`) | Garantir `escapeHtml` em todos os campos da meta e migrar handlers |
| `js/core.js` | 2720 | `confirmRecurringDelete` | `cleanItemName` (passado por `sanitizeString`) | Diálogo de confirmação | **C** | Médio (`sanitizeString` sem `&amp;`) | Inserir `cleanItemName` via `textContent` |
| `js/core.js` | 2964 | `getAnticipationModal` | Valores/descrições da conta parcelada | Modal de antecipação | **C** | Médio/Alto (campos de conta/descrição) | Escapar descrição e substituir handlers inline |
| `js/core.js` | 3086 | `checkWarning` | Valores numéricos (`formatCurrency`) | Alerta HTML com números | **C** | Baixo (numérico) | Usar `textContent` nos nós numéricos |
| `js/core.js` | 3326 | `tonuConfirm` | `title`, `message` passados por `safe()` (`sanitizeString`) | Diálogo de confirmação | **C** | Baixo/Médio | Usar `createElement` + `textContent` |
| `js/core.js` | 3722 | `renderQuickCommands` | `commands` estáticos de navegação | Lista da busca rápida | **C** | Baixo (dicionário interno estático) | Manter estático / usar `escapeHtml` defensivo |
| `js/supabase.js` | 93 | `showConfigurationErrorNotice` | Parâmetro `message` | Banner de erro + `message` **sem escape** | **A/C** | Médio | Substituir por `textContent` no texto do erro |
| `js/dashboard.js` | 1371, 1373 | `_applyDashboardSummaryCards` | Contadores numéricos (`overdueCount`, `billsCount`) | Badges numéricas | **C** | Baixo | Usar `textContent` |
| `js/dashboard.js` | 1415, 1430 | `_applyDashboardSummaryCards` | `formatCurrency(billsTotal)`, `projected` | Resumo financeiro formatado | **C** | Baixo | Manter ou atualizar spans via `textContent` |
| `js/dashboard.js` | 1653 | `loadRecentTransactions` | Transações Supabase (`description`, `category`, `amount`, `id`) | Cards de lançamentos recentes | **C** | **Alto** se algum campo não passar por escape completo | Escapar todos campos textuais e atributos |
| `js/dashboard.js` | 2013 | `renderDashboardGoals` | Metas Supabase (`g.title`, `g.color`, `g.id`) | Cards preview de metas | **C** | **Alto** (título/cor vindos do DB/sync) | Escapar título/ID e validar hex da cor |
| `js/dashboard.js` | 2601 | `renderQuickActions` | Cards de ação rápida (`displayedActionCards`) | Grid de ações (contas/metas) | **C** | Médio/Alto (títulos de contas urgentes) | Escapar descrições nos sub-cards antes do `.join('')` |
| `js/dashboard.js` | 2629 | `renderFinancialScore` | Score numérico e textos de fatores | SVG + cards de score | **C** | Baixo/Médio | Validar números finitos e escapar mensagens |
| `js/dashboard.js` | 3117 | `renderCategoryBreakdown` | Nomes de categorias + valores | Lista de categorias | **C** | **Alto** (nomes de categoria criados pelo usuário) | Escapar `label` e `color` por contexto |
| `js/dashboard.js` | 3657 | `loadInsights` | Variável `html` (insights calculados + nomes de categoria/meta) | Cards de insights | **C** | **Alto** (nomes de categoria sem garantia uniforme) | Escapar nomes de categoria/descrição em toda montagem de `html` |
| `js/dashboard.js` | 4309, 4317 | `renderAIInsights` | Resposta da API IA (`/api/insights`) | Lista/erro com `_escapeAiInsightHtml` | **C** | Baixo/Médio (usa escape dedicado) | Validar `item.type` por whitelist e manter escape |
| `js/dashboard.js` | 4856, 4872 | `renderWidgets` | `activeWidgets` (`w.id`, `w.title`, `w.icon`) + `onclick` | Widgets customizáveis | **C** | Médio (`onclick` inline + `localStorage`) | Validar whitelist de widgets e remover `onclick=` |
| `js/bills.js` | 249, 252 | `populateCategoryDropdowns` | `catOptions` (`categories` DB) | `<option>` do `<select>` | **C** | **Alto** se `catOptions` não escapar `c.name`/`c.id` | Escapar ou construir `<option>` com `document.createElement` + `textContent` |
| `js/bills.js` | 262, 790 | `loadBills`, `renderBills` | Estado/labels de filtro (`emptyState`) | Empty state / loading | **C** | Baixo/Médio | Escapar termo de filtro/busca se exibido |
| `js/bills.js` | 982 | `renderBills` | Variável `html` (`bills` Supabase: `description`, `notes`, `cat`, `id`) | Lista agrupada de contas | **C** | **Médio** (usa `sanitize()`, porém `sanitize` não escapa `&amp;` e há contexto de atributo/cor `style="...${catColor}"`) | Validar cor hex (`sanitizeCssHexColor`), padronizar `escapeHtml` completo e usar `data-*` |
| `js/transactions.js` | 516 | `renderTransactions` | Filtros/mensagem vazia | Empty state com label do mês/filtro | **C** | Baixo | Escapar texto dinâmico |
| `js/transactions.js` | 647 | `renderTransactions` | Variável `html` (`transactions` Supabase: `description`, `category`, `id`) | Cards de transações | **C** | **Médio** (usa `sanitize()` local, mas mantém lacunas em `&` e atributos) | Padronizar escape contextual + `data-*` |
| `js/goals.js` | 1944 | `renderGoals` | `_renderGoalCard(g)` (`g.title`, `g.id`, `g.color`, `goalYear`) | Cards das 4 categorias de metas | **C** | **Médio** (Desktop usa `stripHTML` que **não escapa `"`/`'`** em `title="${stripHTML(g.title)}"` nem `data-goal-id`) | Substituir `stripHTML` por `escapeAttr` em atributos e `escapeHtml` no conteúdo |
| `js/goals.js` | 2185 | `populateCycleSelectOptions` | Anos inteiros (`yr`) | `<option>` de ciclos | **C** | Baixo (inteiros) | `Number.isInteger(yr)` / `Option()` |
| `js/goals.js` | 3853 | `renderGoalYieldDetails` | `rowsHtml` (aportes, datas, notas) | Tabela de rendimento CDI | **C** | Médio (verificar campos textuais de aporte/meta) | Garantir `escapeHtml` e formatação numérica estrita |
| `js/investments.js` | 322 | `onDividendTickerInput` | Quantidade numérica de cotas | Dica de carteira | **C** | Baixo | `Number()` + `textContent` |
| `js/investments.js` | 2063, 2081, 3953 | `populateProventosFilterDropdowns`, `populateLancamentosFilterDropdown` | `tickers`, `years` (DB/operações) | `<option value="${t}">${t}</option>` **sem escape** | **C** | **Alto** (ticker adulterado/importado via B3/CSV pode injetar HTML/atributos) | Usar `new Option(t, t)` (`textContent`) |
| `js/investments.js` | 2857, 2861 | `updateProventosSummary` | Totais formatados (`paidTotal`, `pendingTotal`) | Chips de resumo | **C** | Baixo | Atualizar spans via `textContent` |
| `js/investments.js` | 3055 | `updateSortIcon` | `rowsHtml` (proventos / `safeEsc`) | Tabela de proventos | **C** | Baixo/Médio (usa `safeEsc` no builder) | Padronizar `escapeHtml`/`escapeAttr` |
| `js/investments.js` | 3352, 3400, 4185 | `buildProventoCardHtml` / agrupadores | `filtered.map(buildProventoCardHtml)`, `groupsHtml` (usa `safeEsc`) | Extrato de proventos e lançamentos | **C** | Médio (`sanitizeString` sem `&amp;` e strings de `ticker`/atributos) | Migrar para escape contextual estrito |
| `js/investments.js` | 3449, 5585 | `openAllTickersDistributionModal`, `renderDividendsPieChart` | `item[0]` (ticker), percentuais | Lista/legenda de distribuição | **C** | **Alto** (`ticker` não escapado em um dos loops) | Escapar `ticker` com `escapeHtml` |
| `js/investments.js` | 3550 | `updateSummary` | `totalInvested`, `dayText` | Resumo patrimonial | **C** | Baixo | `textContent` nos valores |
| `js/investments.js` | 3706–3709 | `updateAchievementCard` | `growthHtml`, `provHtml` (números/deltas) | Cards de conquistas | **C** | Baixo | Validar números e manter escape |
| `js/investments.js` | 3806 | `renderClassCards` | `html` (classes de ativo + valores) | Cards por classe | **C** | Médio | Escapar nomes de classe e IDs |
| `js/investments.js` | 3941 | `renderTransactions` (Investimentos) | `html` (operações de compra/venda, tickers, notas) | Tabela/lista de operações | **C** | Médio/Alto (verificar escape de `ticker`/`notes`) | Aplicar `escapeHtml`/`escapeAttr` uniforme |
| `js/investments.js` | 4857 | `renderCustomPatrimonyTooltip` | `label` (mês/ano) + números | Tooltip do gráfico patrimonial | **C** | Médio (`label` interpolado sem escape) | Escapar `label` |
| `js/investments.js` | 6025 | `renderCorporateEvents` | `ev.ticker`, `evType`, fatores | Lista de eventos corporativos | **C** | **Alto** (`ev.ticker` sem escape visível no bloco) | Escapar `ev.ticker` e `ev.id` |
| `js/financial-tools.js` | 449, 741, 981, 1198, 1295, 1619 | `showBudgetModal`, `showCashFlowModal`, `showCompoundModal`, etc. | `modalHtml` (dados financeiros, categorias, simulações; alguns usam `esc()` local + `onclick=`) | 6 modais via `insertAdjacentHTML` | **C** | **Alto** (múltiplos `onclick=` inline dentro do HTML gerado e escape incompleto em atributos/estilos) | Escapar todos dados por contexto, eliminar `onclick=` e usar `addEventListener` |
| `js/financial-tools.js` | 2145, 2147, 2149 | `updatePreview` | `curr`, `total`, `remaining` (inteiros) | Preview de parcelas | **C** | Baixo | `Number.isInteger` + `textContent` |
| `js/notifications.js` | 594, 681, 1407 | `renderNotificationList`, `showPremiumNotificationBanner`, `loadNotificationHistory` | Notificações (`notification_log` DB, push payloads, vencimentos) | Lista, banner e histórico (594 e 1407 usam `sanitizeString`; 681 **não escapa `notif.type`/`icon`**) | **C** | Médio/Alto (`notif.url`, atributos `data-*`, fallback sem escape) | Escapar **100%** dos campos, validar URL `safeUrl` e remover fallback sem escape |
| `js/notifications.js` | 576 | `renderNotificationList` | `activeFilter` | Empty state | **C** | Baixo | Ternário estático (seguro) |
| `js/reports/ir-report.js` | 757, 770, 779, 809, 864 | `openIrReportModal`, `renderReportForYear` | Ano selecionado + `positions` / `dividends` / `ticker` | Relatório de Imposto de Renda + `onclick=` inline | **C** | **Alto** (`ticker` e atributos interpolados sem escape + `8` handlers inline no HTML gerado) | Escapar `ticker` e campos de ativo; migrar botões para `addEventListener` |
| `js/settings.js` | 93 | `renderSecurityStatusUI` | Status booleano/data de rotação de chaves | Badge de segurança | **C** | Baixo | Usar `textContent` |
| `js/settings.js` | 715 | `loadProfile` | `avatarUrl` (Supabase `user_metadata` / OAuth / `localStorage`) | `<img src="${avatarUrl}">` **sem escape** | **C** | **Alto** (XSS por atributo `"` ou `javascript:`/`onerror`) | Criar `<img>` com `document.createElement` e validar protocolo da URL |
| `js/settings.js` | 1258, 1436 | `showReportModal`, `showEmailSettings` | Estado UI / preferências de usuário (`email` etc.) | Modais HTML | **C** | Médio (revisar escape de `email` e remover `onclick=`) | Escapar `email` e usar `addEventListener` |
| `js/settings.js` | 1819 | `renderSettingsBudgetListHtml` | Categorias (`cat.name`, `cat.id`, `cat.color`, `monthly_budgets`) | Lista de limites de orçamento por categoria | **C** | **Alto** (nome/cor de categoria do DB interpolados no template) | Escapar `cat.name`, `cat.id` e validar hex de `cat.color` |
| `js/mobile/dashboard.js` | 1172 | `renderHeroBalance` | Valores numéricos + estado privacidade | Hero Card Aurora | **C** | Baixo | Atualizar valores por `textContent` |
| `js/mobile/dashboard.js` | 1375 | `renderCategoryChart` | Nomes de categoria + valores (`safeName` usado parcialmente) | Card gráfico categorias | **C** | Médio (garantir escape uniforme em todos os rótulos) | Padronizar `escapeHtml` |
| `js/mobile/dashboard.js` | 1778 | `renderQuickActions` | Descrições de contas urgentes e top categoria (usa `sanitizeString`) | Card "O Que Fazer Hoje?" | **C** | Baixo/Médio | Garantir escape completo + `addEventListener` |
| `js/mobile/dashboard.js` | 2356 | `renderMobileGoals` | Metas Supabase (`g.title`, `g.id`, `g.color`) | Carrossel de metas | **C** | **Alto** (`g.title` sem escape confirmado no trecho) | Escapar `g.title`, `g.id` e hex da cor |
| `js/mobile/dashboard.js` | 2405 | `renderTransactions` | Transações (`safeDesc` escapado; verificar categoria e `id`) | Últimas transações mobile | **C** | Médio (`category.name` e `onclick=` inline) | Escapar categoria e usar `data-*` + delegação |
| `js/mobile/dashboard.js` | 2509 | `populateCategoryOptions` | Categorias (`safeId` escapado, verificar `c.name`) | `<option>` | **C** | Médio | Usar `new Option(c.name, c.id)` |
| `js/mobile/dashboard.js` | 2738, 2744 | `renderAIInsights` | API `/api/insights` com `_escapeMobileAiInsightHtml` | Insights IA mobile | **C** | Baixo/Médio | Validar `item.type` por whitelist |
| `js/mobile/ui.js` | 787 | `renderCommands` | Input de busca `q` (`q.replace(/</g, '&lt;')` **incompleto**) | Mensagem de comando não encontrado | **C** | Médio (não escapa `>`/`"`/`&`) | Usar `textContent` para o termo `q` |
| `js/mobile/ui.js` | 795 | `renderCommands` | Dicionário interno `cmd` (`color`, `icon`, `label`) | Item do Command Palette | **C** | Baixo (fonte interna) | Escapar defensivamente ou criar nós DOM |
| `pages/goals.html` | 1159, 1191, 1514, 1663, 1666, 1673, 1742, 1750 | `renderSidePanels`, `populateSimGoalOptions`, `openAllConquestsModal`, `openAllMovementsModal` | Metas e movimentações (`esc(m.goalId)`, `g.title`, valores) | Painéis laterais e modais | **C** | Médio (verificar se todos os campos de `g.title` usam `esc()` e remover concatenações inseguras) | Usar `esc()` em 100% dos textos/atributos ou nós DOM |
| `pages/mobile/bills.html` | 642, 647 | `loadCategories` | Categorias Supabase (`c.name`, `c.id`) | `<option>` **sem escape** | **C** | **Alto** (XSS armazenado via nome de categoria) | Usar `new Option(c.name, c.id)` |
| `pages/mobile/bills.html` | 964 | `renderBills` | `label` de filtro | Empty state | **C** | Baixo/Médio | Escapar `label` |
| `pages/mobile/bills.html` | 1013 | `renderBills` | `bills` (`safeDesc`, `escapeBillHtml`, mas **injeta `'${b.id}'` em `onclick=` e `cleanCatName`/`color`**) | Cards de contas mobile | **C** | **Alto** (contexto JS dentro de `onclick="` + `color` em `style`) | Remover todos `onclick=`, escapar categoria e validar hex |
| `pages/mobile/goals.html` | 1602, 3209 | `updateMobileTemporalHeader`, `populateMobileCycleSelectOptions` | `currentCycleYear`, `years` (inteiros) | Header e `<option>` | **C** | Baixo | `Number.isInteger` + `textContent`/`Option()` |
| `pages/mobile/goals.html` | 3009 | `renderGoals` -> `_renderGoalCard` | Metas (`g.title`, `g.id`, `g.color`) | Cards mobile **COM `${g.title}` SEM ESCAPE** (`2695`) e `onclick="...('${g.id}')"` | **C** | **CRÍTICO/ALTO** (XSS armazenado direto em `<h3>${g.title}</h3>` e contexto JS) | Escapar 100% dos campos com `escapeHtml`/`escapeAttr` e migrar todos `onclick=` para `addEventListener` |
| `pages/mobile/goals.html` | 3884 | `showToast` | Parâmetro `msg` (erros, títulos) | Toast HTML com `${msg}` **sem escape** | **A/C** | **Alto** | Substituir texto por `textContent` |
| `pages/mobile/investments.html` | 2194, 2195, 3118 | `updateMobileAchievementCard`, `renderMobileProventosMatrix` | Indicadores/matriz de proventos | Cards e matriz | **C** | Médio (revisar campos textuais) | Escapar textos e formatar números |
| `pages/mobile/investments.html` | 3181, 3425, 3591 | `renderPositions`, `renderOperations` | `pos.ticker`, `pos.asset_class`, operações **sem escape** | Cards de carteira e operações | **C** | **Alto** (ticker/nota sem escape + `onclick=`) | Escapar ticker/classe/ID e remover `onclick=` |
| `pages/mobile/investments.html` | 3488, 3938, 3940 | `renderDividends`, `updateDivDateStatusHint` | `msg`, `formatDate(val)` | Empty state e hint de data | **C** | Médio (`msg` sem escape em 3488) | Escapar `msg` ou usar `textContent` |
| `pages/mobile/investments.html` | 4379 | `renderCorporateEventsList` | `ev.ticker`, `evType`, `safeEvId` **sem escape** | Lista de eventos corporativos | **C** | **Alto** | Escapar `ev.ticker` e usar `data-id` |
| `pages/mobile/settings.html` | 851, 855, 892, 897 | `loadMobileAvatar`, `handleMobileAvatarSelect` | `storedAvatar`, `compressedDataUrl` (`localStorage`) | `<img src="${storedAvatar}">` **sem escape/validação** | **C** | **Alto** (XSS por atributo `"` / URL) | Criar `<img>` via DOM e validar prefixo `https://` ou `data:image/` |
| `pages/mobile/settings.html` | 1167 | `loadMobileCategoriesAndBudgets` | `c.name`, `c.id`, `c.color` **sem escape** | Lista de orçamento mobile | **C** | **Alto** (nome e cor de categoria sem escape) | Escapar `c.name`/`c.id` e validar hex |
| `pages/mobile/settings.html` | 1385 | `renderMobileSecurityUI` | `is2FA` + `onchange="..."` inline | Switch 2FA | **C** | Baixo/Médio (`onchange` inline) | Migrar listener para JS externo |
| `pages/mobile/transactions.html` | 456, 976 | `populateCategoryFilterOptions`, `populateCategoryOptions` | `c.name`, `c.id` **sem escape** | `<option>` | **C** | **Alto** (XSS armazenado via categoria) | Usar `new Option(c.name, c.id)` |
| `pages/mobile/transactions.html` | 779 | `renderTransactions` | Variável `html` (`safeDesc` escapado, mas categoria e `onclick=` não) | Lista de transações mobile | **C** | **Alto** | Escapar categoria/cor e eliminar `onclick=` |

---

### 5.4 Inventário Completo de Sinks Classe B (HTML Estático Legítimo)

Todas as **193 ocorrências Classe B em produção** (e 37 em arquivo legado) têm risco **Baixo** e recomendação **Manter** (desde que, onde há botão com estado salvo `originalHtml`, o markup inicial permaneça estático e sem handlers inline):

1. **`index-mobile.html` [1]:** `111` (`outerHTML='💰'` fallback estático — migrar `onerror=` inline para `addEventListener('error')` na Fase 1.1).
2. **`index.html` [6]:** `2733` (`clearErr` — limpar `''`), `3365`, `3428`, `3440`, `3444` (`restoreBtn` — `originalHtml`), `3604` (`showIframeBioModal` — modal estático via `insertAdjacentHTML`).
3. **`js/auth.js` [5]:** `337`, `429`, `476`, `553`, `565` (estados de loading e restauração `originalText` de botões).
4. **`js/bills.js` [3]:** `332` (`loadBills` reset), `1130`, `1156` (`openBillModal` rótulos estáticos).
5. **`js/core.js` [17]:** `1052`, `1058`, `1111` (`_buildLogoutOverlayElement`), `1690`, `1697` (`setLoading`/`showLoading`), `1975`, `1991`, `2001` (`initNetworkStatusWatcher`), `2050` (`emptyRenderer` estático), `2064`, `2130`, `2139` (`VirtualList` empty/reset), `3520` (`renderTableSkeleton` HTML estático), `3650` (`onclick` limpa resultado), `3709` (`renderQuickCommands` empty estático). *(Nota: `js/core.js:652` e `js/dashboard.js:125` são leituras `return temp.innerHTML;` da função de escape, não escritas).*
6. **`js/dashboard.js` [28]:** `817` (`updateBalanceVisibilityUI` restaura `el.dataset.realHtml`), `1013` (`_renderMonthYearGrid` reset), `1376`, `1418`, `1433`, `1435` (placeholders estáticos), `1602`, `1643`, `1700` (`loadRecentTransactions` skeletons/empty), `2000` (`renderDashboardGoals` empty), `2612`, `2806` (skeletons/empty estáticos), `3110` (empty estático), `3580`, `3596`, `3661` (`loadInsights` empty/loading), `4544` (`loadAIInsights` loading), `4885, 4902, 4919, 4936, 4953, 4970, 4982, 4990, 4994, 4999, 5003` (`initWidget` widgets/reset estáticos).
7. **`js/financial-tools.js` [2]:** `1681`, `1733` (estados estáticos de modais financeiros).
8. **`js/goals.js` [16]:** `716`, `746` (`updateTemporalHeader` títulos estáticos), `1160` (empty/loading), `1940` (`_emptyStateHtml()`), `2018`, `2026`, `2034` (`selectModalGoalType` labels estáticos), `2441`, `2610`, `2648`, `2726`, `2870`, `2951`, `3010`, `3035` (`originalText`/loading/empty), `3772` (empty estático).
9. **`js/investments.js` [33]:** `293`, `359`, `392` (labels estáticos de modal), `797`, `815`, `822`, `829`, `836`, `843`, `926`, `941`, `960`, `969`, `978`, `987`, `1003`, `1140` (`originalText` + spinners), `2135` (`updateDemoUIState` botão demo estático), `2630` (skeleton shimmer concatenado estático), `2969`, `3177`, `3190`, `3444`, `3846`, `3859`, `4035`, `4051`, `5583`, `5795`, `5810`, `5861`, `5958`, `6007` (loading/empty/reset estáticos).
10. **`js/mobile/dashboard.js` [9]:** `1074`, `1077`, `1080` (banners offline estáticos), `1252`, `2304`, `2323`, `2382`, `2395`, `2989` (loading/empty estáticos).
11. **`js/mobile/ui.js` [3]:** `227` (`setupPullToRefresh` pill estático), `741` (`openCommandPalette` estrutura estática do modal), `785` (reset `''`).
12. **`js/notifications.js` [4]:** `197`, `1324`, `1361`, `1454` (dropdown/loading/empty estáticos).
13. **`js/post-login-transition.js` [4]:** `212`, `218`, `262`, `274` (ícones fallback e reset — todo conteúdo dinâmico já usa `textContent`).
14. **`js/security.js` [1]:** `820` (`renderPinLockModal` — modal estático de teclado PIN).
15. **`js/settings.js` [29]:** `80`, `84`, `147`, `150`, `161`, `177`, `178`, `183`, `294–316` (7 linhas de status biométrico estático), `388` (`showIframeBiometricsHelp` modal estático), `459`, `462`, `465`, `1037`, `1065`, `1125`, `1174`, `1315`, `1418`, `1665`, `1733` (`pills.join('')` — verificar origem dos badges numéricos), `1810`, `1944`, `1996`.
16. **`js/transactions.js` [4]:** `264`, `275`, `290`, `373` (reset/skeletons estáticos).
17. **`pages/goals.html` [8]:** `1154`, `1187` (estados vazios dos painéis), `1612`, `1622` (simulador estático), `1671`, `1748` (resets/vazios estáticos).
18. **`pages/mobile/bills.html` [3]:** `659`, `714`, `769` (loading/botão filtro estático).
19. **`pages/mobile/goals.html` [4]:** `1581`, `3005` (`_emptyStateHtml()`), `4167`, `4252` (headers/empty estáticos).
20. **`pages/mobile/investments.html` [4]:** `3064`, `3153`, `3329`, `4365` (loading/empty estáticos).
21. **`pages/mobile/settings.html` [11]:** `987`, `1025`, `1135`, `1163`, `1191`, `1349`, `1356`, `1359`, `1366`, `1381`, `1487` (`showMobileIframeBioNotice` modal estático).
22. **`pages/mobile/transactions.html` [2]:** `537`, `658` (loading/empty estáticos).
23. **`pages/onboarding.html` [1]:** `387` (`<i class="fas fa-check"></i>`).
24. **Arquivo legado `pages/preview-pwa.html` [37]:** linhas `4046, 4054, 4112, 4113, 4259, 4349, 4355, 4381, 4440, 4444, 4511, 4587, 4607, 4773, 4795, 4807, 4839, 4951, 4977, 4981, 5003, 5039, 5044, 5130, 5151, 5208, 5253, 5287, 5316, 5320, 5341, 5461, 5494, 5522, 5532, 5543, 5549` (candidato à remoção ou isolamento na Fase 3).

### 5.5 Eventos Inline (`on*=`), Scripts Inline, CSP e Selo E2E

- **Eventos inline (`on*=`):** **335 ocorrências** identificadas no total:
  - HTML Mobile: `pages/mobile/investments.html` (**65**), `pages/mobile/goals.html` (**64**), `pages/mobile/settings.html` (**64**), `pages/mobile/transactions.html` (**33**), `pages/mobile/bills.html` (**28**), `pages/mobile/dashboard.html` (**16**).
  - HTML Raiz/Desktop: `index.html` (**20**), `pages/dashboard.html` (**18**), `index-mobile.html` (**2**), `pages/onboarding.html` (**2**). *(Subpáginas Desktop `bills.html`, `goals.html`, `investments.html`, `settings.html`, `transactions.html` já têm **0** eventos inline!)*
  - Strings JS geradas dinamicamente: `js/financial-tools.js` (**17**), `js/reports/ir-report.js` (**8**), `js/security.js` (**5**), `js/mobile/dashboard.js` (**4**), `js/core.js` (**3**), `js/dashboard.js` (**2**). *(Observação: o grep estrito em HTML contou algumas tags com atributos `on*` extras totalizando 335; a variação entre regex de atributo único vs múltiplo confirma ~300+ handlers a migrar).*
- **Scripts `<script>` inline:** presentes em **17 arquivos HTML** (destaque crítico para blocos gigantes em `pages/mobile/goals.html` [3295L], `pages/mobile/investments.html` [3264L], `pages/mobile/bills.html` [1317L], `index.html` [1119L], `pages/mobile/settings.html` [1018L], `pages/goals.html` [992L], `pages/mobile/transactions.html` [975L], além dos blocos menores de bootstrap/tema).
- **CSP atual:**
  - `security-headers.js` (usado pelo `server.js` em preview/container) define `scriptSrc` e `styleSrc` com **`'unsafe-inline'` + `'nonce-...'`**. Em navegadores modernos (CSP Level 2+), a presença de `'nonce-...'` faz o navegador **ignorar `'unsafe-inline'`** para `<script>` (embora atributos `onclick=` continuem bloqueados quando não há `'unsafe-hashes'`), além de `unsafe-inline` comprometer a conformidade na hospedagem Node.
  - Em páginas estáticas (GitHub Pages): apenas `pages/404.html:7-8` possui `<meta http-equiv="Content-Security-Policy">`, porém com política totalmente permissiva (`'unsafe-inline' 'unsafe-eval' https:`). As demais **17 páginas HTML não possuem meta CSP**.
  - Origens externas mapeadas para compor a CSP na Fase 1: `https://rbtxrbacdpenbslqcbbl.supabase.co` (+ `wss://`), `https://brapi.dev`, `https://query1.finance.yahoo.com`, `https://query2.finance.yahoo.com`, `https://cdn.jsdelivr.net`, `https://cdnjs.cloudflare.com`, `https://fonts.googleapis.com`, `https://fonts.gstatic.com`, `https://use.typekit.net` (além de `cdn.skypack.dev` no `security-headers.js`).
- **Selo de Segurança E2E e Criptografia Local (`js/security.js`):**
  - `index.html:2316`: exibe `"Criptografia Ponta a Ponta"` sem existência de E2EE real.
  - `js/post-login-transition.js:18`: exibe `"Metas e patrimônio sincronizados com criptografia de ponta a ponta."`.
  - `js/security.js:39`: `TonuCryptoManager.getOrCreateKey()` deriva chave AES-GCM a partir da string literal hardcoded `'TonuControle-Secure-Vault-Key'` com salt em `localStorage` (ofuscação local em repouso, não criptografia ponta a ponta), e PIN é salvo em `localStorage` (`tonu_security_pin`).

---

## 6. Verificação de Backup, IndexedDB, Service Worker e Sync Offline

### 6.1 Exportação e Restauração de Backup (Desktop + Mobile)

| Aspecto | Desktop (`js/financial-tools.js` — `TonuBackupManager`) | Mobile (`pages/mobile/settings.html:1539-1634`) | Impacto / Classificação |
| :--- | :--- | :--- | :--- |
| Consulta tabela inexistente **`bills`** | Sim (`exportFullJsonBackup` faz `.from('bills').select('*')` e `restoreFromJson` faz `.from('bills').insert(...)`) | Sim (`exportDataJson` e `triggerRestoreBackup` fazem `.from('bills')`) | **FALHA PREEXISTENTE GRAVE:** contas residem em `transactions` (`is_bill = true`), não existe tabela `bills` |
| Tabelas financeiras omitidas na exportação/restauração | Exporta apenas `transactions`, `bills`, `goals`, `categories`, `investments`; **omite `dividends`, `corporate_events`, `goal_deposits`, `goal_withdrawals`, `goal_withdrawal_allocations`, `monthly_budgets`, `portfolio_snapshots`** | Exporta apenas `transactions`, `bills`, `goals`; **omite `categories`, `investments`, `dividends`, `corporate_events`, `goal_*`, `monthly_budgets`** | **PERDA DE DADOS** ao restaurar conta completa |
| Compatibilidade com Metas V3 | `restoreFromJson` tenta `.from('goals').insert(goals)` diretamente mantendo `current_amount` | `triggerRestoreBackup` também faz `.from('goals').insert(goals)` direto | **QUEBRA NA V3:** trigger `enforce_goal_write_integrity` bloqueia inserção/alteração direta de `current_amount > 0` em `goals` fora das RPCs |
| Tratamento de erros, UX e duplicação | Não checa `{ error }` em todos os `.insert()`; usa `window.confirm()` (proibido em iframe/padrão TonuConfirm); não deduplica | Não checa `{ error }` em nenhum `.insert()`; restaura `data.budgets` apenas em `localStorage`, ignorando `monthly_budgets` | Pode declarar "restaurado com sucesso" mesmo após falha silenciosa ou duplicar lançamentos |

### 6.2 IndexedDB, Service Worker e Fila Offline (`js/sync.js`, `sw.js`, `js/sw-register.js`)

- **IndexedDB (`TonuControlePWA_DB` v1 em `js/sync.js`):**
  - Stores: `sync_queue`, `shared_target_data`, `offline_entity_cache`.
  - O `sw.js` **não apaga o IndexedDB** durante o evento `activate` (limpa apenas caches da Cache Storage API diferentes de `CACHE_NAME`), preservando dados locais e fila pendente entre atualizações de PWA.
- **Divergência crítica de versões (4 valores distintos):**
  - `sw.js`: `'tonucontrole-v3.2.38'`
  - `package.json`: `'3.0.4'`
  - `README.md`: `'2.9.0'`
  - `scripts/build.js` e `server.js` (`/api/health`): `'2.1.0'`
- **Falhas identificadas no `sw.js` e `js/sw-register.js`:**
  1. **Assets essenciais fora do precache (`RELATIVE_ASSETS` em `sw.js`):** faltam `./css/desktop-redesign.css`, `./css/goals-redesign.css`, `./css/bills-redesign.css`, `./css/settings-redesign.css`, `./css/transactions-redesign.css`, `./js/pagination.js`, `./js/migrations/recompute-positions.js`, `./pages/onboarding.html` e `./pages/404.html`. Se o usuário estiver offline ou em atualização interrompida, páginas Desktop redesenhadas ficam sem CSS!
  2. **`skipWaiting()` agressivo em `sw-register.js`:** força ativação imediata enquanto a aba ainda executa HTML/JS antigos em memória, podendo causar dessincronização de contrato entre script em memória e assets novos no cache.
  3. **Build copiando arquivos internos (`scripts/build.js`):** copia `pages/Tabelas sql/` e previews HTML para `dist/pages/`.
- **Falhas na fila de sincronização e conflitos (`js/sync.js`):**
  1. **Perda silenciosa após 3 tentativas em entidades não-Meta:** enquanto ações `GOAL_*` marcam `status = 'failed_definitive'` com notificação/painel, ações de `transactions`/`bills`/`investments` são removidas silenciosamente quando `retries >= 3` sem fila de erro visível ao usuário.
  2. **Ausência de resolução de conflito (LWW cego / sobrescrita direta):** `UPDATE_*` envia patch direto ao Supabase sem checar `version`, `updated_at` ou exclusão prévia (`deleted_at` / registro inexistente).
  3. **Exclusão vs. Edição concorrente (dois aparelhos):** se Aparelho B exclui online e Aparelho A edita offline e reconecta depois, o `UPDATE` offline falha silenciosamente (0 linhas) ou perde alterações sem política explícita nem log auditável — exatamente o ponto que exigirá o ADR (`docs/auditoria/adr-sync.md`) e decisão antes de codificar a Fase 2.3.

---

## 7. Métricas Auxiliares e Achados Complementares (Fases 2–9)

| Indicador / Área | Levantamento Exato na Fase 0 | Observação para Próximas Fases |
| :--- | :--- | :--- |
| **`!important` em `css/`** | **2.581 ocorrências** em 18 arquivos (`dark-theme.css` 537, `theme.css` 290, `investments.css` 266, `sidebar-patch.css` 260, `mobile.css` 200, `bills-redesign.css` 184, `transactions-redesign.css` 156, `dashboard.css` 128, `goals-redesign.css` 107, `settings-redesign.css` 104, `desktop-redesign.css` 78, `bills.css` 70, `transactions.css` 64, `design-system.css` 63, `notifications.css` 52, `sync-status.css` 10, `settings.css` 7, `post-login-transition.css` 5) | Redução incremental por componente na Fase 4 (sem substituição em massa) |
| **`parseFloat` em `js/`** | **99 ocorrências** em 13 arquivos (`investments.js` 29, `mobile/dashboard.js` 13, `financial-tools.js` 12, `core.js` 10, `goals.js` 10, `transactions.js` 8, `bills.js` 5, `settings.js` 5, `dashboard.js` 3, `recompute-positions.js` 1, `mobile/ui.js` 1, `notifications.js` 1, `ir-report.js` 1) | Fase 2.1 atuará primeiro em cálculos monetários de Dashboard, Transações, Contas e Indicadores com aritmética em centavos inteiros |
| **Limpeza (Fase 3)** | `public/assets/aistudio/`: **32 MB / 93 arquivos** (0 referências ativas no código); `pages/preview-dashboard.html`, `pages/preview-pwa.html` e `image_1b3063ca.jpg` (0 referências em telas ativas); `pages/Tabelas sql/`: referenciado por `scripts/homologate-goals-v3.sql`, `scripts/homologate-goals-v3.sh` e `tests/homolog-sql-negative-assertions.test.js` | Remover/reorganizar somente após checar referências de `scripts/` e `tests/` e atualizar caminhos sem quebrar scripts |
| **Login & Device Router (Fase 7)** | `index.html:3152-3197` (progresso falso `Detectando dispositivo...` / `Carregando módulos...`), `index.html:2557-2565` (seletor Auto/Mobile/PC na tela de login), `js/device-router.js:14-19` e `index.html:2884-2895` (detecção frágil para iPad/notebooks touch/redimensionamento) | Migrar seletor para Configurações e corrigir heurística mantendo override manual |
| **Pagamento em lote (Fase 8)** | `js/bills.js:1760-1780` já possui antecipação/quitação em lote com fila offline e update em lote | Reutilizar na Fase 8.1 sem duplicar função |

---

## 8. Riscos, Dependências e Regressões Preexistentes

### Regressões e Falhas Preexistentes Registradas
1. **HTTP 403 em `notification_log` em produção (`permission denied for table notification_log`):** falta `GRANT SELECT, UPDATE, DELETE TO authenticated` em `migrations/notification_log.sql`.
2. **`TonuBackupManager` e Backup Mobile consultando tabela inexistente `bills` e quebrando em Metas V3:** precisa de correção integral antes de qualquer uso real de backup/restauração.
3. **Edge Function `send-push` totalmente aberta com `service_role` e `CORS: *`:** risco imediato de abuso/alteração de preferências de terceiros e push não autorizado.
4. **Edge Function `sync-quotes` aberta sem auth/segredo:** expõe cota BRAPI.
5. **`server.js` (`extractBearerUser` + `fetchUserFinancialSummary`):** sem verificação criptográfica do JWT; se `SUPABASE_SERVICE_ROLE_KEY` existir no ambiente, permite acesso cruzado de dados entre usuários.
6. **Tabelas `user_stats` (sem RLS) e `portfolio_snapshots` (`UPDATE` sem `WITH CHECK`):** risco de violação de isolamento no banco se aplicadas tal como nos `.sql` locais.
7. **`sw.js` sem `*-redesign.css` e `js/pagination.js` no precache + 4 versões conflitantes.**
8. **XSS potencial nos templates sem escape completo (destaque: `pages/mobile/goals.html`, `pages/mobile/investments.html`, `pages/mobile/bills.html`, `pages/mobile/transactions.html`, `pages/mobile/settings.html`, avatares `<img src>`, `showToast` em `js/core.js`, `js/reports/ir-report.js`).**
9. **Perda silenciosa na fila de sincronização offline para entidades não-Meta após 3 retries** (`js/sync.js`).

### Dependências Entre Fases
- **Fase 1** depende da resolução prévia de testes de segurança críticos (`auth-edge-security`, `csp-strict`, `xss-dom`) e decisão de não aplicar DDL/RLS remoto sem autorização.
- **Fase 2.3** está estritamente bloqueada até criação e aprovação do ADR `docs/auditoria/adr-sync.md` (incluindo decisão explícita de exclusão vs edição concorrente e confirmação se exige coluna/schema).
- **Fases 4 a 8** dependem de harness de captura/teste visual com Chromium + conta de teste em homologação para validar as 9 resoluções, temas claro/escuro e gate de acessibilidade.
- **Fase 9.6 (`accounts`/transferências)** exige branch isolada, modelo de dados completo e autorização explícita antes de qualquer migração.

---

## 9. Lista de Arquivos que Exigem Atenção nas Próximas Fases

- **Fase 1 (Segurança Crítica):**
  - `security-headers.js`, `server.js` (validação criptográfica de JWT + remoção de `'unsafe-inline'` com nonce real nos HTMLs)
  - `supabase/functions/send-push/index.ts`, `supabase/functions/sync-quotes/index.ts`, `supabase/functions/get-cdi/index.ts`
  - `pages/Tabelas sql/user_stats.sql`, `pages/Tabelas sql/portfolio_snapshots.sql`, `migrations/push_subscriptions.sql`, `migrations/notification_log.sql`, `tests/rls-verification.sql`
  - `index.html`, `index-mobile.html`, `pages/dashboard.html`, `pages/404.html`, `pages/onboarding.html`, `pages/mobile/*.html` (remoção de ~335 eventos inline, externalização de scripts inline legítimos / hashes SHA-256, `<meta CSP>` compatível com GitHub Pages, correção do selo E2E em `index.html:2316` e `js/post-login-transition.js:18`)
  - `js/security.js`, `js/core.js`, `js/supabase.js`, `js/dashboard.js`, `js/bills.js`, `js/transactions.js`, `js/goals.js`, `js/investments.js`, `js/financial-tools.js`, `js/notifications.js`, `js/settings.js`, `js/reports/ir-report.js`, `js/mobile/dashboard.js`, `js/mobile/ui.js` (XSS contextual + `safeUrl` + `sanitizeCssHexColor`)
- **Fase 2 (Integridade & Confiabilidade):**
  - `js/core.js`, `js/dashboard.js`, `js/transactions.js`, `js/bills.js`, `js/investments.js`, `js/mobile/dashboard.js`, `pages/mobile/*.html` (centavos inteiros)
  - `package.json`, `README.md`, `sw.js`, `js/sw-register.js`, `scripts/build.js` (versão única, precache completo e update seguro preservando IndexedDB)
  - `js/sync.js`, `docs/auditoria/adr-sync.md` (conflitos, dead-letter global e decisão exclusão vs edição)
  - `js/financial-tools.js`, `pages/mobile/settings.html` (backup completo e compatível com Metas V3)
- **Fase 3 (Limpeza do Repositório):**
  - `public/assets/aistudio/` (32 MB / 93 arquivos), `pages/preview-dashboard.html`, `pages/preview-pwa.html`, `image_1b3063ca.jpg`, `pages/Tabelas sql/*`, `scripts/build.js`, `scripts/homologate-goals-v3.*`, `tests/homolog-sql-negative-assertions.test.js`
- **Fase 4 (Design System):**
  - `css/design-system.css`, `css/theme.css`, `css/dark-theme.css`, `css/mobile.css`, `css/desktop-redesign.css`, `css/*-redesign.css`, `css/*.css` (azul primário unificado + tokens + redução gradual dos 2.581 `!important` + variáveis nos gráficos)
- **Fases 5 a 8 (Dashboard, Mobile Nav, Login/Router, Contas/Transações/Configurações):**
  - `pages/dashboard.html`, `js/dashboard.js`, `pages/mobile/dashboard.html`, `js/mobile/dashboard.js`, `js/mobile/ui.js`
  - `pages/mobile/*.html` (bottom-nav 5 destinos + header 4 ações + card Proventos)
  - `index.html`, `index-mobile.html`, `js/auth.js`, `js/device-router.js`
  - `pages/bills.html`, `js/bills.js`, `pages/transactions.html`, `js/transactions.js`, `pages/settings.html`, `js/settings.js`, `pages/mobile/{bills,transactions,settings}.html`
- **Fase 9 (Arquitetura & Planejamento):**
  - `js/core.js` (ou módulo puro compartilhado não protegido), `pages/Tabelas sql/monthly_budgets.sql`, telas Desktop/Mobile de orçamento/projeção/calendário, e branch isolada para `accounts` (Fase 9.6).

---

## 10. Plano de Execução Atualizado (Com Gates Obrigatórios)

1. **Fase 0 (Concluída — Aguardando Avaliação):** Entrega de `docs/auditoria/fase0-verificacoes.md` e relatório transparente; nenhuma edição produtiva executada.
2. **Fase 1 (Segurança Crítica):**
   - Criar testes de segurança obrigatórios (`auth-edge-security`, `csp-strict`, `xss-dom`) antes/junto das correções;
   - Corrigir verificação de JWT em `server.js` e auth JWT/CORS em `send-push`, `sync-quotes`, `get-cdi`; preparar SQL corretivo aditivo (sem aplicar em produção sem autorização) para `user_stats`, `portfolio_snapshots`, `push_subscriptions` e `notification_log`;
   - Remover eventos inline, externalizar scripts inline / aplicar hashes + `<meta CSP>` compatível com GitHub Pages e remover `'unsafe-inline'` do `script-src` no `security-headers.js`;
   - Corrigir XSS contextual nos 130 sinks Classes A/C e ajustar selo E2E;
   - Gate de saída: `npm test`, novos testes de segurança e geração de `docs/auditoria/fase1.md`.
3. **Fase 2 (Integridade & Confiabilidade):**
   - **2.1:** Implementar aritmética em centavos inteiros nos cálculos aplicáveis + `tests/money-cents.test.js` + suíte regressão de Investimentos/Metas;
   - **2.2:** Fonte única de versão no build + completar `RELATIVE_ASSETS` no `sw.js` + `sw-register.js` seguro;
   - **2.3:** Produzir `docs/auditoria/adr-sync.md` e **parar no gate de aprovação** antes de modificar `js/sync.js` (especialmente caso exija coluna `version`/`deleted_at`); corrigir backup Desktop/Mobile em paralelo controlado com testes.
4. **Fase 3 (Limpeza):** Remover `public/assets/aistudio/` e previews somente após validar referências de build e testes.
5. **Fases 4 a 8 (Design System & Evolução Visual/UX):** Instalar ambiente headless Chromium para capturas reais de regressão nos 2 temas e 9 resoluções; executar em ordem estrita `4 → 5 → 6 → 7 → 8` respeitando preservação integral dos módulos protegidos (`investments.js`, `goals.js`, `sync.js`, gráficos protegidos) e checklists de acessibilidade.
6. **Fase 9 (Planejamento):** Extração de cálculos não protegidos para módulos puros, projeções, calendário, `monthly_budgets`, comparação mensal; **Fase 9.6 (`accounts` e transferências)** somente em branch separada com modelo, migração e rollback aprovados antes de aplicar qualquer SQL.
