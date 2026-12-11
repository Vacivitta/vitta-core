import { test } from 'node:test'
import assert from 'node:assert/strict'
import { anuncioDaMensagem, nomeDaCampanhaDoAnuncio, idsDeAnuncio, atribuirAnuncio } from '../src/lib/campanhas/anuncio.ts'

// O referral que a Meta manda na primeira mensagem de um anúncio click-to-WhatsApp
const REFERRAL = {
  source_url: 'https://fb.me/abc123',
  source_id: '120210000000000001',
  source_type: 'ad',
  headline: 'Vacina da gripe 2027',
  body: 'Agende sua dose na Vacivitta',
  media_type: 'image',
  image_url: 'https://scontent.xx.fbcdn.net/img.jpg',
  ctwa_clid: 'ARAkLkA8rmlFeiCktEJQ',
}

test('lê o anúncio do referral, só as chaves conhecidas', () => {
  const a = anuncioDaMensagem({ ...REFERRAL, outra_coisa: 'x' })
  assert.deepEqual(a, {
    id: '120210000000000001', tipo: 'ad', titulo: 'Vacina da gripe 2027', texto: 'Agende sua dose na Vacivitta',
    url: 'https://fb.me/abc123', midia: 'image', imagem: 'https://scontent.xx.fbcdn.net/img.jpg', ctwa_clid: 'ARAkLkA8rmlFeiCktEJQ',
  })
  assert.equal('outra_coisa' in a, false)
})

test('mensagem comum (sem referral) não é anúncio', () => {
  assert.equal(anuncioDaMensagem(undefined), null)
  assert.equal(anuncioDaMensagem(null), null)
  assert.equal(anuncioDaMensagem('x'), null)
  assert.equal(anuncioDaMensagem([]), null)
  assert.equal(anuncioDaMensagem({}), null)
  assert.equal(anuncioDaMensagem({ source_type: 'ad' }), null)
})

test('recusa link que não é http(s) e id com caractere estranho; corta texto longo', () => {
  const a = anuncioDaMensagem({ source_id: '12 OR 1=1', headline: 'x'.repeat(500), source_url: 'javascript:alert(1)', image_url: 'data:image/png;base64,AA' })
  assert.equal(a.id, null)
  assert.equal(a.url, null)
  assert.equal(a.imagem, null)
  assert.equal(a.titulo.length, 300)
})

test('nome da campanha criada sozinha', () => {
  assert.equal(nomeDaCampanhaDoAnuncio(anuncioDaMensagem(REFERRAL)), 'Anúncio: Vacina da gripe 2027')
  assert.equal(nomeDaCampanhaDoAnuncio(anuncioDaMensagem({ source_id: '99' })), 'Anúncio: id 99')
  assert.equal(nomeDaCampanhaDoAnuncio(anuncioDaMensagem({ headline: 'y'.repeat(300) })).length, 120)
})

test('ids digitados na tela: por linha, vírgula ou espaço, sem repetir e sem lixo', () => {
  assert.deepEqual(idsDeAnuncio('111\n222, 333 ;111\n\n  abc-1_2  <script>'), ['111', '222', '333', 'abc-1_2'])
  assert.deepEqual(idsDeAnuncio(''), [])
})

// Supabase falso: campanhas (com .contains) e a RPC de atribuição
function falso(campanhas = []) {
  const rpcs = []
  return {
    campanhas, rpcs,
    rpc(nome, args) { rpcs.push({ nome, args }); return Promise.resolve({ error: null }) },
    from(tabela) {
      assert.equal(tabela, 'campanhas')
      const filtros = []
      let novo = null
      const api = {
        select() { return api },
        eq(c, v) { filtros.push(l => l[c] === v); return api },
        contains(c, v) { filtros.push(l => v.every(x => (l[c] ?? []).includes(x))); return api },
        order() { return api },
        limit() { return Promise.resolve({ data: campanhas.filter(l => filtros.every(f => f(l))), error: null }) },
        insert(linha) { novo = { id: `c${campanhas.length + 1}`, ...linha }; campanhas.push(novo); return api },
        maybeSingle() { return Promise.resolve({ data: novo, error: null }) },
      }
      return api
    },
  }
}

test('anúncio já cadastrado numa campanha da unidade: liga o lead a ela', async () => {
  const sb = falso([
    { id: 'outra-unidade', unit_id: 'u2', meta_ad_ids: ['120210000000000001'] },
    { id: 'gripe', unit_id: 'u1', meta_ad_ids: ['555', '120210000000000001'] },
  ])
  const id = await atribuirAnuncio(sb, 'u1', 'lead-1', anuncioDaMensagem(REFERRAL))
  assert.equal(id, 'gripe')
  assert.equal(sb.campanhas.length, 2)
  assert.deepEqual(sb.rpcs[0], { nome: 'atribuir_campanha_lead', args: {
    p_lead_id: 'lead-1', p_campanha_id: 'gripe', p_origem: 'anuncio', p_fbclid: null, p_click_id: 'ARAkLkA8rmlFeiCktEJQ',
    p_dados_extras: { anuncio_id: '120210000000000001', titulo: 'Vacina da gripe 2027', url: 'https://fb.me/abc123' },
  } })
})

test('anúncio que ninguém cadastrou: cria a campanha "Anúncio: título" com o id e liga o lead', async () => {
  const sb = falso([])
  const id = await atribuirAnuncio(sb, 'u1', 'lead-1', anuncioDaMensagem(REFERRAL))
  assert.equal(id, 'c1')
  assert.deepEqual(sb.campanhas[0], { id: 'c1', unit_id: 'u1', nome: 'Anúncio: Vacina da gripe 2027', plataforma: 'meta', meta_ad_ids: ['120210000000000001'], ativa: true })
  // a próxima pessoa do mesmo anúncio cai na mesma campanha
  assert.equal(await atribuirAnuncio(sb, 'u1', 'lead-2', anuncioDaMensagem(REFERRAL)), 'c1')
  assert.equal(sb.campanhas.length, 1)
})

test('anúncio sem id não cria campanha nem atribui', async () => {
  const sb = falso([])
  assert.equal(await atribuirAnuncio(sb, 'u1', 'lead-1', anuncioDaMensagem({ headline: 'Só título' })), null)
  assert.equal(sb.campanhas.length, 0)
  assert.equal(sb.rpcs.length, 0)
})
