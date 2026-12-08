/**
 * Mini-chat widget flutuante no canto inferior direito.
 * Usado na LandingPage (visitantes) e Painel (pacientes logados).
 * Agora integra com Agente LangChain (/triage-agent/chat) com memória e tools.
 */

import { useState, useRef, useEffect, useCallback } from 'react';
import { useTriageAgentChat } from '../hooks/useTriageAgentChat.js';
import TriageProfessionalModal from './TriageProfessionalModal.jsx';
import './TriageChatWidget.css';

function TriageChatWidget() {
  const [isOpen, setIsOpen] = useState(false);
  const [inputValue, setInputValue] = useState('');
  const [selectedProfessional, setSelectedProfessional] = useState(null);
  // Estado dedicado para o psicólogo do agendamento (atualizado quando slots são exibidos)
  const [psicologoParaAgendamento, setPsicologoParaAgendamento] = useState(null);
  const widgetRef = useRef(null);

  // Usa o novo hook do agente LangChain
  const {
    messages,
    isLoading,
    isLoggedIn,
    error,
    triagem,
    acao,
    profissionais,
    slots,
    agendamento,
    proximaPergunta,
    psicologo, // Novo: info do psicólogo selecionado
    messagesEndRef,
    messagesContainerRef,
    sendMessage,
    handleNewSearch,
    clearError,
  } = useTriageAgentChat();

  // Fecha widget ao clicar fora
  useEffect(() => {
    function handleClickOutside(event) {
      if (widgetRef.current && !widgetRef.current.contains(event.target) && isOpen) {
        setIsOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen]);

  // Atualiza psicólogo para agendamento quando uma mensagem com slots chega
  // Isso garante que a confirmação use o profissional correto mesmo se o hook state estiver desatualizado
  useEffect(() => {
    // Procurar a última mensagem do assistente com slots (acao === 'mostrar_horarios')
    const msgComSlots = [...messages].reverse().find(
      (m) => m.role === 'assistant' && m.meta?.acao === 'mostrar_horarios' && m.meta?.slots && m.meta?.slots.length > 0
    );
    if (msgComSlots?.meta?.psicologo) {
      setPsicologoParaAgendamento(msgComSlots.meta.psicologo);
    }
  }, [messages]);

  const toggleWidget = useCallback(() => {
    setIsOpen(!isOpen);
  }, [isOpen]);

  const handleSubmit = useCallback(
    (e) => {
      e.preventDefault();
      if (inputValue.trim() && !isLoading) {
        sendMessage(inputValue.trim());
        setInputValue('');
      }
    },
    [inputValue, isLoading, sendMessage]
  );

  const handleKeyDown = useCallback(
    (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleSubmit(e);
      }
    },
    [handleSubmit]
  );

  const handleLoginClick = useCallback(() => {
    window.location.href = '/paciente';
  }, []);

  if (!isOpen) {
    return (
      <div
        ref={widgetRef}
        className="triage-widget"
        role="region"
        aria-label="Assistente de triagem MentiS"
      >
        <button
          className="triage-widget-toggle"
          onClick={toggleWidget}
          aria-expanded={isOpen}
          aria-controls="triage-widget-panel"
          aria-label="Abrir assistente de triagem"
        >
          <svg
            width="28"
            height="28"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          </svg>
          <span className="widget-badge" aria-hidden="true">
            Triagem
          </span>
        </button>
      </div>
    );
  }

  return (
    <div
      ref={widgetRef}
      className="triage-widget open"
      role="region"
      aria-label="Assistente de triagem MentiS"
    >
      <div id="triage-widget-panel" className="triage-widget-panel">
        {/* Header */}
        <header className="widget-header">
          <div className="widget-header-info">
            <div className="widget-avatar" aria-hidden="true">
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <circle cx="12" cy="12" r="10" />
                <path d="M8 14s1.5 2 4 2 4-2 4-2" />
                <line x1="9" y1="9" x2="9.01" y2="9" />
                <line x1="15" y1="9" x2="15.01" y2="9" />
              </svg>
            </div>
            <div className="widget-title-block">
              <h3 className="widget-title">Assistente de Triagem</h3>
              <span className="widget-status">{isLoggedIn ? 'Conectado' : 'Visitante'}</span>
            </div>
          </div>
          <button
            className="widget-close"
            onClick={toggleWidget}
            aria-label="Fechar assistente de triagem"
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </header>

        {/* Triagem Progress Indicator */}
        {isLoggedIn &&
          (triagem.motivacao || triagem.modalidade || triagem.preco || triagem.urgencia) && (
            <div className="widget-triagem-progress" aria-label="Progresso da triagem">
              <div className="triagem-progress-bar">
                <div
                  className="triagem-progress-fill"
                  style={{ width: `${calculateTriagemProgress(triagem)}%` }}
                />
              </div>
              <div className="triagem-progress-labels">
                {triagem.motivacao && <span className="triagem-label filled">✓ Motivação</span>}
                {!triagem.motivacao && <span className="triagem-label">○ Motivação</span>}
                {triagem.modalidade && <span className="triagem-label filled">✓ Modalidade</span>}
                {!triagem.modalidade && <span className="triagem-label">○ Modalidade</span>}
                {triagem.preco && <span className="triagem-label filled">✓ Preço</span>}
                {!triagem.preco && <span className="triagem-label">○ Preço</span>}
                {triagem.urgencia && <span className="triagem-label filled">✓ Urgência</span>}
                {!triagem.urgencia && <span className="triagem-label">○ Urgência</span>}
              </div>
            </div>
          )}

        {/* Messages Area */}
        <div
          ref={messagesContainerRef}
          className="widget-messages"
          role="log"
          aria-live="polite"
          aria-label="Conversa com assistente de triagem"
        >
          {messages.map((message, index) => (
            <WidgetMessage
              key={`${message.id}-${index}`}
              message={message}
              onLoginClick={handleLoginClick}
              onNewSearch={handleNewSearch}
              isLoggedIn={isLoggedIn}
              allProfissionais={profissionais}
              allSlots={slots}
              agendamento={agendamento}
              proximaPergunta={proximaPergunta}
              acao={acao}
              setInputValue={setInputValue}
              handleSubmit={handleSubmit}
              sendMessage={sendMessage}
              psicologo={psicologo}
              psicologoParaAgendamento={psicologoParaAgendamento}
            />
          ))}

          {isLoading && (
            <div
              className="widget-typing"
              role="status"
              aria-live="polite"
              aria-label="Assistente digitando"
            >
              <div className="typing-bubble">
                <span className="typing-dot"></span>
                <span className="typing-dot"></span>
                <span className="typing-dot"></span>
              </div>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* Error Display */}
        {error && (
          <div className="widget-error" role="alert">
            {error}
            <button onClick={clearError} aria-label="Fechar erro">
              ×
            </button>
          </div>
        )}

        {/* Input Area */}
        <form className="widget-input-form" onSubmit={handleSubmit}>
          <textarea
            className="widget-textarea"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              isLoggedIn
                ? proximaPergunta || 'Descreva o que você busca...'
                : 'Faça login para usar o assistente de triagem...'
            }
            disabled={isLoading || !isLoggedIn}
            rows={1}
            maxLength={1000}
            aria-label="Mensagem para o assistente de triagem"
          />
          <button
            type="submit"
            className="widget-send-btn"
            disabled={!inputValue.trim() || isLoading || !isLoggedIn}
            aria-label="Enviar mensagem"
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M22 2L11 13" />
              <path d="M22 2l-7 20-4-9-9-4 20-7z" />
            </svg>
          </button>
        </form>

        {/* Footer CTA for non-logged users */}
        {!isLoggedIn && (
          <div className="widget-footer-cta">
            <p>
              Para usar o assistente inteligente de triagem,{' '}
              <button onClick={handleLoginClick} className="widget-link-btn">
                faça login
              </button>{' '}
              ou{' '}
              <button onClick={handleLoginClick} className="widget-link-btn">
                crie sua conta
              </button>
              .
            </p>
          </div>
        )}
      </div>

      {/* Toggle button (hidden when open) */}
      <button
        className="triage-widget-toggle hidden"
        onClick={toggleWidget}
        aria-expanded={isOpen}
        aria-controls="triage-widget-panel"
        aria-label="Fechar assistente de triagem"
      >
        <svg
          width="28"
          height="28"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden="true"
        >
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>

      {/* Modal de detalhes do profissional - UMA ÚNICA INSTÂNCIA no nível superior */}
      <TriageProfessionalModal
        professional={selectedProfessional}
        isOpen={!!selectedProfessional}
        onClose={() => setSelectedProfessional(null)}
        isLoggedIn={isLoggedIn}
        onViewSlots={() => {}}
      />
    </div>
  );
}

// ============================================
// FUNÇÕES AUXILIARES E COMPONENTES INTERNOS
// ============================================

// Função auxiliar para calcular progresso da triagem
function calculateTriagemProgress(triagem) {
  const fields = ['motivacao', 'modalidade', 'preco', 'urgencia'];
  const filled = fields.filter((f) => triagem[f]).length;
  return Math.round((filled / fields.length) * 100);
}

/**
 * Componente interno para renderizar mensagens no widget
 * Suporta respostas estruturadas do Agente LangChain
 */
function WidgetMessage({
  message,
  onLoginClick,
  onNewSearch,
  isLoggedIn,
  allSlots,
  agendamento,
  proximaPergunta,
  acao,
  setInputValue,
  handleSubmit,
  sendMessage,
  psicologo,
  psicologoParaAgendamento,
}) {
  const { role, content, timestamp, meta } = message;
  const isUser = role === 'user';

  // Usar meta da mensagem se disponível, senão fallback para props
  // Para psicologo, priorizar a meta da mensagem atual (vem do resultado da tool mais recente)
  // pois o estado do hook pode ter info desatualizada de interações anteriores
  const matches = meta?.profissionais || message.matches;
  const action = meta?.acao || message.action || acao;
  const slots = meta?.slots || allSlots;
  const agendamentoMsg = meta?.agendamento || agendamento;
  const proximaPerguntaMsg = meta?.proximaPergunta || proximaPergunta;
  const psicologoMsg = meta?.psicologo || psicologo;

  const timeStr = new Date(timestamp).toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
  });

  const formatModalidade = (modalidade) => {
    if (!modalidade) return 'Não informado';
    if (modalidade === 'HIBRIDO' || modalidade === 'Presencial e Remota') return 'Híbrido';
    return modalidade;
  };

  const getModalidadeClass = (modalidade) => {
    const m = formatModalidade(modalidade).toLowerCase();
    if (m === 'híbrido' || m === 'hibrido') return 'tag-ambas';
    return `tag-${m}`;
  };

  const getInicial = (nome) => (nome ? nome.charAt(0).toUpperCase() : '?');

  // Score label qualitativo em vez de porcentagem bruta
  const getScoreLabel = (score) => {
    if (score === undefined || score === null) return 'Compatível';
    const s = typeof score === 'number' ? score : parseFloat(score);
    if (s >= 0.7) return 'Alta compatibilidade';
    if (s >= 0.4) return 'Boa compatibilidade';
    if (s >= 0.2) return 'Compatibilidade moderada';
    return 'Baixa compatibilidade';
  };

  const getScoreClass = (score) => {
    if (score === undefined || score === null) return 'widget-score-medium';
    const s = typeof score === 'number' ? score : parseFloat(score);
    if (s >= 0.7) return 'widget-score-high';
    if (s >= 0.4) return 'widget-score-medium';
    if (s >= 0.2) return 'widget-score-low';
    return 'widget-score-very-low';
  };

  // Handler para seleção de profissional - envia mensagem para o agente
  const handleProfessionalSelect = useCallback((prof) => {
    // Envia mensagem para o agente informando qual profissional foi selecionado
    // Formato ultra-explícito para o LLM real (NVIDIA NIM) não confundir IDs
    // Inclui CRP para resolver ID corretamente no backend
    // Também atualiza o estado do psicólogo para agendamento imediatamente
    if (sendMessage && prof?.nome) {
      const profId = prof.id || prof.profissionalId;
      const profCRP = prof.crp || '';
      const msg = profId
        ? `[PROFISSIONAL_ID: ${profId}] PROFISSIONAL: ${prof.nome}${profCRP ? ` CRP: ${profCRP}` : ''} | Quero ver os horários do profissional ID ${profId} (${prof.nome}${profCRP ? ` CRP: ${profCRP}` : ''})`
        : `Quero ver os horários da ${prof.nome}`;
      sendMessage(msg);
      // Atualizar psicólogo para agendamento proativamente
      if (profId) {
        setPsicologoParaAgendamento({
          id: profId,
          nome: prof.nome,
          crp: profCRP,
        });
      }
    }
  }, [sendMessage]);

  // Renderiza cards de profissionais
  const renderProfissionais = (profissionais) => {
    if (!profissionais || profissionais.length === 0) return null;

    return (
      <div className="widget-matches-section">
        <div className="widget-matches-header">
          <span className="widget-matches-label">Profissionais compatíveis:</span>
          <span className="widget-matches-count">
            {profissionais.length} resultado{profissionais.length !== 1 ? 's' : ''}
          </span>
        </div>

        {/* Botões rápidos para seleção por número */}
        <div className="widget-quick-pick">
          <span className="widget-quick-label">Seleção rápida:</span>
          <div className="widget-quick-buttons">
            {profissionais.slice(0, 3).map((prof, idx) => (
              <button
                key={prof.id || prof.profissionalId}
                className="widget-quick-btn"
                onClick={() => handleProfessionalSelect(prof)}
                aria-label={`Ver detalhes de ${prof.nome} (${idx + 1})`}
              >
                {idx + 1}
              </button>
            ))}
          </div>
        </div>

        <div className="widget-matches-list">
          {profissionais.map((prof) => {
            const score = prof.score !== undefined ? prof.score : 0;
            const profData = prof;
            return (
              <article
                key={profData.id || profData.profissionalId}
                className="widget-match-card"
                onClick={() => handleProfessionalSelect(prof)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleProfessionalSelect(prof);
                  }
                }}
                aria-label={`Ver detalhes de ${profData.nome}`}
              >
                <div className="widget-match-avatar" aria-hidden="true">
                  {getInicial(profData.nome)}
                </div>
                <div className="widget-match-info">
                  <div className="widget-match-header">
                    <h4 className="widget-match-nome">{profData.nome}</h4>
                    {profData.validado === false && (
                      <span className="widget-match-badge-nao-validado">Não validado</span>
                    )}
                  </div>
                  <span className="widget-match-crp">CRP: {profData.crp}</span>
                  <div className="widget-match-meta">
                    <span
                      className={`widget-match-modalidade ${getModalidadeClass(profData.modalidade)}`}
                    >
                      {formatModalidade(profData.modalidade)}
                    </span>
                    {profData.abordagem && (
                      <span className="widget-match-abordagem">
                        {profData.abordagem.replace('_', ' ')}
                      </span>
                    )}
                  </div>
                  <p className="widget-match-especialidades">
                    <strong>Esp.:</strong>{' '}
                    {profData.especialidades?.join?.(', ') ||
                      profData.especialidades ||
                      'Não informadas'}
                  </p>
                  {isLoggedIn && (
                    <div className="widget-match-contato">
                      <p>
                        <strong>E-mail:</strong> {profData.contato || 'Disponível no painel'}
                      </p>
                      <p>
                        <strong>Telefone:</strong> {profData.numero || 'Disponível no painel'}
                      </p>
                    </div>
                  )}
                </div>
                <div className="widget-match-score">
                  <span className={`widget-score-label ${getScoreClass(score)}`}>
                    {getScoreLabel(score)}
                  </span>
                </div>
              </article>
            );
          })}
        </div>

        {action === 'require_login' && (
          <div className="widget-matches-action">
            <p className="widget-action-text">
              Faça login ou crie uma conta para ver os contatos completos e agendar.
            </p>
            <button className="widget-btn-login" onClick={onLoginClick}>
              Fazer Login / Criar Conta
            </button>
          </div>
        )}
      </div>
    );
  };

  // Função auxiliar para formatar data/hora em linguagem natural
  const formatSlotNatural = (slot) => {
    const date = new Date(slot.dataHora || slot.inicio);
    const diaSemana = date.toLocaleDateString('pt-BR', { weekday: 'long' });
    const hora = date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const hoje = new Date();
    hoje.setHours(0, 0, 0, 0);
    const amanha = new Date(hoje);
    amanha.setDate(hoje.getDate() + 1);

    if (date.getTime() === hoje.getTime()) {
      return `hoje às ${hora}`;
    } else if (date.getTime() === amanha.getTime()) {
      return `amanhã às ${hora}`;
    } else {
      return `${diaSemana} às ${hora}`;
    }
  };

  // Renderiza slots de horários
  const renderSlots = (slots) => {
    if (!slots || slots.length === 0) return null;

    // Agrupar por data
    const porData = {};
    slots.forEach((slot) => {
      const data = slot.data || slot.dataHora?.split('T')[0];
      if (!porData[data]) porData[data] = [];
      porData[data].push(slot);
    });

    return (
      <div className="widget-slots-section">
        <div className="widget-slots-header">
          <span className="widget-slots-label">Horários disponíveis:</span>
        </div>
        <div className="widget-slots-list">
          {Object.entries(porData)
            .slice(0, 7)
            .map(([data, slotsDoDia]) => (
              <div key={data} className="widget-slots-day">
                <div className="widget-slots-date">
                  {new Date(data).toLocaleDateString('pt-BR', {
                    weekday: 'long',
                    day: 'numeric',
                    month: 'long',
                  })}
                </div>
                <div className="widget-slots-times">
                  {slotsDoDia.slice(0, 5).map((slot) => (
                    <button
                      key={slot.horarioId || slot.dataHora}
                      className="widget-slot-btn"
                      onClick={() => {
                        // Preencher input com linguagem natural para confirmação
                        // Formato ultra-explícito para o LLM real (NVIDIA NIM) não confundir IDs
                        // Inclui CRP para resolver ID corretamente no backend
                        const naturalText = formatSlotNatural(slot);
                        const profId = psicologoMsg?.id;
                        const profNome = psicologoMsg?.nome || '';
                        const profCRP = psicologoMsg?.crp || '';
                        const crpPart = profCRP ? ` CRP: ${profCRP}` : '';
                        const profInfo = profId
                          ? `[PROFISSIONAL_ID: ${profId}] PROFISSIONAL: ${profNome}${crpPart} | quero agendar para ${naturalText} com profissional ID ${profId} (${profNome}${crpPart})`
                          : (profNome ? ` com ${profNome}` : '');
                        setInputValue(profInfo);
                        // Atualizar psicólogo para agendamento ao clicar no slot
                        if (profId) {
                          setPsicologoParaAgendamento({
                            id: profId,
                            nome: profNome,
                            crp: profCRP,
                          });
                        }
                      }}
                    >
                      {slot.hora}
                    </button>
                  ))}
                  {slotsDoDia.length > 5 && (
                    <span className="widget-slots-more">+{slotsDoDia.length - 5} mais</span>
                  )}
                </div>
              </div>
            ))}
        </div>
        <p className="widget-slots-hint">
          Clique no horário ou digite (ex: "terça às 14h", "amanhã 10h", "hoje 15:30")
        </p>
      </div>
    );
  };

  // Renderiza confirmação de agendamento
  const renderAgendamento = (agendamento) => {
    if (!agendamento) return null;

    const dataFormatada = new Date(agendamento.dataHora).toLocaleString('pt-BR', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      hour: '2-digit',
      minute: '2-digit',
    });

    return (
      <div className="widget-agendamento-section">
        <div className="widget-agendamento-success">
          <svg
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
            <polyline points="22 4 12 14.01 9 11.01" />
          </svg>
          <h4>Agendamento Confirmado!</h4>
        </div>
        <div className="widget-agendamento-details">
          <p>
            <strong>Paciente:</strong> {agendamento.pacienteNome || 'Você'}
          </p>
          <p>
            <strong>Psicólogo:</strong>{' '}
            {agendamento.psicologoNome || `ID: ${agendamento.psicologoId}`}
          </p>
          <p>
            <strong>Data/Hora:</strong> {dataFormatada}
          </p>
          <p>
            <strong>Duração:</strong> {agendamento.duracaoMin || 50} minutos
          </p>
          <p>
            <strong>Status:</strong> {agendamento.status || 'AGENDADO'}
          </p>
          <p>
            <strong>ID do agendamento:</strong> #{agendamento.id}
          </p>
        </div>
        <p className="widget-agendamento-note">
          O profissional receberá uma notificação. Lembre-se de comparecer com 10 minutos de
          antecedência.
        </p>
        <button className="widget-btn-new-search" onClick={onNewSearch}>
          Nova Triagem
        </button>
      </div>
    );
  };

  // Detecta se o agente está pedindo confirmação de agendamento
  // NÃO mostra botões se já houve agendamento confirmado
  const isAgendamentoConfirmado = agendamentoMsg || content.toLowerCase().includes('agendamento confirmado') || content.toLowerCase().includes('✅ agendamento confirmado');

  const isAskingConfirmation =
    !isUser &&
    !isAgendamentoConfirmado &&
    (content.toLowerCase().includes('confirma') ||
      content.toLowerCase().includes('confirmar') ||
      content.toLowerCase().includes('confirmo') ||
      meta?.requerConfirmacao === true ||
      (action === 'mostrar_horarios' && slots && slots.length > 0));

  return (
    <>
      <div className={`widget-message ${isUser ? 'user' : 'assistant'}`}>
        <div className="widget-message-bubble">
          <div className="widget-message-content">{content}</div>

          {/* Profissionais encontrados */}
          {renderProfissionais(matches)}

          {/* Slots de horários */}
          {renderSlots(slots)}

          {/* Agendamento confirmado */}
          {renderAgendamento(agendamentoMsg)}

          {/* Próxima pergunta sugerida */}
          {proximaPerguntaMsg && !isUser && (
            <div className="widget-proxima-pergunta">
              <span className="widget-proxima-label">💡 Sugestão:</span>
              <span className="widget-proxima-text">{proximaPerguntaMsg}</span>
            </div>
          )}

          {/* Botão de confirmação rápida quando agente pede confirmação */}
          {isAskingConfirmation && !isUser && (
            <div className="widget-confirmation-actions">
              <button
                className="widget-btn-confirm"
                onClick={() => {
                  // Usar psicólogo do agendamento (estado dedicado) como prioridade,
                  // fallback para psicologoMsg da mensagem atual
                  const prof = psicologoParaAgendamento || psicologoMsg;
                  const profId = prof?.id;
                  const profNome = prof?.nome || '';
                  const profCRP = prof?.crp || '';
                  const crpPart = profCRP ? ` CRP: ${profCRP}` : '';
                  const profInfo = profId
                    ? `[PROFISSIONAL_ID: ${profId}] PROFISSIONAL: ${profNome}${crpPart} | `
                    : '';
                  const confirmText =
                    slots && slots.length > 0
                      ? `${profInfo}Sim, confirmo o agendamento`
                      : `${profInfo}Sim, confirmo`;
                  setInputValue(confirmText);
                  handleSubmit({ preventDefault: () => {} });
                }}
              >
                Sim, confirmo
              </button>
              <button
                className="widget-btn-cancel"
                onClick={() => {
                  const prof = psicologoParaAgendamento || psicologoMsg;
                  const profId = prof?.id;
                  const profNome = prof?.nome || '';
                  const profCRP = prof?.crp || '';
                  const crpPart = profCRP ? ` CRP: ${profCRP}` : '';
                  const profInfo = profId
                    ? `[PROFISSIONAL_ID: ${profId}] PROFISSIONAL: ${profNome}${crpPart} | `
                    : '';
                  setInputValue(`${profInfo}Não, quero escolher outro horário`);
                }}
              >
                Escolher outro
              </button>
            </div>
          )}

          {/* Ações baseadas no estado da conversa */}
          {action === 'show_matches' && !matches && (
            <div className="widget-matches-action">
              <p className="widget-action-text">
                Entre em contato diretamente com o profissional de sua preferência.
              </p>
              <button className="widget-btn-new-search" onClick={onNewSearch}>
                Nova Busca
              </button>
            </div>
          )}

          <div className="widget-message-time">{timeStr}</div>
        </div>
      </div>
    </>
  );
}

export default TriageChatWidget;
