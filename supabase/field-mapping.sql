-- PERSONTASK — associação de campos entre dois Espaços
-- Idempotente: pode rodar quantas vezes quiser no SQL Editor do Supabase.
--
-- Antes, migrar um card tentava adivinhar o par de campos pelo nome e pelo
-- tipo. Funciona quando os dois Espaços foram montados com a mesma cabeça,
-- e falha calado quando não foram ("Valor" x "Valor do contrato").
--
-- Agora a associação é DECIDIDA UMA VEZ, na primeira migração entre dois
-- Espaços, e fica guardada aqui. Pode ser revista a qualquer momento.

create table if not exists public.field_mappings (
  id uuid primary key default gen_random_uuid(),
  source_space_id uuid not null references public.spaces(id) on delete cascade,
  target_space_id uuid not null references public.spaces(id) on delete cascade,
  -- { "<id do campo na origem>": "<id do campo no destino>" }
  -- Campo ausente do mapa = não leva.
  map jsonb not null default '{}'::jsonb,
  created_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  unique (source_space_id, target_space_id)
);

comment on table public.field_mappings is
  'De/para dos campos personalizados ao migrar card entre Espaços. Uma linha por par origem→destino.';

create index if not exists field_mappings_pair_idx
  on public.field_mappings (source_space_id, target_space_id);

alter table public.field_mappings enable row level security;

-- Só quem é membro dos DOIS Espaços enxerga e edita o de/para: ele revela
-- os nomes dos campos de ambos os lados.
drop policy if exists field_mappings_sel on public.field_mappings;
create policy field_mappings_sel on public.field_mappings for select
  using (public.is_space_member(source_space_id) and public.is_space_member(target_space_id));

drop policy if exists field_mappings_wr on public.field_mappings;
create policy field_mappings_wr on public.field_mappings for all
  using (
    public.has_space_permission(source_space_id, 'item.edit')
    and public.has_space_permission(target_space_id, 'item.edit')
  )
  with check (
    public.has_space_permission(source_space_id, 'item.edit')
    and public.has_space_permission(target_space_id, 'item.edit')
  );
