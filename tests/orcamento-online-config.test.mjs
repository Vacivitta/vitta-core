import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  numeroWhatsapp, linkTelefone, validarUnidade, validarVacina, tipoDaImagem,
} from '../src/lib/orcamento-online/config.ts'

test('whatsapp: telefone digitado vira número do wa.me', () => {
  assert.equal(numeroWhatsapp('(11) 94339-4444'), '5511943394444')
  assert.equal(numeroWhatsapp('+55 11 94339-4444'), '5511943394444')
  assert.equal(numeroWhatsapp('(11) 2429-2154'), '551124292154')
  assert.equal(numeroWhatsapp('94339-4444'), null)
})

test('telefone: link tel com DDI; 0800 sem DDI', () => {
  assert.equal(linkTelefone('(11) 2429-2154'), 'tel:+551124292154')
  assert.equal(linkTelefone('0800 123 3333'), 'tel:08001233333')
  assert.equal(linkTelefone('123'), null)
})

test('unidade: deriva os links, limpa vazios e recusa o que não serve', () => {
  const r = validarUnidade({
    endereco: ' Av. Plaza, 70 ', complemento: '', bairro: 'Chácaras Primavera', cep: '13302-100',
    telefone: '(11) 2429-2154', whatsapp: '(11) 94339-4444', usa_central_whatsapp: false,
    mapa_link: 'https://www.google.com/maps/search/?api=1&query=Itu', cnpj: '26.915.400/0002-00',
    foto: '/orcamento-online/assets/unidades/itu.webp', slug: 'nao-pode', nome: 'nao-pode',
  })
  assert.ok(r.ok)
  assert.equal(r.valor.endereco, 'Av. Plaza, 70')
  assert.equal(r.valor.complemento, null)
  assert.equal(r.valor.telefone_link, 'tel:+551124292154')
  assert.equal(r.valor.whatsapp_numero, '5511943394444')
  assert.equal('slug' in r.valor, false)
  assert.equal('nome' in r.valor, false)

  assert.equal(validarUnidade({ cep: '123' }).ok, false)
  assert.equal(validarUnidade({ cnpj: '123' }).ok, false)
  assert.equal(validarUnidade({ whatsapp: '4444' }).ok, false)
  assert.equal(validarUnidade({ mapa_link: 'javascript:alert(1)' }).ok, false)
  assert.equal(validarUnidade({ mapa_link: 'http://exemplo.com' }).ok, false)
  assert.equal(validarUnidade({ foto: '//outro.site/x.webp' }).ok, false)
  assert.equal(validarUnidade({ usa_central_whatsapp: 'sim' }).ok, false)
})

test('vacina: lista de doenças sem repetidas, cor e ajuste da imagem', () => {
  const r = validarVacina({
    nome_exibicao: 'VSR', marca: 'Pfizer · Abrysvo', cor: '#0e9fb0',
    protege_contra: [' Bronquiolite ', 'Pneumonia', 'Bronquiolite', ''], imagem_fit: 'white',
    imagem: 'https://api.exemplo.com/storage/v1/object/public/quote-templates/x.webp',
  })
  assert.ok(r.ok)
  assert.deepEqual(r.valor.protege_contra, ['Bronquiolite', 'Pneumonia'])
  assert.equal(r.valor.imagem_fit, 'white')

  assert.equal(validarVacina({}).ok, true)
  assert.equal(validarVacina({ cor: 'azul' }).ok, false)
  assert.equal(validarVacina({ imagem_fit: 'stretch' }).ok, false)
  assert.equal(validarVacina({ protege_contra: 'Gripe' }).ok, false)
  assert.equal(validarVacina({ nome_exibicao: 'x'.repeat(81) }).ok, false)
})

test('imagem: reconhece webp, png e jpg pelos bytes; recusa svg e html', () => {
  const b = s => new Uint8Array([...s].map(c => c.charCodeAt(0)))
  assert.equal(tipoDaImagem(b('RIFF\0\0\0\0WEBPVP8 ')), 'webp')
  assert.equal(tipoDaImagem(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'png')
  assert.equal(tipoDaImagem(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), 'jpg')
  assert.equal(tipoDaImagem(b('<svg xmlns="http://www.w3.org/2000/svg">')), null)
  assert.equal(tipoDaImagem(b('<html>')), null)
})
