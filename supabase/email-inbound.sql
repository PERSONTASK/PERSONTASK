-- PERSONTASK — e-mail que entra no card
-- Idempotente: pode rodar quantas vezes quiser no SQL Editor do Supabase.
--
-- Cada card ganha um endereço próprio: card-<token>@in.persontask.com.br.
-- Quem põe esse endereço em cópia numa conversa com o cliente faz o texto
-- de cada e-mail virar comentário do card, e os anexos irem para Anexos.
--
-- Caminho da mensagem: o Resend recebe no subdomínio `in.` e chama a Edge
-- Function `inbound-email`, que confere a assinatura, acha o card pelo token
-- e grava. Remetente que não é membro do Espaço nem contato cadastrado não
-- entra direto: fica em espera no card até alguém aceitar ou recusar
-- (Edge Function `inbound-decide`).
--
-- Rode ANTES de publicar as duas Functions.

-- 1. Endereço do card ────────────────────────────────────────────────
-- 16 caracteres hexadecimais = 64 bits: impossível de adivinhar e sem risco
-- prático de dois cards sortearem o mesmo endereço.
-- O default volátil preenche os cards que já existem na própria criação da
-- coluna (o Postgres reescreve a tabela e sorteia um por linha) — sem UPDATE,
-- então o `updated_at` dos cards não muda.
alter table public.items
  add column if not exists mail_token text default substr(md5(gen_random_uuid()::text), 1, 16);

-- Garantia para o caso de a coluna ter nascido sem default numa rodada antiga.
alter table public.items
  alter column mail_token set default substr(md5(gen_random_uuid()::text), 1, 16);
update public.items
   set mail_token = substr(md5(gen_random_uuid()::text), 1, 16)
 where mail_token is null;

create unique index if not exists items_mail_token_key on public.items(mail_token);

comment on column public.items.mail_token is
  'Endereço de e-mail do card: card-<mail_token>@in.persontask.com.br. Trocar o token desliga o endereço antigo.';

-- 2. Comentário que veio por e-mail ──────────────────────────────────
alter table public.comments add column if not exists source        text not null default 'app';
alter table public.comments add column if not exists external_from text;  -- "Nome <email>" de quem mandou
alter table public.comments add column if not exists email_subject text;
alter table public.comments add column if not exists external_id   text;  -- id do e-mail no Resend

do $$ begin
  alter table public.comments add constraint comments_source_chk check (source in ('app', 'email'));
exception when duplicate_object then null; end $$;

-- O mesmo e-mail nunca vira dois comentários no mesmo card — nem quando o
-- Resend reenvia o aviso (ele tenta de novo se a Function falhar). Linhas
-- com external_id nulo (comentário escrito no app) não colidem entre si.
create unique index if not exists comments_external_key on public.comments(item_id, external_id);

-- Ninguém forja "veio por e-mail" pela API. Para quem usa o app, a origem é
-- sempre 'app' na criação e não muda na edição: só a Edge Function, que
-- roda como service_role, grava comentário de e-mail.
create or replace function public.comments_keep_origin()
returns trigger language plpgsql as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.source        := 'app';
      new.external_from := null;
      new.email_subject := null;
      new.external_id   := null;
    else
      new.source        := old.source;
      new.external_from := old.external_from;
      new.email_subject := old.email_subject;
      new.external_id   := old.external_id;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists comments_keep_origin on public.comments;
create trigger comments_keep_origin
  before insert or update on public.comments
  for each row execute function public.comments_keep_origin();

-- 3. Anexo que veio por e-mail ───────────────────────────────────────
alter table public.attachments add column if not exists external_id text;  -- id do anexo no Resend
create unique index if not exists attachments_external_key on public.attachments(item_id, external_id);

-- 4. Registro de cada e-mail recebido ────────────────────────────────
-- Serve a três coisas: não processar duas vezes o mesmo e-mail, guardar a
-- fila de espera (status 'held') e contar quantos e-mails um card recebeu
-- no dia (trava contra enxurrada num endereço vazado).
create table if not exists public.inbound_emails (
  id               uuid primary key default gen_random_uuid(),
  email_id         text not null,                -- id do e-mail no Resend
  item_id          uuid not null references public.items(id) on delete cascade,
  space_id         uuid not null references public.spaces(id) on delete cascade,
  from_address     text not null,
  from_name        text,
  subject          text,
  status           text not null default 'processing',
  reason           text,                         -- por que ficou em espera ou foi ignorado
  preview          text,                         -- começo do texto, só enquanto espera decisão
  attachment_count int  not null default 0,
  comment_id       uuid references public.comments(id) on delete set null,
  decided_by       uuid references public.profiles(id) on delete set null,
  decided_at       timestamptz,
  received_at      timestamptz not null default now(),
  constraint inbound_emails_status_chk
    check (status in ('processing', 'done', 'held', 'rejected', 'ignored')),
  constraint inbound_emails_once unique (email_id, item_id)
);

create index if not exists inbound_emails_item_idx  on public.inbound_emails(item_id, status);
create index if not exists inbound_emails_space_idx on public.inbound_emails(space_id, status);

alter table public.inbound_emails enable row level security;

-- Vê a fila quem pode mexer no card (é quem decide). Não há política de
-- escrita: só as Edge Functions (service_role) gravam aqui.
drop policy if exists inbound_sel on public.inbound_emails;
create policy inbound_sel on public.inbound_emails for select
  using (public.has_space_permission(space_id, 'item.edit'));

-- 5. Quem mandou? ────────────────────────────────────────────────────
-- Comparação EXATA (sem ilike): o endereço do remetente vem de fora, e
-- `_`, `%` e `*` são válidos num e-mail — num ilike virariam curinga e um
-- remetente forjado poderia casar com o e-mail de outra pessoa.
--
-- `can_comment`: membro cujo perfil de acesso não tem `comment.create` não
-- pode comentar pelo app — e não pode pelo e-mail também. O e-mail dele fica
-- na fila (motivo `no_permission`). É a mesma regra do has_space_permission,
-- que não serve aqui porque olha o auth.uid() de quem chama (a Function).
-- O drop é porque o "create or replace" não muda as colunas devolvidas.
drop function if exists public.inbound_sender(uuid, text);
create function public.inbound_sender(p_space uuid, p_email text)
returns table (kind text, user_id uuid, contact_id uuid, name text, can_comment boolean)
language sql stable set search_path = public as $$
  select 'member'::text, p.id, null::uuid, p.name,
         exists (select 1 from spaces s where s.id = p_space and s.owner_id = p.id)
         or exists (
           select 1
             from space_members m
             join access_profiles ap on ap.id = m.access_profile_id
            where m.space_id = p_space
              and m.user_id = p.id
              and (ap.permissions ? 'comment.create' or ap.permissions ? 'space.admin'))
    from profiles p
   where lower(p.email) = lower(trim(p_email))
     and (exists (select 1 from space_members m where m.space_id = p_space and m.user_id = p.id)
          or exists (select 1 from spaces s where s.id = p_space and s.owner_id = p.id))
  union all
  select 'contact'::text, null::uuid, c.id, c.name, true
    from contacts c
   where c.space_id = p_space
     and lower(trim(c.email)) = lower(trim(p_email));
$$;

-- Só as Functions consultam: aberta, ela diria a qualquer um quem é membro
-- ou contato de um Espaço.
revoke all on function public.inbound_sender(uuid, text) from public, anon, authenticated;
grant execute on function public.inbound_sender(uuid, text) to service_role;
