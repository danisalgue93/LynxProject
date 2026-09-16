'use client';

import { useEffect, useMemo, useState } from 'react';
import type { CSSProperties } from 'react';

type Market = {
  pubkey: string;
  id: string;
  title: string;
  oracleAuthority: string;
  currency: 'SOL' | 'LYNX';
  status: string;
  cutoffTs: number;
  resolveTs: number;
  oracleDeadline: number;
  poolTotal: string;
  yesTotal: string;
  noTotal: string;
  proposedResult: string;
  proposedTs: number;
};

type Proposal = {
  pubkey: string;
  proposer: string;
  proposalId: string;
  actionVariant: number;
  actionMarket?: string;
  actionResult?: string;
  approvals: string[];
  approvalCount: number;
  thresholdReachedTs: number;
  executed: boolean;
  cancelled: boolean;
  createdTs: number;
  expiresTs: number;
  // Whether THIS panel's key can approve. Each admin runs their own deployment
  // with their own key, and a key can never approve a proposal it created, so
  // approvability is per-deployment (see /api/resolve).
  approvedByThisPanel: boolean;
  canApproveHere: boolean;
  approveBlockedReason?: string;
};

type Outcome = 'Yes' | 'No' | 'Draw';

// Etiquetas en español para lo que devuelve la cadena. Los valores internos
// (Yes/No/Draw, Open/CutOff...) no cambian: solo cómo se muestran.
const OUTCOME_ES: Record<string, string> = { Yes: 'SÍ', No: 'NO', Draw: 'EMPATE', Unresolved: 'Sin resultado' };
// Palabra que hay que teclear para confirmar una propuesta. Debe coincidir con
// la que comprueba app/api/resolve/route.ts.
const CONFIRM_WORD: Record<Outcome, string> = { Yes: 'SI', No: 'NO', Draw: 'EMPATE' };
const STATUS_ES: Record<string, string> = {
  Open: 'Abierto',
  Active: 'Activo',
  CutOff: 'Apuestas cerradas',
  PendingResolution: 'Resultado propuesto (en periodo de disputa)',
  Resolved: 'Resuelto',
  Expired: 'Caducado',
};

// Base units per whole token. SOL is 1e9 lamports; LYNX is 1e6 micro-LYNX
// (mint decimals = 6). Was hardcoded to 10_000_000_000n (1e10), which displayed
// every pool at 1/10th of its real size AND labelled LYNX markets as SOL — an
// admin resolving a market saw the wrong amount in the wrong unit.
const BASE_UNITS: Record<'SOL' | 'LYNX', bigint> = {
  SOL: 1_000_000_000n,
  LYNX: 1_000_000n,
};
function formatAmount(value: string, currency: 'SOL' | 'LYNX'): string {
  const base = BASE_UNITS[currency];
  const raw = BigInt(value);
  const whole = raw / base;
  const fracDigits = base.toString().length - 1; // 9 for SOL, 6 for LYNX
  const remainder = raw % base;
  const decimals = remainder.toString().padStart(fracDigits, '0').slice(0, 4);
  return `${whole}.${decimals} ${currency}`;
}

export default function AdminPage() {
  const [markets, setMarkets] = useState<Market[]>([]);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [thisPanelSigner, setThisPanelSigner] = useState<string | null>(null);
  const [multisigInitialized, setMultisigInitialized] = useState<boolean | null>(null);
  // Formulario para crear la firma múltiple (solo se muestra mientras no exista).
  const [msSigners, setMsSigners] = useState('');
  const [msThreshold, setMsThreshold] = useState(2);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [signature, setSignature] = useState('');

  // AP-06: Periodic refresh every 30 seconds to keep "Ready" indicator accurate
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick(t => t + 1), 30000);
    return () => clearInterval(id);
  }, []);

  async function loadData() {
    setLoading(true);
    setError('');
    try {
      const [marketsRes, proposalsRes] = await Promise.all([
        fetch('/api/markets/pending'),
        fetch('/api/resolve'),
      ]);
      if (marketsRes.status === 401 || proposalsRes.status === 401) {
        window.location.href = '/login';
        return;
      }
      const marketsData = await marketsRes.json();
      const proposalsData = await proposalsRes.json();
      // Before the ok-checks: a failed chain read must not masquerade as
      // "no ADMIN_KEYPAIR_BS58 configured".
      setThisPanelSigner(proposalsData.thisPanelSigner ?? null);
      setMultisigInitialized(proposalsData.multisigInitialized ?? null);
      if (!marketsRes.ok) throw new Error(marketsData.error || 'No se pudieron cargar los mercados');
      if (!proposalsRes.ok) throw new Error(proposalsData.error || 'No se pudieron cargar las propuestas');
      setMarkets(marketsData.markets);
      setProposals(proposalsData.proposals);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Error desconocido');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadData();
  }, []);

  // Separate proposals into open (need approval) and approved (ready for execution)
  // A proposal that has the ResolveMarketAdmin action variant (5)
  const resolveProposals = useMemo(
    () => proposals.filter(p => p.actionVariant === 5),
    [proposals]
  );

  const openProposals = useMemo(
    () => resolveProposals.filter(p => !p.executed && !p.cancelled),
    [resolveProposals]
  );

  // Markets in PendingResolution that were proposed by the oracle (not via governance)
  // These can be disputed or finalized
  const oracleProposedMarkets = useMemo(
    () => markets.filter(m => m.status === 'PendingResolution' && m.proposedResult !== 'Unresolved'),
    [markets]
  );

  // CutOff markets that don't have an active governance proposal
  const cutOffMarkets = useMemo(
    // Also Open/Active markets past their cutoff: betting is closed (the program
    // refuses entries), the on-chain status just was never cranked forward.
    () => markets.filter(m => m.status === 'CutOff' || ((m.status === 'Open' || m.status === 'Active') && Math.floor(Date.now() / 1000) >= m.cutoffTs)),
    [markets]
  );

  async function proposeResolution(market: Market, result: Outcome) {
    const word = `PROPONER ${CONFIRM_WORD[result]}`;
    const confirmation = prompt(`Para confirmar, escribe exactamente: ${word}`);
    if (confirmation !== word) return;

    setError('');
    setSignature('');
    try {
      const response = await fetch('/api/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'propose', marketPubkey: market.pubkey, result, confirmation }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'No se pudo crear la propuesta');
      setSignature(data.signature);
      await loadData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Error desconocido');
    }
  }

  async function approveProposalAction(proposal: Proposal) {
    if (!confirm(`¿Aprobar la propuesta ${proposal.pubkey.slice(0, 8)}...?`)) return;

    setError('');
    setSignature('');
    try {
      const response = await fetch('/api/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'approve', proposalPubkey: proposal.pubkey }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'No se pudo aprobar');
      setSignature(data.signature);
      await loadData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Error desconocido');
    }
  }

  async function executeProposal(proposal: Proposal) {
    if (!proposal.actionMarket) return;
    if (!confirm(`¿Ejecutar la propuesta ${proposal.pubkey.slice(0, 8)}...? Esto moverá fondos.`)) return;

    setError('');
    setSignature('');
    try {
      const response = await fetch('/api/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'execute', proposalPubkey: proposal.pubkey, marketPubkey: proposal.actionMarket }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'No se pudo ejecutar');
      setSignature(data.signature);
      await loadData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Error desconocido');
    }
  }

  async function disputeMarket(market: Market) {
    const confirmation = prompt('Para confirmar, escribe exactamente: DISPUTAR');
    if (confirmation !== 'DISPUTAR') return;

    setError('');
    setSignature('');
    try {
      const response = await fetch('/api/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'dispute', marketPubkey: market.pubkey, confirmation }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'No se pudo disputar');
      setSignature(data.signature);
      await loadData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Error desconocido');
    }
  }

  async function finalizeMarket(market: Market) {
    if (!confirm(`¿Cerrar definitivamente la resolución de «${market.title}»? El periodo de disputa ya ha terminado.`)) return;

    setError('');
    setSignature('');
    try {
      const response = await fetch('/api/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'finalize', marketPubkey: market.pubkey }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'No se pudo finalizar');
      setSignature(data.signature);
      await loadData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Error desconocido');
    }
  }

  // Propone la clave de este panel como primer firmante.
  useEffect(() => {
    if (thisPanelSigner && !msSigners) setMsSigners(thisPanelSigner);
  }, [thisPanelSigner, msSigners]);

  async function createMultisig() {
    const signers = msSigners.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
    const word = 'CREAR FIRMA MULTIPLE';
    const confirmation = prompt(
      `Vas a crear la firma múltiple con ${signers.length} firmante(s) y ${msThreshold} firma(s) necesarias.\n` +
      'Solo se puede hacer UNA vez: revisa bien las direcciones.\n\n' +
      `Para confirmar, escribe exactamente: ${word}`
    );
    if (confirmation !== word) return;

    setError('');
    setSignature('');
    try {
      const response = await fetch('/api/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'init-multisig', signers, threshold: msThreshold, confirmation }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'No se pudo crear la firma múltiple');
      setSignature(data.signature);
      await loadData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Error desconocido');
    }
  }

  async function logout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    window.location.href = '/login';
  }

  const isMarketReady = (market: Market) => Math.floor(Date.now() / 1000) >= market.oracleDeadline;

  return (
    <main className="shell">
      <section className="panel">
        <header style={{ display: 'flex', justifyContent: 'space-between', gap: 16, alignItems: 'center' }}>
          <div>
            <h1 style={{ margin: 0, fontSize: 28 }}>Panel de gobierno</h1>
            <p className="muted" style={{ marginTop: 6 }}>
              Propón, aprueba, ejecuta, disputa y cierra la resolución de los mercados mediante la firma múltiple del protocolo.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 10 }}>
            <button onClick={loadData} style={secondaryButtonStyle}>Actualizar</button>
            <button onClick={logout} style={secondaryButtonStyle}>Cerrar sesión</button>
          </div>
        </header>

        {/* Each admin runs their own panel with their own key. Without showing
            which signer this deployment is, an operator cannot tell why a
            proposal is approvable on one panel and not the other. */}
        <div className="card" style={{ padding: 12, marginTop: 22 }}>
          <span className="muted" style={{ fontSize: 12 }}>
            Este panel firma con la clave:{' '}
            <strong style={{ wordBreak: 'break-all' }}>
              {thisPanelSigner ?? 'ninguna (falta ADMIN_KEYPAIR_BS58)'}
            </strong>
            {' — '}si la firma múltiple exige dos firmas, el otro administrador tiene que aprobar desde su propio panel.
          </span>
        </div>
        {multisigInitialized === false && (
          <div className="card" style={{ padding: 12, marginTop: 12, borderColor: '#ef4444' }}>
            <strong className="danger">La firma múltiple del protocolo no está creada en la cadena.</strong>
            <p className="muted" style={{ margin: '6px 0 0', fontSize: 13 }}>
              No se puede resolver ningún mercado hasta crearla (instrucción init_multisig): la necesita
              tanto la propuesta del oráculo como cualquier acción de este panel. Solo puede firmarla el
              administrador del protocolo.
            </p>
            <div style={{ display: 'grid', gap: 10, marginTop: 14 }}>
              <label>
                <span className="muted" style={{ display: 'block', fontSize: 12, marginBottom: 6 }}>
                  Direcciones de los firmantes, una por línea. La primera es la de este panel.
                </span>
                <textarea
                  value={msSigners}
                  onChange={(e) => setMsSigners(e.target.value)}
                  rows={3}
                  style={{ ...inputStyle, fontFamily: 'monospace', fontSize: 12 }}
                />
              </label>
              <label>
                <span className="muted" style={{ display: 'block', fontSize: 12, marginBottom: 6 }}>
                  Firmas necesarias para aprobar una resolución
                </span>
                <select value={msThreshold} onChange={(e) => setMsThreshold(Number(e.target.value))} style={inputStyle}>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <option key={n} value={n}>{n}</option>
                  ))}
                </select>
              </label>
              {msThreshold >= 2 && (
                <p className="muted" style={{ margin: 0, fontSize: 12 }}>
                  Con {msThreshold} firmas, cada resolución la propone un administrador y la tiene que aprobar
                  otro distinto, desde su propio panel y con su propia clave. Un panel nunca puede aprobar lo que
                  él mismo propuso.
                </p>
              )}
              <button onClick={createMultisig} disabled={!thisPanelSigner} style={dangerButtonStyle}>
                Crear firma múltiple
              </button>
            </div>
          </div>
        )}

        {signature && (
          <div className="card" style={{ padding: 16, marginTop: 22, borderColor: '#059669' }}>
            <strong className="success">Transacción enviada.</strong>
            <p style={{ marginBottom: 0, wordBreak: 'break-all' }}>{signature}</p>
          </div>
        )}

        {error && (
          <div className="card" style={{ padding: 16, marginTop: 22, borderColor: '#dc2626' }}>
            <strong className="danger">{error}</strong>
          </div>
        )}

        {loading ? (
          <p className="muted" style={{ padding: 20 }}>Cargando...</p>
        ) : (
          <div style={{ display: 'grid', gap: 22, marginTop: 24 }}>
            {/* Section 1: Pending markets needing governance proposal */}
            <Section title={`Mercados pendientes (${cutOffMarkets.length})`} subtitle="Mercados con las apuestas ya cerradas, aunque en la cadena sigan figurando como abiertos. Propón un resultado cuando haya vencido el plazo del oráculo.">
              {cutOffMarkets.length === 0 ? (
                <p className="muted">No hay mercados cerrados pendientes de resolver.</p>
              ) : (
                cutOffMarkets.map(market => (
                  <MarketRow key={market.pubkey} market={market} ready={isMarketReady(market)}>
                    <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                      <select id={`outcome-${market.pubkey}`} style={inputStyle}>
                        <option value="Yes">SÍ</option>
                        <option value="No">NO</option>
                        <option value="Draw">EMPATE</option>
                      </select>
                      <button
                        disabled={!isMarketReady(market) || multisigInitialized === false || !thisPanelSigner}
                        title={
                          multisigInitialized === false
                            ? 'Primero hay que crear la firma múltiple del protocolo'
                            : !thisPanelSigner
                              ? 'Este panel no tiene una clave válida con la que firmar'
                              : undefined
                        }
                        onClick={() => {
                          const select = document.getElementById(`outcome-${market.pubkey}`) as HTMLSelectElement;
                          proposeResolution(market, select.value as Outcome);
                        }}
                        style={dangerButtonStyle}
                      >
                        Proponer resultado
                      </button>
                    </div>
                  </MarketRow>
                ))
              )}
            </Section>

            {/* Section 2: Oracle-proposed markets (PendingResolution) - dispute or finalize */}
            {oracleProposedMarkets.length > 0 && (
              <Section title={`Propuestas del oráculo (${oracleProposedMarkets.length})`} subtitle="Mercados en los que el oráculo ya propuso un resultado. Puedes disputarlo dentro del plazo o cerrarlo cuando el plazo termine.">
                {oracleProposedMarkets.map(market => (
                  <MarketRow key={market.pubkey} market={market} ready>
                    <div style={{ marginTop: 8 }}>
                      <span className="success" style={{ fontWeight: 700, fontSize: 13 }}>
                        El oráculo propone: {OUTCOME_ES[market.proposedResult] ?? market.proposedResult}
                      </span>
                    </div>
                    <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                      <button onClick={() => disputeMarket(market)} style={dangerButtonStyle}>
                        Disputar
                      </button>
                      <button onClick={() => finalizeMarket(market)} style={secondaryButtonStyle}>
                        Finalizar
                      </button>
                    </div>
                  </MarketRow>
                ))}
              </Section>
            )}

            {/* Section 3: Open governance proposals - approve or dispute */}
            {openProposals.length > 0 && (
              <Section title={`Propuestas abiertas (${openProposals.length})`} subtitle="Propuestas que esperan la aprobación de otro firmante.">
                {openProposals.map(proposal => {
                  const linkedMarket = markets.find(m => m.pubkey === proposal.actionMarket);
                  return (
                    <div key={proposal.pubkey} className="card" style={{ padding: 18, marginBottom: 8 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                        <strong>{linkedMarket ? linkedMarket.title : 'Mercado desconocido'}</strong>
                        <span className="muted" style={{ fontSize: 12 }}>
                          {proposal.approvalCount} {proposal.approvalCount !== 1 ? 'aprobaciones' : 'aprobación'}
                        </span>
                      </div>
                      <p className="muted" style={{ margin: '8px 0 0', fontSize: 13 }}>
                        Resultado propuesto: <strong>{OUTCOME_ES[proposal.actionResult ?? ''] ?? proposal.actionResult}</strong> por {proposal.proposer.slice(0, 8)}...
                        <br />Propuesta: {proposal.pubkey}
                      </p>
                      {/* A 2-of-2 needs two different keys on two different
                          hosts, so a proposal created here can never be approved
                          here. Show why instead of offering a button that can
                          only fail on-chain. */}
                      <div style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'center' }}>
                        <button
                          onClick={() => approveProposalAction(proposal)}
                          style={{
                            ...secondaryButtonStyle,
                            opacity: proposal.canApproveHere ? 1 : 0.4,
                            cursor: proposal.canApproveHere ? 'pointer' : 'not-allowed',
                          }}
                          disabled={!proposal.canApproveHere}
                          title={proposal.approveBlockedReason ?? 'Aprobar esta propuesta con la clave de este panel'}
                        >
                          Aprobar
                        </button>
                        {!proposal.canApproveHere && (
                          <span className="muted" style={{ fontSize: 12 }}>
                            {proposal.approveBlockedReason}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </Section>
            )}

            {/* Section 4: Approved proposals ready for execution */}
            {(() => {
              const approvedProposals = openProposals.filter(p => p.thresholdReachedTs > 0);
              if (approvedProposals.length === 0) return null;
              return (
                <Section title={`Listas para ejecutar (${approvedProposals.length})`} subtitle="Propuestas que ya tienen todas las aprobaciones necesarias. Al ejecutarlas se mueven los fondos.">
                  {approvedProposals.map(proposal => {
                    const linkedMarket = markets.find(m => m.pubkey === proposal.actionMarket);
                    return (
                      <div key={proposal.pubkey} className="card" style={{ padding: 18, marginBottom: 8 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                          <strong>{linkedMarket ? linkedMarket.title : 'Mercado desconocido'}</strong>
                          <span className="success">Aprobaciones completas</span>
                        </div>
                        <p className="muted" style={{ margin: '8px 0 0', fontSize: 13 }}>
                          Resultado: <strong>{OUTCOME_ES[proposal.actionResult ?? ''] ?? proposal.actionResult}</strong>
                          <br />Propuesta: {proposal.pubkey}
                        </p>
                        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                          <button onClick={() => executeProposal(proposal)} style={dangerButtonStyle}>
                            Ejecutar
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </Section>
              );
            })()}
          </div>
        )}
      </section>
    </main>
  );
}

function Section({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <div>
      <h2 style={{ margin: 0, fontSize: 18 }}>{title}</h2>
      <p className="muted" style={{ margin: '4px 0 12px', fontSize: 13 }}>{subtitle}</p>
      {children}
    </div>
  );
}

function fmtTs(ts: number) {
  // Hora local del navegador (en España, hora peninsular), no la hora universal.
  return ts ? new Date(ts * 1000).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' }) : '-';
}

function MarketRow({ market, ready, children }: { market: Market; ready: boolean; children: React.ReactNode }) {
  return (
    <div className="card" style={{ padding: 18, marginBottom: 8 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
        <strong>{market.title}</strong>
        <span className={ready ? 'success' : 'muted'}>{ready ? 'Listo para resolver' : 'Esperando el plazo del oráculo'}</span>
      </div>
      <p className="muted" style={{ margin: '8px 0 0', fontSize: 13 }}>
        Mercado nº {market.id} — {market.pubkey}
      </p>
      <p className="muted" style={{ margin: '4px 0 0', fontSize: 12 }}>
        Estado en la cadena: <strong>{STATUS_ES[market.status] ?? market.status}</strong> · cierre de apuestas {fmtTs(market.cutoffTs)} · hora de resolución {fmtTs(market.resolveTs)} · fin del plazo del oráculo {fmtTs(market.oracleDeadline)}
      </p>
      <div className="card" style={{ padding: 12, background: '#18181b', marginTop: 12 }}>
        <Metric label="Bote" value={formatAmount(market.poolTotal, market.currency)} />
        <Metric label="SÍ" value={formatAmount(market.yesTotal, market.currency)} />
        <Metric label="NO" value={formatAmount(market.noTotal, market.currency)} />
      </div>
      {!ready && (
        <p className="danger" style={{ margin: '10px 0 0', fontSize: 13 }}>
          Todavía no ha vencido el plazo del oráculo: el servidor rechazará cualquier acción.
        </p>
      )}
      {children}
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
      <span className="muted">{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

const inputStyle: CSSProperties = {
  width: '100%',
  border: '1px solid #3f3f46',
  background: '#18181b',
  color: '#fff',
  borderRadius: 6,
  padding: '11px 12px',
};

const secondaryButtonStyle: CSSProperties = {
  border: '1px solid #3f3f46',
  borderRadius: 6,
  padding: '10px 12px',
  background: '#18181b',
  color: '#fff',
};

const dangerButtonStyle: CSSProperties = {
  border: 0,
  borderRadius: 6,
  padding: '12px 16px',
  background: '#ef4444',
  color: '#fff',
  fontWeight: 800,
};