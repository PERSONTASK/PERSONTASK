-- PERSONTASK — editar o próprio comentário
-- Idempotente: pode rodar quantas vezes quiser no SQL Editor do Supabase.
--
-- Apagar já era permitido ao autor (política `comments_del`), mas não havia
-- política de UPDATE nenhuma — ou seja, comentário escrito não podia ser
-- corrigido. Agora o autor edita o que escreveu, e `edited_at` registra
-- que houve correção, para a conversa não mudar em silêncio.

alter table public.comments
  add column if not exists edited_at timestamptz;

comment on column public.comments.edited_at is
  'Quando o autor editou o comentário. Nulo = nunca editado.';

-- Só o autor edita. Administrador do Espaço apaga, mas não reescreve o que
-- outra pessoa disse.
drop policy if exists comments_upd on public.comments;
create policy comments_upd on public.comments for update
  using (author_id = auth.uid())
  with check (author_id = auth.uid());
