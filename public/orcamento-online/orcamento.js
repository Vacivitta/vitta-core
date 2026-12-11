/* =====================================================================
   Vacivitta · Orçamento online (página pública enviada ao cliente)
   ---------------------------------------------------------------------
   Esta página não busca nada sozinha: ela lê o objeto global
   window.VACIVITTA_DADOS = { orcamento, catalogo, unidades }

   - Em produção, o VittaDesk deve gerar esse objeto no servidor
     (ver GUIA-IMPLEMENTACAO.md, passos 3 e 4).
   - Para testar localmente, data/dados.js já traz um exemplo.
     Abra index.html?unidade=salto (ou outro slug) para ver outra unidade.
   ===================================================================== */
{
  const D = window.VACIVITTA_DADOS;
  const $ = s => document.querySelector(s);

  /* ---------- helpers ---------- */
  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const brl = v => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const round2 = v => Math.floor(v * 100 + 1e-6) / 100;   // mesmo arredondamento do VittaDesk (6.280,92)
  const dataBR = iso => iso.split("-").reverse().join("/");
  const waLink = (num, msg) => `https://wa.me/${num}${msg ? "?text=" + encodeURIComponent(msg) : ""}`;

  /* ---------- dados ---------- */
  const O = D.orcamento;
  const params = new URLSearchParams(location.search);
  const unidadeSlug = params.get("unidade") || O.unidade_slug;
  const U = D.unidades.unidades.find(u => u.slug === unidadeSlug) || D.unidades.unidades.find(u => u.slug === O.unidade_slug);
  const CENTRAL = D.unidades.central;
  const catalogo = Object.fromEntries(D.catalogo.map(c => [c.produto_vittadesk, c]));

  // Junta cada item do orçamento com o catálogo (foto, descrição, "protege contra"...)
  const itens = O.itens.map(it => {
    const c = catalogo[it.produto] || {};
    return {
      nome: c.nome || it.produto,
      marca: c.marca || "",
      categoria: c.categoria || "Vacina",
      cor: c.cor || "#1673e6",
      desc: c.descricao || it.descricao || "",
      protege: c.protege_contra || [],
      via: c.aplicacao || "—",
      tipo: c.tipo || "—",
      img: c.imagem || null,
      fit: c.imagem_fit || "contain",
      qtd: it.quantidade,
      unit: it.valor_unitario
    };
  });

  const total = itens.reduce((s, i) => s + i.qtd * i.unit, 0);
  const doses = itens.reduce((s, i) => s + i.qtd, 0);
  const precoCom = p => round2(total * (1 - p.desconto));
  const waUnidade = U.whatsapp_numero || CENTRAL.whatsapp_numero;

  /* ---------- visualizado ----------
     Avisa o VittaDesk que o paciente abriu. Só o navegador roda este script:
     a prévia do link no WhatsApp lê o HTML e não conta como visualização. */
  if (O.token && O.status === "enviado") {
    fetch("/api/orcamento/visualizado", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: O.token }),
      keepalive: true
    }).catch(() => {});
  }

  /* ---------- textos do topo ---------- */
  document.title = `Seu plano vacinal · ${U.nome}`;
  document.querySelectorAll('[data-bind="numero"]').forEach(e => e.textContent = "Orçamento #" + O.numero);
  document.querySelectorAll('[data-bind="saudacao"]').forEach(e => e.textContent = `Olá, ${O.paciente_nome}! 👋`);
  document.querySelectorAll('[data-bind="responsavel"]').forEach(e => e.textContent = O.responsavel_nome);
  document.querySelectorAll('[data-bind="unidade"]').forEach(e => e.textContent = U.nome);
  if (U.foto) { $("#coverImg").style.backgroundImage = `url("${U.foto}")`; }
  else { $("#coverImg").style.background = "linear-gradient(180deg,#123f7a 0,#123f7a 255px,#1660b8 85%,#1a8fb8 100%)"; }
  $("#metaValid").textContent = "Válido até " + dataBR(O.valido_ate).slice(0, 5);

  /* ---------- validade ---------- */
  const fim = new Date(O.valido_ate + "T00:00:00");
  const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
  const dias = Math.round((fim - hoje) / 864e5);
  $("#daysLeft").textContent = Math.max(0, dias);
  if (dias < 0 || O.status === "expirado") $("#expired").hidden = false;

  /* ---------- resumo ---------- */
  $("#fVax").textContent = itens.length;
  $("#fDoses").textContent = doses;
  $("#totalTabela").textContent = brl(total);
  $("#stickyVal").textContent = brl(total);
  $("#heroPrice").innerHTML = `<small>R$</small>${esc(total.toLocaleString("pt-BR", { minimumFractionDigits: 2 }))}`;
  const maxDesc = Math.max(0, ...O.condicoes_pagamento.map(p => p.desconto));
  $("#heroSave").textContent = maxDesc ? `Até ${Math.round(maxDesc * 100)}% off pagando à vista` : "Pagamento na unidade";

  /* ---------- faixa "protege contra" ---------- */
  const doencas = [...new Set(itens.flatMap(i => i.protege))];
  $("#fDis").textContent = doencas.length;
  $("#shieldTitle").textContent = `Protege contra ${doencas.length} ${doencas.length === 1 ? "doença" : "doenças"}`;
  const chips = doencas.map(d => `<span class="chip">${esc(d)}</span>`).join("");
  $("#track").innerHTML = chips + chips;   // duplicado para o loop contínuo
  if (!doencas.length) $(".shield").hidden = true;

  /* ---------- cartões das vacinas ---------- */
  const iconSeringa = `<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m18 2 4 4M17 7l3-3M19 9 8.7 19.3a2.4 2.4 0 0 1-3.4 0l-.6-.6a2.4 2.4 0 0 1 0-3.4L15 5M9 11l4 4M5 19l-3 3M14 4l6 6"/></svg>`;
  const iconZoom = `<span class="zoom-ico"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="#10253f" stroke-width="3" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4M11 8v6M8 11h6"/></svg></span>`;
  $("#vaxList").innerHTML = itens.map((v, i) => `
    <article class="vax reveal" style="transition-delay:${i * 60}ms">
      <button class="vax-head" aria-expanded="false">
        <div class="vax-img fit-${esc(v.fit)}" ${v.img ? `data-zoom="${i}"` : ""}>
          ${v.img ? `<img src="${esc(v.img)}" alt="Caixa da vacina ${esc(v.nome)}" loading="lazy">${iconZoom}`
                  : `<div class="ph">${iconSeringa}</div>`}
        </div>
        <div class="vax-main">
          <span class="tag" style="background:${esc(v.cor)}1a;color:${esc(v.cor)}">${esc(v.categoria)}</span>
          <div class="vax-name">${esc(v.nome)}</div>
          <div class="vax-brand">${esc(v.marca)}</div>
          <div class="vax-price">
            <span class="doses">${v.qtd} ${v.qtd > 1 ? "doses" : "dose"} × ${brl(v.unit)}</span>
            <b>${brl(v.qtd * v.unit)}</b>
          </div>
        </div>
        <span class="chev"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg></span>
      </button>
      <div class="vax-body"><div><div class="vax-inner">
        ${v.desc ? `<p class="vax-desc">${esc(v.desc)}</p>` : ""}
        ${v.protege.length ? `<div class="vax-sub">Protege contra</div>
        <div class="chips">${v.protege.map(p => `<span class="chip">${esc(p)}</span>`).join("")}</div>` : ""}
        <div class="meta">
          <div><small>Aplicação</small><b>${esc(v.via)}</b></div>
          <div><small>Tipo</small><b>${esc(v.tipo)}</b></div>
        </div>
      </div></div></div>
    </article>`).join("") + `<div class="hint">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="9"/><path d="M12 8v4m0 4h.01"/></svg>
      O esquema de doses é confirmado pela enfermeira no atendimento</div>`;

  document.querySelectorAll(".vax-head").forEach(btn => btn.addEventListener("click", () => {
    const card = btn.parentElement, open = !card.classList.contains("open");
    card.classList.toggle("open", open);
    btn.setAttribute("aria-expanded", open);
  }));

  /* ---------- foto ampliada ---------- */
  const lb = $("#lb");
  document.querySelectorAll("[data-zoom]").forEach(el => el.addEventListener("click", e => {
    e.stopPropagation();
    const v = itens[+el.dataset.zoom];
    const box = $("#lbImg");
    box.className = "lb-img " + (v.fit === "cover" ? "cover" : v.fit === "white" ? "white" : "");
    box.querySelector("img").src = v.img;
    box.querySelector("img").alt = "Caixa da vacina " + v.nome;
    $("#lbName").textContent = v.nome;
    $("#lbBrand").textContent = v.marca;
    lb.classList.add("show");
  }));
  lb.addEventListener("click", e => { if (e.target === lb || e.target.closest("#lbClose")) lb.classList.remove("show"); });
  addEventListener("keydown", e => { if (e.key === "Escape") lb.classList.remove("show"); });

  /* ---------- condições de pagamento (só informativo: o pagamento é no balcão) ---------- */
  $("#payList").innerHTML = O.condicoes_pagamento.map((p, i) => {
    const v = precoCom(p), off = Math.round(p.desconto * 100), melhor = p.desconto === maxDesc;
    const sub = p.parcelas_max ? `${p.parcelas_max}x de ${brl(round2(v / p.parcelas_max))}` : `economia de ${brl(total - v)}`;
    return `<div class="cond">
      <i style="background:${melhor ? "#eafaf1" : "#eef5ff"};color:${melhor ? "var(--green-dark)" : "var(--blue-deep)"}">-${off}%</i>
      <div class="cond-txt"><b>${esc(p.titulo)}</b><span>${esc(p.detalhe)}</span></div>
      <div class="cond-val"><b>${brl(v)}</b><small>${sub}</small></div>
    </div>`;
  }).join("");

  /* ---------- unidade ---------- */
  const box = $("#unitPhotoBox");
  if (U.foto) { $("#unitPhoto").src = U.foto; $("#unitPhoto").alt = "Fachada da " + U.nome; }
  else box.remove();

  const linhaBairro = [U.bairro, `${U.cidade}, ${U.uf}`].filter(Boolean).join(" · ");
  const rows = [
    `<a class="unit-row" href="${esc(U.mapa_link)}" target="_blank" rel="noopener">
      <i>📍</i><div><b>${esc(U.endereco)}</b><span>${esc((U.complemento ? U.complemento + " · " : "") + linhaBairro)}</span></div>
      <span class="go">Rotas</span></a>`,
    U.whatsapp ? `<a class="unit-row" href="${esc(waLink(U.whatsapp_numero))}" target="_blank" rel="noopener">
      <i>💬</i><div><b>${esc(U.whatsapp)}</b><span>WhatsApp da unidade</span></div>
      <span class="go">Conversar</span></a>` : "",
    `<a class="unit-row" href="${esc(U.telefone_link)}">
      <i>📞</i><div><b>${esc(U.telefone)}</b><span>${U.telefone.startsWith("0800") ? "Central Vacivitta" : "Telefone da unidade"}</span></div>
      <span class="go">Ligar</span></a>`,
    `<div class="unit-row"><i>🗓️</i><div><b>Emitido em ${dataBR(O.emitido_em)}</b><span>Válido até ${dataBR(O.valido_ate)}</span></div></div>`
  ];
  $("#unitCard").innerHTML = rows.join("");

  $("#legal").innerHTML = `${esc(U.nome)}${U.cnpj ? " · CNPJ " + esc(U.cnpj) : ""}<br>Este orçamento é válido até ${dataBR(O.valido_ate)}.`;

  /* ---------- WhatsApp ---------- */
  $("#waBtn").href = waLink(waUnidade, `Olá! Tenho uma dúvida sobre o orçamento #${O.numero}.`);
  $("#waSticky").href = waLink(waUnidade, `Olá! Quero agendar as vacinas do orçamento #${O.numero}.`);
  $("#waFooter").href = waLink(waUnidade);

  /* ---------- barra fixa ---------- */
  const sticky = $("#sticky");
  let actionsVisible = false;
  const toggleSticky = () => sticky.classList.toggle("show", scrollY > 380 && !actionsVisible);
  const obsActions = new IntersectionObserver(es => { actionsVisible = es[0].isIntersecting; toggleSticky(); });
  obsActions.observe($(".actions"));
  addEventListener("scroll", toggleSticky, { passive: true });

  /* ---------- animação de entrada ---------- */
  const obsReveal = new IntersectionObserver(es => es.forEach(e => {
    if (e.isIntersecting) { e.target.classList.add("in"); obsReveal.unobserve(e.target); }
  }), { threshold: .12 });
  document.querySelectorAll(".reveal").forEach(el => obsReveal.observe(el));
}
