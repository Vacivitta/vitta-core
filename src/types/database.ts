// ---- Perfis de acesso -------------------------------------------------------

export type UserPerfil = 'admin' | 'gestor_vacivitta' | 'gestor_unidade' | 'atendente'

export const PERFIL_LABELS: Record<UserPerfil, string> = {
  admin:            'Admin',
  gestor_vacivitta: 'Gestor Vacivitta',
  gestor_unidade:   'Gestor',
  atendente:        'Atendente',
}

// ---- Infraestrutura multi-tenant -------------------------------------------

export interface Tenant {
  id:         string
  nome:       string
  documento:  string | null
  ativo:      boolean
  criado_em:  string
}

export type UnitTipo = 'clinica' | 'comercial'

export interface Unit {
  id:         string
  tenant_id:  string
  nome:       string
  /** Migração 093. Lead só muda entre unidades de tipos diferentes por admin global. */
  tipo:       UnitTipo
  cidade:     string | null
  estado:     string | null
  telefone:   string | null
  ativo:      boolean
  criado_em:  string
  /** Migração 139. #RRGGBB; sem cor, o app usa PALETA_UNIDADES pela posição. */
  cor:        string | null
  /** Migração 141. Fuso IANA da unidade (padrão America/Sao_Paulo); só o admin da marca altera. */
  fuso:       string
  // Migração 162 — dados de exibição na página pública de orçamento
  slug?:                  string | null
  endereco?:              string | null
  whatsapp?:              string | null
  mapa_link?:             string | null
  complemento?:           string | null
  bairro?:                string | null
  cep?:                   string | null
  email?:                 string | null
  foto?:                  string | null
  cnpj?:                  string | null
  usa_central_whatsapp?:  boolean
  telefone_link?:         string | null
  whatsapp_numero?:       string | null
}

/** Migração 143. Como um número de WhatsApp está ligado à unidade. */
export type ConexaoTipo = 'oficial' | 'qrcode'
export type ConexaoStatus = 'conectada' | 'desconectada' | 'aguardando_qr'

/**
 * Migração 143. A conversa pertence a uma conexão (`wa_conversations.conexao_id`).
 * No máximo uma oficial por unidade (ligada ao `wa_config`, que guarda o token);
 * QR Code a partir da entrega 2. Conversas de conexão pessoal só para a dona e o
 * admin da marca (ADR 0007). Escrita só pelo service_role.
 */
export interface Conexao {
  id:           string
  unit_id:      string
  tipo:         ConexaoTipo
  nome:         string
  numero:       string | null
  pessoal:      boolean
  dona_id:      string | null
  wa_config_id: string | null
  instancia:    string | null
  status:       ConexaoStatus
  ativo:        boolean
  criado_em:    string
  /** Migração 144. Mensagens por minuto no QR Code (1 a 60). */
  limite_por_minuto: number
}

export interface UserUnit {
  id:         string
  user_id:    string
  unit_id:    string
  ativo:      boolean
  criado_em:  string
}

// ---- Usuários (extensão do auth.users) -------------------------------------

export interface Profile {
  id:         string
  full_name:  string
  apelido:    string | null
  avatar_url: string | null
  perfil:     UserPerfil
  unit_id:    string | null
  ativo:      boolean
  created_at: string
  email:      string | null
}

/** Retorna apelido se definido, senão o primeiro nome do full_name */
export function displayName(p: Pick<Profile, 'full_name' | 'apelido'>): string {
  if (p.apelido?.trim()) return p.apelido.trim()
  return p.full_name?.split(' ')[0] ?? p.full_name
}

// ---- Chat interno ----------------------------------------------------------

export interface InternalMessage {
  id:         string
  de_id:      string
  para_id:    string
  conteudo:   string
  lido:       boolean
  created_at: string
}

export interface InternalChannel {
  id:         string
  unit_a_id:  string
  unit_b_id:  string
  ativo:      boolean
  criado_em:  string
  unit_a?:    Unit
  unit_b?:    Unit
}

export interface InternalChannelMessage {
  id:          string
  channel_id:  string
  autor_id:    string
  conteudo:    string | null
  created_at:  string
  media_url?:  string | null
  media_type?: string | null
  autor?:      Profile
}

// ---- Funis -----------------------------------------------------------------

export interface Funnel {
  id:          string
  nome:        string
  descricao:   string | null
  ativo:       boolean
  ordem:       number
  unit_id:     string | null
  created_at:  string
  /** Migração 147: funil de negócio (leads) */
  objeto:      FunilObjeto
  /** Migração 157: como este funil apresenta e aplica o agendamento */
  config:      FunnelConfig
}

/**
 * Configuração do funil (migração 157). Tudo é opcional: um funil sem
 * configuração não agenda, e o app usa o padrão ("Agendado para", sem etapa de
 * retorno, comparecimento não obrigatório, lembrete no dia anterior).
 */
export interface FunnelConfig {
  /** Nome que aparece para o atendente: "Agendado para", "Próxima dose"... */
  rotulo_agendamento?: string
  /** Etapa em que o negócio fica quando é agendado */
  etapa_agendamento?: string
  /** Etapa para onde volta o negócio quando o paciente não compareceu */
  etapa_retorno?: string
  /** Comparecimento precisa ser respondido antes do ganho */
  comparecimento_obrigatorio?: boolean
  /** Quantos dias antes do agendamento o lembrete sai (1 = D-1) */
  antecedencia_dias?: number
}

export type FunilObjeto = 'negocio'

/** Resultado que entrar na etapa dá ao negócio (trigger fn_lead_status, migração 126). */
export type ResultadoEtapa = 'ganho' | 'perdido'

export interface FunnelStage {
  id:           string
  funnel_id:    string
  nome:         string
  cor:          string
  ordem:        number
  alerta_horas: number | null
  sla_mensal:   boolean
  resultado:    ResultadoEtapa | null
  /** O que o lead precisa ter para entrar (migração 130): chaves de campos_lead e fixos 'lead:<coluna>' */
  campos_obrigatorios: string[]
  unit_id:      string | null
  created_at:   string
}

export interface FunnelWithStages extends Funnel {
  stages: FunnelStage[]
}

export interface MotivoPerda {
  id:         string
  funnel_id:  string
  unit_id:    string
  nome:       string
  ordem:      number
  ativo:      boolean
  created_at: string
}

export type TipoCampo =
  | 'texto' | 'numero' | 'data' | 'data_hora' | 'selecao' | 'multipla' | 'sim_nao' | 'telefone' | 'email' | 'moeda'

/** Valor gravado em leads.campos para cada tipo (data em ISO aaaa-mm-dd, data_hora em instante ISO, moeda em reais). */
export interface ValorPorTipo {
  texto:    string
  numero:   number
  data:     string
  data_hora: string
  selecao:  string
  multipla: string[]
  sim_nao:  boolean
  telefone: string
  email:    string
  moeda:    number
}

export type ValorCampo = ValorPorTipo[TipoCampo]

/** Valor junto com o tipo, para tratar cada caso sem cast. */
export type ValorTipado = { [T in TipoCampo]: { tipo: T; valor: ValorPorTipo[T] } }[TipoCampo]

/** leads.campos: chave do campo → valor (chave ausente = sem valor). */
export type CamposDoLead = Record<string, ValorCampo>

/** De quem é o campo (151): da pessoa (contatos.campos) ou do negócio (leads.campos) */
export type ObjetoCampo = 'negocio' | 'contato'

interface CampoLeadBase {
  id:        string
  unit_id:   string
  /** Imutável depois de criado; campo da pessoa não tem funil */
  objeto:    ObjetoCampo
  /** null: vale para todos os funis da unidade */
  funnel_id: string | null
  /** Gerada do rótulo na criação e imutável */
  chave:     string
  rotulo:    string
  ordem:     number
  ativo:     boolean
  criado_em: string
}

export type CampoLead =
  | (CampoLeadBase & { tipo: 'selecao' | 'multipla'; opcoes: string[] })
  | (CampoLeadBase & { tipo: Exclude<TipoCampo, 'selecao' | 'multipla'>; opcoes: null })

// ---- Leads -----------------------------------------------------------------

/**
 * Status do negócio. `is_converted` é outra coisa: "é cliente", para sempre;
 * um cliente que volta a falar reabre o negócio (`aberto`) e continua cliente.
 */
export type StatusLead = 'aberto' | 'ganho' | 'perdido'

export const STATUS_LEAD_LABELS: Record<StatusLead, string> = {
  aberto:  'Aberto',
  ganho:   'Ganho',
  perdido: 'Perdido',
}

/**
 * Motivos de arquivamento (lista fixa). Arquivar tira o lead do quadro sem mudar
 * o negócio (migração 132); "Outro" exige descrição.
 */
export const MOTIVOS_ARQUIVAMENTO = [
  'Spam',
  'Contato errado ou engano',
  'Fornecedor ou parceiro',
  'Funcionário',
  'Duplicado',
  'Outro',
] as const
export type MotivoArquivamento = typeof MOTIVOS_ARQUIVAMENTO[number]

export interface Lead {
  id:              string
  /** Migração 148: a pessoa deste negócio (no backfill, contato_id = id) */
  contato_id: string
  nome:            string
  sobrenome:       string | null
  profissao:       string | null
  cidade:          string | null
  estado:          string | null
  pais:            string | null
  instagram:       string | null
  site:            string | null
  email:           string | null
  telefone:        string | null
  telefone_norm:   string | null
  origem:          string | null
  funnel_id:       string
  stage_id:        string
  responsavel_id:  string | null
  status:          StatusLead
  ganho_em:        string | null
  perdido_em:      string | null
  motivo_perda_id: string | null
  /** Detalhe do motivo (o texto de "Outro") ou motivo antigo em texto livre */
  motivo_perda:    string | null
  /** Coluna gerada (arquivado_em IS NOT NULL, migração 132): só leitura. Independe do status */
  arquivado:       boolean
  /** Quando foi arquivado; gravar null desarquiva (use arquivar/desarquivar em src/lib/leads.ts) */
  arquivado_em:    string | null
  arquivado_motivo: string | null
  arquivado_por:   string | null
  ordem:           number
  unit_id:         string | null
  is_converted:    boolean
  data_nascimento: string | null
  cpf:             string | null
  observacoes_cli: string | null
  wa_optin_at:     string | null
  wa_optout_at:    string | null
  campanha_id:     string | null
  /** Agendamento (157): o instante do agendamento, em ISO. null = sem agendamento */
  agendado_para:   string | null
  /** Comparecimento (157): null = ainda não decidido, true = compareceu, false = faltou */
  compareceu:      boolean | null
  /** Campos personalizados; a ficha lê da tabela (as views não trazem) */
  campos:          CamposDoLead
  stage_changed_at: string
  created_at:      string
  updated_at:      string
}

/** Colunas geradas pelo banco (121 e 132): gravar nelas dá erro 428C9 */
export type ColunaGeradaLead = 'telefone_norm' | 'arquivado'

/** O que se pode gravar em leads (insert/update): sem as geradas nem as que o banco preenche */
/** contato_id: o banco cria o contato do lead novo (148); o app ainda não escolhe contato */
export type LeadGravavel = Omit<Lead, ColunaGeradaLead | 'id' | 'created_at' | 'updated_at' | 'contato_id'>

export interface LeadKanban extends Omit<Lead, 'telefone_norm' | 'campos' | 'contato_id' | 'agendado_para' | 'compareceu'> {
  /** Só quando lido da tabela leads: as views leads_kanban e leads_arquivados não trazem (148) */
  contato_id?: string
  /** Agendamento (157): a view leads_kanban traz; a de arquivados não */
  agendado_para?: string | null
  compareceu?: boolean | null
  responsavel_nome:   string | null
  responsavel_avatar: string | null
  stage_nome:         string | null
  stage_cor:          string | null
  stage_ordem:        number | null
  funnel_nome:        string | null
  valor_proposta:     number | null
  modelo:             string | null
  valor_negociado:    number | null
  stage_alerta_horas: number | null
  stage_sla_mensal:   boolean
  stage_resultado:    ResultadoEtapa | null
  motivo_perda_nome:  string | null
  valor_orcamentos:   number
  proxima_tarefa_data: string | null
  tarefas_pendentes:  number
  total_notas:        number
  total_contatos:     number
  /** Só em leads_kanban (migração 134); leads_arquivados não traz */
  campos?:            CamposDoLead
}

// ---- Relacionamentos do lead ------------------------------------------------

export type ContactRole = 'filho' | 'filha' | 'dependente' | 'outro'

export interface LeadContact {
  id:               string
  lead_id:          string
  nome:             string
  telefone:         string | null
  email:            string | null
  cargo:            ContactRole
  relacao:          ContactRole
  data_nascimento:  string | null
  observacao:       string | null
  unit_id:          string | null
  created_at:       string
}

export interface LeadNote {
  id:          string
  lead_id:     string
  conteudo:    string
  autor_id:    string | null
  unit_id:     string | null
  created_at:  string
  editado_em:  string | null
  mencoes?:    string[]
  autor?:      Profile
}

export interface LeadTask {
  id:                    string
  lead_id:               string
  titulo:                string
  descricao:             string | null
  responsavel_id:        string | null
  data_limite:           string | null
  lembrete_em:           string | null
  concluida:             boolean
  observacao_conclusao:  string | null
  unit_id:               string | null
  created_at:            string
  updated_at:            string
  responsavel?:          Profile
}

/** Arquivo anexado à ficha do lead (migração 128). Sem `caminho`: o navegador abre pela rota, nunca pelo bucket. */
export interface LeadAnexo {
  id:          string
  lead_id:     string
  unit_id:     string
  nome:        string
  mime:        'application/pdf' | 'image/jpeg' | 'image/png' | 'image/webp' | 'image/heic' | 'image/heif'
  tamanho:     number
  enviado_por: string | null
  criado_em:   string
  autor?:      { full_name: string } | null
}

export interface LeadNegotiation {
  id:              string
  lead_id:         string
  valor_proposta:  number | null
  modelo:          string | null
  valor_negociado: number | null
  updated_at:      string
}

export interface LeadResponsibleHistory {
  id:                       string
  lead_id:                  string
  responsavel_anterior_id:  string | null
  novo_responsavel_id:      string | null
  trocado_por_id:           string | null
  unit_id:                  string | null
  created_at:               string
  responsavel_anterior?:    Profile
  novo_responsavel?:        Profile
  trocado_por?:             Profile
}

// ---- Produtos --------------------------------------------------------------

export type ProductTipo = 'vacina' | 'pacote' | 'servico'

export const PRODUCT_TIPO_LABELS: Record<ProductTipo, string> = {
  vacina:  'Vacina',
  pacote:  'Pacote',
  servico: 'Serviço',
}

export interface Product {
  id:          string
  unit_id:     string
  nome:        string
  tipo:        ProductTipo | null
  descricao:   string | null
  valor_venda: number | null
  valor_custo: number | null
  ativo:       boolean
  criado_em:   string
  // Migração 162 — catálogo de exibição do orçamento online
  slug?:           string | null
  categoria?:      string | null
  cor?:            string | null
  protege_contra?: string[] | null
  aplicacao?:      string | null
  tipo_vacina?:    string | null
  imagem?:         string | null
  imagem_fit?:     'contain' | 'white' | 'cover' | null
}

export interface ProductPrice {
  id:               string
  product_id:       string
  unit_id:          string
  valor:            number
  vigencia_inicio:  string
  vigencia_fim:     string | null
  criado_em:        string
}

export interface ProductCurrentPrice {
  id:              string
  nome:            string
  tipo:            ProductTipo | null
  unit_id:         string
  descricao:       string | null
  valor:           number
  vigencia_inicio: string
}

// ---- Orçamentos ------------------------------------------------------------

// Triggers de automação: inclui todos os status + 'criado' (disparado na criação do orçamento)
export type AutomationTrigger = 'criado' | QuoteStatus

export type QuoteStatus =
  | 'rascunho'
  | 'enviado'
  | 'visualizado'
  | 'aceito'
  | 'recusado'
  | 'em_negociacao'
  | 'expirado'

export const QUOTE_STATUS_LABELS: Record<QuoteStatus, string> = {
  rascunho:       'Rascunho',
  enviado:        'Enviado',
  visualizado:    'Visualizado',
  aceito:         'Aceito',
  recusado:       'Recusado',
  em_negociacao:  'Em Negociação',
  expirado:       'Expirado',
}

export const QUOTE_STATUS_COLORS: Record<QuoteStatus, string> = {
  rascunho:       'bg-gray-100 text-gray-600',
  enviado:        'bg-[#DCEFFA] text-[#1E86C0]',
  visualizado:    'bg-amber-100 text-amber-700',
  aceito:         'bg-emerald-100 text-emerald-700',
  recusado:       'bg-red-100 text-red-700',
  em_negociacao:  'bg-purple-100 text-purple-700',
  expirado:       'bg-orange-100 text-orange-700',
}

export interface PacoteOpcao {
  id:       string
  label:    string
  metodos:  string[]
  desconto: number
}

export const PACOTE_DEFAULTS: PacoteOpcao[] = [
  { id: 'a_vista',   label: 'À Vista',   metodos: ['Dinheiro', 'Débito', 'PIX', 'Crédito à Vista'], desconto: 10 },
  { id: 'parcelado', label: 'Parcelado', metodos: ['Crédito 6x a 10x'],                              desconto: 5  },
]

export interface Quote {
  id:              string
  unit_id:         string
  lead_id:         string | null
  template_id:     string | null
  numero:          number | null
  status:          QuoteStatus
  motivo_recusa:   string | null
  responsavel_id:  string | null
  validade_ate:    string | null
  observacoes:     string | null
  total_calculado: number | null
  token_publico:   string
  enviado_em:      string | null
  visualizado_em:  string | null
  aceito_em:       string | null
  pacote_ativo:    boolean
  pacote_opcoes:   PacoteOpcao[] | null
  paciente_nome:   string | null
  criado_em:       string
  atualizado_em:   string
}

export interface QuoteItem {
  id:                  string
  quote_id:            string
  unit_id:             string
  product_id:          string
  nome_snapshot:       string
  descricao_snapshot:  string | null
  valor_snapshot:      number
  quantidade:          number
  desconto:            number
  valor_final:         number
  observacao:          string | null
  custo_snapshot:      number | null
  criado_em:           string
}

// ---- Taxas de pagamento -------------------------------------------------------

export interface UnitPaymentFees {
  id:          string
  unit_id:     string
  pix:         number
  debito:      number
  credito_1x:  number
  credito_2x:  number
  credito_3x:  number
  credito_4x:  number
  credito_5x:  number
  credito_6x:  number
  credito_7x:  number
  credito_8x:  number
  credito_9x:  number
  credito_10x: number
  credito_11x: number
  credito_12x: number
  credito_13x: number
  credito_14x: number
  credito_15x: number
  credito_16x: number
  credito_17x: number
  credito_18x: number
  criado_em:   string
}

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  pix:         'Pix',
  debito:      'Débito',
  credito_1x:  'Crédito 1x',
  credito_2x:  'Crédito 2x',
  credito_3x:  'Crédito 3x',
  credito_4x:  'Crédito 4x',
  credito_5x:  'Crédito 5x',
  credito_6x:  'Crédito 6x',
  credito_7x:  'Crédito 7x',
  credito_8x:  'Crédito 8x',
  credito_9x:  'Crédito 9x',
  credito_10x: 'Crédito 10x',
  credito_11x: 'Crédito 11x',
  credito_12x: 'Crédito 12x',
  credito_13x: 'Crédito 13x',
  credito_14x: 'Crédito 14x',
  credito_15x: 'Crédito 15x',
  credito_16x: 'Crédito 16x',
  credito_17x: 'Crédito 17x',
  credito_18x: 'Crédito 18x',
}

// ---- Metas de vendas -------------------------------------------------------

export interface SalesGoal {
  id:         string
  unit_id:    string
  user_id:    string | null
  month:      string
  target:     number
  created_at: string
}

// ---- Templates de orçamento ------------------------------------------------

// Imagens de fundo por página do template
// A página de conteúdo usa sempre gradiente das cores do template — sem imagem
export interface TemplatePageImages {
  capa?:         string    // URL — página de capa
  intro?:        string[]  // URLs — páginas institucionais (0-N)
  encerramento?: string    // URL — página de encerramento
}

export interface QuoteTemplate {
  id:                  string
  unit_id:             string
  nome:                string
  logo_url:            string | null
  cor_primaria:        string
  cor_secundaria:      string
  nome_clinica:        string | null
  endereco:            string | null
  cidade_estado:       string | null
  telefone_clinica:    string | null
  cnpj:                string | null
  texto_cabecalho:     string | null
  texto_rodape:        string | null
  validade_dias:       number
  paginas_imagens:     TemplatePageImages
  cor_texto_conteudo:  string
  is_default:          boolean
  ativo:               boolean
  criado_em:           string
  atualizado_em:       string
}

// Quote com itens expandidos (para PDF e exibição)
export interface QuoteWithItems extends Quote {
  items:    QuoteItem[]
  template: QuoteTemplate | null
  lead?:    { nome: string; sobrenome: string | null; telefone: string | null } | null
}

// ---- Histórico de stages ---------------------------------------------------

/** Evento do negócio (migração 154). Gravado só pelo banco (trigger). */
export interface LeadEvento {
  id:        string
  lead_id:   string
  unit_id:   string
  tipo:      'arquivado' | 'desarquivado'
  /** Motivo do arquivamento ("Motivo" ou "Motivo: detalhe") */
  detalhe:   string | null
  /** Null quando foi o sistema (ex.: mensagem recebida desarquivou) */
  autor_id:  string | null
  criado_em: string
}

export interface LeadStageHistory {
  id:            string
  lead_id:       string
  de_stage_id:   string | null
  /** Null quando a etapa de destino foi excluída (migração 135); gravar exige destino */
  para_stage_id: string | null
  movido_por:    string | null
  criado_em:     string
}

export type AutomationRunResultado = 'etapa_movida' | 'modelo_enviado' | 'lead_perdido' | 'pulado' | 'falhou'

export interface AutomationRun {
  id:              string
  unit_id:         string
  origem:          'evento' | 'tempo'
  automation_id:   string
  gatilho:         string
  acao:            string
  lead_id:         string | null
  conversation_id: string | null
  resultado:       AutomationRunResultado
  motivo:          string | null
  detalhe:         Record<string, unknown> | null
  criado_em:       string
}

export interface AutomationRunComLead extends AutomationRun {
  lead_nome: string | null
}

// ---- Motor de automação V2.0 (migração 159) ---------------------------------
// O fluxo tem três partes: o gatilho (o evento que o faz rodar), as condições
// (filtros, encadeadas por AND/OR) e as ações (o que ele faz). Tudo isso mora
// em `automacao_fluxos.definicao` (jsonb); o gatilho é também uma coluna
// gerada (`automacao_fluxos.gatilho`) para o cron filtrar sem varrer o jsonb.

/** O evento que dispara o fluxo. */
export type TriggerAutomacao =
  | 'mensagem_recebida'
  | 'mensagem_enviada'
  | 'etapa_movida'
  | 'orcamento_criado'
  | 'orcamento_enviado'
  | 'orcamento_visualizado'
  | 'orcamento_aceito'
  | 'orcamento_recusado'
  | 'orcamento_expirado'
  | 'orcamento_em_negociacao'
  | 'data_chegou'
  | 'data_dia_anterior'
  | 'lead_criado'
  | 'lead_ganho'
  | 'lead_perdido'
  | 'lead_reaberto'
  | 'lead_arquivado'
  | 'lead_desarquivado'
  | 'lead_verificado'
  | 'compareceu_sim'
  | 'compareceu_nao'
  | 'tarefa_criada'
  | 'tarefa_concluida'
  | 'tarefa_reaberta'
  | 'webhook'

export type TipoCondicaoAutomacao =
  | 'etapa_eq'
  | 'etapa_in'
  | 'funil_eq'
  | 'valor_gt'
  | 'valor_lt'
  | 'campo_eq'
  | 'campo_gt'
  | 'campo_lt'
  | 'tempo_parado_dias'
  | 'sem_resposta_paciente_horas'
  | 'sem_resposta_atendente_horas'
  | 'sem_tarefa_pendente'
  | 'orcamento_status'
  | 'campanha_eq'
  | 'usuario_eq'
  | 'tag_presente'

export type TipoAcaoAutomacao =
  | 'mover_etapa'
  | 'marcar_perdido'
  | 'enviar_modelo'
  | 'adicionar_tag'
  | 'remover_tag'
  | 'atribuir'
  | 'notificar'
  | 'abrir_ganho'
  | 'abrir_perdido'
  | 'reabrir_lead'
  | 'criar_tarefa'
  | 'remover_tarefa'
  | 'aguardar'
  | 'ramificar'
  | 'executar_fluxo'
  | 'webhook'

export interface CondicaoAutomacao {
  tipo: TipoCondicaoAutomacao
  valor: string | number | string[]
  /** Como esta condição se combina com a ANTERIOR (default AND). A primeira não usa. */
  logica?: 'AND' | 'OR'
  /** Campo do lead comparado (campo_eq, campo_gt, campo_lt) */
  campo?: string
  /** Etapa da regra por tempo (tempo_parado_dias): só conta na etapa dada */
  etapa_id?: string
}

export interface AcaoAutomacao {
  tipo: TipoAcaoAutomacao
  params: Record<string, unknown>
  /** Ramos da ação `ramificar`: o primeiro que satisfizer manda. */
  ramos?: RamoAutomacao[]
}

export interface RamoAutomacao {
  condicoes: CondicaoAutomacao[]
  acao: AcaoAutomacao
  /** Ramo do fim: usado quando nenhum outro serve */
  padrao?: boolean
}

export interface ConfigFluxoAutomacao {
  /** Quantas vezes o mesmo fluxo pode rodar para o mesmo lead antes de ser cortado */
  loop_max: number
  /** Quando true, o fluxo não espera trava: dois workers rodam o mesmo fluxo */
  paralelo: boolean
}

export interface DefinicaoFluxoAutomacao {
  trigger: TriggerAutomacao
  condicoes: CondicaoAutomacao[]
  acoes: AcaoAutomacao[]
  config: ConfigFluxoAutomacao
}

export interface AutomacaoFluxo {
  id:              string
  unit_id:         string
  nome:            string
  ativo:           boolean
  definicao:       DefinicaoFluxoAutomacao
  /** Coluna gerada: o gatilho da definição */
  gatilho:         TriggerAutomacao
  versao:          number
  criado_por:      string | null
  criado_em:       string
  atualizado_em:   string
  /** De onde veio o fluxo (a regra do motor atual); null quando o gestor criou */
  origem:          'wa_timed_automations' | 'quote_automations' | 'arquivamento' | null
  origem_id:       string | null
  /** Token da URL do gatilho webhook (migração 166); null nos outros gatilhos */
  webhook_token:   string | null
}

export type ResultadoExecucaoAutomacao =
  | 'executando'
  | 'sucesso'
  | 'pulado'
  | 'falhou'
  | 'loop_detectado'
  | 'aguardando'

export interface AutomacaoExecucao {
  id:              string
  fluxo_id:        string | null
  unit_id:         string
  lead_id:         string | null
  conversation_id: string | null
  gatilho:         string
  resultado:       ResultadoExecucaoAutomacao
  erro:            string | null
  contexto:        Record<string, unknown> | null
  tipo_agente:     'fluxo' | 'monitor' | 'assistente' | null
  tokens_input:    number | null
  tokens_output:   number | null
  custo_estimado:  number | null
  /** Nível dentro da cascata: 0 é o fluxo disparado pelo evento */
  profundidade:    number
  iniciado_em:     string
  finalizado_em:   string | null
}

export interface AutomacaoLock {
  lead_id:   string
  fluxo_id:  string
  expira_em: string
}

/** Feature flag por unidade (migração 159): AUTOMACAO_V2_ATIVA liga o motor novo */
export interface UnitFeature {
  unit_id: string
  flag:    string
  ativo:   boolean
}

/** Onde a tag é aplicada (wa_tags.tipo, migração 133): no cliente (lead_tags) ou na conversa. */
export type TipoTag = 'lead' | 'conversa'

export interface WaTag {
  id:         string
  unit_id:    string
  name:       string
  color:      string
  tipo:       TipoTag
  created_at: string
}

/** Tag do catálogo `wa_tags` aplicada no lead (migração 127). */
export interface LeadTag {
  lead_id:    string
  tag_id:     string
  unit_id:    string
  criado_em:  string
  criado_por: string | null
}

// ---- Notificações ----------------------------------------------------------

export interface Notification {
  id:        string
  unit_id:   string
  user_id:   string | null
  type:      string
  title:     string
  body:      string | null
  quote_id:  string | null
  lead_id:   string | null
  criado_em: string
}

/** Uma linha por pessoa que leu a notificação (migração 136). */
export interface NotificationRead {
  notification_id: string
  user_id:         string
  lida_em:         string
}

export type AppErrorOrigem = 'rota' | 'renderizacao' | 'acao' | 'cron' | 'webhook' | 'outro'

export const APP_ERROR_ORIGEM_LABELS: Record<AppErrorOrigem, string> = {
  rota:         'Rota de API',
  renderizacao: 'Página',
  acao:         'Server action',
  cron:         'Cron',
  webhook:      'Webhook',
  outro:        'Outro',
}

export interface AppError {
  id:            string
  assinatura:    string
  origem:        AppErrorOrigem
  rota:          string | null
  metodo:        string | null
  tipo:          string
  mensagem:      string
  stack:         string | null
  digest:        string | null
  ocorrencias:   number
  primeiro_em:   string
  ultimo_em:     string
  resolvido_em:  string | null
  resolvido_por: string | null
}

// ---- Constantes estáticas --------------------------------------------------

export const CONTACT_ROLE_LABELS: Record<ContactRole, string> = {
  filho:       'Filho',
  filha:       'Filha',
  dependente:  'Dependente',
  outro:       'Outro',
}

export const MOTIVO_RECUSA_OPTIONS = [
  'Concorrência',
  'Indisponibilidade',
  'Falta de contato',
  'Experiência anterior',
  'Outros',
] as const

export type MotivoRecusa = typeof MOTIVO_RECUSA_OPTIONS[number]

export const ORIGEM_OPTIONS = [
  'Indicação',
  'Instagram',
  'Tráfego Pago',
  'WhatsApp',
  'Google',
  'Evento',
  'Posto de saúde',
  'Orgânico',
  'Outro',
] as const

// ── Módulos (migração 146) ───────────────────────────────────────────────────

export type Modulo = 'orcamentos' | 'catalogo' | 'campanhas' | 'qrcode'

export interface UnidadeModulo {
  unit_id:      string
  modulo:       Modulo
  ativo:        boolean
  alterado_em:  string
  alterado_por: string | null
}

// ── Contato (migração 148) ────────────────────────────────────────────────────

/**
 * A pessoa, cliente para sempre, da unidade (ADR 0001 e 0005). O lead é o negócio.
 * Na etapa 5a o app ainda grava a pessoa no lead e o banco espelha aqui; o
 * dependente é um contato com responsavel_id.
 */
export interface Contato {
  id:              string
  unit_id:         string
  nome:            string
  sobrenome:       string | null
  telefone:        string | null
  telefone_norm:   string | null
  email:           string | null
  cpf:             string | null
  data_nascimento: string | null
  profissao:       string | null
  cidade:          string | null
  estado:          string | null
  pais:            string | null
  instagram:       string | null
  site:            string | null
  observacoes:     string | null
  cliente:         boolean
  wa_optin_at:     string | null
  wa_optout_at:    string | null
  responsavel_id:  string | null
  relacao:         string | null
  /** Campos personalizados da pessoa (151): só chaves de campos com objeto 'contato' */
  campos:          CamposDoLead
  criado_em:       string
  atualizado_em:   string
}

// ═══════════════════════════════════════════════════════════════════════════════
// V2.0-B: Agentes de IA (160)
// ═══════════════════════════════════════════════════════════════════════════════

export type IaAgenteTipo = 'monitor' | 'assistente'
export type IaAgenteStatus = 'rascunho' | 'aprovado' | 'pausado' | 'desativado'
export type IaConhecimentoTipo = 'geral' | 'protocolo' | 'pergunta_frequente' | 'politica'
export type IaAcaoNivel = 'observar' | 'sugerir' | 'executar'
export type IaSugestaoStatus = 'pendente' | 'aprovada' | 'recusada' | 'expirada' | 'executada'

export interface IaAgente {
  id:               string
  unit_id:          string
  tipo:             IaAgenteTipo
  nome:             string
  identidade:       Record<string, unknown>
  instrucoes:       string
  funcionamento:    Record<string, unknown>
  status:           IaAgenteStatus
  aprovado_por:     string | null
  aprovado_em:      string | null
  versao:           number
  criado_por:       string
  criado_em:        string
  atualizado_em:    string
  modelo_id:        string | null
  modelo_versao_id: string | null
  sobreposicoes:    Record<string, unknown>
  pausado_em:       string | null
  pausado_motivo:   string | null
}

export interface IaAgenteConhecimento {
  id:           string
  agente_id:    string
  titulo:       string
  conteudo:     string
  tipo:         IaConhecimentoTipo
  ativo:        boolean
  criado_em:    string
  atualizado_em: string
}

export interface IaAgenteConhecimentoLink {
  agente_id:       string
  conhecimento_id: string
}

export interface IaAgenteAcao {
  id:      string
  agente_id: string
  acao:    string
  nivel:   IaAcaoNivel
}

export interface IaModeloAcao {
  id:      string
  modelo_id: string
  acao:    string
  nivel:   IaAcaoNivel
}

export interface IaModelo {
  id:                     string
  nome:                   string
  descricao:              string | null
  tipo:                   IaAgenteTipo
  identidade:             Record<string, unknown>
  instrucoes:             string
  funcionamento:          Record<string, unknown>
  sobreposicoes_permitidas: string[]
  compartilhamento:       Record<string, unknown>
  unit_id_origem:         string
  criado_por:             string
  criado_em:              string
  ativo:                  boolean
}

export interface IaModeloVersao {
  id:                     string
  modelo_id:              string
  versao:                 number
  identidade:             Record<string, unknown>
  instrucoes:             string
  funcionamento:          Record<string, unknown>
  regras:                 Record<string, unknown>[]
  conhecimento:           Record<string, unknown>[]
  acoes:                  Record<string, unknown>[]
  sobreposicoes_permitidas: string[]
  obrigatoria:            boolean
  criado_por:             string
  criado_em:              string
  changelog:              string | null
}

export interface IaModeloCompartilhamento {
  id:               string
  modelo_id:        string
  unit_id:          string | null
  licenciado_id:    string | null
  versao_adotada:   number
  versoes_atraso:   number
  compartilhado_em: string
}

export interface IaSugestao {
  id:          string
  execucao_id: string
  agente_id:   string
  unit_id:     string
  lead_id:     string
  acao:        string
  parametros:  Record<string, unknown>
  motivo:      string
  status:      IaSugestaoStatus
  decidido_por: string | null
  decidido_em:  string | null
  expira_em:    string
  criado_em:    string
}

export interface UnidadeConfig {
  unit_id:       string
  ia_api_key:    string | null
  criado_em:     string
  atualizado_em: string
}

// ═══════════════════════════════════════════════════════════════════════════════
// V2.0-C: Rastreamento de Campanha + Meta Conversions API (161)
// ═══════════════════════════════════════════════════════════════════════════════

export type CampanhaPlataforma = 'meta' | 'google' | 'direto' | 'outro'

export interface Campanha {
  id:              string
  unit_id:         string
  nome:            string
  plataforma:      CampanhaPlataforma
  utm_source:      string | null
  utm_medium:      string | null
  utm_campaign:    string | null
  utm_content:     string | null
  utm_term:        string | null
  pixel_id:        string | null
  gasto_diario:    number | null
  ativa:           boolean
  criado_em:       string
  atualizado_em:   string
  /** Tem pixel e token da Meta. O token (access_token_meta) só o servidor lê (migração 167). */
  meta_conectada:  boolean
}

/** As colunas de campanhas que a sessão do usuário pode ler (sem o token da Meta). */
export const CAMPANHA_COLUNAS =
  'id, unit_id, nome, plataforma, utm_source, utm_medium, utm_campaign, utm_content, utm_term, pixel_id, gasto_diario, ativa, criado_em, atualizado_em, meta_conectada'

export type LeadCampanhaOrigem = 'utm' | 'pixel' | 'qr_code' | 'direto'

export interface LeadCampanha {
  id:                  string
  lead_id:             string
  campanha_id:         string | null
  origem:              LeadCampanhaOrigem
  fbclid:              string | null
  click_id:            string | null
  data_primeiro_contato: string | null
  dados_extras:        Record<string, unknown> | null
}

export type MetaEventoTipo = 'lead' | 'orcamento_enviado' | 'orcamento_aceito' | 'orcamento_recusado'

export interface MetaEventoFila {
  id:               string
  unit_id:          string
  evento_tipo:      MetaEventoTipo
  payload:          Record<string, unknown>
  tentativas:       number
  max_tentativas:   number
  proxima_tentativa: string
  erro:             string | null
  criado_em:        string
  /** Campanha de onde saem pixel e token (migração 165) */
  campanha_id:      string | null
}

// Meta Conversions API event mapping
export const META_EVENT_NAME: Record<MetaEventoTipo, string> = {
  lead:              'Lead',
  orcamento_enviado: 'ViewContent',
  orcamento_aceito:  'Purchase',
  orcamento_recusado:'AddToCart',
}

// ---- API de integração (V2.0-F, migração 170) ------------------------------

/** Token de API de um usuário numa unidade. O navegador não lê o hash. */
export interface ApiToken {
  id:            string
  user_id:       string
  unit_id:       string
  nome:          string
  prefixo:       string
  criado_em:     string
  expira_em:     string | null
  ultimo_uso_em: string | null
  revogado_em:   string | null
}

/** Webhook de saída da unidade. O navegador não lê o segredo. */
export interface WebhookSaida {
  id:              string
  unit_id:         string
  nome:            string
  url:             string
  eventos:         string[]
  ativo:           boolean
  falhas_seguidas: number
  ultimo_envio_em: string | null
  criado_por:      string | null
  criado_em:       string
  atualizado_em:   string
}

export type StatusEntregaWebhook = 'pendente' | 'enviando' | 'entregue' | 'falhou'

/** Uma entrega da fila dos webhooks de saída. */
export interface WebhookEntrega {
  id:                string
  webhook_id:        string
  unit_id:           string
  evento:            string
  payload:           Record<string, unknown>
  status:            StatusEntregaWebhook
  tentativas:        number
  proxima_tentativa: string
  status_http:       number | null
  erro:              string | null
  criado_em:         string
  entregue_em:       string | null
}
