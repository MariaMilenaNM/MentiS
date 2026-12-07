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
import { getToken, getPacienteLogado } from '../services/crudPaciente.js';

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
  const [psicologo, setPsicologo] = useState(null); // Novo: info do psicólogo selecionado (nome, id, crp)
  const messagesEndRef = useRef(null);
  const messagesContainerRef = useRef(null);
  const isInitialized = useRef(false);
  const resetInProgress = useRef(false);

  // Refs para armazenar valores anteriores e evitar atualizações desnecessárias
  const prevTokenRef = useRef(null);
  const prevPacienteRef = useRef(null);

  // Função auxiliar para adicionar mensagem inicial
  const addInitialMessage = useCallback(() => {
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
  }, []);

  // Função para carregar histórico
  const loadHistory = useCallback(
    async (conversaId) => {
      try {
        const result = await getTriageAgentHistory(conversaId);
        const history = result.history || [];

        if (history.length > 0) {
          const formattedMessages = history.map((msg, index) => ({
            id: `hist_${index}`,
            role: msg.role === 'human' ? 'user' : 'assistant',
            content: msg.content,
            timestamp: new Date().toISOString(),
          }));
          setMessages(formattedMessages);
        } else {
          addInitialMessage();
        }
      } catch (err) {
        console.error('Erro ao carregar histórico:', err);
        addInitialMessage();
      }
    },
    [addInitialMessage]
  );

  // Inicializa agente
  const initializeAgent = useCallback(async () => {
    // Aguardar qualquer reset em andamento completar
    while (resetInProgress.current) {
      await new Promise((resolve) => setTimeout(resolve, 50));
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
  }, [loadHistory, addInitialMessage]);

  // Reseta chat
  const resetChat = useCallback(async () => {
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
  }, [isLoggedIn, conversaId]);

  // Verifica status de login - só atualiza estado se valor realmente mudou
  const checkLoginStatus = useCallback(() => {
    const token = getToken();
    const paciente = getPacienteLogado();
    const loggedIn = !!token && !!paciente;

    // Só atualiza se o token mudou
    if (token !== prevTokenRef.current) {
      prevTokenRef.current = token;
      setIsLoggedIn(loggedIn);
    }

    // Só atualiza se o paciente mudou (comparação profunda simples)
    const pacienteStr = JSON.stringify(paciente);
    if (pacienteStr !== prevPacienteRef.current) {
      prevPacienteRef.current = pacienteStr;
      setPacienteLogado(paciente);
    }

    return loggedIn;
  }, []);

  // Verifica status de login na inicialização
  useEffect(() => {
    checkLoginStatus();
  }, [checkLoginStatus]);

  // Monitora mudanças no localStorage (apenas cross-tab via storage event)
  // Removido setInterval que causava loop infinito (getPacienteLogado retorna nova referência a cada chamada)
  useEffect(() => {
    const handleStorageChange = (e) => {
      if (e.key === 'token' || e.key === 'pacienteLogado' || e.key === 'perfilLogado') {
        checkLoginStatus();
      }
    };

    window.addEventListener('storage', handleStorageChange);
    return () => {
      window.removeEventListener('storage', handleStorageChange);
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
  }, [isLoggedIn, initializeAgent]);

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
        if (result.psicologo) {
          setPsicologo(result.psicologo);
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
            psicologo: result.psicologo, // Novo: info do psicólogo selecionado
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
  }, [isLoggedIn, resetChat, initializeAgent]);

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
    psicologo, // Novo: info do psicólogo selecionado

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
