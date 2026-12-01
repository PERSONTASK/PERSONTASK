-- =====================================================================
-- PERSONTASK — alinhar os tipos dos campos personalizados
-- TECHCONN PROJETOS  →  mesmo tipo do TECHCONN FINANCEIRO
--
-- Gerado em 01/12/2026 a partir dos dados reais dos dois Espaços.
-- Idempotente: rodar de novo não estraga nada.
-- Roda inteiro ou não roda (transação única).
--
-- NADA é alterado no TECHCONN FINANCEIRO. Ele já está certo: os campos
-- de HORAS de lá guardam coisas como "SOB DEMANDA", "40 mensais" e
-- "15%" — virar número apagaria 27 desses registros. Por isso a
-- convergência é para TEXTO, não para número.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 0. CÓPIA DE SEGURANÇA
--    Criada só na primeira execução. Para desfazer tudo, veja o bloco
--    "COMO VOLTAR ATRÁS" no fim deste arquivo.
-- ---------------------------------------------------------------------
create table if not exists public.backup_campos_20261201 as
select
  v.id         as value_id,
  v.item_id,
  v.field_def_id,
  d.space_id,
  d.name       as campo,
  d.type::text as tipo_antigo,
  d.config     as config_antiga,
  v.value      as valor_antigo,
  now()        as salvo_em
from public.item_field_values v
join public.custom_field_defs d on d.id = v.field_def_id
where d.space_id = 'b48d768b-84c7-4002-8161-aee33543e180'   -- TECHCONN PROJETOS
  and d.name in ('NR. Proposta', 'Cód. Projeto', 'HORAS DO PROJETO', 'FATURAMENTO');

-- ---------------------------------------------------------------------
-- 1. VALORES: número → texto
--    Copia exatamente o que está gravado. 1380 vira "1380",
--    23032026.01 vira "23032026.01". Nada é arredondado.
-- ---------------------------------------------------------------------
update public.item_field_values v
   set value = to_jsonb(v.value #>> '{}')
  from public.custom_field_defs d
 where d.id = v.field_def_id
   and d.space_id = 'b48d768b-84c7-4002-8161-aee33543e180'
   and d.name in ('NR. Proposta', 'Cód. Projeto', 'HORAS DO PROJETO')
   and jsonb_typeof(v.value) = 'number';

-- ---------------------------------------------------------------------
-- 2. TIPO do campo: número → texto
-- ---------------------------------------------------------------------
update public.custom_field_defs
   set type = 'text'
 where space_id = 'b48d768b-84c7-4002-8161-aee33543e180'
   and name in ('NR. Proposta', 'Cód. Projeto', 'HORAS DO PROJETO')
   and type = 'number';

-- ---------------------------------------------------------------------
-- 3. ZERO À ESQUERDA que o tipo número tinha comido
--
--    Os códigos seguem DDMMYYYY (8 dígitos), às vezes com sufixo de
--    versão (10). Quem ficou com 7 ou 9 dígitos é porque o dia era de
--    1 a 9 e o zero da frente sumiu ao virar número: "06012022" estava
--    gravado como 6012022.  São 74 valores (33 em Cód. Projeto,
--    41 em NR. Proposta) — a lista completa foi conferida antes.
--
--    Não mexe em 22.202, 90523, 0 e 26022021012: estão fora do padrão
--    DDMMYYYY e seriam chute. Confira esses quatro na mão.
-- ---------------------------------------------------------------------
update public.item_field_values v
   set value = to_jsonb('0' || (v.value #>> '{}'))
  from public.custom_field_defs d
 where d.id = v.field_def_id
   and d.space_id = 'b48d768b-84c7-4002-8161-aee33543e180'
   and d.name in ('NR. Proposta', 'Cód. Projeto')
   and jsonb_typeof(v.value) = 'string'
   and length(split_part(v.value #>> '{}', '.', 1)) in (7, 9);

-- ---------------------------------------------------------------------
-- 4. "Tehconn" → "Techconn"
--    A opção nasceu com erro de digitação na lista do FATURAMENTO e os
--    cards foram preenchidos com ela. Enquanto estiver escrita errada,
--    nenhum card leva esse valor para o FINANCEIRO, que grava
--    "Techconn": em lista suspensa a opção precisa existir nos dois.
-- ---------------------------------------------------------------------
update public.custom_field_defs d
   set config = jsonb_set(d.config, '{options}', x.opts)
  from (
    select d2.id,
           jsonb_agg(case when o = 'Tehconn' then 'Techconn' else o end order by ord) as opts
      from public.custom_field_defs d2,
           lateral jsonb_array_elements_text(d2.config -> 'options') with ordinality as t(o, ord)
     where d2.space_id = 'b48d768b-84c7-4002-8161-aee33543e180'
       and d2.name = 'FATURAMENTO'
     group by d2.id
  ) x
 where d.id = x.id
   and d.config -> 'options' ? 'Tehconn';

update public.item_field_values v
   set value = '"Techconn"'::jsonb
  from public.custom_field_defs d
 where d.id = v.field_def_id
   and d.space_id = 'b48d768b-84c7-4002-8161-aee33543e180'
   and d.name = 'FATURAMENTO'
   and v.value = '"Tehconn"'::jsonb;

commit;

-- =====================================================================
-- CONFERÊNCIA — o resultado deve mostrar os 12 campos em pares do
-- mesmo tipo. Rode depois do commit.
-- =====================================================================
select
  coalesce(p.name, f.name)            as campo,
  p.name                              as em_projetos,
  p.type::text                        as tipo_projetos,
  f.name                              as em_financeiro,
  f.type::text                        as tipo_financeiro,
  case
    when p.id is null or f.id is null then 'só existe de um lado'
    when p.type = f.type              then 'ok'
    else                                   'AINDA DIFERENTE'
  end                                 as situacao
from (select * from public.custom_field_defs
       where space_id = 'b48d768b-84c7-4002-8161-aee33543e180') p
full join (select * from public.custom_field_defs
            where space_id = '2311313b-66c3-4d99-bb8f-1c7d8697bac0') f
  on lower(regexp_replace(translate(p.name,
       'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇáàâãäéèêëíìîïóòôõöúùûüç',
       'AAAAAEEEEIIIIOOOOOUUUUCaaaaaeeeeiiiiooooouuuuc'), '[^A-Za-z0-9]', '', 'g'))
   = lower(regexp_replace(translate(f.name,
       'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇáàâãäéèêëíìîïóòôõöúùûüç',
       'AAAAAEEEEIIIIOOOOOUUUUCaaaaaeeeeiiiiooooouuuuc'), '[^A-Za-z0-9]', '', 'g'))
order by situacao desc, campo;

-- =====================================================================
-- COMO VOLTAR ATRÁS (só se precisar)
--
--   begin;
--   update public.item_field_values v
--      set value = b.valor_antigo
--     from public.backup_campos_20261201 b
--    where b.value_id = v.id;
--   update public.custom_field_defs d
--      set type = b.tipo_antigo::field_type, config = b.config_antiga
--     from (select distinct field_def_id, tipo_antigo, config_antiga
--             from public.backup_campos_20261201) b
--    where d.id = b.field_def_id;
--   commit;
--
-- A tabela de backup pode ser apagada depois que você homologar:
--   drop table public.backup_campos_20261201;
-- =====================================================================
