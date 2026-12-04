-- Integração matrícula → financeiro: ao mudar valor/descontos da matrícula, atualiza só as
-- mensalidades futuras (ainda não vencidas e sem pagamento). Pagas, vencidas e em atraso não mudam.
-- Boleto já emitido de parcela alterada fica sinalizado para substituição no banco.

alter table public.parcelas add column if not exists boleto_atualizar boolean not null default false;

create or replace view public.v_parcelas with (security_invoker = true) as
 SELECT p.id, p.matricula_id, p.aluno_id, p.escola_id, p.numero, p.descricao, p.vencimento, p.valor_bruto, p.desconto, p.valor,
    p.valor_pago, p.data_pagamento, p.forma_pagamento, p.status, p.boleto_emitido, p.boleto_data, p.boleto_situacao,
    p.nf_emitida, p.nf_numero, p.nf_data, p.obs, p.created_at, p.updated_at,
    CASE WHEN p.status = 'paga' THEN 'pago' WHEN p.status = 'cancelada' THEN 'cancelada'
         WHEN p.vencimento < CURRENT_DATE THEN 'atrasado' WHEN p.status = 'parcial' THEN 'parcial' ELSE 'pendente' END AS situacao,
    (GREATEST(p.valor - p.valor_pago, 0))::numeric(10,2) AS em_aberto,
    a.nome AS aluno_nome, a.familia_id, m.ano_letivo, m.serie, m.turma_id, t.nome AS turma_nome, r.nome AS resp_nome, e.nome AS escola_nome,
    p.parte, p.partes, p.boleto_atualizar
   FROM parcelas p
     JOIN alunos a ON a.id = p.aluno_id
     JOIN matriculas m ON m.id = p.matricula_id
     JOIN escolas e ON e.id = p.escola_id
     LEFT JOIN turmas t ON t.id = m.turma_id
     LEFT JOIN responsaveis r ON r.id = m.resp_financeiro_id;

create table if not exists public.historico_mensalidade (
  id uuid primary key default gen_random_uuid(),
  matricula_id uuid not null references public.matriculas(id) on delete cascade,
  escola_id uuid not null references public.escolas(id),
  em timestamptz not null default now(),
  usuario_id uuid default auth.uid(),
  usuario_nome text,
  vigencia date not null,
  valor_anterior numeric(10,2),
  valor_novo numeric(10,2),
  desconto_anterior numeric(10,2),
  desconto_novo numeric(10,2),
  parcelas_atualizadas int not null default 0,
  boletos_a_substituir int not null default 0,
  detalhe jsonb
);
create index if not exists historico_mensalidade_mat on public.historico_mensalidade(matricula_id, em desc);
alter table public.historico_mensalidade enable row level security;
drop policy if exists hm_sel on public.historico_mensalidade;
create policy hm_sel on public.historico_mensalidade for select to authenticated
  using (public.app_ve_escola(escola_id) and (public.app_ve('financeiro') or public.app_pode('matricula')));
revoke insert, update, delete on public.historico_mensalidade from authenticated, anon;
grant select on public.historico_mensalidade to authenticated;

-- p_valor_anterior / p_desc_anterior: valores antes da edição (enviados pela tela, só para o histórico)
create or replace function public.atualizar_mensalidades_futuras(p_matricula uuid, p_vigencia date default null,
  p_valor_anterior numeric default null, p_desc_anterior numeric default null)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare m public.matriculas; d numeric; ini date; n int := 0; nb int := 0; det jsonb; nome text;
begin
  select * into m from public.matriculas where id = p_matricula;
  if m.id is null then raise exception 'Matrícula não encontrada'; end if;
  if not public.app_ve_escola(m.escola_id) or not (public.app_pode('matricula') or public.app_pode('financeiro')) then
    raise exception 'Sem permissão para alterar mensalidades'; end if;
  if m.status in ('cancelada','transferida') then raise exception 'Matrícula encerrada'; end if;
  ini := greatest(current_date, coalesce(p_vigencia, current_date));
  d := public._desc_regular(m);

  with alvo as (
    select p.id, p.numero, p.vencimento, p.valor as valor_antes, p.boleto_emitido
      from public.parcelas p
     where p.matricula_id = m.id and p.status = 'aberta' and coalesce(p.valor_pago, 0) = 0
       and p.vencimento >= ini and p.parte is null
       and not (p.numero = 1 and (coalesce(m.valor_primeira_parcela, 0) > 0 or m.cond_primeira is not null))
       and (p.valor_bruto, p.desconto) is distinct from (m.valor_mensalidade, d)
  ), upd as (
    update public.parcelas p
       set valor_bruto = m.valor_mensalidade, desconto = d, valor = m.valor_mensalidade - d,
           boleto_atualizar = p.boleto_atualizar or p.boleto_emitido,
           obs = coalesce(p.obs || ' | ', '') || 'Valor atualizado pela matrícula em ' || to_char(now(), 'DD/MM/YYYY')
                 || ' (de R$ ' || replace(a.valor_antes::text, '.', ',') || ')'
      from alvo a where p.id = a.id
    returning p.id, p.numero, p.vencimento, a.valor_antes, p.valor, p.boleto_emitido
  )
  select count(*), count(*) filter (where boleto_emitido),
         coalesce(jsonb_agg(jsonb_build_object('numero', numero, 'vencimento', vencimento, 'de', valor_antes, 'para', valor, 'boleto_emitido', boleto_emitido) order by vencimento), '[]')
    into n, nb, det from upd;

  if n > 0 or p_valor_anterior is distinct from m.valor_mensalidade then
    select pf.nome into nome from public.perfis pf where pf.user_id = auth.uid();
    insert into public.historico_mensalidade(matricula_id, escola_id, usuario_nome, vigencia, valor_anterior, valor_novo,
                                             desconto_anterior, desconto_novo, parcelas_atualizadas, boletos_a_substituir, detalhe)
    values (m.id, m.escola_id, nome, ini, p_valor_anterior, m.valor_mensalidade, p_desc_anterior, d, n, nb, det);
  end if;
  return jsonb_build_object('atualizadas', n, 'boletos_a_substituir', nb, 'vigencia', ini, 'valor', m.valor_mensalidade - d, 'parcelas', det);
end $$;
grant execute on function public.atualizar_mensalidades_futuras(uuid, date, numeric, numeric) to authenticated;

-- ao marcar o boleto como emitido de novo (novo título gerado), some o aviso de substituição
create or replace function public.tg_boleto_atualizado() returns trigger language plpgsql set search_path to '' as $$
begin
  if new.boleto_atualizar and (new.boleto_emitido is distinct from old.boleto_emitido or new.boleto_data is distinct from old.boleto_data)
     and old.boleto_atualizar then
    new.boleto_atualizar := false;
  end if;
  return new;
end $$;
drop trigger if exists parcelas_boleto_atualizado on public.parcelas;
create trigger parcelas_boleto_atualizado before update of boleto_emitido, boleto_data on public.parcelas
  for each row execute function public.tg_boleto_atualizado();
