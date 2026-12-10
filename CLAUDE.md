# PERSONTASK — briefing do projeto

App de **gestão de tarefas e pessoas por responsabilidade** (estilo Trello/Monday), pensado para ser comercializado (identidade própria, sem imitar terceiros). Interface em **PT/EN/ES**, PWA instalável.

## Stack
- **Frontend:** React + TypeScript + Vite + Tailwind CSS.
- **Backend (BaaS):** Supabase — Postgres, Auth (e-mail/senha + Google), Storage, RLS.
- **E-mails transacionais:** Supabase Edge Functions (Deno) + Resend.
- **i18n:** i18next (`src/i18n/locales/{pt,en,es}.json`).

## Terminologia (UI e banco)
**Espaço** = workspace · **Painel** = board · **Coluna** = column · **Item** = card/tarefa.

## Rodar localmente (Windows)
Node.js fica em `C:\Program Files\nodejs` mas às vezes não está no PATH do shell — prefixe:
```bash
export PATH="/c/Program Files/nodejs:$PATH"   # Git Bash
npm install
npm run dev        # http://localhost:5173  (ou clique 2x em iniciar-app.cmd)
npm run typecheck  # tsc --noEmit
npm run build      # tsc --noEmit + vite build
```
Requer `.env` (ver `.env.example`) com `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_APP_URL`. O `.env` é gitignored.

## Supabase
- Projeto do usuário: ref `wogilvheyciprqqkprol`.
- **Schema/RLS/Storage:** `supabase/schema.sql` (idempotente — rode no SQL Editor).
- **Edge Functions:** `supabase/functions/*` — 3 gatilhos de e-mail (item atribuído, vencimento via cron, menção) + convite + recebimento de e-mail no card (`inbound-email`, `inbound-decide` — ver "E-mail que entra no card"). Deploy: `npx supabase functions deploy <nomes> --project-ref <ref> --no-verify-jwt`. Secrets: `RESEND_API_KEY`, `EMAIL_FROM`, `APP_URL` (+ `RESEND_WEBHOOK_SECRET` e, se preciso, `RESEND_INBOUND_KEY` para o recebimento).
- **Cron** do vencimento: `supabase/cron.sql` (pg_cron + pg_net).
- Login do Supabase CLI fica no Windows Credential Manager (invisível ao shell Bash) — deploy roda no terminal do usuário.

## Estrutura
```
src/
  components/   Logo, Avatar, Modal, ProfileMenu, ThemeToggle, LanguageSwitcher…
  contexts/     Auth, Theme, Space (permissões, membros, etiquetas, campos)
  features/
    auth/       login, cadastro, convite, callback OAuth
    overview/   visão geral dos Espaços
    space/      board (DnD @dnd-kit), colunas, itens, ItemDetail, membros, ajustes
    profile/    perfil pessoal
  lib/          supabase, api (acesso a dados), utils, validação
  i18n/         pt / en / es
  types/        modelo de domínio (espelha schema.sql)
supabase/       schema.sql, cron.sql, functions/
```

## Modelo de dados (destaques)
- RLS por Espaço via funções `is_space_member` / `has_space_permission` (SECURITY DEFINER).
- Planos `profiles.plan` (`free`|`premium`) — gating no front e recursos (múltiplos Espaços, fonte, imagem de fundo, cor de Coluna, logo, Espaços interligados). **Sem gateway de pagamento** (troca manual no perfil).
- `items.checklists` (jsonb): checklists com % (recurso do card, não campo).
- Campos personalizados (`custom_field_defs`): tipos text/number/datetime/**checkbox**/select (checklist foi removido dos campos).

## Onboarding (card de boas-vindas + manual)
- **Manual do usuário:** `public/manual.html` (14 seções, reescrito em nov/2026 cobrindo CRM, cronograma, relatórios, avisos e moeda) + `public/PERSONTASK-Manual.pdf`. **Pipeline atual:** o PDF sai do próprio HTML, com Chrome ou Edge headless — `chrome --headless --no-pdf-header-footer --print-to-pdf="<abs>" --virtual-time-budget=12000 "http://localhost:5173/manual.html"` (precisa do `npm run dev` no ar). ⚠️ Se o navegador já estiver aberto, a instância headless sai sem escrever nada e sem erro: passe `--user-data-dir` para um perfil temporário, ou use o outro navegador. O Chrome aguentou quando o Edge recusou.. A rota antiga por docx-js + Word COM foi abandonada: gerar do HTML mantém os dois idênticos.
- **Card automático:** ao criar Espaço, `CreateSpaceDialog` chama `api.spaces.seedWelcome` → Painel "Bem-vindo" + Coluna + Item **"🧭 ESTÁ PERDIDO?! COMECE POR AQUI"** com os links do manual, no idioma atual (chaves i18n `welcome.*`). Não bloqueia a criação se falhar.
- **Acesso permanente:** `ProfileMenu` tem link **"Manual / Ajuda"** (`nav.manual`) → `${APP_URL}/manual.html` (nova aba).
- **Links clicáveis:** `ItemDetail` transforma URLs da descrição em botões (`extractUrls`) abaixo do textarea.

## Auth & limites (homologação V2, 2026-08-24)
- **Recuperar senha:** rotas públicas `/forgot-password` + `/reset-password`; `AuthContext.resetPassword` (`resetPasswordForEmail`, redirect `/reset-password`) e `updatePassword` (`updateUser`). Link "Esqueceu a senha?" na `LoginPage`. ⚠️ O e-mail de reset sai pelo **Supabase built-in** (não Resend) — para produção robusta, configurar SMTP custom (Resend) em Auth → Emails.
- **Plano Grátis = 1 Painel por Espaço:** `SpacePage.boardLimitReached = !isPremium && boards.length >= 1` → `SpaceTopBar` troca o "+" por cadeado com `board.freeLimitReached`.
- **Login mais vendedor:** `AuthLayout` com selo `promo.cta` ("Comece grátis hoje mesmo") + 5 destaques (`promo.f1..f5`).

## Espaços interligados — mover/copiar itens (só Administrador)
- `space_links` guarda a relação (`api.spaces.link`/`links`, Premium, criada em `SpaceSettingsPanel`).
- **Mover/copiar item** entre Espaços interligados: `ItemDetail` mostra o botão **"Mover/copiar"** só se `can('space.manage')` **e** houver Espaços interligados; abre `MoveCopyDialog` (escolhe Espaço/Painel/Coluna destino) → `api.items.copyToSpace`/`moveToSpace` (helper `copyItemToSpace`).
- **Comportamento:** leva título, descrição, checklists, prazo e anexos (recopiados no Storage do Espaço destino). **NÃO** leva responsáveis, etiquetas nem campos personalizados (são por-Espaço). Mover = copiar + apagar original.
- **Segurança:** o RLS já impede membros de ver outro Espaço; a lista de destinos vem de `spaces.links` (RLS-filtrada aos Espaços de que o admin é membro), então só o Administrador que interligou consegue.

## CRM — Organizações & Pessoas de contato
- **Banco:** `supabase/crm.sql` (idempotente) cria `organizations` e `contacts` (por Espaço; RLS: ver = `is_space_member`, escrever = `has_space_permission(space_id,'item.edit')`) e adiciona `items.organization_id` / `items.contact_id` (`on delete set null` — apagar cadastro não apaga negócio).
- **No card:** seção **Cliente** (`ClientSection.tsx`), revelada por "+ Adicionar → Cliente" ou automaticamente quando o card já tem vínculo. Dois seletores + criar/editar inline + painel somente-leitura (telefone/e-mail da pessoa; CNPJ, Nome Fantasia, Sistema, Segmento, Status da organização). Escolher a pessoa puxa a organização dela; trocar de organização desvincula pessoa de outra empresa.
- **Sistema/Segmento:** lista suspensa **auto-construída** (`SelectOrNew`) — as opções são os valores já usados no Espaço, mais "➕ Outro…" para criar na hora. Sem tabela de config e sem deploy para incluir valores.
- **Painel central:** `ClientsPanel.tsx` — botão 🏢 na `SpaceTopBar`; abas Organizações/Pessoas, busca, editar e excluir (edição gated por `item.edit`).
- **Template CRM** (`templates.ts`): campos Valor, Data de fechamento esperada, Origem do Negócio, Feeling, Time de Vendas, Próximo contato. O antigo campo "Empresa" saiu — virou o cadastro de Organização.
- **Cliente na face do card:** `items.listByBoard` embute `organization:organizations(id, name)` e o `ItemCard` mostra o nome da Organização com ícone 🏢 abaixo do título.
- **Template CRM vem preenchido:** `TemplateDef.organizations`/`contacts` criam **cadastros de exemplo** (reaproveitados por nome, igual às etiquetas) e os cards já nascem **vinculados** (`organizationIndex`/`contactIndex`) e com os **campos personalizados preenchidos** (`cardFieldValues` em SHAPE → resolvido por idioma em `getTemplates`: `{option: n}` aponta a opção traduzida, `{inDays: n}` gera data relativa a hoje, `{value}` é literal).

## Card concluído + avisos de prazo (sininho)
- **`items.done_at`** (`supabase/done.sql`, idempotente) — quando o card foi concluído **na mão**; nulo = em aberto. `scheduleStatus` e `effectiveSchedule` devolvem **verde** se houver `done_at`, então o card para de alertar mesmo com a Data de entrega vencida. UI: botão **Concluir / Concluído em …** no topo do `ItemDetail` (título fica riscado) + selo verde no `ItemCard`. Não é copiado ao duplicar — a cópia nasce em aberto.
- ⚠️ `api.items.update` apaga `organization` do patch: é embed de leitura, não coluna de `items`.
- **Ações no próprio sininho** (`canEdit`): **Concluir** grava `done_at`; **Remarcar prazo** abre um date input inline e grava `due_at`. Os dois tiram a linha da lista na hora, sem abrir o card.
- `api.items.listOverdue(spaceId)` traz os cards com `due_at` já passado **com Painel/Coluna embutidos** (`columns(id, title, board_id, boards(id, name))`); o filtro fino usa `effectiveSchedule(item).status === 'red'` no cliente, para bater com o semáforo do resto do app.
- `NotificationsBell.tsx` fica na `SpaceTopBar` ao lado de 🏢/Membros. **Contador** = avisos ainda não vistos; abrir zera (o "já vi" é um Set de ids em `localStorage`, por Espaço — some em aba anônima, e tudo bem). **O aviso em si NÃO some ao abrir**: ele só sai quando o card deixa de estar vencido.
- Clicar leva ao card: a `SpacePage` troca o `activeBoardId` e abre um `ItemDetail` próprio (`alertItemId`), independente do `BoardView`. Fechar incrementa `alertsToken` → o sininho recarrega e o aviso resolvido some.

## Template de Projetos (card = projeto)
- **Campos:** Prioridade (lista, na face) · Tipo de Projeto (lista: Implantação/Melhoria/Integração/Migração/Suporte/Outro, na face) · Número da Proposta (texto). **Cliente** vem do cadastro CRM (face). **Checklist** "Marcos do projeto" (Reunião de abertura, Documentação inicial, Status report, Go-live, Finalização) — o checklist já aparece na face com %. **Término previsto** = `due_at`, preenchido pelo cronograma.
- **Cronograma modelo DATADO:** `TemplateDef.cards[].schedule` (nomes em `TEXT`; níveis em `SHAPE.cardScheduleIndents` e durações em `SHAPE.cardScheduleDurations`) → `buildTemplateSchedule()` em `api.ts` monta as tarefas em **modo automático** com **predecessoras encadeadas** (fases fora da corrente) e roda o `autoSchedule` a partir do **próximo dia útil** — o card nasce com um projeto já datado (~74 dias úteis, 592 h). 5 fases: INICIAÇÃO · EXECUÇÃO · HOMOLOGAÇÃO · **PRODUÇÃO** · FINALIZAÇÃO. Sem durações no SHAPE, o cronograma nasce em branco (o `autoSchedule` nem roda).
- Duplicar o card leva o cronograma inteiro (`api.items.duplicate` carrega `schedule_tasks` e `schedule_calendar`).
- ⚠️ **Revelar a seção Cronograma:** o `show.schedule` do `ItemDetail` precisa contar `item.schedule_tasks.length` — cards cujo cronograma mora **só** nas tarefas internas (template, duplicata, importação) não têm `start_at`/`progress`/`work_hours`/`cost` preenchidos e a seção ficava **invisível** apesar das tarefas estarem gravadas. O `templates.apply` também já grava `start_at`/`due_at` com o consolidado do cronograma modelo.

## Cronograma — gestão de projetos (Fase 2)
- **Banco:** `supabase/schedule.sql` (idempotente) adiciona em `items`: `start_at` (Início), `work_hours`, `cost`, `progress` (0–100; nulo = usa o % do checklist) e `schedule_mode` (`manual`|`auto`). O **Término continua sendo `due_at`**. Não precisa de RLS nova.
- **Cálculos:** `src/lib/schedule.ts` — `durationDays`, `plannedProgress` (% pelo tempo decorrido), `actualProgress`, `scheduleStatus` (🟢 no prazo · 🟡 vence em ≤5 dias · 🔴 vencido) e `isBehindPlan`. **Nada é gravado**: tudo é derivado de Início/Término/%.
- **No card:** `ScheduleSection.tsx`, revelada por "+ Adicionar → Cronograma" ou quando já existem dados. A Duração é editável e recalcula o `due_at` a partir do Início (`endFromDuration`).
- **Visão LISTA:** `ScheduleView.tsx` — alternador **Quadro ↔ Lista** na `SpaceTopBar` (prop `viewMode`, ainda `'schedule'` no código; o rótulo `view.schedule` virou "Lista"). Desde que o cronograma passou a morar **dentro** do card, esta visão deixou de ser um cronograma: ficaram ID, Tarefa, Fase, Duração, Início, Término, Situação, Custo e Observações (saíram EDT, %Concl., %Prev., Trabalho, Modo e Responsáveis). A tabela fica num **cartão opaco** (`bg-surface-base`) para não disputar legibilidade com a cor/imagem de fundo do Espaço.
- **Export:** `src/lib/exportTable.ts` — Excel (`xlsx`) e PDF (`jspdf` + `jspdf-autotable`, A4 paisagem, coluna Situação colorida). As libs entram por **`import()` dinâmico** → chunks separados; não pesam o bundle principal.
- **Cronograma POR PROJETO (card = projeto):** `supabase/project-schedule.sql` adiciona `items.schedule_tasks` (JSONB, default `[]`). Cada tarefa: `{id, name, indent (0=fase | 1=tarefa), start, end, progress, work, cost, mode, predecessors[], notes}`. UI em `ProjectScheduleModal.tsx` — tabela editável com **autosave (700 ms)** + **Gantt em SVG puro** (barras coloridas pelo semáforo, setas de dependência, linha do "hoje", zoom dia/semana) + export Excel/PDF. As **predecessoras são digitadas por EDT** ("1.1, 1.2") e convertidas para ids em `parsePredecessors`.
- **Consolidação:** `effectiveSchedule(item)` — se o card tem tarefas internas, Início/Término/%/Trabalho/Custo vêm **consolidados** delas (% ponderado por duração); senão, dos campos do próprio card. A `ScheduleView` do Painel usa isso → o Painel vira a visão de **portfólio** e a `ScheduleSection` esconde os campos manuais quando há tarefas.
- `api.items.duplicate` e `copyItemToSpace` carregam os campos de cronograma e o `schedule_tasks` (o cronograma viaja com o card).
- **Tela cheia + importar:** o `Modal` ganhou as props `fullScreen` e `headerExtra`; o cronograma abre **maximizado por padrão**, com botão de restaurar. `ImportScheduleDialog` + `cloneTasks` copiam a **estrutura de outro card** (ids novos, predecessoras remapeadas, % zerado opcional e datas deslocadas para um novo início mantendo durações). `api.items.listWithSchedule(spaceId, exceptId)` lista os cards que já têm cronograma.
- **Recursos & calendário:** `supabase/resources-calendar.sql` cria a tabela `resources` (por Espaço: nome, função, `hourly_cost`, e-mail; RLS igual a `contacts`) e adiciona `items.schedule_calendar` (JSONB `{workdays, holidays, hoursPerDay}`; nulo = seg–sex, 8 h). `ScheduleDialogs.tsx` traz `ResourcesDialog` (edição inline, grava no blur) e `CalendarDialog`. A tarefa ganhou `resourceId` e, ao mudar recurso ou horas, o **custo é recalculado** (horas × custo/hora) em `patchWithCost`.
- **Dias úteis:** `calendarOf`, `isWorkday`, `workingDaysBetween` e `addWorkingDays` em `schedule.ts`. `taskDuration(task, cal)` conta **apenas dias úteis**; já as barras do Gantt usam o span de **dias corridos** (início→término) para desenhar na posição certa da linha do tempo.
- **Rolagem presa na área visível:** `Modal` ganhou `bodyScroll` — com `false` o corpo vira `min-h-0 overflow-hidden` e **o conteúdo controla a própria rolagem**. Em tela cheia o cronograma usa `flex h-full flex-col` com a tabela/Gantt em `min-h-0 flex-1 overflow-auto`, então a **barra horizontal fica no rodapé da tela** (antes só aparecia no fim de todas as tarefas) e o cabeçalho da tabela é `sticky top-0`. Fora da tela cheia, volta ao comportamento antigo.
- ⚠️ **Modal em Portal (bug importante):** `Modal` renderiza com `createPortal(..., document.body)`. Sem isso, o `transform` do `SidePanel` (animação de deslizar) vira bloco de contenção do CSS e **prende** qualquer `position: fixed` dentro do painel — era por isso que a tela cheia do cronograma ficava confinada à lateral.
- **Agendamento automático em FRAÇÕES de dia:** `autoSchedule(tasks, cal, fallbackStart)` usa a classe `WorkdayRuler` — uma régua de **dias úteis fracionários** onde 0 é o começo do 1º dia útil e 1,5 é a metade do 2º. Uma tarefa ocupa `[s, s+duração)`; Início = dia `floor(s)`, Término = dia `ceil(s+d)-1`. Assim **duas tarefas de 0,5 dia cabem no mesmo dia** e uma de 1,5 dia termina no 2º dia **com a seguinte emendando nesse mesmo 2º dia** (nas horas que sobraram). `duration` aceita fração (0,5 = 4 h numa jornada de 8 h) e os dois sentidos Duração↔Trabalho produzem frações. Roda **duas passadas** (agenda → consolida → agenda → consolida) para resolver tarefas que dependem de uma fase. É **idempotente** (testado).
- **Consolidação das fases (`rollupSummaries`):** fase/tarefa-resumo recebe Início = menor das filhas · Término = maior · Trabalho e Custo = soma · % = média ponderada pela duração. Processa de baixo para cima (subtarefa → tarefa → fase). Na tabela essas células ficam **desabilitadas** (`isSummary(tasks, i)` → `locked`), com tooltip `schedule.summaryLocked`.
- ⚠️ **`rollupTasks` pula as linhas-resumo** nas somas — elas já carregam o consolidado das filhas, e contá-las de novo **dobrava** Trabalho/Custo do card. `count` passou a ser o nº de tarefas-folha.
- **Duração ↔ Trabalho (bidirecional):** editar a Duração recalcula **Trabalho = dias × horas/dia**; editar o Trabalho recalcula **Duração = ceil(horas ÷ horas/dia)** (`setWork`). Os dois sempre recalculam o custo.
- **Atalhos na tabela** (`cellKeys` + `focusCell`, qualquer célula via `data-cell="<taskId>|<col>"`): **↑ ↓** andam na mesma coluna; **Enter** cria uma linha abaixo e foca nela (herdando o modo da anterior); **Tab** na última coluna (Observações) da última linha também cria.
- **3 níveis:** `MAX_INDENT = 2` — Fase (0) › Tarefa (1) › Subtarefa (2). A setinha ao lado da lixeira **cicla** os três. `computeWbs` numera `1` / `1.1` / `1.1.1`; `isSummary(tasks, i)` detecta tarefa-resumo (o próximo item é mais fundo) e o `autoSchedule` **não agenda** resumos nem fases — elas consolidam os filhos.
- **Múltiplos responsáveis:** `ScheduleTask.resourceIds[]` (o antigo `resourceId` continua sendo lido por `resourceIdsOf()`). O custo = horas × **soma** dos custos/hora de todos (`applyCost`) — dois a R$ 100/h em 10 h = R$ 2.000. UI: chips com × + lista "+ responsável".
- **Farol geral (desempenho):** `performanceStatus(real, previsto)` — 🟢 real ≥ previsto · 🟡 até 10 p.p. abaixo · 🔴 mais de 10 p.p. abaixo. Faixa no topo do cronograma com barra, % real, % previsto e desvio. `plannedFor` virou exportado.
- **Gantt Real × Previsto:** botão que divide cada barra em duas — em cima o real (cor do semáforo), embaixo o previsto pelo tempo decorrido (cinza).
- **Export do Gantt em PDF:** `src/lib/exportGantt.ts` desenha o Gantt **vetorial** direto na `jspdf` (rects + lines, sem html2canvas), com régua semanal/mensal, linha do "hoje", paginação e legenda.
- **Export XML (MSPDI):** `src/lib/exportProjectXml.ts` gera o XML do **Microsoft Project Data Interchange** (abre em Arquivo › Abrir), com calendário, EDT/níveis, durações, trabalho, %, custo, predecessoras, recursos e alocações. **.MPP é impossível** (binário/proprietário, sem especificação pública de escrita). Limitações propositais para o arquivo não quebrar na validação do schema: feriados **não** viram exceções de calendário e as Observações não sobem.
- **Emoji no PDF:** as fontes padrão da `jspdf` (WinAnsi) não têm emoji — 🟢 saía como `Ø=ßã` e comia a largura. `exportTable.ts` tem `forPdf()`, que **tira o emoji só no PDF** (a cor da célula já diz a situação) e dá `minCellWidth` à coluna Situação. No Excel o emoji continua.
- **Término previsto:** quando o card tem tarefas, o autosave do cronograma grava `start_at`/`due_at` com o **Início/Término consolidados** — então o "término previsto" do projeto aparece na face do card, nos alertas de vencimento e no portfólio. Fica em branco enquanto não houver datas nas tarefas.

## Testar local contra o Supabase de produção
- `npm run dev` serve do código-fonte (o `dist` não é usado) e o `.env` já aponta `VITE_APP_URL=http://localhost:5173`.
- ⚠️ **Login pelo Google volta pro domínio publicado** se `http://localhost:5173/**` não estiver em Supabase → Authentication → **URL Configuration → Redirect URLs**. Sem isso o Supabase ignora o `redirectTo` e cai no **Site URL** (`https://persontask.com.br`) — o usuário acha que está no local e está no ar. O Site URL não muda; o Google Cloud Console também não (lá o redirect é o do Supabase).
- O PWA (`devOptions: { enabled: false }`) não registra service worker em dev, então não há cache velho no localhost.

## Convenções
- ⚠️ **Três nomes para o mesmo campo:** `items.due_at` aparece como **"Data de entrega"** no card (`item.dueDate`), **"Término"** no cronograma e na Lista. Só ele alimenta semáforo, sininho e e-mails de vencimento — **campo personalizado de data NÃO alimenta nada disso** (já confundiu o usuário em homologação). Unificar como "Término" está na fila.
- Ao criar Espaço: inserir com `return=minimal` + reler (o `.insert().select()` falha por RLS na linha recém-criada).
- Embeds ambíguos precisam de hint de FK (ex.: `author:profiles!comments_author_id_fkey(*)`).
- Cores da marca: azul `#3B82F6` → índigo `#6366F1` → violeta `#8B5CF6`.
- Logos em `src/assets/logo-full{,-dark}.svg` (placeholders — substituir pelos oficiais).

## Deploy (produção)
- **App (frontend):** Netlify (`netlify.toml` + `public/_redirects` para SPA). Env vars no painel do Netlify.
- Domínio-alvo: `persontask.com` (Locaweb). Após publicar, adicionar a URL em Supabase **Auth → URL Configuration** e no secret **APP_URL** das Functions.
- **E-mail:** app envia via Resend (domínio `persontask.com.br` verificado). Os e-mails do **Supabase Auth** (reset de senha, confirmação, etc.) saem via **Resend SMTP** — Authentication → Emails → SMTP: `smtp.resend.com` porta `465`, Username `resend` (**minúsculo**), Password = Resend API key, Sender `no-reply@persontask.com.br`. Templates PT (com a marca) em **`supabase/email-templates/`** — colar em Authentication → Emails → Templates (ver README de lá). Caixa humana: Gmail `contato.persontask@gmail.com`.

## Relatórios (3ª visão do Painel) + Moeda
- **SQL:** `supabase/reports.sql` (idempotente) — `spaces.currency` (ISO 4217, default `BRL`) e `boards.report_config` (jsonb).
- **Moeda é do ESPAÇO**, uma só: `src/lib/money.ts` (`formatMoney`, `currencySymbol`, `formatCompact`). `Intl.NumberFormat` já entrega `R$ 41.150,00` / `US$ 41.150,00` / `€ 41.150,00` conforme o idioma. Seletor em Configurações do Espaço. Vale para Custo/Custo-hora do cronograma, a Lista e os campos numéricos com `config.money`.
- **Campo numérico vira dinheiro** com a caixinha **Moeda** no `FieldsManager` (`custom_field_defs.config.money`); `formatFieldValue` passa a formatar. O template CRM já cria o campo **Valor** marcado como moeda (`SHAPE.crm.fieldMoney`).
- **`ReportView.tsx`** — terceiro botão **Quadro · Lista · Relatório** (`ViewMode` em `types`). Duas abas:
  - **Funil**: exige `boards.report_config` = `{valueFieldId, columnRoles}` — qual campo numérico é o valor e o papel de cada Coluna (`open|won|lost|ignore`). Sem isso não há como calcular ganho/conversão, então a aba convida a configurar (`ReportConfigDialog.tsx`). KPIs (aberto/ganho/perdido/ticket), valor por etapa, rosca de conversão, ganhos por mês e por responsável, e os 8 maiores em aberto.
  - **Tarefas**: sem configuração nenhuma. No prazo / vencendo / atrasadas / concluídas / sem data, atrasadas por Coluna e por responsável, e a lista clicável.
  - Tudo calculado **no cliente** a partir dos itens do Painel — nenhuma consulta nova, nenhum número gravado.
- **`src/components/Charts.tsx`** — `Kpi`, `BarsH`, `BarsV`, `Donut`, `Panel` em SVG/HTML puro. Sem biblioteca de gráficos: seriam ~100 KB para duas telas. ⚠️ `BarsV` é HTML, não SVG — texto em SVG com `preserveAspectRatio="none"` sai distorcido.
- Exportação PDF/Excel do relatório **ainda não existe** — ficou para a rodada seguinte.

## Página de abertura (landing)
- `src/features/landing/LandingPage.tsx` + rota raiz `HomeRoute` em `App.tsx`: **visitante vê a landing em `/`, quem entrou cai nos seus Espaços**. `/` saiu de dentro do `ProtectedRoute`; as demais rotas protegidas seguem iguais.
- Argumento central: **CRM + Projetos + Tarefas num app só**, mais simples e mais barato que contratar os três. Só lista função que existe de verdade. Textos em `landing.*` nos 3 idiomas.
- **Sem tabela de preços ainda** — combinado com o usuário que preço se decide depois.
- **Galeria "Veja por dentro"**: abas Quadro · Cronograma · Gantt · Relatório, com moldura de janela. As imagens vêm de `public/landing/{quadro,cronograma,cronograma2,relatorio}.png` (nomes **sem acento** — acento no nome quebra a URL) (ver `public/landing/LEIA-ME.txt`); se o arquivo não existir, o `onError` troca por um painel do gradiente com "Imagem em breve" — a página nunca quebra por falta de captura.
- ⚠️ Tom do texto: a seção "Um app, uma assinatura" **não** se compara dizendo que o produto é menos completo (era autodepreciativo). A simplicidade é apresentada como vantagem.

## Relatório: exportação e eventos
- `exportTable.ts` ganhou `ExportReport` + `exportReportToXlsx` (uma **aba por bloco**, nome saneado a 31 chars e único) e `exportReportToPdf` (A4 retrato, uma seção por bloco, `lastAutoTable.finalY` encadeia).
- O `ReportView` calcula em `buildFunnel`/`buildTasks` **fora dos componentes de tela**, e a exportação usa os mesmos objetos — o arquivo nunca diverge do que está na tela.
- **Sininho atualiza sozinho:** `api.items.create/update/remove/setColumn` disparam o evento `ITEMS_CHANGED` no `window`; o `NotificationsBell` escuta com 800 ms de espera. Assim nenhuma tela precisa conhecer o sininho (antes só recarregava ao abrir o card pelo próprio aviso).
- **Nome unificado:** `item.dueDate` virou **Término / Finish / Fin**, igual ao cronograma e à Lista.

## Migrar card entre Espaços: manter o original
- **SQL:** `supabase/migrate-keep.sql` — `spaces.keep_on_migrate` (boolean, default **true**).
- O `MoveCopyDialog` deixou de ter dois botões iguais (Copiar / Mover) e passou a ter **uma escolha explícita** com as consequências escritas: *manter o card aqui também* (cópia, preserva metas, valores fechados e histórico) ou *tirar deste Espaço* (mover). Um botão só: **Migrar**. O padrão vem de `space.keep_on_migrate` e pode ser mudado na hora.
- O parâmetro fica em Configurações do Espaço → **Migrar cards**.

## Período nos relatórios
- `src/lib/period.ts` — `Period` (`all | week | month | year | custom`), `resolveRange`, `inRange`, `buildBuckets`, `describeRange`, `referenceDate`.
- **Data de referência de um card = `done_at` e, na falta dela, o Término consolidado** (`effectiveSchedule(item).end`). É o que responde "quando isso aconteceu" tanto para negócio ganho quanto para tarefa. Card **sem data fica fora** de qualquer período — o `ReportView` mostra quantos ficaram, para o número não parecer errado.
- A semana começa na **segunda**. O gráfico de evolução muda de granularidade sozinho: ≤14 dias por dia, ≤92 por semana, acima disso por mês; sem período, últimos 6 meses.
- O período entra como primeira linha do **Resumo** nas exportações, então o arquivo diz a que recorte se refere.

## Publicação no Cloudflare (nov/2026)
Os créditos do Netlify acabaram (plano Free gasta 15 créditos por deploy de produção) e a publicação migrou para o **Cloudflare**, conectada ao GitHub — todo push na `main` publica sozinho.

- **Fluxo é Workers com assets, não Pages:** o Cloudflare encerrou a criação de projetos Pages no painel. `wrangler.jsonc` na raiz aponta `assets.directory: ./dist` e `not_found_handling: "single-page-application"` (a regra de SPA do React Router).
- ⚠️ **`public/_redirects` foi REMOVIDO.** O Cloudflare lê esse arquivo do diretório de assets e rejeita `/* → /index.html 200` como laço infinito (`code: 100324`), porque no modelo dele quem faz o fallback é o `not_found_handling`. O `netlify.toml` já declarava a mesma regra, então o Netlify não perdeu nada.
- **Variáveis de build** no painel do Cloudflare: `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY`. O `VITE_APP_URL` fica **de fora** de propósito — sem ele o código cai em `window.location.origin` e funciona em qualquer endereço sem rebuild.
- **Node 20** vem do `.nvmrc` (vale para Cloudflare e Netlify).
- Endereço provisório: `https://persontask.joabe-reis2.workers.dev`.
- **Domínio migrado para o Cloudflare (10/11/2026).** `persontask.com.br` e `www` são Custom Domains do Worker `persontask`. O DNS saiu da Locaweb: os nameservers no registro.br (alterados pelo painel da Locaweb, porque ela é o Provedor de Serviços e o bloco de DNS do registro.br fica só-leitura) agora são `celine.ns.cloudflare.com` e `milan.ns.cloudflare.com`.
  - ⚠️ O escaneamento do Cloudflare **não** importou `send` e `rsend` — registros de DNS não podem ser listados, só adivinhados. Sempre confira a zona contra uma captura feita antes.
  - ⚠️ Adicionar um Custom Domain **falha** se já houver registro A/CNAME naquele nome: é preciso apagar o antigo primeiro (breve janela sem ar).
  - O Netlify saiu de cena. A zona antiga segue na Locaweb, inerte, como plano B.

## ⚠️ Verificar deploy: olhe o CONTEÚDO, não o código HTTP
O app devolve `index.html` para **qualquer** rota desconhecida (regra de SPA). Logo, `curl -o /dev/null -w "%{http_code}"` devolve **200 para tudo** — inclusive para arquivo que não existe. Isso já levou a um diagnóstico errado ("as páginas legais estão no ar" quando não estavam).

Verificação correta:
```bash
curl -sL https://persontask.com.br/termos.html | grep -o "<title>[^<]*"
curl -s https://persontask.com.br/ | grep -o 'assets/index-[A-Za-z0-9_-]*\.js'   # compara com dist/index.html
```

⚠️ **O `-L` não é enfeite.** O Cloudflare responde `307 → /manual` em qualquer `.html` (ele tira a extensão). Sem `-L`, `curl` devolve **corpo vazio** e o `grep` não acha nada — parece que o arquivo não subiu quando subiu. Para arquivo publicado, compare o **tamanho** com o local:
```bash
curl -sL https://persontask.com.br/manual.html | wc -c   # tem de bater com public/manual.html
```

## ⚠️ Anexos: o nome do arquivo não pode ir cru para o Storage
A chave do Supabase Storage aceita só um conjunto restrito de caracteres. Nome com **acento, espaço ou símbolo** — normal em português ("Tela de reunião_TOTVS Gestão.png") — é recusado com `StorageApiError: Invalid key`, e o upload falha.

`api.attachments.upload` passa o nome por `storageSafeName()`: tira acento por NFD, troca o resto por `-` e corta pela frente em 120 caracteres (a extensão fica no fim e sobrevive). O nome original continua em `attachments.file_name`, que é o que aparece na lista.

O `AttachmentsEditor` ganhou um `catch` junto: sem ele o erro virava *unhandled rejection* — o círculo parava e nada era dito, deixando a pessoa sem pista nenhuma.

**A mesma pedra, de novo (01/12/2026).** A correção acima pegou só os anexos de card. O `uploadSpaceAsset` (fundo e logo do Espaço) e o `uploadAvatar` continuavam mandando `file.name` **cru**. O sintoma chegou disfarçado de limite de tamanho — *"imagem de 587 KB não sobe, uma menor sobe"* — mas o que variava era o **nome**: captura de tela em português tem acento, espaço e às vezes `:`. E, como não havia `catch` em nenhum dos dois, a falha era **invisível**: o seletor fechava e nada acontecia. Agora os três caminhos passam pelo `storageSafeName()` e o painel do Espaço mostra a mensagem embaixo do botão (`UploadError`).

**Limites de imagem de interface (fundo e logo do Espaço, avatar):** o app barra acima de **10 MB** — `MAX_IMAGE_BYTES` em `src/lib/utils.ts` — **antes** de subir, com a mensagem `common.imageTooBig` (3 idiomas) dizendo o tamanho da imagem e o teto. Anexo de card segue em 25 MB (`MAX_UPLOAD_BYTES`): tetos diferentes de propósito, fundo é decoração e anexo é documento. O bucket `space-backgrounds` **não** tem `file_size_limit`, então esse teto vive só no app — mudá-lo é mexer na constante, não no Supabase. Barram também: o nome do arquivo (hoje saneado), a permissão `space.manage` e o Premium (sem Premium o botão nem aparece).

## Campos personalizados: migração, ordem e visibilidade (nov/2026)
- **Migrar card entre Espaços leva os campos compatíveis.** `copyMatchingFieldValues()` em `api.ts` casa os campos de origem e destino por **nome (sem diferenciar maiúsculas/espaços) + tipo**. Em `select`, a opção escolhida também precisa existir no destino — senão o card chegaria exibindo um valor que o campo de lá não oferece. O que não casa é descartado.
  - `copyItemToSpace` passou a devolver `{ id, fieldsCopied }`, e `copyToSpace`/`moveToSpace` devolvem a contagem.
  - O `MoveCopyDialog` **não fecha mais sozinho**: mostra quantos campos foram junto (ou que nenhum coube) e espera o Fechar. Ao *mover*, o painel do card some em seguida, então avisar antes era a única forma de a pessoa ver.
  - ⚠️ O mesmo bug de `Invalid key` dos anexos existia aqui: a cópia montava o caminho com `a.file_name` cru. Agora passa por `storageSafeName()`.
- **Ordem dentro do card:** setas ↑↓ no `FieldsManager` → `api.fields.reorderDefs(orderedIds)` regrava `position`. O card lê `fieldDefs` já ordenado por `position`.
- **Visibilidade vale para os cards que JÁ existem:** `api.fields.setFaceVisibility(defId, show)` grava o `show_on_face_default` **e** atualiza todas as linhas de `item_field_values` daquele campo. Antes só mudava o padrão, e o card que já tinha valor mantinha o próprio `show_on_face` — era isso que fazia a configuração parecer sem efeito nos cards antigos. O botão de olho dentro do card segue valendo como exceção individual.

## De/para de campos entre Espaços (dez/2026)
Adivinhar o par de campos por nome+tipo funcionava só quando os dois Espaços tinham sido montados com a mesma cabeça — e falhava **calado** quando não ("Valor" × "Valor do contrato").

- **SQL:** `supabase/field-mapping.sql` — tabela `field_mappings (source_space_id, target_space_id, map jsonb)`, única por par. RLS exige `item.edit` **nos dois** Espaços, porque o de/para revela os nomes dos campos de ambos.
- `FieldMappingDialog.tsx` abre **sozinho na primeira migração** entre dois Espaços, pré-preenchido por `suggestFieldMap()` (a antiga heurística, agora só sugestão). Depois fica guardado, e há um botão no diálogo de migração para rever.
- Só são oferecidos destinos do **mesmo tipo**; `copyMatchingFieldValues` segue o mapa gravado e, na falta dele, cai na sugestão.
- O campo de origem **sem nenhum destino do mesmo tipo** aparece como *"sem campo do mesmo tipo"* (`mapping.noTarget`) no lugar da lista — oferecer um seletor vazio escondia o motivo de o valor não viajar. O aviso em âmbar (`mapping.note`) diz a regra com todas as letras, e o manual (seção 10) repete.

## ⚠️ Campo de CÓDIGO não é campo de número
Homologando o TECHCONN PROJETOS contra o TECHCONN FINANCEIRO (01/12/2026), os códigos `Cód. Projeto` e `NR. Proposta` estavam como **número** num Espaço e **texto** no outro. Eles seguem `DDMMYYYY` (+ sufixo de versão), então o tipo número **comia o zero da frente** nos dias 1 a 9: `06012022` estava gravado como `6012022`. Eram **74 valores já corrompidos** — silenciosamente, desde a montagem.

Número também não distingue `.1` de `.10` e exibe `29102026` como `29.102.026` (separador de milhar fingindo de código). **Código, CNPJ, NR, matrícula: texto.** Número é só para o que entra em conta.

- Correção: `supabase/fix-tipos-techconn.sql` (idempotente, numa transação, com tabela de backup `backup_campos_20261201` e o bloco de rollback comentado no fim).
- A convergência foi para **texto**, não para número: os campos de HORAS do FINANCEIRO guardam `"SOB DEMANDA"`, `"40 mensais"`, `"15%"` — 27 registros que virar número apagaria. Só o PROJETOS mudou.
- Junto saiu o erro de digitação `"Tehconn"` na lista do `FATURAMENTO` (23 cards): em `select`, a opção precisa existir **nos dois** Espaços, então aquele valor nunca migrava.

## ⚠️ PostgREST corta em 1000 linhas
`?limit=5000` **não** vence o `db-max-rows` do Supabase (1000). Numa conferência de dados eu contei 17 valores onde havia 145 e quase montei a migração em cima disso. Ao levantar dados pela API REST, **pagine** (`limit=1000&offset=N` até vir página curta) e confira o total contra uma contagem independente.

## Comentários: editar e apagar (dez/2026)
- **SQL:** `supabase/comment-edit.sql` — coluna `comments.edited_at` + política `comments_upd` restrita ao autor. A política de DELETE já existia (autor ou `item.delete`), mas **não havia UI nenhuma** nem método no `api`.
- Só o autor edita; quem administra apaga mas **não reescreve** fala alheia. Comentário corrigido mostra "editado" ao lado da data.

### ⚠️ A edição não tinha menção (corrigido 09/12/2026)
**Sintoma:** ao corrigir um comentário, digitar `@` não abria a lista de pessoas. Para marcar alguém era preciso **apagar o comentário e escrever outro**.

**Causa:** a máquina de menção (ref do textarea, `mentionQuery`, lista de sugestões, `pick()`) estava escrita **dentro** do componente `CommentsThread`, amarrada ao estado `body` do campo de escrever. A caixa de edição era um `<textarea>` solto com `onChange={(e) => setDraft(e.target.value)}` — não tinha ref, não tinha lista, não tinha nada. Pior: o `onEdit` recebia só `(id, body)`, então **mesmo digitando `@joao` na mão ninguém era notificado** — nem linha em `comment_mentions`, nem e-mail. O texto ficava com a marcação azul (o `renderBody` destaca por regex) e dava a impressão de que a menção valia. Não valia.

**Solução:** a caixa virou o componente `MentionBox`, com ref, sugestões e `pick()` próprios, usado nos **dois** lugares (`above` só no campo de escrever, que fica no pé da conversa). O `onEdit` agora é `(id, body, mentionIds)`, e `mentionIdsOf()` resolve `@handle → user_id` para os dois caminhos.

**Quem é avisado numa edição:** só quem é **novidade**. O `api.comments.update` lê as linhas que já existem em `comment_mentions` e insere apenas as que faltam — a PK é `(comment_id, mentioned_user_id)`, então linha repetida seria erro, e e-mail repetido seria spam de quem já soube. A Edge Function `notify-mention` passou a aceitar `userIds` no body para recortar os destinatários; o recorte só **diminui** a lista que já está na tabela, nunca inclui alguém de fora. Sem o deploy da Function o app continua funcionando: ela ignora o parâmetro e avisa todos os mencionados, como antes.

**Menção retirada não some.** Se o autor apagar o `@joao` do texto, a linha em `comment_mentions` fica: não há política de DELETE nessa tabela, e o aviso já foi dado — desfazer o passado seria mentira. Só o destaque no texto desaparece.

## ⚠️ Deploy de Edge Function: "Docker is not running" não é o problema
O `npx supabase functions deploy` imprime **`WARNING: Docker is not running`** e segue em frente — do CLI 2.x em diante ele sobe os arquivos (`Uploading asset …`) e o bundle é feito no servidor. Instalar Docker não resolve nada.

O que atrapalha é o **`failed to deploy function: TransportError`** logo depois do upload: é falha de rede na chamada a `https://api.supabase.com/v1/projects/<ref>/functions/deploy`, e costuma ser **transitório** — rodar o mesmo comando de novo resolveu (09/12/2026). Antes de procurar culpado, repita o comando; com `--debug` dá para ver a resposta da API, e o sucesso aparece como `{"message":"Deployed Functions."}`.

**Causa real, achada em 10/12/2026: o Norton.** Quando o `TransportError` não passa repetindo, o culpado é o **Norton Antivirus (Web/Mail Shield)**, que inspeciona HTTPS e troca o certificado do `api.supabase.com` por um assinado pela raiz dele (`Norton Web/Mail Shield Root`). O Windows confia nessa raiz — navegador e `curl` funcionam —, mas o Supabase CLI é um executável **Bun** com lista de certificados própria, recusa a conexão e **qualquer** chamada cai com `TransportError`, sem resposta HTTP (até `functions list`). Diagnóstico: `echo | openssl s_client -connect api.supabase.com:443 -servername api.supabase.com 2>/dev/null | grep "i:"` mostra quem assinou.
- Saída que não mexe no Norton: rodar o CLI com a lista de confiança do Windows, **só naquela janela do PowerShell** — `$env:NODE_USE_SYSTEM_CA = '1'; npx supabase functions deploy …`. A verificação de certificado continua ligada; muda só de onde vem a lista. É decisão do usuário: a checagem automática de permissões do Claude barra esse comando quando ele tenta rodar sozinho. **Funcionou em 10/12/2026**: `inbound-email` e `inbound-decide` subiram assim, com o CLI 2.113.0 do projeto.
- ⚠️ Rode o deploy **de dentro da pasta do projeto**. De `C:\Users\User` o CLI não acha `supabase/functions/...`, avisa `failed to read file` e também termina em `TransportError` — dois problemas com a mesma cara. Fora da pasta o `npx` ainda pega **outra versão**, a do cache dele (3.6.0 em 10/12/2026), que avisa que `--project-ref` sai na v4 e pergunta *Deploy N Functions…?* com o **No** já marcado. Dentro da pasta vale a do `package.json`, que sobe sem perguntar.
- **Conferir depois do deploy**, sem credencial nenhuma: `curl -s -X POST -d '{}' https://<ref>.supabase.co/functions/v1/inbound-email` devolve `not configured` (500) enquanto falta o `RESEND_WEBHOOK_SECRET` e `invalid signature` (401) depois que ele existe; `inbound-decide` sem login devolve `unauthorized` (401).

O `NotFound: FileSystem.readFile (C:UsersUser.supabaseprofile)` que aparece no topo com `--debug` também é inofensivo: o CLI não acha o arquivo de perfil e cai no token de acesso, que é o que vale.

## ⚠️ Ordenar campos: arrastar, não setas
As setas ↑↓ que eu tinha feito ficaram ruins — cada clique regravava TODAS as posições e recarregava o Espaço inteiro, então mover um campo várias casas travava. Agora é **arrastar pela alcinha** (`@dnd-kit`, igual às colunas), com a ordem mudando na tela antes de gravar. A alcinha existe porque o painel rola: arrastar pelo cartão inteiro briga com a rolagem.

## ⚠️ Arrastar Coluna: o card do destino intercepta o drop
**Sintoma:** no Quadro, arrastar uma Coluna só funcionava quando o destino era uma **Coluna vazia**. Soltando sobre uma Coluna que tem cards, a Coluna voltava sozinha para o lugar — sem erro no Console, sem aviso, sem nada.

**Causa:** Colunas e cards são **droppables do mesmo `DndContext`** (`useSortable` nos dois). O `closestCorners` escolhe o droppable mais próximo — e um card dentro da Coluna de destino está sempre mais perto do ponteiro que a borda da própria Coluna. Então o `over` chegava no `onDragEnd` com **id de item**, o teste `columns.some(c => c.id === over.id)` dava `false` e o drop era **descartado em silêncio**. Coluna vazia funcionava só porque não tinha card para interceptar. Pelo mesmo motivo as outras Colunas não abriam espaço durante o arraste: o `horizontalListSortingStrategy` recebia um `over` que não é Coluna.

**Solução** (`BoardView.tsx`): detector de colisão por **tipo de arraste** — arrastando Coluna, `droppableContainers` é filtrado para `type === 'column'` antes de passar pelo `closestCorners`; arrastando item, segue como era (item precisa poder cair em Coluna vazia). O `onDragEnd` ainda resolve `over` pelo `findContainer`, por garantia, e valida os dois índices antes do `arrayMove`.

**Regra geral:** em `DndContext` com dois tipos de arraste, **filtre os droppables pelo tipo do `active`**. Sem isso o alvo aninhado rouba a colisão do alvo que o contém.

## E-mail que entra no card (dez/2026)
Cada card tem um endereço próprio, `card-<items.mail_token>@in.persontask.com.br`. Quem põe esse endereço **em cópia** numa conversa faz cada mensagem virar comentário (`comments.source = 'email'`, com assunto e remetente) e os anexos virarem `attachments` do card. É a 1ª das duas evoluções de CRM combinadas com o usuário; a 2ª é o **assistente dentro do app** (ainda não construído — o modelo de IA não foi decidido; cota do plano Grátis combinada: **20 mensagens/mês**).

- **Caminho:** MX do subdomínio `in` → **Resend Inbound** → webhook `email.received` → Edge Function **`inbound-email`** (confere a assinatura Svix com `RESEND_WEBHOOK_SECRET`) → busca o e-mail completo e a lista de anexos na API do Resend (**o webhook só traz metadados**) → grava comentário + anexos. **`inbound-decide`** é chamada pelo app para Aceitar/Recusar o que ficou em espera.
- **Arquivos:** `supabase/email-inbound.sql` (coluna `items.mail_token`, colunas de origem em `comments`, `attachments.external_id`, tabela `inbound_emails`, trigger `comments_keep_origin`, função `inbound_sender`) · `supabase/functions/_shared/inbound-parse.ts` (puro: assinatura, endereços, resposta automática, autenticação do remetente, limpeza do texto) · `_shared/inbound.ts` (Resend + banco) · `inbound-email/` · `inbound-decide/` · front: `src/lib/inbound.ts`, `CardEmailBox.tsx` (seção "E-mail do card"), `api.inbound`, selo "por e-mail" no `CommentsThread`.
- **Quem entra direto:** membro cujo perfil tem `comment.create` (ou o dono) e **pessoa de contato** do Espaço — e, nos dois casos, remetente **autenticado**. O resto vira linha `held` em `inbound_emails` (RLS: só quem tem `item.edit` vê), com o motivo em ordem de prioridade: `unverified` > `unknown_sender` > `no_permission`. Aceitar um `unknown_sender` pode cadastrá-lo como contato.
- **Autenticação (`senderVerified`):** DMARC pass → ok; DMARC fail → não; senão SPF pass só vale se o domínio do Return-Path for alinhado ao do From, ou DKIM pass com `d=` alinhado. Sem dados → não verificado. ⚠️ Cliente cujo domínio não tem SPF/DKIM direito vai cair **sempre** na espera — é o preço de não aceitar "De:" forjado. Se incomodar na homologação, afrouxar aqui.
- **Comparação de e-mail EXATA** (`lower(trim(...))`) no SQL, nunca `ilike`: `_`, `%` e `*` são válidos num endereço e virariam curinga.
- **Idempotência:** o Resend reenvia por ~27 h quando a Function falha. Índices únicos `(item_id, external_id)` em comments/attachments + `unique(email_id, item_id)` em `inbound_emails` + caminho de Storage determinístico (`<space>/<item>/email-<id_anexo>-<nome>`) com `upsert`. Erro inesperado responde **500 de propósito**, para o Resend tentar de novo.
- **`comments_keep_origin`:** pelo app (`current_user in ('authenticated','anon')`) ninguém grava `source='email'` nem altera `external_from`/`email_subject` — impede forjar um comentário "por e-mail".
- **Comentário vindo de e-mail não dispara aviso por e-mail** (evita duas caixas se respondendo sem fim).
- **Texto:** corta o histórico citado de Gmail/Outlook/Apple em PT/EN/ES ("Em … escreveu:", "-----Mensagem original-----", bloco "De:/Enviado:"), assinatura de celular e `-- `. Encaminhamento (Enc:/Fwd:) entra inteiro. Teto de 20 mil caracteres; na tela, acima de 700 aparece recolhido com "Mostrar tudo".
- **Anexos:** acima de 25 MB não entram (o comentário lista o nome); imagem inline menor que 40 KB (logo de assinatura) é ignorada.
- **Retenção do Resend: 30 dias.** Aceitar depois disso devolve 410 e a linha vira `ignored/expired` (sai da fila). Teto de 50 e-mails por card por dia (`MAX_PER_CARD_PER_DAY`), o excesso vira `ignored/rate_limit`.
- **Trocar o endereço:** botão 🔄 grava `mail_token` novo; o antigo morre na hora. `duplicate`/`copyItemToSpace`/templates listam as colunas uma a uma, então cópia nasce com endereço próprio — **não** inserir item copiando a linha inteira, ou o índice único de `mail_token` derruba o insert.
- **Secrets:** `RESEND_WEBHOOK_SECRET` (obrigatório) · `RESEND_INBOUND_KEY` (só se a `RESEND_API_KEY` for "Sending access": ler e-mail recebido pede chave "Full access"; o 401/403 do Resend sai no log com essa dica) · `INBOUND_DOMAIN` (opcional; no front, `VITE_INBOUND_DOMAIN`).
- ⚠️ **Cota do Resend Free: 100 e-mails/dia e 3.000/mês, contando enviados E recebidos** (avisos do app + e-mails do Supabase Auth + tudo que chega nos cards). Antes de cliente real, plano Pro.
- **Testes** (Deno via `npx --yes deno`, da raiz): unitários `npx --yes deno test --no-lock --no-check=remote supabase/functions/_shared/inbound-parse.test.ts` (15) · fumaça com Supabase/Resend falsos em `supabase/functions/_dev/` — `inbound-email.smoke.ts` (13 cenários) e `inbound-decide.smoke.ts` (10); o comando está no topo de cada arquivo. Pasta com `_` não vira Function no deploy. ⚠️ Use sempre `--no-lock`: sem ele o Deno 2 vê o `package.json` e cria um `deno.lock` na raiz.
- **Antes do SQL rodar**, o front não quebra: a seção "E-mail do card" só aparece se o card tiver `mail_token`, e `api.inbound.listHeld` devolve lista vazia em erro.
