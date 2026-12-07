/**
 * Hook customizado para chat com o Agente de Triagem LangChain.
 * Integra com API /triage-agent/chat (agente com memória, tools e extração de estado).
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import {
  initTriageAgent,
  sendTriageAgentMessage,
  getTriageAgentHistory,
} from '../services/triageAgentService.js';
import { getToken, getPacienteLogado, logout } from '../services/crudPaciente.js';

const API_URL = import.meta.env.VITE_API_URL || 'http://127.0.0.1:5000';

export function useTriageAgentChat() {
  const [messages, setMessages] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [pacienteLogado, setPacienteLogado] = useState(null);
  const [error, setError] = useState(null);
  const [conversaId, setConversaId] = useState(null);
  const [triagem, setTriagem] = useState({
    motivacao: null,
    modalidade: null,
    preco: null,
    urgencia: null,
  });
  const [acao, setAcao] = useState('inicio'); // inicio, continuar, apresentar, mostrar_horarios, agendado, erro
  const [profissionais, setProfissionais] = useState([]);
  const [slots, setSlots] = useState([]);
  const [agendamento, setAgendamento] = useState(null);
  const [proximaPergunta, setProximaPergunta] = useState(null);
  const messagesEndRef = useRef(null);
  const messagesContainerRef = useRef(null);
  const isInitialized = useRef(false);
  const resetInProgress = useRef(false);

  // Verifica status de login
  const checkLoginStatus = useCallback(() => {
    const token = getToken();
    const paciente = getPacienteLogado();
    const loggedIn = !!token && !!paciente;
    setIsLoggedIn(loggedIn);
    setPacienteLogado(paciente);
    return loggedIn;
  }, []);

  // Verifica status de login na inicialização
  useEffect(() => {
    checkLoginStatus();
  }, [checkLoginStatus]);

  // Monitora mudanças no localStorage (logout em outra aba ou mesma aba)
  useEffect(() => {
    const handleStorageChange = (e) => {
      if (e.key === 'token' || e.key === 'pacienteLogado') {
        checkLoginStatus();
      }
    };

    // Também verifica periodicamente (para logout na mesma aba)
    const interval = setInterval(() => {
      checkLoginStatus();
    }, 2000);

    window.addEventListener('storage', handleStorageChange);
    return () => {
      window.removeEventListener('storage', handleStorageChange);
      clearInterval(interval);
    };
  }, [checkLoginStatus]);

  // Auto-scroll
  const scrollToBottom = useCallback(() => {
    if (messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, []);

  useEffect(() => {
    scrollToBottom();
  }, [messages, scrollToBottom]);

  // Inicializa agente na primeira vez
  useEffect(() => {
    if (!isInitialized.current && isLoggedIn) {
      isInitialized.current = true;
      initializeAgent();
    }
  }, [isLoggedIn]);

  // Reseta quando login muda
  useEffect(() => {
    if (!isLoggedIn) {
      isInitialized.current = false;
      // Use a wrapper to properly handle async resetChat
      const performReset = async () => {
        await resetChat();
      };
      performReset();
    }
  }, [isLoggedIn, resetChat]);

  async function initializeAgent() {
    // Aguardar qualquer reset em andamento completar
    while (resetInProgress.current) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }

    try {
      setError(null);
      const result = await initTriageAgent();

      if (result.conversaId) {
        setConversaId(result.conversaId);
        // Carrega histórico se existir
        if (result.hasHistory) {
          await loadHistory(result.conversaId);
        } else {
          addInitialMessage();
        }
      } else {
        // Sem conversa existente - adiciona mensagem inicial
        addInitialMessage();
      }
    } catch (err) {
      console.error('Erro ao inicializar agente:', err);
      setError('Erro ao conectar com assistente. Tente recarregar a página.');
      addInitialMessage(); // Fallback para UX
    }
  }

  async function loadHistory(conversaId) {
    try {
      const result = await getTriageAgentHistory(conversaId);
      const history = result.history || [];

      if (history.length > 0) {
        const formattedMessages = history.map((msg, index) => ({
          id: `hist_${index}`,
          role: msg.role === 'human' ? 'user' : 'assistant',
          content: msg.content,
          timestamp: new Date().toISOString(), // O backend não retorna timestamp, usar atual
        }));
        setMessages(formattedMessages);
      } else {
        addInitialMessage();
      }
    } catch (err) {
      console.error('Erro ao carregar histórico:', err);
      addInitialMessage();
    }
  }

  function addInitialMessage() {
    const initialMsg = {
      id: `msg_${Date.now()}`,
      role: 'assistant',
      content:
        'Olá! Sou o assistente de triagem da MentiS. Para te ajudar a encontrar o psicólogo ideal, me conte: o que te traz à terapia hoje? (ex: ansiedade, depressão, problemas de relacionamento, trauma, carreira, autoconhecimento, etc.)',
      timestamp: new Date().toISOString(),
    };
    setMessages([initialMsg]);
    setAcao('inicio');
    setTriagem({ motivacao: null, modalidade: null, preco: null, urgencia: null });
  }

  async function resetChat() {
    resetInProgress.current = true;
    try {
      // Limpar histórico no backend se logado e tem conversaId
      if (isLoggedIn && conversaId) {
        try {
          const token = localStorage.getItem('token');
          await fetch(`${API_URL}/triage-agent/conversation`, {
            method: 'DELETE',
            headers: {
              'Content-Type': 'application/json',
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
          });
        } catch (err) {
          console.warn('Erro ao limpar histórico no backend:', err);
        }
      }
    } finally {
      resetInProgress.current = false;
    }

    setMessages([]);
    setConversaId(null);
    setTriagem({ motivacao: null, modalidade: null, preco: null, urgencia: null });
    setAcao('inicio');
    setProfissionais([]);
    setSlots([]);
    setAgendamento(null);
    setProximaPergunta(null);
    setError(null);
    isInitialized.current = false;
  }

  const sendMessage = useCallback(
    async (content) => {
      if (!content.trim() || isLoading) return;
      if (!isLoggedIn) {
        setError('Você precisa estar logado para usar o assistente de triagem.');
        return;
      }

      setIsLoading(true);
      setError(null);

      // Adiciona mensagem do usuário
      const userMessage = {
        id: `msg_${Date.now()}`,
        role: 'user',
        content: content.trim(),
        timestamp: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, userMessage]);

      try {
        const result = await sendTriageAgentMessage(content.trim(), conversaId);

        if (!result.success) {
          throw new Error(result.error || 'Erro no agente de triagem');
        }

        // Atualiza conversaId se novo
        if (result.conversaId && result.conversaId !== conversaId) {
          setConversaId(result.conversaId);
        }

        // Atualiza estado extraído do agente
        if (result.triagem) {
          setTriagem((prev) => ({ ...prev, ...result.triagem }));
        }
        if (result.acao) {
          setAcao(result.acao);
        }
        if (result.profissionais) {
          setProfissionais(result.profissionais);
        }
        if (result.slots) {
          setSlots(result.slots);
        }
        if (result.agendamento) {
          setAgendamento(result.agendamento);
        }
        if (result.proximaPergunta) {
          setProximaPergunta(result.proximaPergunta);
        }

        // Adiciona resposta do assistente
        const assistantMessage = {
          id: `msg_${Date.now() + 1}`,
          role: 'assistant',
          content: result.resposta,
          timestamp: new Date().toISOString(),
          // Metadados para renderização condicional
          meta: {
            acao: result.acao,
            triagem: result.triagem,
            profissionais: result.profissionais,
            slots: result.slots,
            agendamento: result.agendamento,
            proximaPergunta: result.proximaPergunta,
          },
        };
        setMessages((prev) => [...prev, assistantMessage]);
      } catch (err) {
        console.error('Erro no chat do agente:', err);
        const errorMessage = {
          id: `msg_${Date.now() + 1}`,
          role: 'assistant',
          content:
            'Desculpe, ocorreu um erro ao processar sua mensagem. Por favor, tente novamente em um momento.',
          timestamp: new Date().toISOString(),
        };
        setMessages((prev) => [...prev, errorMessage]);
        setError(err.message || 'Erro na comunicação com o assistente.');
      } finally {
        setIsLoading(false);
      }
    },
    [isLoading, conversaId, isLoggedIn]
  );

  const handleNewSearch = useCallback(() => {
    resetChat();
    if (isLoggedIn) {
      initializeAgent();
    }
  }, [isLoggedIn]);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  return {
    // Estado da conversa
    messages,
    isLoading,
    isLoggedIn,
    pacienteLogado,
    error,
    conversaId,

    // Estado da triagem (extraído do agente)
    triagem,
    acao,
    profissionais,
    slots,
    agendamento,
    proximaPergunta,

    // Refs
    messagesEndRef,
    messagesContainerRef,

    // Ações
    sendMessage,
    handleNewSearch,
    clearError,
    resetChat,
  };
}

export default useTriageAgentChat;