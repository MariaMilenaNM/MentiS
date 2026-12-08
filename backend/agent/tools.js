/**
 * Ferramentas (Tools) do Agente de Triagem LangChain
 *
 * Implementa as ferramentas que o agente pode chamar:
 * 1. buscar_psicologos - Busca profissionais compatíveis via RAG
 * 2. consultar_horarios - Consulta horários disponíveis de um psicólogo
 * 3. agendar_horario - Agenda uma sessão (requer confirmação explícita)
 */

import { tool } from '@langchain/core/tools';
import { z } from 'zod';

import {
  retrieve,
} from '../rag/retriever.js';

import { horarioRepository } from '../repository/horarioRepository.js';
import { agendamentoRepository } from '../repository/agendamentoRepository.js';
import { pacienteRepository } from '../repository/pacienteRepository.js';
import { psicologoRepository } from '../repository/psicologoRepository.js';
import { logger } from '../utils/logger.js';

// ============================================
// TIPOS E SCHEMAS (Zod -> JSON Schema)
// ============================================

// Schema para buscar psicólogos
const ModalidadeEnum = ['ONLINE', 'PRESENCIAL', 'HIBRIDO'];
const BuscarPsicologosSchema = z.object({
  query: z.string().describe('Texto da busca em linguagem natural (ex: "ansiedade TCC online")'),
  motivacao: z.string().optional().describe('Motivação da busca (ex: ansiedade, depressão, relacionamento)'),
  modalidade: z.string().nullable().optional().describe('Modalidade preferida (ONLINE, PRESENCIAL ou HIBRIDO)'),
  precoMax: z.number().optional().describe('Preço máximo por sessão em reais'),
  especialidade: z.string().optional().describe('Especialidade desejada (ex: TCC, EMDR, Psicanálise)'),
  topK: z.number().default(5).describe('Número máximo de resultados'),
});

// Schema para consultar horários
const ConsultarHorariosSchema = z.object({
  psicologoId: z.number().describe('ID do psicólogo'),
  dataInicio: z.string().optional().describe('Data início no formato ISO (ex: 2026-11-23), padrão: hoje'),
  dataFim: z.string().optional().describe('Data fim no formato ISO (ex: 2026-12-23), padrão: 30 dias'),
});

// Schema para agendar horário - aceita dataHora em formato flexível
// Agora aceita psicologoId OU psicologoNome/psicologoCRP para resolver ID corretamente
const AgendarHorarioSchema = z.object({
  pacienteId: z.number().describe('ID do paciente'),
  psicologoId: z.number().optional().describe('ID do psicólogo (opcional se psicologoNome ou psicologoCRP fornecido)'),
  psicologoNome: z.string().optional().describe('Nome do psicólogo (usado para buscar ID se psicologoId não fornecido)'),
  psicologoCRP: z.string().optional().describe('CRP do psicólogo (usado para buscar ID se psicologoId não fornecido)'),
  dataHora: z.string().describe('Data e hora (ex: "2026-11-23T14:00:00.000Z", "2026-11-23 14:00", "terça às 14h", "amanhã 10h")'),
  horarioId: z.number().optional().describe('ID do horário recorrente (opcional)'),
  duracaoMin: z.number().default(50).describe('Duração em minutos (padrão: 50)'),
  observacoes: z.string().optional().describe('Observações para o agendamento'),
  confirmacaoExplicita: z.boolean().describe('Confirmação explícita do paciente (DEVE SER TRUE)'),
});

// ============================================
// FUNÇÕES AUXILIARES
// ============================================

/**
 * Constrói query semântica para busca de psicólogos
 */
function buildSearchQuery(params) {
  const parts = [];

  if (params.query) parts.push(params.query);
  if (params.motivacao) parts.push(`psicólogo para ${params.motivacao}`);
  if (params.modalidade) parts.push(params.modalidade.toLowerCase());
  if (params.especialidade) parts.push(`especialista em ${params.especialidade}`);
  if (params.precoMax) parts.push(`preço até ${params.precoMax} reais`);

  return parts.length > 0 ? parts.join(' ') : 'psicólogo';
}

/**
 * Formata resultados de psicólogos para resposta do agente
 */
function formatPsicologosResponse(results, triagem) {
  if (!results || results.length === 0) {
    return {
      texto: 'Não encontrei profissionais com esse perfil no momento. Poderia ajustar os critérios de busca?',
      psicologos: [],
      proximaPergunta: 'Tente descrever de outra forma (ex: ansiedade online, depressão presencial, terapia de casal).',
    };
  }

  const psicologos = results.map((r, i) => ({
    rank: i + 1,
    id: r.metadata.profissionalId || r.metadata.psicologoId,
    nome: r.metadata.nome,
    crp: r.metadata.crp,
    abordagem: r.metadata.abordagem,
    especialidades: r.metadata.especialidades || [],
    modalidade: r.metadata.modalidade,
    preco: r.metadata.preco,
    fotoUrl: r.metadata.fotoUrl,
    cidade: r.metadata.cidade,
    estado: r.metadata.estado,
    score: r.similarityScore,
    matchReasons: generateMatchReasons(triagem, r.metadata),
  }));

  let texto = `Encontrei ${psicologos.length} profissional${psicologos.length !== 1 ? 'is' : ''} compatível${psicologos.length !== 1 ? 'eis' : ''}`;

  if (triagem?.motivacao) texto += ` para ${triagem.motivacao}`;
  if (triagem?.modalidade) texto += ` na modalidade ${triagem.modalidade}`;
  if (triagem?.precoMax) texto += ` com orçamento até R$ ${triagem.precoMax}`;
  texto += ':\n\n';

  psicologos.slice(0, 3).forEach((p) => {
    texto += `${p.rank}. ${p.nome} (CRP: ${p.crp})\n`;
    texto += `   ${p.abordagem} | ${p.especialidades?.join(', ') || 'Especialidades não informadas'}\n`;
    texto += `   ${p.modalidade} | R$ ${p.preco?.toFixed(2) || 'Não informado'}/sessão`;
    if (p.cidade && p.estado) texto += ` | ${p.cidade}/${p.estado}`;
    texto += ` | ${(p.score * 100).toFixed(0)}% match\n`;
    if (p.matchReasons?.length) texto += `   ${p.matchReasons.join(' • ')}\n`;
    texto += '\n';
  });

  texto += 'Gostaria de ver os horários de algum deles? Digite o número (1, 2, 3) ou clique no profissional para ver detalhes e agendar.';

  return {
    texto,
    psicologos,
    proximaPergunta: 'Digite 1, 2 ou 3 para ver horários, ou clique no profissional.',
  };
}

/**
 * Gera razões de match para exibição
 */
function generateMatchReasons(triagem, metadata) {
  const reasons = [];

  if (triagem?.motivacao && metadata.especialidades) {
    const matched = metadata.especialidades.filter((s) =>
      s.toLowerCase().includes(triagem.motivacao.toLowerCase()) ||
      triagem.motivacao.toLowerCase().includes(s.toLowerCase())
    );
    if (matched.length > 0) reasons.push(`Especialista em ${matched.slice(0, 2).join(', ')}`);
  }

  if (triagem?.modalidade && metadata.modalidade) {
    const modMap = { ONLINE: 'online', PRESENCIAL: 'presencial', HIBRIDO: 'híbrido' };
    if (modMap[triagem.modalidade] === metadata.modalidade.toLowerCase() ||
        (triagem.modalidade === 'HIBRIDO' && metadata.modalidade === 'HIBRIDO')) {
      reasons.push(`Atende ${modMap[triagem.modalidade] || metadata.modalidade.toLowerCase()}`);
    }
  }

  if (triagem?.precoMax && metadata.preco) {
    if (metadata.preco <= triagem.precoMax) {
      reasons.push(`Dentro do orçamento (R$ ${metadata.preco}/sessão)`);
    }
  }

  if (reasons.length === 0) reasons.push('Perfil compatível');
  return reasons.slice(0, 3);
}

/**
 * Formata horários disponíveis para resposta
 */
function formatHorariosResponse(slots, psicologoNome) {
  if (!slots || slots.length === 0) {
    return {
      texto: `Não há horários disponíveis para ${psicologoNome} no período solicitado.`,
      slots: [],
      proximaPergunta: 'Tente outro profissional ou ajuste o período de busca.',
    };
  }

  // Agrupar por data
  const porData = {};
  slots.forEach((slot) => {
    if (!porData[slot.data]) porData[slot.data] = [];
    porData[slot.data].push(slot);
  });

  let texto = `Horários disponíveis para ${psicologoNome}:\n\n`;

  Object.entries(porData).slice(0, 7).forEach(([data, slotsDoDia]) => {
    const dataFormatada = new Date(data).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
    texto += `${dataFormatada}:\n`;
    slotsDoDia.slice(0, 5).forEach((slot) => {
      texto += `   ${slot.hora}\n`;
    });
    if (slotsDoDia.length > 5) {
      texto += `   ... e mais ${slotsDoDia.length - 5} horários\n`;
    }
    texto += '\n';
  });

  texto += 'Qual horário você prefere? Responda com a data e hora (ex: "terça às 14h", "2026-11-25 14:00", "amanhã 10h").';

  return {
    texto,
    slots,
    proximaPergunta: 'Digite o horário desejado (ex: terça às 14h, 2026-11-25 14:00, amanhã 10h).',
  };
}

/**
 * Formata resposta de agendamento
 */
function formatAgendamentoResponse(agendamento, psicologoNome, pacienteNome) {
  const dataFormatada = new Date(agendamento.dataHora).toLocaleString('pt-BR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  });

  return {
    texto: `Agendamento confirmado!\n\n` +
      `Detalhes:\n` +
      `   Paciente: ${pacienteNome}\n` +
      `   Psicólogo: ${psicologoNome}\n` +
      `   Data/Hora: ${dataFormatada}\n` +
      `   Duração: ${agendamento.duracaoMin} minutos\n` +
      `   Status: ${agendamento.status}\n` +
      `   ID do agendamento: #${agendamento.id}\n\n` +
      `O profissional receberá uma notificação. Lembre-se de comparecer com 10 minutos de antecedência.`,
    agendamento: {
      id: agendamento.id,
      dataHora: agendamento.dataHora,
      duracaoMin: agendamento.duracaoMin,
      status: agendamento.status,
      psicologoId: agendamento.psicologoId,
      pacienteId: agendamento.pacienteId,
    },
    proximaPergunta: 'Agendamento confirmado! Deseja fazer nova busca?',
  };
}

/**
 * Parse de data/hora em linguagem natural para português
 * Aceita: ISO, "2026-11-23 14:00", "terça às 14h", "amanhã 10h", "quinta 15:30"
 */
function parseNaturalDateTime(input, referenceDate = new Date()) {
  const text = input.toLowerCase().trim();
  const now = new Date(referenceDate);
  now.setHours(0, 0, 0, 0);

  // 1. Tentar ISO primeiro
  const isoMatch = text.match(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  if (isoMatch) {
    const date = new Date(text);
    if (!isNaN(date.getTime())) return date.toISOString();
  }

  // 2. "YYYY-MM-DD HH:MM" ou "YYYY-MM-DD HH:MM:SS"
  const dateTimeMatch = text.match(/^(\d{4}-\d{2}-\d{2})[\sT](\d{2}:\d{2})(?::\d{2})?/);
  if (dateTimeMatch) {
    const date = new Date(`${dateTimeMatch[1]}T${dateTimeMatch[2]}:00`);
    if (!isNaN(date.getTime())) return date.toISOString();
  }

  // 3. "DD/MM/YYYY HH:MM"
  const brDateTimeMatch = text.match(/^(\d{2})\/(\d{2})\/(\d{4})[\sT](\d{2}:\d{2})/);
  if (brDateTimeMatch) {
    const date = new Date(`${brDateTimeMatch[3]}-${brDateTimeMatch[2]}-${brDateTimeMatch[1]}T${brDateTimeMatch[4]}:00`);
    if (!isNaN(date.getTime())) return date.toISOString();
  }

  // 4. Dias da semana em português
  const diasSemana = {
    'domingo': 0, 'segunda': 1, 'terça': 2, 'terca': 2,
    'quarta': 3, 'quinta': 4, 'sexta': 5, 'sábado': 6, 'sabado': 6,
    'hoje': -1, 'amanhã': -2, 'amanha': -2
  };

  // "terça às 14h", "quinta 15:30", "amanhã 10h"
  const diaHoraMatch = text.match(/^(hoje|amanhã|amanha|segunda|terça|terca|quarta|quinta|sexta|sábado|sabado|domingo)\s*(?:ás|as|às|as|)\s*(\d{1,2})(?::(\d{2}))?h?/);
  if (diaHoraMatch) {
    const diaTexto = diaHoraMatch[1];
    const hora = parseInt(diaHoraMatch[2]);
    const minuto = parseInt(diaHoraMatch[3] || '0');

    let targetDate = new Date(now);

    if (diaTexto === 'hoje') {
      targetDate = new Date(now);
    } else if (diaTexto === 'amanhã' || diaTexto === 'amanha') {
      targetDate.setDate(now.getDate() + 1);
    } else {
      const targetDay = diasSemana[diaTexto];
      const currentDay = now.getDay();
      let diff = targetDay - currentDay;
      if (diff <= 0) diff += 7; // Próxima semana se já passou
      targetDate.setDate(now.getDate() + diff);
    }

    targetDate.setHours(hora, minuto, 0, 0);
    if (targetDate > new Date()) return targetDate.toISOString();
  }

  // 5. Apenas hora (assumir hoje ou amanhã se já passou)
  const horaMatch = text.match(/^(\d{1,2})(?::(\d{2}))?h?$/);
  if (horaMatch) {
    const hora = parseInt(horaMatch[1]);
    const minuto = parseInt(horaMatch[2] || '0');
    const targetDate = new Date(now);
    targetDate.setHours(hora, minuto, 0, 0);
    if (targetDate <= new Date()) targetDate.setDate(targetDate.getDate() + 1);
    return targetDate.toISOString();
  }

  return null; // Não conseguiu parsear
}

// ============================================
// TOOL 1: BUSCAR PSICÓLOGOS
// ============================================

export const buscarPsicologosTool = tool(
  async (input) => {
    try {
      logger.info('Tool: buscar_psicologos chamado', { input });

      const health = await (await import('../rag/retriever.js')).healthCheck();
      if (health.status !== 'healthy') {
        return 'Serviço de busca temporariamente indisponível. Tente novamente em alguns minutos.';
      }

      // Validar modalidade se fornecida
      if (input.modalidade && !ModalidadeEnum.includes(input.modalidade)) {
        return JSON.stringify({
          success: false,
          error: 'Modalidade inválida',
          texto: 'Modalidade deve ser ONLINE, PRESENCIAL ou HIBRIDO.',
          proximaPergunta: 'Informe a modalidade: ONLINE, PRESENCIAL ou HIBRIDO.',
        });
      }

      // Construir query semântica
      const searchQuery = buildSearchQuery(input);

      // Construir filtros
      const filters = {};
      if (input.modalidade) filters.modalidade = input.modalidade;
      if (input.precoMax) filters.precoMax = input.precoMax;
      if (input.especialidade) filters.especialidade = input.especialidade;
      filters.validado = true;

      const results = await retrieve(searchQuery, filters, {
        topK: input.topK,
        minSimilarity: 0.3
      });

      // Verificar e corrigir IDs usando o banco de dados (CRP é único)
      // O vector store pode ter IDs desatualizados; CRP garante o ID correto do banco
      let verifiedResults = results;
      if (results && results.length > 0) {
        try {
          // Buscar todos os CRPs dos resultados
          const crps = results.map(r => r.metadata?.crp).filter(Boolean);
          logger.debug('Verificando IDs via CRP', { crpsEncontrados: crps });

          if (crps.length > 0) {
            // Buscar psicólogos no banco por CRP
            const psicologosDb = await psicologoRepository.findByCrps(crps);
            logger.debug('Psicólogos encontrados no banco por CRP', {
              crpsBuscados: crps,
              encontrados: psicologosDb.map(p => ({ crp: p.crp, id: p.id, nome: p.nome }))
            });

            // Criar mapa CRP -> ID do banco
            const crpToId = new Map();
            psicologosDb.forEach(p => crpToId.set(p.crp, p.id));

            // Substituir IDs dos resultados pelos IDs corretos do banco
            verifiedResults = results.map(r => {
              const crp = r.metadata?.crp;
              const dbId = crp && crpToId.has(crp) ? crpToId.get(crp) : r.metadata?.profissionalId;
              if (crp && !crpToId.has(crp)) {
                logger.warn('CRP não encontrado no banco, mantendo ID do vector store', {
                  crp,
              nomeMeta: r.metadata?.nome,
              idOriginal: r.metadata?.profissionalId
            });
              }
              return {
                ...r,
                metadata: {
                  ...r.metadata,
                  profissionalId: dbId, // ID corrigido do banco
                },
              };
            });
            logger.debug('IDs de psicólogos verificados/corrigidos via CRP', {
              original: results.map(r => ({ nome: r.metadata?.nome, id: r.metadata?.profissionalId })),
              corrigido: verifiedResults.map(r => ({ nome: r.metadata?.nome, id: r.metadata?.profissionalId })),
            });
          }
        } catch (verifyError) {
          logger.error('Erro ao verificar IDs via CRP', {
            error: verifyError.message,
            stack: verifyError.stack,
          });
          // Em caso de erro, tentar fallback por nome
          try {
            logger.info('Tentando fallback: verificação por nome');
            const nomes = results.map(r => r.metadata?.nome).filter(Boolean);
            if (nomes.length > 0) {
              const psicologosDb = await psicologoRepository.findByNames(nomes);
              const nomeToId = new Map();
              psicologosDb.forEach(p => nomeToId.set(p.nome.toLowerCase(), p.id));

              verifiedResults = results.map(r => {
                const nome = r.metadata?.nome?.toLowerCase();
                const dbId = nome && nomeToId.has(nome) ? nomeToId.get(nome) : r.metadata?.profissionalId;
                return {
                  ...r,
                  metadata: {
                    ...r.metadata,
                    profissionalId: dbId,
                  },
                };
              });
              logger.debug('IDs corrigidos via fallback por nome', {
                corrigido: verifiedResults.map(r => ({ nome: r.metadata?.nome, id: r.metadata?.profissionalId })),
              });
            }
          } catch (fallbackError) {
            logger.error('Falha no fallback por nome, usando IDs do vector store', {
              error: fallbackError.message,
            });
          }
        }
      }

      // Formatar resposta
      const triagem = {
        motivacao: input.motivacao,
        modalidade: input.modalidade,
        precoMax: input.precoMax,
        especialidade: input.especialidade,
      };

      const response = formatPsicologosResponse(verifiedResults, triagem);

      // Retornar JSON stringificado para o agente
      return JSON.stringify({
        success: true,
        texto: response.texto,
        psicologos: response.psicologos,
        triagem,
        proximaPergunta: response.proximaPergunta,
      });
    } catch (error) {
      logger.error('Erro na tool buscar_psicologos', { error: error.message, input });
      return JSON.stringify({
        success: false,
        error: 'Erro ao buscar psicólogos',
        texto: 'Ocorreu um erro ao buscar profissionais. Tente novamente.',
        proximaPergunta: 'Tente novamente em um momento.',
      });
    }
  },
  {
    name: 'buscar_psicologos',
    description: 'Busca psicólogos compatíveis usando busca semântica (RAG). Use quando o paciente descrever o que procura (motivação, modalidade, preço, especialidade).',
    schema: BuscarPsicologosSchema,
  }
);

// ============================================
// TOOL 2: CONSULTAR HORÁRIOS
// ============================================

export const consultarHorariosTool = tool(
  async (input) => {
    try {
      logger.info('Tool: consultar_horarios chamado', { input });

      // Buscar dados do psicólogo
      const psicologo = await psicologoRepository.findById(input.psicologoId);
      if (!psicologo) {
        return JSON.stringify({
          success: false,
          error: 'Psicólogo não encontrado',
          texto: 'Profissional não encontrado.',
          proximaPergunta: 'Tente outro profissional.',
        });
      }

      // Definir range de datas
      const inicio = input.dataInicio ? new Date(input.dataInicio) : new Date();
      const fim = input.dataFim ? new Date(input.dataFim) : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

      // Buscar horários recorrentes ativos
      const horarios = await horarioRepository.findByPsicologoId(input.psicologoId);
      if (!horarios || horarios.length === 0) {
        return JSON.stringify({
          success: true,
          texto: `O profissional ${psicologo.nome} não possui horários cadastrados no momento.`,
          slots: [],
          proximaPergunta: 'Tente outro profissional.',
        });
      }

      // Buscar agendamentos existentes no período
      const agendamentos = await agendamentoRepository.findAll({
        psicologoId: input.psicologoId,
        dataInicio: inicio.toISOString(),
        dataFim: fim.toISOString(),
      });

      // Criar set de horários ocupados
      const horariosOcupados = new Set(
        (agendamentos || [])
          .filter((a) => a.status !== 'CANCELADO_PACIENTE' && a.status !== 'CANCELADO_PSICOLOGO')
          .map((a) => new Date(a.dataHora).toISOString())
      );

      // Gerar slots disponíveis
      const slotsDisponiveis = [];
      const hoje = new Date();
      hoje.setHours(0, 0, 0, 0);

      for (let d = 0; d < 30; d++) {
        const dataAtual = new Date(hoje);
        dataAtual.setDate(hoje.getDate() + d);

        if (dataAtual < inicio) continue;
        if (dataAtual > fim) continue;

        const diaSemana = dataAtual.getDay();
        const horariosDoDia = horarios.filter((h) => h.diaSemana === diaSemana && h.ativo);

        for (const horario of horariosDoDia) {
          const inicioMin = timeToMinutes(horario.horaInicio);
          const fimMin = timeToMinutes(horario.horaFim);
          const duracaoSessao = 50;

          for (let min = inicioMin; min + duracaoSessao <= fimMin; min += duracaoSessao) {
            const horaSlot = minutesToTime(min);
            const dataHoraSlot = new Date(dataAtual);
            const [h, m] = horaSlot.split(':').map(Number);
            dataHoraSlot.setHours(h, m, 0, 0);

            const isoString = dataHoraSlot.toISOString();

            if (dataHoraSlot > new Date() && !horariosOcupados.has(isoString)) {
              slotsDisponiveis.push({
                dataHora: isoString,
                data: dataAtual.toISOString().split('T')[0],
                hora: horaSlot,
                horarioId: horario.id,
                diaSemana: diaSemana,
              });
            }
          }
        }
      }

      // Ordenar por data/hora
      slotsDisponiveis.sort((a, b) => new Date(a.dataHora) - new Date(b.dataHora));

      const response = formatHorariosResponse(slotsDisponiveis, psicologo.nome);

      return JSON.stringify({
        success: true,
        texto: response.texto,
        slots: response.slots,
        psicologo: {
          id: psicologo.id,
          nome: psicologo.nome,
          crp: psicologo.crp,
        },
        proximaPergunta: response.proximaPergunta,
      });
    } catch (error) {
      logger.error('Erro na tool consultar_horarios', { error: error.message, input });
      return JSON.stringify({
        success: false,
        error: 'Erro ao consultar horários',
        texto: 'Ocorreu um erro ao buscar horários disponíveis. Tente novamente.',
        proximaPergunta: 'Tente novamente em um momento.',
      });
    }
  },
  {
    name: 'consultar_horarios',
    description: 'Consulta horários disponíveis para agendamento de um psicólogo específico. Retorna slots de 50 minutos nos próximos 30 dias (padrão).',
    schema: ConsultarHorariosSchema,
  }
);

// ============================================
// TOOL 3: AGENDAR HORÁRIO
// ============================================

export const agendarHorarioTool = tool(
  async (input) => {
    try {
      logger.info('Tool: agendar_horario chamado', { input });

      // VALIDAÇÃO CRÍTICA: Confirmação explícita obrigatória
      if (!input.confirmacaoExplicita) {
        return JSON.stringify({
          success: false,
          error: 'Confirmação explícita necessária',
          texto: 'Para agendar, preciso da sua confirmação explícita. Por favor, responda "Sim, quero agendar este horário" ou "Confirmo o agendamento".',
          requerConfirmacao: true,
          proximaPergunta: 'Responda "Sim, confirmo" para agendar.',
        });
      }

      // Parse flexível de dataHora (aceita linguagem natural)
      let dataHoraISO = parseNaturalDateTime(input.dataHora);
      if (!dataHoraISO) {
        return JSON.stringify({
          success: false,
          error: 'Formato de data/hora inválido',
          texto: 'Não consegui entender a data e hora. Use formatos como: "terça às 14h", "2026-11-25 14:00", "amanhã 10h", ou ISO completo.',
          proximaPergunta: 'Informe a data e hora (ex: terça às 14h, 2026-11-25 14:00, amanhã 10h).',
        });
      }
      const dataHora = new Date(dataHoraISO);

      // Buscar dados do paciente
      const paciente = await pacienteRepository.findById(input.pacienteId);
      if (!paciente) {
        return JSON.stringify({
          success: false,
          error: 'Paciente não encontrado',
          texto: 'Perfil de paciente não encontrado.',
          proximaPergunta: 'Verifique seu login.',
        });
      }

      // Resolver ID do psicólogo: CRP é a fonte da verdade (identificador único)
      // Se CRP fornecido, busca por CRP e sobrescreve qualquer ID fornecido
      // Se não há CRP mas há nome, busca por nome e sobrescreve
      // Se nem CRP nem nome, usa o ID fornecido (se houver)
      let psicologoId = input.psicologoId;

      if (input.psicologoCRP) {
        logger.debug('Buscando psicólogo por CRP para agendamento (fonte da verdade)', { crp: input.psicologoCRP, idFornecido: input.psicologoId });
        const psicologoPorCRP = await psicologoRepository.findByCRP(input.psicologoCRP);
        if (psicologoPorCRP) {
          psicologoId = psicologoPorCRP.id;
          logger.info('Psicólogo resolvido via CRP', { crp: input.psicologoCRP, psicologoId, nome: psicologoPorCRP.nome, idOriginal: input.psicologoId });
        } else {
          logger.warn('CRP fornecido não encontrado no banco', { crp: input.psicologoCRP });
        }
      } else if (input.psicologoNome) {
        logger.debug('Buscando psicólogo por nome para agendamento', { nome: input.psicologoNome, idFornecido: input.psicologoId });
        const psicologosPorNome = await psicologoRepository.findByNames([input.psicologoNome]);
        if (psicologosPorNome && psicologosPorNome.length > 0) {
          psicologoId = psicologosPorNome[0].id;
          logger.info('Psicólogo resolvido via nome', { nome: input.psicologoNome, psicologoId, crp: psicologosPorNome[0].crp, idOriginal: input.psicologoId });
        }
      }

      if (!psicologoId) {
        return JSON.stringify({
          success: false,
          error: 'Psicólogo não identificado',
          texto: 'Não foi possível identificar o psicólogo. Forneça o ID, CRP ou nome do profissional.',
          proximaPergunta: 'Informe o ID, CRP ou nome do psicólogo.',
        });
      }

      // Buscar dados do psicólogo
      const psicologo = await psicologoRepository.findById(psicologoId);
      if (!psicologo) {
        return JSON.stringify({
          success: false,
          error: 'Psicólogo não encontrado',
          texto: 'Profissional não encontrado.',
          proximaPergunta: 'Tente outro profissional.',
        });
      }

      // Verificar se o horário está disponível
      // Se horarioId fornecido, verificar
      if (input.horarioId) {
        const horario = await horarioRepository.findById(input.horarioId);
        if (!horario || horario.psicologoId !== psicologoId) {
          return JSON.stringify({
            success: false,
            error: 'Horário inválido',
            texto: 'O horário selecionado não é válido para este profissional.',
            proximaPergunta: 'Escolha outro horário.',
          });
        }
        if (!horario.ativo) {
          return JSON.stringify({
            success: false,
            error: 'Horário indisponível',
            texto: 'Este horário não está mais disponível.',
            proximaPergunta: 'Escolha outro horário.',
          });
        }
      } else {
        // Verificar disponibilidade direta pelo dataHora
        const agendamentos = await agendamentoRepository.findAll({
          psicologoId,
          dataInicio: new Date(dataHora.getTime() - 24 * 60 * 60 * 1000).toISOString(),
          dataFim: new Date(dataHora.getTime() + 24 * 60 * 60 * 1000).toISOString(),
        });

        const horarioOcupado = (agendamentos || []).some(
          a => a.status !== 'CANCELADO_PACIENTE' &&
               a.status !== 'CANCELADO_PSICOLOGO' &&
               new Date(a.dataHora).getTime() === dataHora.getTime()
        );

        if (horarioOcupado) {
          return JSON.stringify({
            success: false,
            error: 'Horário já agendado',
            texto: 'Este horário já foi agendado por outro paciente. Por favor, escolha outro horário.',
            proximaPergunta: 'Escolha outro horário disponível.',
          });
        }
      }

      // Criar agendamento
      const agendamento = await agendamentoRepository.create({
        pacienteId: input.pacienteId,
        psicologoId,
        dataHora,
        duracaoMin: input.duracaoMin,
        observacoes: input.observacoes,
        horarioId: input.horarioId,
        status: 'AGENDADO',
      });

      const response = formatAgendamentoResponse(agendamento, psicologo.nome, paciente.nome);

      return JSON.stringify({
        success: true,
        texto: response.texto,
        agendamento: response.agendamento,
        proximaPergunta: response.proximaPergunta,
      });
    } catch (error) {
      logger.error('Erro na tool agendar_horario', { error: error.message, input });

      if (error.message.includes('Horário já agendado')) {
        return JSON.stringify({
          success: false,
          error: 'Horário já agendado',
          texto: 'Este horário já foi agendado por outro paciente. Por favor, escolha outro horário.',
          proximaPergunta: 'Escolha outro horário disponível.',
        });
      }

      return JSON.stringify({
        success: false,
        error: 'Erro ao agendar',
        texto: 'Ocorreu um erro ao criar o agendamento. Tente novamente ou entre em contato com o suporte.',
        proximaPergunta: 'Tente novamente em um momento.',
      });
    }
  },
  {
    name: 'agendar_horario',
    description: 'Agenda uma sessão com um psicólogo. REQUER confirmação explícita do paciente (confirmacaoExplicita: true). Aceita data/hora em linguagem natural (ex: "terça às 14h", "amanhã 10h", "2026-11-25 14:00"). Use apenas após o paciente confirmar que deseja agendar. IMPORTANTE: A mensagem do usuário pode conter o ID, nome e/ou CRP do psicólogo no formato "[PROFISSIONAL_ID: X] PROFISSIONAL: Nome CRP: XXXXXX | ...". Extraia e use os campos psicologoId, psicologoNome e psicologoCRP quando disponíveis para garantir o agendamento com o profissional correto.',
    schema: AgendarHorarioSchema,
  }
);

// ============================================
// FUNÇÕES AUXILIARES (reutilizadas do crudHorarioRotas)
// ============================================

function timeToMinutes(time) {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

function minutesToTime(minutes) {
  const h = Math.floor(minutes / 60).toString().padStart(2, '0');
  const m = (minutes % 60).toString().padStart(2, '0');
  return `${h}:${m}`;
}

// ============================================
// EXPORTAÇÃO DE TODAS AS TOOLS
// ============================================

export const triageAgentTools = [
  buscarPsicologosTool,
  consultarHorariosTool,
  agendarHorarioTool,
];

export { parseNaturalDateTime };