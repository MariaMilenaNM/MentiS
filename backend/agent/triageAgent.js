/**
 * Agente de Triagem LangChain com Memória por Conversa e Tools
 *
 * Implementa um agente inteligente para triagem de pacientes que buscam psicólogos.
 * Tools disponíveis:
 * 1. buscar_psicologos - Busca profissionais compatíveis via RAG
 * 2. consultar_horarios - Consulta horários disponíveis de um psicólogo
 * 3. agendar_horario - Agenda uma sessão (requer confirmação explícita)
 *
 * Extrai: motivação, modalidade, preço, urgência da conversa.
 * Mantém histórico por conversa (persistido no banco).
 */

import { ChatOpenAI } from '@langchain/openai';
import { HumanMessage, AIMessage, SystemMessage } from '@langchain/core/messages';

import {
  healthCheck as retrieverHealthCheck,
} from '../rag/retriever.js';

import { conversaRepository } from '../repository/conversaRepository.js';
import { mensagemRepository } from '../repository/mensagemRepository.js';
import { psicologoRepository } from '../repository/psicologoRepository.js';
import { logger } from '../utils/logger.js';

// ============================================
// UTIL: Retry com backoff exponencial para rate limits
// ============================================

/**
 * Executa uma função com retry e backoff exponencial
 * @param {Function} fn - Função async para executar
 * @param {Object} options - Opções de retry
 * @returns {Promise<any>} Resultado da função
 */
async function withRetry(fn, options = {}) {
  const {
    maxRetries = 3,
    baseDelay = 1000, // 1 segundo inicial
    maxDelay = 30000, // 30 segundos máximo
    backoffMultiplier = 2,
    retryableErrors = [429, 500, 502, 503, 504],
    onRetry = null,
  } = options;

  let lastError;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;

      // Verificar se é erro rate limit (429) ou outros erros retryable
      const status = error.status || error.response?.status || error.code;
      const isRetryable = retryableErrors.includes(status) ||
                          error.message?.includes('429') ||
                          error.message?.includes('Too Many Requests') ||
                          error.name === 'RateLimitCapacityError';

      // Se não é retryable ou esgotou tentativas, lança erro
      if (!isRetryable || attempt === maxRetries) {
        throw error;
      }

      // Calcular delay com jitter
      const delay = Math.min(
        baseDelay * Math.pow(backoffMultiplier, attempt) + Math.random() * 1000,
        maxDelay
      );

      logger.warn(`Rate limit atingido, tentando novamente em ${Math.round(delay)}ms`, {
        attempt: attempt + 1,
        maxRetries,
        error: error.message,
        status,
      });

      if (onRetry) {
        onRetry(attempt + 1, delay, error);
      }

      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }

  throw lastError;
}

// Importar tools
import {
  buscarPsicologosTool,
  consultarHorariosTool,
  agendarHorarioTool,
  triageAgentTools,
  parseNaturalDateTime,
} from './tools.js';

// ============================================
// CONFIGURAÇÃO DO LLM (NVIDIA NIM - OpenAI Compatible)
// ============================================

let llmInstance = null;
let llmWithToolsInstance = null;

function getLLM() {
  if (!llmInstance) {
    const nimApiKey = process.env.NVIDIA_NIM_API_KEY;
    const nimBaseUrl = process.env.NVIDIA_NIM_BASE_URL || 'https://integrate.api.nvidia.com/v1';

    if (nimApiKey) {
      const modelName = process.env.NVIDIA_NIM_MODEL || 'nvidia/nemotron-3-ultra';
      logger.info(`TriageAgent: Usando NVIDIA NIM - ${modelName}`);

      // Set environment variables for OpenAI client compatibility
      // Some versions of @langchain/openai require OPENAI_API_KEY env var
      process.env.OPENAI_API_KEY = nimApiKey;
      process.env.OPENAI_BASE_URL = nimBaseUrl;

      llmInstance = new ChatOpenAI({
        modelName,
        openAIApiKey: nimApiKey,
        configuration: {
          baseURL: nimBaseUrl,
          apiKey: nimApiKey, // Also pass in configuration for newer versions
        },
        temperature: 0.3,
        maxTokens: 2000,
      });
    } else {
      // Fallback: mock LLM para desenvolvimento
      logger.warn('TriageAgent: NVIDIA_NIM_API_KEY não configurada - usando mock LLM');
      llmInstance = new MockLLM();
    }
  }
  return llmInstance;
}

function getLLMWithTools() {
  if (!llmWithToolsInstance) {
    const llm = getLLM();
    // Bind tools - NVIDIA NIM suporta function calling via OpenAI API
    if (llm.bindTools && typeof llm.bindTools === 'function') {
      llmWithToolsInstance = llm.bindTools(triageAgentTools);
    } else {
      llmWithToolsInstance = llm;
    }
  }
  return llmWithToolsInstance;
}

// Mock LLM para desenvolvimento sem API key
class MockLLM {
  constructor() {
    this.tools = {
      buscar_psicologos: buscarPsicologosTool,
      consultar_horarios: consultarHorariosTool,
      agendar_horario: agendarHorarioTool,
    };
  }

  // Extrai estado da triagem do histórico completo da conversa
  extractTriagemState(messages) {
    let motivacao = null;
    let modalidade = null;
    let preco = null;

    // Percorre TODAS as mensagens do usuário (human) para extrair estado
    for (const msg of messages) {
      if (!msg) continue;
      const role = msg.role || (msg._getType && msg._getType());
      const content = msg.content || '';

      // Só processa mensagens do usuário (human)
      if (role === 'user' || role === 'human') {
        const lower = content.toLowerCase();

        // Extrai motivacao se ainda não tem
        if (!motivacao) {
          if (lower.includes('ansiedade') || lower.includes('ansioso') || lower.includes('estresse')) motivacao = 'Ansiedade/Estresse';
          else if (lower.includes('depressão') || lower.includes('depressao') || lower.includes('triste')) motivacao = 'Depressão';
          else if (lower.includes('relacionamento') || lower.includes('casal') || lower.includes('conjugal')) motivacao = 'Relacionamento';
          else if (lower.includes('trauma') || lower.includes('ptsd') || lower.includes('emdr')) motivacao = 'Trauma';
          else if (lower.includes('carreira') || lower.includes('trabalho') || lower.includes('profiss')) motivacao = 'Carreira';
          else if (lower.includes('infantil') || lower.includes('criança') || lower.includes('crianca') || lower.includes('tdah') || lower.includes('autismo')) motivacao = 'Infantil/Adolescente';
        }

        // Extrai modalidade se ainda não tem
        if (!modalidade) {
          if (lower.includes('online') || lower.includes('remota') || lower.includes('vídeo') || lower.includes('video')) modalidade = 'ONLINE';
          else if (lower.includes('presencial') || lower.includes('presencial')) modalidade = 'PRESENCIAL';
          else if (lower.includes('híbrido') || lower.includes('hibrido')) modalidade = 'HIBRIDO';
        }

        // Extrai preco se ainda não tem
        if (!preco) {
          const precoMatch = content.match(/(?:até|até|máximo|maximo|máx|max)\s*[R$]?\s*(\d+)/i);
          if (precoMatch) preco = `Até R$ ${precoMatch[1]}`;
          else if (lower.includes('acessível') || lower.includes('acessivel') || lower.includes('barato') || lower.includes('econômico') || lower.includes('economico')) preco = 'Acessível';
          else if (lower.includes('premium') || lower.includes('caro') || lower.includes('alto')) preco = 'Premium';
        }
      }
    }

    return { motivacao, modalidade, preco };
  }

  async invoke(messages) {
    const lastMessage = messages[messages.length - 1];
    const content = lastMessage?.content || '';

    // Verificar se há tool calls na mensagem anterior (AIMessage com tool_calls)
    // Suporta tanto objeto simples quanto LangChain AIMessage
    const hasToolCalls = messages.some(m => {
      if (!m) return false;
      // LangChain AIMessage tem tool_calls
      if (m.tool_calls && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) return true;
      // Objeto simples
      if (m.tool_calls && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) return true;
      return false;
    });

    // Se há resultados de tools, processar e gerar resposta final
    if (hasToolCalls) {
      return this.processToolResults(messages);
    }

    // Extrai estado do histórico COMPLETO da conversa
    const { motivacao, modalidade, preco } = this.extractTriagemState(messages);
    const lower = content.toLowerCase();

    // Decidir qual tool chamar baseado no contexto
    // Se o usuário está pedindo horários de um psicólogo específico
    if (lower.includes('horário') || lower.includes('horario') || lower.includes('agenda') || lower.includes('disponível')) {
      // 1. Tentar extrair ID explícito: múltiplos formatos suportados
      // Formato novo: "[PROFISSIONAL_ID: 16] PROFISSIONAL: Nome | ..."
      // Formato anterior: "profissional ID 16 (Nome)"
      // Formato genérico: "ID 16", "psicologo 16", "id 16"
      const explicitIdMatch = content.match(/\[PROFISSIONAL_ID:\s*(\d+)\]/i) ||
                              content.match(/(?:profissional\s+)?ID\s+(\d+)/i) ||
                              content.match(/psicologo[^0-9]*(\d+)/i) ||
                              content.match(/id[^0-9]*(\d+)/i);
      if (explicitIdMatch) {
        return this.createToolCall('consultar_horarios', {
          psicologoId: parseInt(explicitIdMatch[1]),
          dataInicio: undefined,
          dataFim: undefined,
        });
      }

      // 2. Tentar extrair nome do profissional: "Quero ver os horários da Dra. Camila Ferreira"
      const nomeMatch = content.match(/quer[o\s]+ver\s+os\s+hor[aá]rios\s+d[ao]\s+([^.!?]+)/i);
      if (nomeMatch) {
        const profissionalNome = nomeMatch[1].trim();
        // Buscar ID do profissional no histórico da conversa (resultado anterior de buscar_psicologos)
        const profissionalId = this.findProfissionalIdByName(messages, profissionalNome);
        if (profissionalId) {
          return this.createToolCall('consultar_horarios', {
            psicologoId: profissionalId,
            dataInicio: undefined,
            dataFim: undefined,
          });
        }
      }
    }

    // Seleção de profissional por número (1, 2, 3) ou texto
    if (/^[1-3]$/.test(content.trim()) || lower.includes('quero o primeiro') || lower.includes('quero o segundo') || lower.includes('quero o terceiro') || lower.includes('quero o 1') || lower.includes('quero o 2') || lower.includes('quero o 3')) {
      // Tentar obter profissionais do histórico
      const profissionais = this.getProfissionaisFromHistory(messages);
      if (profissionais && profissionais.length > 0) {
        let idx = 0;
        if (/^[1-3]$/.test(content.trim())) {
          idx = parseInt(content.trim()) - 1;
        } else if (lower.includes('primeiro') || lower.includes(' 1')) {
          idx = 0;
        } else if (lower.includes('segundo') || lower.includes(' 2')) {
          idx = 1;
        } else if (lower.includes('terceiro') || lower.includes(' 3')) {
          idx = 2;
        }
        if (profissionais[idx]) {
          return this.createToolCall('consultar_horarios', {
            psicologoId: profissionais[idx].id || profissionais[idx].profissionalId,
            dataInicio: undefined,
            dataFim: undefined,
          });
        }
      }
      // O MockLLM não tem acesso aos profissionais da conversa anterior
      // Retorna uma resposta pedindo para o usuário especificar
      return {
        content: 'Para ver os horários, preciso saber qual profissional você escolheu. Digite o nome do profissional ou "quero o primeiro", "quero o segundo", etc.',
        tool_calls: [],
      };
    }

    // Se o usuário está confirmando agendamento
    if (lower.includes('confirmo') || lower.includes('sim, quero agendar') || lower.includes('quero agendar') || lower.includes('agendar este')) {
      // 1. Tentar extrair ID explícito: múltiplos formatos suportados
      // Formato novo: "[PROFISSIONAL_ID: 16] PROFISSIONAL: Nome CRP: XXXXXX | quero agendar para ... com profissional ID 16 (Nome CRP: XXXXXX)"
      // Formato anterior: "quero agendar para ... com profissional ID 16 (Nome)"
      // Formato genérico: "ID 16" ou "profissional ID 16"
      const explicitIdMatch = content.match(/\[PROFISSIONAL_ID:\s*(\d+)\]/i) ||
                              content.match(/(?:profissional\s+)?ID\s+(\d+)/i);
      // Extrair CRP se presente no formato: "CRP: XXXXXX"
      const crpMatch = content.match(/CRP:\s*([A-Z0-9\/\-]+)/i);
      // Extrair nome do profissional se presente: "PROFISSIONAL: Nome"
      const nomeMatch = content.match(/PROFISSIONAL:\s*([^|]+)(?:\||\s+CRP:)/i) || content.match(/PROFISSIONAL:\s*([^|]+)\|/i) || content.match(/PROFISSIONAL:\s*([^|]+)/i);

      let psicologoId = null;
      let psicologoCRP = crpMatch ? crpMatch[1].trim() : null;
      let psicologoNome = nomeMatch ? nomeMatch[1].trim() : null;
      let dataHoraISO = null;

      if (explicitIdMatch) {
        psicologoId = parseInt(explicitIdMatch[1]);
        // Extrair data/hora: tentar primeiro o formato novo, depois o anterior
        let textoParaParse = content;
        // Remover o bloco [PROFISSIONAL_ID: X] se existir
        textoParaParse = textoParaParse.replace(/\[PROFISSIONAL_ID:\s*\d+\]\s*/i, '');
        // Remover "PROFISSIONAL: Nome |" se existir
        textoParaParse = textoParaParse.replace(/PROFISSIONAL:\s*[^|]+\|\s*/i, '');
        // Extrair parte antes de "com profissional ID X"
        const antesDoProfissional = textoParaParse.split(/\s+com\s+profissional\s+ID\s+\d+/i)[0];
        dataHoraISO = parseNaturalDateTime(antesDoProfissional.replace('quero agendar para', '').replace('confirmo', '').replace('sim', '').trim());
      } else {
        // 2. Tentar extrair nome do profissional: "quero agendar para terça às 14h com Dr. Felipe Lima"
        // Não matchar "profissional ID" - apenas nomes com título (Dr., Dra.)
        const comNomeMatch = content.match(/quero\s+agendar\s+para\s+.+\s+com\s+(?:dr\.?\s+|dra\.?\s+)[^.!?]+/i);

        if (comNomeMatch) {
          // Extrair apenas o nome do profissional (após "com ")
          const profissionalNome = comNomeMatch[0].split(/\s+com\s+/i)[1].trim();
          // Buscar ID do profissional no histórico
          psicologoId = this.findProfissionalIdByName(messages, profissionalNome);
          psicologoNome = profissionalNome;
          // Parsear data/hora do texto antes de "com"
          const antesDoCom = content.split(/\s+com\s+/i)[0];
          dataHoraISO = parseNaturalDateTime(antesDoCom.replace('quero agendar para', '').trim());
        } else {
          // Fallback: extrair ID direto (psicologo/id) e data ISO
          const dataHoraMatch = content.match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
          const psicologoIdMatch = content.match(/psicologo[^0-9]*(\d+)/i) || content.match(/id[^0-9]*(\d+)/i);
          if (dataHoraMatch) dataHoraISO = dataHoraMatch[0];
          if (psicologoIdMatch) psicologoId = parseInt(psicologoIdMatch[1]);
        }
      }

      // Se temos data/hora e algum identificador do psicólogo (ID, CRP ou nome), chamar a tool
      // A tool agora resolve o ID internamente se necessário
      if (dataHoraISO && (psicologoId || psicologoCRP || psicologoNome)) {
        return this.createToolCall('agendar_horario', {
          pacienteId: 1, // Será preenchido pelo agente real
          psicologoId: psicologoId || undefined,
          psicologoCRP: psicologoCRP || undefined,
          psicologoNome: psicologoNome || undefined,
          dataHora: dataHoraISO,
          confirmacaoExplicita: true,
        });
      }
    }

    // Fluxo sequencial: motivacao -> modalidade -> preco (opcional) -> busca
    // Só busca se tiver motivacao E modalidade
    if (motivacao && modalidade) {
      // Tem motivacao e modalidade - pode buscar (preco é opcional)
      const args = {
        query: content,
        motivacao,
        precoMax: preco ? this.parsePrecoMax(preco) : undefined,
        topK: 5,
      };
      // Só adiciona modalidade se tiver valor
      if (modalidade) {
        args.modalidade = modalidade;
      }
      return this.createToolCall('buscar_psicologos', args);
    }

    // Caso contrário, responder perguntando mais detalhes (fluxo sequencial)
    let resposta = '';
    if (!motivacao) {
      resposta = 'Ola! Sou o assistente de triagem da MentiS. Para te ajudar a encontrar o psicólogo ideal, me conte: o que te traz a terapia hoje? (ex: ansiedade, depressão, problemas de relacionamento, trauma, carreira, etc.)';
    } else if (!modalidade) {
      resposta = `Entendi que você busca ajuda para ${motivacao}. Qual modalidade você prefere? (Online, Presencial ou Híbrido)`;
    } else {
      // Tem motivacao e modalidade, mas chegou aqui porque não entrou no if acima
      // (caso edge) - buscar mesmo assim
      const args = {
        query: content,
        motivacao,
        precoMax: preco ? this.parsePrecoMax(preco) : undefined,
        topK: 5,
      };
      if (modalidade) {
        args.modalidade = modalidade;
      }
      return this.createToolCall('buscar_psicologos', args);
    }

    return {
      content: resposta,
      tool_calls: [],
    };
  }

  createToolCall(name, args) {
    return {
      content: '',
      tool_calls: [{
        id: `call_${Date.now()}`,
        name,
        args,
      }],
    };
  }

  async processToolResults(messages) {
    // As tools já foram executadas pelo loop em runTriageAgent
    // Aqui apenas processamos os resultados que já estão nas messages como ToolMessage
    const toolMessages = messages.filter(m => m && m.role === 'tool');

    // Gerar resposta baseada nos resultados das tools
    let respostaFinal = '';
    for (const toolMsg of toolMessages) {
      if (!toolMsg || !toolMsg.content) continue;

      try {
        const parsed = JSON.parse(toolMsg.content);
        if (parsed.texto) {
          respostaFinal += parsed.texto + '\n\n';
        } else if (parsed.success === false && parsed.error) {
          // Tool retornou erro estruturado
          respostaFinal += parsed.texto || parsed.error + '\n\n';
        } else if (parsed.resposta) {
          // Fallback para resposta direta
          respostaFinal += parsed.resposta + '\n\n';
        }
      } catch (e) {
        // Se não for JSON válido, usa o conteúdo bruto
        respostaFinal += toolMsg.content + '\n\n';
      }
    }

    return {
      content: respostaFinal.trim() || 'Desculpe, não consegui processar a resposta. Tente novamente.',
      tool_calls: [],
    };
  }

  buildSearchQuery(triagem, _originalQuery) {
    const parts = [];
    if (triagem.motivacao !== 'Não identificado') parts.push(`psicólogo para ${triagem.motivacao.toLowerCase()}`);
    if (triagem.modalidade !== 'Não especificada') parts.push(triagem.modalidade.toLowerCase());
    if (parts.length === 0) parts.push('psicólogo');
    return parts.join(' ');
  }

  parsePrecoMax(precoStr) {
    if (!precoStr) return undefined;
    const match = String(precoStr).match(/(\d+)/);
    return match ? parseInt(match[1]) : undefined;
  }

  /**
   * Busca profissionais no histórico da conversa (resultado da tool buscar_psicologos)
   * @param {Array} messages - Histórico de mensagens
   * @returns {Array|null} Lista de profissionais ou null
   */
  getProfissionaisFromHistory(messages) {
    // Percorre mensagens de trás para frente procurando tool results de buscar_psicologos
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i];
      if (msg && msg.role === 'tool' && msg.content) {
        try {
          const parsed = JSON.parse(msg.content);
          if (parsed.psicologos && Array.isArray(parsed.psicologos)) {
            return parsed.psicologos;
          }
        } catch {
          // Ignorar erros de parse
        }
      }
    }
    return null;
  }

  /**
   * Encontra ID do profissional pelo nome no histórico
   * @param {Array} messages - Histórico de mensagens
   * @param {string} nome - Nome do profissional (ex: "Dra. Camila Ferreira")
   * @returns {number|null} ID do profissional ou null
   */
  findProfissionalIdByName(messages, nome) {
    const profissionais = this.getProfissionaisFromHistory(messages);
    if (!profissionais) return null;

    // Normalizar nome para comparação (remover títulos como Dra., Dr., etc.)
    const normalizedInput = nome.toLowerCase().replace(/^(dra?\.?\s+)/i, '').trim();

    for (const prof of profissionais) {
      const profNome = (prof.nome || '').toLowerCase().replace(/^(dra?\.?\s+)/i, '').trim();
      if (profNome === normalizedInput || profNome.includes(normalizedInput) || normalizedInput.includes(profNome)) {
        return prof.id || prof.profissionalId;
      }
    }
    return null;
  }

  // Para compatibilidade com RunnableSequence
  pipe() { return this; }
  async stream() { return []; }

  // Bind tools (mock)
  bindTools() { return this; }
}

// ============================================
// SYSTEM PROMPT DE TRIAGEM COM TOOLS
// ============================================

const TRIAGE_SYSTEM_PROMPT = `Você é o **Assistente de Triagem da MentiS**, um sistema inteligente que ajuda pacientes a encontrar e agendar com o psicólogo ideal.

## SUA MISSÃO
Guiar o paciente em uma conversa natural para extrair 4 critérios essenciais e usar as ferramentas disponíveis:

1. **MOTIVAÇÃO** - O que traz o paciente à terapia? (ex: ansiedade, depressão, relacionamento, trauma, carreira, infantil, autoconhecimento)
2. **MODALIDADE** - Online, Presencial ou Híbrido?
3. **PREÇO** - Faixa de valor por sessão (ex: até R$ 150, acessível, médio, premium)
4. **URGÊNCIA** - Alta (hoje/agora), Média (esta semana), Normal (sem pressa)

## FERRAMENTAS DISPONÍVEIS

### 1. buscar_psicologos
**Quando usar:** Após ter pelo menos a motivação OU modalidade OU preço do paciente.
**Parâmetros:** query (texto livre), motivacao, modalidade (ONLINE|PRESENCIAL|HIBRIDO), precoMax (número), especialidade, topK
**Retorna:** Lista de psicólogos compatíveis com score de match

### 2. consultar_horarios
**Quando usar:** Após o paciente escolher um psicólogo específico e pedir para ver horários.
**Parâmetros:** psicologoId (obrigatório), dataInicio, dataFim (opcionais, ISO string)
**Retorna:** Slots disponíveis de 50min nos próximos 30 dias

### 3. agendar_horario
**Quando usar:** APENAS após confirmação EXPLÍCITA do paciente ("sim, quero agendar", "confirmo o agendamento").
**Parâmetros:** pacienteId, psicologoId, dataHora (ISO), horarioId (opcional), duracaoMin, observacoes, confirmacaoExplicita (DEVE SER true)
**Retorna:** Agendamento confirmado com ID

## REGRAS CRÍTICAS

### Fluxo de Conversa
1. **Saudação + pergunta aberta**: "O que te traz aqui hoje?"
2. **Extrair motivação** → confirmar
3. **Perguntar modalidade** → confirmar
4. **Perguntar faixa de preço** → confirmar
5. **Perguntar urgência** → confirmar
6. **Chamar buscar_psicologos** → apresentar top 3 matches
7. **Oferecer próximos passos**: "Gostaria de ver horários de algum deles?"
8. **Se escolher um** → chamar consultar_horarios
9. **Se escolher horário** → PEDIR CONFIRMAÇÃO EXPLÍCITA
10. **Se confirmar** → chamar agendar_horario

### Regras de Ouro
- **NUNCA assuma** - sempre confirme com o paciente
- **Uma pergunta por vez** para não sobrecarregar
- **Seja empático e acolhedor** - primeira vez na terapia é comum
- **agendar_horario SÓ com confirmacaoExplicita: true** - se não tiver, peça confirmação
- **Não invente IDs** - use os IDs retornados pelas tools anteriores
- **Mantenha contexto** - lembre qual psicólogo foi escolhido

## FORMATO DE RESPOSTA
Use **function calling** nativo do LangChain. Não retorne JSON manualmente.
O sistema executará as tools automaticamente e te dará os resultados.`;

// ============================================
// MEMÓRIA DE CONVERSA (Persistida no Banco)
// ============================================

/**
 * Carrega histórico de uma conversa do banco de dados
 * @param {number} conversaId - ID da conversa
 * @returns {Promise<Array<HumanMessage|AIMessage>>} Array de mensagens LangChain
 */
export async function loadConversationMemory(conversaId) {
  try {
    const conversa = await conversaRepository.findById(conversaId);
    if (!conversa || !conversa.mensagens) {
      return [];
    }

    return conversa.mensagens.map((msg) => {
      if (msg.remetenteId === conversa.paciente.usuarioId) {
        return new HumanMessage(msg.conteudo);
      } else {
        return new AIMessage(msg.conteudo);
      }
    });
  } catch (error) {
    logger.error('Erro ao carregar memória da conversa', { conversaId, error: error.message });
    return [];
  }
}

/**
 * Salva mensagem no banco de dados
 * @param {number} conversaId - ID da conversa
 * @param {number} remetenteId - ID do usuário remetente
 * @param {string} conteudo - Conteúdo da mensagem
 * @returns {Promise<Object>} Mensagem criada
 */
export async function saveMessage(conversaId, remetenteId, conteudo) {
  return await mensagemRepository.create({
    conversaId,
    remetenteId,
    conteudo,
  });
}

/**
 * Obtém ou cria conversa entre paciente e "sistema" (agente de triagem)
 * @param {number} pacienteId - ID do paciente
 * @returns {Promise<Object>} Conversa
 */
export async function getOrCreateTriageConversation(pacienteId) {
  // 1. Tentar buscar conversa existente do paciente
  const conversas = await conversaRepository.findByPaciente(pacienteId);

  if (conversas.length > 0) {
    return conversas[0];
  }

  // 2. Se não existe, buscar ou criar psicólogo "sistema" para triagem
  const systemPsicologo = await getOrCreateSystemPsicologo();

  if (!systemPsicologo) {
    logger.error('Não foi possível obter/criar psicólogo do sistema para triagem');
    return null;
  }

  // 3. Criar nova conversa com psicólogo do sistema
  try {
    const conversa = await conversaRepository.create(pacienteId, systemPsicologo.id);
    logger.info('Nova conversa de triagem criada', {
      pacienteId,
      psicologoId: systemPsicologo.id,
      conversaId: conversa.id,
    });
    return conversa;
  } catch (error) {
    logger.error('Erro ao criar conversa de triagem', {
      pacienteId,
      error: error.message,
    });
    return null;
  }
}

/**
 * Busca ou cria psicólogo "sistema" para conversas de triagem
 * @returns {Promise<Object|null>} Psicólogo do sistema
 */
async function getOrCreateSystemPsicologo() {
  // Buscar psicólogo com CRP especial indicando sistema
  const systemCrp = 'SISTEMA-TRIAGEM-001';

  try {
    let psicologo = await psicologoRepository.findByCRP(systemCrp);

    if (!psicologo) {
      // Usar ID de usuário conhecido que existe (o usuário de teste que criamos)
      // Em produção, isso deveria ser um usuário de sistema dedicado
      const systemUsuarioId = 27; // ID do usuário de teste criado

      // Criar psicólogo do sistema
      psicologo = await psicologoRepository.create(systemUsuarioId, {
        crp: systemCrp,
        nome: 'Assistente de Triagem MentiS',
        bio: 'Agente inteligente para triagem e encaminhamento de pacientes',
        especialidades: JSON.stringify(['Triagem', 'Encaminhamento', 'Primeiro Atendimento']),
        abordagem: 'OUTRA',
        preco: 0,
        modalidade: 'ONLINE',
        validado: true,
        fotoUrl: null,
      });
      logger.info('Psicólogo do sistema para triagem criado', { crp: systemCrp });
    }

    return psicologo;
  } catch (error) {
    logger.error('Erro ao buscar/criar psicólogo do sistema', { error: error.message, stack: error.stack });
    return null;
  }
}

// ============================================
// AGENTE PRINCIPAL COM FUNCTION CALLING
// ============================================

/**
 * Executa uma rodada do agente de triagem com tools
 * @param {Object} input - Entrada do agente
 * @returns {Promise<Object>} Resposta estruturada do agente
 */
export async function runTriageAgent(input) {
  const {
    conversaId,
    pacienteId,
    userMessage,
  } = input;

  const llm = getLLMWithTools();

  try {
    // 1. Carregar memória da conversa
    let memory = [];
    if (conversaId) {
      memory = await loadConversationMemory(conversaId);
    }

    // 2. Preparar mensagens: system + histórico COMPLETO + user message
    const messages = [
      new SystemMessage(TRIAGE_SYSTEM_PROMPT),
      ...memory, // Histórico completo para o MockLLM manter estado
      new HumanMessage(userMessage),
    ];

    // 3. Loop de function calling (máximo 3 iterações para evitar loops infinitos)
    let iterations = 0;
    const maxIterations = 3;
    let finalResponse = null;

    while (iterations < maxIterations) {
      iterations++;

      // Invocar LLM com retry para rate limits (429)
      const response = await withRetry(
        () => llm.invoke(messages),
        {
          maxRetries: 3,
          baseDelay: 2000, // 2 segundos inicial
          maxDelay: 30000,
          backoffMultiplier: 2,
          onRetry: (attempt, delay) => {
            logger.info(`Retry LLM invocation (tentativa ${attempt}/3)`, { delay: `${delay}ms` });
          },
        }
      );

      // Adicionar resposta do assistente ao histórico
      messages.push(response);

      // Verificar se há tool calls
      if (response.tool_calls && response.tool_calls.length > 0) {
        // Executar cada tool call
        for (const toolCall of response.tool_calls) {
          const tool = findToolByName(toolCall.name);
          if (tool) {
            try {
              // Injetar pacienteId se necessário (para agendar_horario)
              let args = { ...toolCall.args };
              if (toolCall.name === 'agendar_horario' && !args.pacienteId && pacienteId) {
                args.pacienteId = pacienteId;
              }

              const result = await tool.invoke(args);

              // Adicionar resultado da tool como ToolMessage
              messages.push({
                role: 'tool',
                tool_call_id: toolCall.id,
                content: result,
                name: toolCall.name,
              });
            } catch (error) {
              logger.error(`Erro ao executar tool ${toolCall.name}`, { error: error.message });
              messages.push({
                role: 'tool',
                tool_call_id: toolCall.id,
                content: JSON.stringify({ success: false, error: error.message }),
                name: toolCall.name,
              });
            }
          }
        }
        // Continuar o loop para o LLM processar os resultados das tools
        continue;
      }

      // Se não há tool calls, é a resposta final
      finalResponse = response;
      break;
    }

    // Se atingiu max iterations sem resposta final
    if (!finalResponse) {
      finalResponse = { content: 'Desculpe, tive um problema ao processar sua solicitação. Pode tentar novamente?', tool_calls: [] };
    }

    // Remover formatação markdown bold (**texto**) da resposta final
    const cleanContent = stripBoldMarkdown(finalResponse.content);

    // 4. Salvar resposta do agente no banco
    // Usar o usuarioId do psicólogo do sistema (27) como remetente das mensagens do agente
    const systemUsuarioId = 27;
    if (conversaId && cleanContent) {
      await saveMessage(conversaId, systemUsuarioId, cleanContent);
    }

    // 5. Extrair informações estruturadas da resposta final (opcional)
    const extracted = extractTriagemInfo(cleanContent, messages);

    return {
      success: true,
      resposta: cleanContent,
      triagem: extracted.triagem,
      acao: extracted.acao,
      profissionais: extracted.profissionais || [],
      slots: extracted.slots || [],
      agendamento: extracted.agendamento || null,
      proximaPergunta: extracted.proximaPergunta,
      psicologo: extracted.psicologo || null, // Novo: info do psicólogo selecionado
      conversaId,
    };
  } catch (error) {
    logger.error('Erro no runTriageAgent', { error: error.message, stack: error.stack, input });
    return {
      success: false,
      error: 'Erro interno do agente de triagem',
      resposta: 'Desculpe, ocorreu um erro. Por favor, tente novamente em um momento.',
      triagem: { motivacao: null, modalidade: null, preco: null, urgencia: null },
      acao: 'erro',
      proximaPergunta: 'Tente novamente em um momento.',
    };
  }
}

/**
 * Encontra tool pelo nome
 */
function findToolByName(name) {
  const toolMap = {
    buscar_psicologos: buscarPsicologosTool,
    consultar_horarios: consultarHorariosTool,
    agendar_horario: agendarHorarioTool,
  };
  return toolMap[name];
}

/**
 * Remove formatação markdown bold (**texto**) de strings
 */
function stripBoldMarkdown(text) {
  if (!text) return text;
  return text.replace(/\*\*(.*?)\*\*/g, '$1');
}

/**
 * Extrai informações de triagem da conversa para retorno estruturado
 */
function extractTriagemInfo(content, messages) {
  const result = {
    triagem: { motivacao: null, modalidade: null, preco: null, urgencia: null },
    acao: 'continuar',
    profissionais: [],
    slots: [],
    agendamento: null,
    proximaPergunta: null,
    psicologo: null, // Info do psicólogo selecionado (do consultar_horarios)
  };

  // Tentar extrair da última tool result
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role === 'tool' && msg.content) {
      try {
        const parsed = JSON.parse(msg.content);
        if (parsed.psicologos) result.profissionais = parsed.psicologos;
        if (parsed.slots) result.slots = parsed.slots;
        if (parsed.psicologo) result.psicologo = parsed.psicologo; // Novo: extrair info do psicólogo
        if (parsed.agendamento) result.agendamento = parsed.agendamento;
        if (parsed.triagem) result.triagem = { ...result.triagem, ...parsed.triagem };
        if (parsed.acao) result.acao = parsed.acao;
        if (parsed.proximaPergunta) result.proximaPergunta = parsed.proximaPergunta;
      } catch {
        // Ignorar erros de parse
      }
    }
  }

  // Extrair do conteúdo textual se não veio das tools
  if (content) {
    const lower = content.toLowerCase();
    if (lower.includes('encontrei') && lower.includes('profissional')) result.acao = 'apresentar';
    if (lower.includes('horário') || lower.includes('horario') || lower.includes('disponível')) result.acao = 'mostrar_horarios';
    if (lower.includes('agendamento confirmado') || lower.includes('agendado com sucesso')) result.acao = 'agendado';
  }

  return result;
}

/**
 * Inicializa o agente (chamado no startup)
 */
export async function initializeTriageAgent() {
  logger.info('Inicializando TriageAgent...');
  getLLM(); // Inicializa LLM singleton

  // Verificar saúde do retriever
  const health = await retrieverHealthCheck();
  logger.info('TriageAgent: Retriever health check', { status: health.status });

  return { success: true };
}

export default {
  runTriageAgent,
  initializeTriageAgent,
  loadConversationMemory,
  saveMessage,
  getOrCreateTriageConversation,
};