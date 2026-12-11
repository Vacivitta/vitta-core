// Um cliente Supabase falso, só com o que o motor V2.0 usa. Serve para
// provar o comportamento da engine, do lock e das ações sem precisar do banco:
// a semântica é a do supabase-js (encadeamento de filtros, upsert com
// ignoreDuplicates, .single()/.maybeSingle(), count com head).
//
// Tabelas: Map (chave → linha) para as que têm chave natural
// (automacao_locks), array para as outras.

export function criarSupabaseFalso(seed = {}) {
  const dados = {
    automacao_locks: new Map(seed.automacao_locks ?? []),
    automacao_execucoes: [...(seed.automacao_execucoes ?? [])],
    automacao_fluxos: [...(seed.automacao_fluxos ?? [])],
    leads: [...(seed.leads ?? [])],
    ...seed,
  }

  function linhasDe(nome) {
    const tabela = dados[nome]
    if (Array.isArray(tabela)) return tabela
    if (tabela instanceof Map) return [...tabela.values()]
    return []
  }

  function chaveDe(nome, linha) {
    if (dados[nome] instanceof Map) {
      return nome === 'automacao_locks'
        ? `${linha.lead_id}|${linha.fluxo_id}`
        : linha.id
    }
    return linha.id
  }

  function casa(linha, filtro) {
    const [campo, valor] = filtro
    if (valor === null) return linha[campo] === null || linha[campo] === undefined
    if (valor && typeof valor === 'object') {
      if ('lt' in valor) return new Date(linha[campo]) < new Date(valor.lt)
      if ('gte' in valor) return new Date(linha[campo]) >= new Date(valor.gte)
      if ('lte' in valor) return new Date(linha[campo]) <= new Date(valor.lte)
      if ('contains' in valor) return valor.contains.every(v => (linha[campo] ?? []).includes(v))
      if ('neq' in valor) return linha[campo] !== valor.neq
      if ('in' in valor) return valor.in.includes(linha[campo])
      if ('not' in valor) {
        const { op, valor: alvo } = valor.not
        if (op === 'is') return op === 'is' ? (linha[campo] === null) !== (alvo === null) : true
        return true
      }
    }
    return linha[campo] === valor
  }

  function filtradas(nome, filtros) {
    return linhasDe(nome).filter(linha => filtros.every(filtro => casa(linha, filtro)))
  }

  function builder(nome) {
    // Tabela que o código usa e o fake não conhece: nasce vazia.
    if (!(nome in dados)) dados[nome] = []

    const filtros = []
    let metodo = 'select'
    let corpo = null
    let opcoesSelect = {}

    const api = {
      select(colunas, opcoes) {
        // select é só a projeção: não muda a operação que está em curso
        // (insert/update/delete com .select() devolvem as linhas afetadas).
        opcoesSelect = opcoes ?? {}
        return api
      },
      insert(linha) {
        metodo = 'insert'
        corpo = linha
        return api
      },
      upsert(linha, opcoes = {}) {
        metodo = 'upsert'
        corpo = linha
        api._opcoesUpsert = opcoes
        return api
      },
      update(valores) {
        metodo = 'update'
        corpo = valores
        return api
      },
      delete() {
        metodo = 'delete'
        return api
      },
      eq(campo, valor) { filtros.push([campo, valor]); return api },
      neq(campo, valor) { filtros.push([campo, { neq: valor }]); return api },
      lt(campo, valor) { filtros.push([campo, { lt: valor }]); return api },
      gte(campo, valor) { filtros.push([campo, { gte: valor }]); return api },
      lte(campo, valor) { filtros.push([campo, { lte: valor }]); return api },
      contains(campo, valores) { filtros.push([campo, { contains: valores }]); return api },
      in(campo, valores) { filtros.push([campo, { in: valores }]); return api },
      not(campo, op, valor) { filtros.push([campo, { not: { op, valor } }]); return api },
      order() { return api },
      limit() { return api },
      // maybeSingle/single devolvem uma linha, como o supabase-js (não a lista)
      maybeSingle() { api._umaLinha = true; return Promise.resolve(api._resultado()) },
      single() { return Promise.resolve(api._resultado()) },
      _opcoesUpsert: {},
      _resultado(comoLista = false) {
        const alvos = filtradas(nome, filtros)

        if (metodo === 'insert' && Array.isArray(corpo)) {
          const linhas = corpo.map(c => ({ id: c.id ?? crypto.randomUUID(), ...c }))
          dados[nome].push(...linhas)
          return { data: linhas, error: null, count: linhas.length }
        }

        if (metodo === 'insert') {
          const linha = { id: corpo.id ?? crypto.randomUUID(), ...corpo }
          if (dados[nome] instanceof Map) dados[nome].set(chaveDe(nome, linha), linha)
          else dados[nome].push(linha)
          return { data: opcoesSelect.count ? null : linha, error: null, count: 1 }
        }

        if (metodo === 'upsert') {
          const ignorar = api._opcoesUpsert?.ignoreDuplicates
          const existente = dados[nome] instanceof Map
            ? dados[nome].get(chaveDe(nome, corpo))
            : linhasDe(nome).find(l => l.id === corpo.id)
          if (existente && ignorar) {
            // ON CONFLICT DO NOTHING: não escreve e não devolve linha
            return { data: [], error: null, count: 0 }
          }
          const linha = { ...(existente ?? {}), ...corpo }
          if (dados[nome] instanceof Map) dados[nome].set(chaveDe(nome, linha), linha)
          else {
            const indice = dados[nome].indexOf(existente)
            if (existente && indice >= 0) dados[nome][indice] = linha
            else dados[nome].push(linha)
          }
          return { data: [linha], error: null, count: 1 }
        }

        if (metodo === 'update') {
          for (const linha of alvos) Object.assign(linha, corpo)
          // .maybeSingle() depois de um update devolve a linha (ou null), não a lista
          if (!comoLista && api._umaLinha) return { data: alvos[0] ?? null, error: null, count: alvos.length }
          return { data: opcoesSelect.count ? null : alvos, error: null, count: alvos.length }
        }

        if (metodo === 'delete') {
          for (const linha of alvos) {
            if (dados[nome] instanceof Map) dados[nome].delete(chaveDe(nome, linha))
            else {
              const indice = dados[nome].indexOf(linha)
              if (indice >= 0) dados[nome].splice(indice, 1)
            }
          }
          return { data: opcoesSelect.count ? null : alvos, error: null, count: alvos.length }
        }

        // select
        if (opcoesSelect.count) return { data: null, error: null, count: alvos.length }
        if (comoLista) return { data: alvos, error: null, count: alvos.length }
        return { data: alvos[0] ?? null, error: null, count: alvos.length }
      },
      then(resolve, reject) {
        return Promise.resolve(api._resultado(true)).then(resolve, reject)
      },
    }

    return api
  }

  return {
    from: (nome) => builder(nome),
    _dados: dados,
  }
}
