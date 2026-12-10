import { redirect } from 'next/navigation'

export const metadata = { title: 'Automações — VittaDesk' }

export default function AutomacoesPage() {
  redirect('/configuracoes/automacoes/configurar')
}
