/* ==========================================================================
   Controle de boletos: no mês de referência escolhido, lista as mensalidades
   de todas as matrículas ativas e se o boleto já foi emitido.
   Um clique em EMITIDO / NÃO EMITIDO salva na hora (fica guardado na parcela).
   ========================================================================== */
rota("boletos", async (main, _, p) => {
  if (!veMod("financeiro")) { main.innerHTML = vazio("Seu perfil não acessa o financeiro.", "lock"); return; }
  const fin = pode("financeiro");
  const hoje = hojeISO();
  const ano = Number(p.ano || hoje.slice(0, 4)), mes = Number(p.mes || hoje.slice(5, 7)), st = p.st || "";
  const mm = String(mes).padStart(2, "0"), ult = new Date(ano, mes, 0).getDate();
  main.innerHTML = pageHead("receipt", "Controle de boletos", "Mensalidades das matrículas ativas no mês escolhido e a situação do boleto de cada uma.") +
    `<div class="tabs" id="bTabs">${[["", "Todos"], ["nao", "Não emitidos"], ["sim", "Emitidos"], ["subst", "A substituir"]].map(([k, t]) => `<button class="${k === st ? "on" : ""}" data-st="${k}">${t}</button>`).join("")}</div>
    <div class="bar-tools">
      <button class="btn sec sm" id="bAnt" title="Mês anterior"><i data-lucide="chevron-left"></i></button>
      <select id="bMes" style="width:auto">${opts(MESES.map((m, i) => [String(i + 1), m[0].toUpperCase() + m.slice(1)]), String(mes))}</select>
      <select id="bAno" style="width:auto">${opts([ano - 2, ano - 1, ano, ano + 1].map(String), String(ano))}</select>
      <button class="btn sec sm" id="bProx" title="Próximo mês"><i data-lucide="chevron-right"></i></button>
      <input id="bQ" class="grow" placeholder="Aluno, responsável ou CPF" value="${esc(p.q || "")}">
    </div>
    <div id="bKpis"></div>
    <div class="bar-tools"><span class="muted small" id="bCount"></span><div class="grow"></div>
      ${fin ? `<button class="btn sm" id="bMarcar" disabled><i data-lucide="check-check"></i>Marcar selecionados como emitidos</button>` : ""}
      <button class="btn sec sm" id="bXl"><i data-lucide="sheet"></i>Excel</button><button class="btn sec sm" id="bPdf"><i data-lucide="printer"></i>PDF</button></div>
    <div id="bTab">${carregando()}</div>`;
  icons();
  const nav = (o) => ir("#/boletos?" + new URLSearchParams({ ano: $("#bAno").value, mes: $("#bMes").value, st, q: $("#bQ").value, ...o }).toString());
  $$("#bTabs [data-st]").forEach((b) => (b.onclick = () => nav({ st: b.dataset.st })));
  $("#bMes").onchange = () => nav({}); $("#bAno").onchange = () => nav({});
  const passo = (k) => { const d = new Date(ano, mes - 1 + k, 1); nav({ ano: String(d.getFullYear()), mes: String(d.getMonth() + 1) }); };
  $("#bAnt").onclick = () => passo(-1); $("#bProx").onclick = () => passo(1);

  const ATIVA = "(cancelada,transferida)";
  let parc, mats;
  try {
    [parc, mats] = await Promise.all([
      fetchAll(() => filtraEscola(sb.from("v_parcelas").select("*")).gte("vencimento", `${ano}-${mm}-01`).lte("vencimento", `${ano}-${mm}-${ult}`).neq("status", "cancelada").order("aluno_nome").order("vencimento")),
      fetchAll(() => filtraEscola(sb.from("v_matriculas").select("id,aluno_id,aluno_nome,escola_nome,resp_nome,turma_nome,serie,status,ano_letivo,matricula_id:id")).in("ano_letivo", [ano, ano + 1]).not("status", "in", ATIVA).order("aluno_nome")),
    ]);
  } catch (e) { $("#bTab").innerHTML = `<div class="msg err">${esc(erroAmigavel(e))}</div>`; return; }
  // só parcelas de matrículas ativas; matrículas ativas sem mensalidade no mês aparecem como aviso
  const ativas = new Set(mats.map((m) => m.id));
  parc = parc.filter((x) => ativas.has(x.matricula_id));
  const comParcela = new Set(parc.map((x) => x.matricula_id));
  const semParcela = mats.filter((m) => m.ano_letivo === ano && !comParcela.has(m.id));
  await anexarCPF(parc).catch(() => {});
  await anexarCPF(semParcela).catch(() => {});

  let vis = [];
  const desenhar = () => {
    const t = normal($("#bQ").value), td = t.replace(/[.\-\s]/g, "");
    const casa = (x) => !t || normal(`${x.aluno_nome} ${x.resp_nome || ""}`).includes(t) || (soDig(td).length >= 3 && soDig(x.resp_cpf).includes(soDig(td)));
    const base = parc.filter(casa);
    vis = base.filter((x) => (st === "sim" ? x.boleto_emitido : st === "nao" ? !x.boleto_emitido : st === "subst" ? x.boleto_atualizar : true));
    const subst = base.filter((x) => x.boleto_atualizar);
    const emit = base.filter((x) => x.boleto_emitido), pend = base.filter((x) => !x.boleto_emitido);
    const soma = (l) => l.reduce((s, x) => s + Number(x.valor), 0);
    const sem = semParcela.filter(casa);
    $("#bKpis").innerHTML = `<div class="kpis">
      ${kpiCard({ ic: "receipt", cor: "blue", valor: base.length, rotulo: "Boletos do mês", detalhe: money(soma(base)) })}
      ${kpiCard({ ic: "check-circle-2", cor: "green", valor: emit.length, rotulo: "Emitidos", detalhe: money(soma(emit)) })}
      ${kpiCard({ ic: "clock", cor: "red", valor: pend.length, rotulo: "Não emitidos", detalhe: money(soma(pend)) })}</div>
      ${subst.length && st !== "subst" ? `<div class="msg warn" style="margin-bottom:12px"><i data-lucide="refresh-cw"></i><div><b>${subst.length} boleto(s) emitido(s) com valor desatualizado</b> — a mensalidade mudou depois da emissão. Emita o boleto novo (ou atualize o título) no banco e clique em <b>Novo boleto emitido</b>. <a class="link" data-irsubst>Ver lista</a></div></div>` : ""}
      ${sem.length && st !== "sim" ? `<div class="msg warn" style="margin-bottom:12px"><i data-lucide="alert-triangle"></i><div><b>${sem.length} matrícula(s) ativa(s) sem mensalidade em ${esc(MESES[mes - 1])}/${ano}</b> — não há boleto a emitir até a mensalidade ser gerada no financeiro:<br>${sem.map((m) => `<a class="link" href="#/aluno/${m.aluno_id}?aba=financeiro">${esc(m.aluno_nome)}</a>`).join(", ")}</div></div>` : ""}`;
    $$("[data-irsubst]").forEach((a) => (a.onclick = () => nav({ st: "subst" })));
    $("#bCount").textContent = `${vis.length} boleto(s)`;
    if (!vis.length) {
      $("#bTab").innerHTML = vazio(st === "nao" ? "Todos os boletos deste mês já foram emitidos." : "Nenhuma mensalidade neste mês.", st === "nao" ? "party-popper" : "receipt");
      icons(); return;
    }
    $("#bTab").innerHTML = `<div class="scroll"><table><thead><tr>
        ${fin ? '<th><input type="checkbox" id="bAll" style="width:auto"></th>' : ""}
        <th>Aluno</th><th>Resp. financeiro</th><th>CPF do responsável</th>${S.escola ? "" : "<th>Escola</th>"}<th>Mês de referência</th><th class="num">Valor do boleto</th><th>Vencimento</th><th>Boleto</th></tr></thead><tbody>
      ${vis.map((x) => `<tr>
        ${fin ? `<td>${x.boleto_emitido ? "" : `<input type="checkbox" class="bSel" value="${x.id}" style="width:auto">`}</td>` : ""}
        <td><a class="link" href="#/aluno/${x.aluno_id}?aba=financeiro">${esc(x.aluno_nome)}</a><div class="small muted">${esc(x.turma_nome || x.serie || "")} · parcela ${esc(numParcTxt(x))}${x.status === "paga" ? ' · <span class="pos">paga</span>' : ""}</div></td>
        <td>${esc(x.resp_nome || "—")}</td>
        <td style="white-space:nowrap">${cpfCel(x)}</td>
        ${S.escola ? "" : `<td>${esc(x.escola_nome)}</td>`}
        <td>${esc(mesRef(x.vencimento))}</td>
        <td class="num money">${money(x.valor)}</td>
        <td>${dataBR(x.vencimento)}</td>
        <td>${botaoBoleto(x, fin)}</td>
      </tr>`).join("")}</tbody></table></div>`;
    icons(); ligar();
  };
  function botaoBoleto(x, edit) {
    const on = !!x.boleto_emitido, dica = on ? `Emitido em ${dataBR(x.boleto_data)}` : "Boleto ainda não emitido";
    if (on && x.boleto_atualizar) return `<span class="tag warn" title="Valor mudou depois da emissão do boleto (emitido em ${esc(dataBR(x.boleto_data))})">SUBSTITUIR</span>${edit ? `<div style="margin-top:4px"><button type="button" class="btn sm" data-novo="${x.id}"><i data-lucide="check"></i>Novo boleto emitido</button></div>` : ""}`;
    if (!edit) return `<span class="tag ${on ? "ok" : "warn"}" title="${esc(dica)}">${on ? "EMITIDO" : "NÃO EMITIDO"}</span>`;
    return `<button type="button" class="sn ${on ? "on" : ""}" data-bol="${x.id}" title="${esc(dica)} — clique para alterar" style="min-width:118px"><span>${on ? "EMITIDO" : "NÃO EMITIDO"}</span></button>${on && x.boleto_data ? `<div class="small muted">${dataBR(x.boleto_data)}</div>` : ""}`;
  }
  async function salvar(ids, emitido) {
    const upd = { boleto_emitido: emitido, boleto_data: emitido ? hojeISO() : null, boleto_atualizar: false };
    const { error } = await sb.from("parcelas").update(upd).in("id", ids);
    if (error) { toast(erroAmigavel(error), true); return false; }
    parc.forEach((x) => ids.includes(x.id) && Object.assign(x, upd));
    return true;
  }
  function ligar() {
    $$("button[data-bol]").forEach((b) => (b.onclick = async () => {
      const x = parc.find((y) => y.id === b.dataset.bol); b.disabled = true;
      if (await salvar([x.id], !x.boleto_emitido)) { toast(x.boleto_emitido ? "Boleto marcado como emitido." : "Boleto marcado como não emitido."); desenhar(); }
      else b.disabled = false;
    }));
    $$("button[data-novo]").forEach((b) => (b.onclick = async () => { b.disabled = true; if (await salvar([b.dataset.novo], true)) { toast("Boleto novo registrado."); desenhar(); } else b.disabled = false; }));
    const bm = $("#bMarcar");
    const conta = () => { if (!bm) return; const n = $$(".bSel:checked").length; bm.disabled = !n; bm.innerHTML = `<i data-lucide="check-check"></i>Marcar ${n || ""} selecionado(s) como emitido(s)`; icons(); };
    $$(".bSel").forEach((c) => (c.onchange = conta));
    if ($("#bAll")) $("#bAll").onchange = (e) => { $$(".bSel").forEach((c) => (c.checked = e.target.checked)); conta(); };
    if (bm) bm.onclick = async () => { const ids = $$(".bSel:checked").map((c) => c.value); if (ids.length && (await salvar(ids, true))) { toast(`${ids.length} boleto(s) marcado(s) como emitido(s).`); desenhar(); } };
  }
  $("#bQ").oninput = desenhar;
  desenhar();
  const linhas = () => vis.map((x) => ({ Aluno: x.aluno_nome, "Resp. financeiro": x.resp_nome || "", "CPF do responsável": x.resp_cpf ? fmtCPF(x.resp_cpf) : "", Escola: x.escola_nome, "Mês de referência": mesRef(x.vencimento), Parcela: numParcTxt(x), "Valor do boleto": Number(x.valor), Vencimento: dataBR(x.vencimento), Boleto: x.boleto_atualizar ? "Substituir (valor mudou)" : x.boleto_emitido ? "Emitido" : "Não emitido", "Data de emissão": dataBR(x.boleto_data) }));
  $("#bXl").onclick = () => exportXLSX(linhas(), `boletos-${ano}-${mm}`);
  $("#bPdf").onclick = () => relatorioPDF(`Controle de boletos — ${MESES[mes - 1]}/${ano}`, linhas().map((l) => ({ ...l, "Valor do boleto": money(l["Valor do boleto"]) })));
});
