const API_URL = import.meta.env.VITE_API_URL || 'http://127.0.0.1:5000';
const URL_TRIAGE_AGENT = `${API_URL}/triage-agent`;

async function handleResponse(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.erro || `Erro ${response.status}`);
  }
  return data;
}

function getAuthHeaders() {
  const token = localStorage.getItem('token');
  const headers = { 'Content-Type': 'application/json' };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
}

/**
 * Inicializa nova sessão de triagem com o agente
 * @returns {Promise<{conversaId: number|null, hasHistory: boolean, message: string}>}
 */
export async function initTriageAgent() {
  const res = await fetch(`${URL_TRIAGE_AGENT}/init`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify({}),
  });
  return handleResponse(res);
}

/**
 * Envia mensagem para o agente de triagem
 * @param {string} mensagem - Mensagem do usuário
 * @param {number|null} conversaId - ID da conversa existente (opcional)
 * @returns {Promise<Object>} Resposta estruturada do agente
 */
export async function sendTriageAgentMessage(mensagem, conversaId = null) {
  const body = { mensagem };
  if (conversaId) {
    body.conversaId = conversaId;
  }

  const res = await fetch(`${URL_TRIAGE_AGENT}/chat`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(body),
  });
  return handleResponse(res);
}

/**
 * Obtém histórico de uma conversa de triagem
 * @param {number} conversaId - ID da conversa
 * @returns {Promise<{conversaId: number, history: Array, count: number}>}
 */
export async function getTriageAgentHistory(conversaId) {
  const res = await fetch(`${URL_TRIAGE_AGENT}/history/${conversaId}`, {
    method: 'GET',
    headers: getAuthHeaders(),
  });
  return handleResponse(res);
}

/**
 * Health check do agente de triagem
 * @returns {Promise<Object>} Status do agente
 */
export async function healthCheckTriageAgent() {
  const res = await fetch(`${URL_TRIAGE_AGENT}/health`, {
    method: 'GET',
  });
  return handleResponse(res);
}

export default {
  initTriageAgent,
  sendTriageAgentMessage,
  getTriageAgentHistory,
  healthCheckTriageAgent,
};
