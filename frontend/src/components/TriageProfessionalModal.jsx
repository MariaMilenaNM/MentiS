/**
 * Modal de detalhes do profissional - exibe informações completas e permite agendamento.
 * Usado quando o usuário clica em um psicólogo nos resultados da triagem.
 */

import { useEffect, useState, useCallback, useMemo, memo } from 'react';
const API_URL = import.meta.env.VITE_API_URL || 'http://127.0.0.1:5000';
import './TriageProfessionalModal.css';

function TriageProfessionalModalInner({ professional, isOpen, onClose, isLoggedIn }) {
  const [activeTab, setActiveTab] = useState('detalhes');
  const [slots, setSlots] = useState([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [selectedSlot, setSelectedSlot] = useState(null);
  const [booking, setBooking] = useState(false);
  const [bookingError, setBookingError] = useState(null);
  const [bookingSuccess, setBookingSuccess] = useState(false);

  // Fecha com ESC
  useEffect(() => {
    function handleKeyDown(e) {
      if (e.key === 'Escape') onClose();
    }
    if (isOpen) {
      document.addEventListener('keydown', handleKeyDown);
      document.body.style.overflow = 'hidden';
    }
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = '';
    };
  }, [isOpen, onClose]);

  // Normalizar profissional uma vez
  const p = useMemo(() => professional?.profissional || professional, [professional]);
  const getField = useCallback((field) => p?.[field] ?? professional?.[field], [p, professional]);

  // Memoizar valores derivados do profissional
  const profData = useMemo(
    () => ({
      nome: getField('nome') || 'Profissional',
      crp: getField('crp') || 'Não informado',
      abordagem: getField('abordagem') || 'Não informada',
      especialidades: getField('especialidades') || [],
      modalidade: getField('modalidade') || 'Não informada',
      preco: getField('preco'),
      fotoUrl: getField('fotoUrl'),
      cidade: getField('cidade'),
      estado: getField('estado'),
      bio: getField('bio'),
      telefone: getField('telefone') || getField('numero'),
      email: getField('contato') || getField('email'),
      link: getField('link'),
      validado: getField('validado'),
      id: p?.id || professional?.id || professional?.profissional?.id,
    }),
    [p, professional, getField]
  );

  // Memoizar funções de formatação
  const formatModalidade = useCallback((m) => {
    if (!m) return 'Não informado';
    if (m === 'HIBRIDO') return 'Híbrido';
    if (m === 'ONLINE') return 'Online';
    if (m === 'PRESENCIAL') return 'Presencial';
    return m;
  }, []);

  const formatAbordagem = useCallback((a) => {
    if (!a) return 'Não informada';
    return a.replace(/_/g, ' ').replace(/\b\w/g, (l) => l.toUpperCase());
  }, []);

  const formatEspecialidades = useCallback((esp) => {
    if (Array.isArray(esp)) return esp.join(', ');
    if (typeof esp === 'string') {
      try {
        const parsed = JSON.parse(esp);
        return Array.isArray(parsed) ? parsed.join(', ') : esp;
      } catch {
        return esp;
      }
    }
    return 'Não informadas';
  }, []);

  const formatSlotDate = useCallback((isoString) => {
    const date = new Date(isoString);
    return date.toLocaleString('pt-BR', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      hour: '2-digit',
      minute: '2-digit',
    });
  }, []);

  // Memoizar agrupamento de slots por dia
  const groupedSlots = useMemo(() => {
    const grouped = {};
    slots.forEach((slot) => {
      const date = new Date(slot.dataHora || slot.inicio);
      const dayKey = date.toLocaleDateString('pt-BR', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
      });
      if (!grouped[dayKey]) grouped[dayKey] = [];
      grouped[dayKey].push(slot);
    });
    return grouped;
  }, [slots]);

  const fetchSlots = useCallback(async () => {
    if (!profData.id) return;

    setLoadingSlots(true);
    try {
      const token = localStorage.getItem('token');
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const response = await fetch(`${API_URL}/horarios/profissional/${profData.id}`, { headers });
      if (!response.ok) throw new Error('Erro ao buscar horários');

      const data = await response.json();
      const now = new Date();
      const available = (data.horarios || data || [])
        .filter((h) => new Date(h.dataHora || h.inicio) > now)
        .sort((a, b) => new Date(a.dataHora || a.inicio) - new Date(b.dataHora || b.inicio));
      setSlots(available);
    } catch (error) {
      console.error('Erro ao buscar horários:', error);
      setSlots([]);
    } finally {
      setLoadingSlots(false);
    }
  }, [profData.id]);

  // Buscar horários ao abrir aba agendar
  useEffect(() => {
    if (activeTab === 'agendar' && isLoggedIn && slots.length === 0 && !loadingSlots) {
      fetchSlots();
    }
  }, [activeTab, isLoggedIn, slots.length, loadingSlots, fetchSlots]);

  const handleBookSlot = useCallback((slot) => {
    setSelectedSlot(slot);
  }, []);

  const confirmBooking = useCallback(async () => {
    if (!selectedSlot) return;
    const token = localStorage.getItem('token');
    const paciente = JSON.parse(localStorage.getItem('pacienteLogado') || '{}');

    setBooking(true);
    setBookingError(null);

    try {
      const response = await fetch(`${API_URL}/agendamentos`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          pacienteId: paciente.id,
          psicologoId: profData.id,
          dataHora: selectedSlot.dataHora || selectedSlot.inicio,
          duracaoMin: 50,
          observacoes: 'Agendado via assistente de triagem',
        }),
      });

      const data = await response.json();
      if (!response.ok) throw new Error(data.erro || 'Erro ao agendar');

      setBookingSuccess(true);
      setSelectedSlot(null);
      fetchSlots();
    } catch (error) {
      setBookingError(error.message);
    } finally {
      setBooking(false);
    }
  }, [selectedSlot, profData.id, fetchSlots]);

  if (!isOpen || !professional) return null;

  const {
    nome,
    crp,
    abordagem,
    especialidades,
    modalidade,
    preco,
    cidade,
    estado,
    bio,
    telefone,
    email,
    link,
    validado,
  } = profData;

  return (
    <div
      className="modal-overlay"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-title"
    >
      <div className="modal-container" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <header className="modal-header">
          <div className="professional-avatar-large" aria-hidden="true">
            {nome.charAt(0).toUpperCase()}
          </div>
          <div className="professional-header-info">
            <h2 id="modal-title" className="professional-nome">
              {nome}
            </h2>
            <p className="professional-crp">CRP: {crp}</p>
            {validado === false && (
              <span className="badge-nao-validado">Não validado pelo sistema</span>
            )}
          </div>
          <button className="modal-close" onClick={onClose} aria-label="Fechar">
            <svg
              width="24"
              height="24"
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

        {/* Abas */}
        <div className="modal-tabs" role="tablist">
          <button
            role="tab"
            aria-selected={activeTab === 'detalhes'}
            className={`modal-tab ${activeTab === 'detalhes' ? 'active' : ''}`}
            onClick={() => setActiveTab('detalhes')}
          >
            Detalhes
          </button>
          {isLoggedIn && (
            <button
              role="tab"
              aria-selected={activeTab === 'agendar'}
              className={`modal-tab ${activeTab === 'agendar' ? 'active' : ''}`}
              onClick={() => setActiveTab('agendar')}
            >
              Agendar
            </button>
          )}
        </div>

        {/* Conteúdo das abas */}
        <div className="modal-content" role="tabpanel">
          {/* Aba Detalhes */}
          {activeTab === 'detalhes' && (
            <div className="tab-panel detalhes-panel">
              {bio && (
                <section className="detail-section">
                  <h3>Sobre</h3>
                  <p className="bio-text">{bio}</p>
                </section>
              )}

              <section className="detail-section">
                <h3>Informações Profissionais</h3>
                <dl className="detail-list">
                  <div className="detail-item">
                    <dt>Abordagem</dt>
                    <dd>{formatAbordagem(abordagem)}</dd>
                  </div>
                  <div className="detail-item">
                    <dt>Modalidade</dt>
                    <dd>
                      <span
                        className={`tag-modalidade tag-${modalidade.toLowerCase().replace('í', 'i').replace('ã', 'a')}`}
                      >
                        {formatModalidade(modalidade)}
                      </span>
                    </dd>
                  </div>
                  <div className="detail-item">
                    <dt>Especialidades</dt>
                    <dd className="especialidades-text">{formatEspecialidades(especialidades)}</dd>
                  </div>
                  {preco && (
                    <div className="detail-item">
                      <dt>Valor da sessão</dt>
                      <dd className="preco-destaque">R$ {Number(preco).toFixed(2)}</dd>
                    </div>
                  )}
                  {(cidade || estado) && (
                    <div className="detail-item">
                      <dt>Localização</dt>
                      <dd>{[cidade, estado].filter(Boolean).join(' / ')}</dd>
                    </div>
                  )}
                </dl>
              </section>

              {isLoggedIn && (telefone || email || link) && (
                <section className="detail-section contato-section">
                  <h3>Contato</h3>
                  <dl className="detail-list">
                    {telefone && (
                      <div className="detail-item contato-item">
                        <dt>Telefone</dt>
                        <dd>
                          <a href={`tel:${telefone.replace(/\D/g, '')}`}>{telefone}</a>
                        </dd>
                      </div>
                    )}
                    {email && (
                      <div className="detail-item contato-item">
                        <dt>E-mail</dt>
                        <dd>
                          <a href={`mailto:${email}`}>{email}</a>
                        </dd>
                      </div>
                    )}
                    {link && (
                      <div className="detail-item contato-item">
                        <dt>Perfil</dt>
                        <dd>
                          <a href={link} target="_blank" rel="noopener noreferrer">
                            Ver Instagram / Site
                          </a>
                        </dd>
                      </div>
                    )}
                  </dl>
                </section>
              )}

              {!isLoggedIn && (
                <div className="login-required-notice">
                  <svg
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                  >
                    <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                  </svg>
                  <p>
                    Faça{' '}
                    <button className="link-button" onClick={onClose}>
                      login
                    </button>{' '}
                    ou{' '}
                    <button className="link-button" onClick={onClose}>
                      crie sua conta
                    </button>{' '}
                    para ver os contatos completos e agendar.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Aba Agendar - apenas para logados */}
          {activeTab === 'agendar' && isLoggedIn && (
            <div className="tab-panel agendar-panel">
              {loadingSlots ? (
                <div className="agendar-loading">
                  <div className="spinner" />
                  <p>Carregando horários disponíveis...</p>
                </div>
              ) : slots.length === 0 ? (
                <div className="agendar-empty">
                  <svg
                    width="48"
                    height="48"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                  >
                    <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                    <line x1="16" y1="2" x2="16" y2="6" />
                    <line x1="8" y1="2" x2="8" y2="6" />
                    <line x1="3" y1="10" x2="21" y2="10" />
                  </svg>
                  <h3>Nenhum horário disponível</h3>
                  <p>Este profissional não possui horários cadastrados ou todos estão ocupados.</p>
                  <button className="btn-recarregar" onClick={fetchSlots}>
                    Recarregar
                  </button>
                </div>
              ) : (
                <>
                  <div className="agendar-intro">
                    <h3>Agendar sessão com {nome}</h3>
                    <p>
                      Selecione um horário disponível abaixo para agendar sua sessão de 50 minutos.
                    </p>
                  </div>

                  <div className="slots-container">
                    {Object.entries(groupedSlots).map(([day, daySlots]) => (
                      <div key={day} className="slots-day-group">
                        <h4 className="slots-day-title">{day}</h4>
                        <div className="slots-grid">
                          {daySlots.map((slot) => {
                            const slotKey =
                              slot.id || slot.horarioId || slot.dataHora || slot.inicio;
                            const isSelected =
                              selectedSlot &&
                              (selectedSlot.id ||
                                selectedSlot.horarioId ||
                                selectedSlot.dataHora ||
                                selectedSlot.inicio) === slotKey;
                            return (
                              <button
                                key={slotKey}
                                className={`slot-button ${isSelected ? 'selected' : ''}`}
                                onClick={() => handleBookSlot(slot)}
                                disabled={booking}
                              >
                                <span className="slot-time">
                                  {new Date(slot.dataHora || slot.inicio).toLocaleTimeString(
                                    'pt-BR',
                                    { hour: '2-digit', minute: '2-digit' }
                                  )}
                                </span>
                                {isSelected && <span className="slot-check">✓</span>}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>

                  {selectedSlot && !bookingSuccess && (
                    <div className="booking-confirmation">
                      <h4>Confirmar agendamento</h4>
                      <p>
                        Sessão de 50 min com <strong>{nome}</strong>
                      </p>
                      <p className="slot-datetime">
                        {formatSlotDate(selectedSlot.dataHora || selectedSlot.inicio)}
                      </p>
                      <p className="slot-price">Valor: R$ {Number(preco || 0).toFixed(2)}</p>
                      <div className="booking-actions">
                        <button
                          className="btn-cancel"
                          onClick={() => {
                            setSelectedSlot(null);
                          }}
                        >
                          Cancelar
                        </button>
                        <button className="btn-confirm" onClick={confirmBooking} disabled={booking}>
                          {booking ? 'Agendando...' : 'Confirmar Agendamento'}
                        </button>
                      </div>
                      {bookingError && <p className="booking-error">{bookingError}</p>}
                    </div>
                  )}

                  {bookingSuccess && (
                    <div className="booking-success">
                      <svg
                        width="48"
                        height="48"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.5"
                      >
                        <circle cx="12" cy="12" r="10" />
                        <path d="M9 12l2 2 4-4" />
                      </svg>
                      <h3>Agendamento confirmado!</h3>
                      <p>
                        Sua sessão com <strong>{nome}</strong> foi agendada para:
                      </p>
                      <p className="success-datetime">
                        {selectedSlot
                          ? formatSlotDate(selectedSlot.dataHora || selectedSlot.inicio)
                          : ''}
                      </p>
                      <p className="success-note">
                        Você receberá uma confirmação por e-mail. Lembre-se de comparecer com 10
                        minutos de antecedência.
                      </p>
                      <button
                        className="btn-secondary"
                        onClick={() => {
                          setBookingSuccess(false);
                          setSelectedSlot(null);
                          fetchSlots();
                        }}
                      >
                        Agendar outro horário
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* Aba Agendar - não logado */}
          {activeTab === 'agendar' && !isLoggedIn && (
            <div className="tab-panel agendar-panel login-required">
              <svg
                width="48"
                height="48"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
              >
                <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                <path d="M7 11V7a5 5 0 0 1 10 0v4" />
              </svg>
              <h3>Login necessário</h3>
              <p>Para agendar sessões, você precisa estar logado no sistema.</p>
              <button className="btn-login-modal" onClick={onClose}>
                Fazer Login / Criar Conta
              </button>
            </div>
          )}
        </div>

        {/* Footer */}
        <footer className="modal-footer">
          <button className="btn-secondary" onClick={onClose}>
            Fechar
          </button>
        </footer>
      </div>
    </div>
  );
}

function arePropsEqual(prevProps, nextProps) {
  const prevProf = prevProps.professional?.profissional || prevProps.professional;
  const nextProf = nextProps.professional?.profissional || nextProps.professional;
  const prevId = prevProf?.id || prevProf?.profissionalId;
  const nextId = nextProf?.id || nextProf?.profissionalId;
  return (
    prevId === nextId &&
    prevProps.isOpen === nextProps.isOpen &&
    prevProps.isLoggedIn === nextProps.isLoggedIn
  );
}

export default memo(TriageProfessionalModalInner, arePropsEqual);
