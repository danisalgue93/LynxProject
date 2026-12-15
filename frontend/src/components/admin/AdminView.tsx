/**
 * Sección «Administración»: resolver mercados con las dos wallets.
 *
 * Una wallet administradora propone el resultado; la otra lo confirma (y el
 * mercado queda resuelto al momento, con los premios repartidos por el
 * automatismo del servidor) o lo rechaza (y el mercado vuelve a quedar
 * pendiente). Todo se firma con Phantom; el servidor solo da los datos.
 */
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { PublicKey, type Transaction } from '@solana/web3.js';
import { CheckCircle2, Loader2, LockKeyhole, LogOut, RefreshCw, ShieldCheck, XCircle } from 'lucide-react';
import { useToast } from '@/src/context/ToastContext';
import { apiFetch } from '@/src/lib/api';
import { getErrorMessage } from '@/src/lib/errors';
import {
  explainAdminError,
  fetchResolutions,
  lockAdmin,
  matchesChain,
  programErrorCode,
  unlockAdmin,
  type AdminAccess,
  type AdminMarket,
  type AdminProposal,
  type AdminResolutions,
} from '@/src/lib/admin';
import {
  buildConfirmMarketResultTx,
  buildProposeMarketResultTx,
  buildRejectMarketResultTx,
  type OnChainOutcome,
} from '@/src/lib/lynxProgram';
import { RiskLimitsPanel } from './RiskLimitsPanel';

const POLL_MS = 15_000;

type PendingAction =
  | { kind: 'propose'; market: AdminMarket; result: OnChainOutcome }
  | { kind: 'confirm'; market: AdminMarket; proposal: AdminProposal }
  | { kind: 'reject'; market: AdminMarket; proposal: AdminProposal }
  | { kind: 'withdraw'; market: AdminMarket; proposal: AdminProposal };

const short = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;

function formatAmount(raw: string, currency: 'SOL' | 'LYNX') {
  const value = Number(raw) / (currency === 'SOL' ? 1e9 : 1e6);
  return `${value.toLocaleString(undefined, { maximumFractionDigits: 4 })} ${currency}`;
}

export function AdminView({ access, onAccessChange }: { access: AdminAccess; onAccessChange: () => Promise<void> }) {
  if (!access.unlocked) return <UnlockForm configured={access.configured} onUnlocked={onAccessChange} />;
  return <ResolutionBoard onLocked={onAccessChange} />;
}

function Header({ children }: { children?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 mb-8">
      <div>
        <span className="text-[10px] bg-[#00FFD1]/10 text-[#00FFD1] px-2 py-0.5 rounded border border-[#00FFD1]/20 tracking-widest uppercase font-bold">
          {t('admin.badge', 'Administration')}
        </span>
        <h2 className="text-3xl md:text-5xl font-bold text-white tracking-tighter mt-2 mb-2">{t('admin.title', 'Resolve markets')}</h2>
        <p className="text-[#71717A] text-sm max-w-2xl">
          {t('admin.subtitle', 'Every result needs both admin wallets: one proposes it and the other confirms it. Once confirmed, the market is resolved and the winners are paid automatically.')}
        </p>
      </div>
      {children}
    </div>
  );
}

// --- Contraseña + código del autenticador -------------------------------------------

function UnlockForm({ configured, onUnlocked }: { configured: boolean; onUnlocked: () => Promise<void> }) {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await unlockAdmin(password, code.trim());
      setPassword('');
      setCode('');
      await onUnlocked();
    } catch (err) {
      setError(getErrorMessage(err) || t('admin.errors.unknown', 'Something went wrong. Refresh and try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="p-4 md:p-8 max-w-7xl mx-auto">
      <Header />
      <form onSubmit={submit} className="max-w-md rounded-xl p-6 border border-[#1F1F23] bg-[#0D0D0E] space-y-4">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-[#00FFD1]/10 rounded"><LockKeyhole className="w-5 h-5 text-[#00FFD1]" /></div>
          <div>
            <div className="text-white font-bold">{t('admin.unlockTitle', 'Enter administration')}</div>
            <div className="text-xs text-[#71717A]">{t('admin.unlockHelp', 'Type this wallet’s password and the 6-digit code from its authenticator app.')}</div>
          </div>
        </div>
        {!configured && (
          <p className="text-xs text-amber-400 border border-amber-400/20 bg-amber-400/5 rounded p-3">
            {t('admin.notConfigured', 'This wallet has no password or authenticator yet. Set them up on the server with “npm run configurar-admin” (backend folder) and restart it.')}
          </p>
        )}
        <label className="block">
          <span className="text-[11px] font-bold text-[#71717A] uppercase tracking-widest">{t('admin.password', 'Password')}</span>
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="mt-1 w-full bg-[#141417] border border-[#27272A] rounded px-3 py-2 text-white outline-none focus:border-[#00FFD1]"
            required
          />
        </label>
        <label className="block">
          <span className="text-[11px] font-bold text-[#71717A] uppercase tracking-widest">{t('admin.code', 'Authenticator code')}</span>
          <input
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d{6}"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            className="mt-1 w-full bg-[#141417] border border-[#27272A] rounded px-3 py-2 text-white font-mono tracking-[0.4em] outline-none focus:border-[#00FFD1]"
            required
          />
        </label>
        {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
        <button
          type="submit"
          disabled={busy || !password || code.length !== 6}
          className="w-full flex items-center justify-center gap-2 px-6 py-3 bg-[#00FFD1] text-black font-black text-sm rounded uppercase tracking-tight disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {busy && <Loader2 className="w-4 h-4 animate-spin" />}
          {t('admin.enter', 'Enter')}
        </button>
      </form>
    </div>
  );
}

// --- Mercados pendientes ------------------------------------------------------------

function ResolutionBoard({ onLocked }: { onLocked: () => Promise<void> }) {
  const { t, i18n } = useTranslation();
  const { addToast } = useToast();
  const { connection } = useConnection();
  const { publicKey, sendTransaction } = useWallet();
  const [data, setData] = useState<AdminResolutions | null>(null);
  const [loadError, setLoadError] = useState('');
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (fresh = false) => {
    try {
      setData(await fetchResolutions(fresh));
      setLoadError('');
    } catch (err) {
      const message = getErrorMessage(err) || '';
      // La administración se ha cerrado (reinicio del servidor, sesión nueva…).
      if (/cerrada|closed/i.test(message)) {
        await onLocked();
        return;
      }
      setLoadError(message || t('admin.errors.unknown', 'Something went wrong. Refresh and try again.'));
    }
  }, [onLocked, t]);

  useEffect(() => {
    void load();
    const id = setInterval(() => { void load(); }, POLL_MS);
    return () => clearInterval(id);
  }, [load]);

  const me = data?.me;
  const connected = publicKey?.toBase58();
  const walletProblem = !data
    ? ''
    : !connected
      ? t('admin.connectWallet', 'Connect Phantom with the wallet {{expected}} to sign.', { expected: short(data.me) })
      : connected !== data.me
        ? t('admin.walletMismatch', 'Phantom is using another wallet ({{connected}}). Switch Phantom to {{expected}} to sign.', { connected: short(connected), expected: short(data.me) })
        : '';

  const formatDate = (ts: number) => new Date(ts * 1000).toLocaleString(i18n.language);
  const resultLabel = (r: AdminProposal['result'] | OnChainOutcome) =>
    r === 'Yes' ? t('admin.yes', 'YES') : r === 'No' ? t('admin.no', 'NO') : r === 'Draw' ? t('admin.draw', 'DRAW') : '—';

  // Simula antes de pedir la firma: si la cadena lo va a rechazar, se explica
  // por qué en vez de dejar que Phantom enseñe un «Unexpected error».
  const signAndSend = async (tx: Transaction) => {
    if (!publicKey || !sendTransaction) throw new Error(walletProblem);
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
    tx.recentBlockhash = blockhash;
    tx.feePayer = publicKey;
    const simulation = await connection.simulateTransaction(tx);
    if (simulation.value.err) {
      const code = programErrorCode(simulation.value.err);
      throw new Error(code !== null ? `custom program error: 0x${code.toString(16)}` : (simulation.value.logs ?? []).slice(-1)[0] || JSON.stringify(simulation.value.err));
    }
    const signature = await sendTransaction(tx, connection, { preflightCommitment: 'confirmed' });
    await connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, 'confirmed');
    // Que el indexador del servidor vea el cambio ya, no en el siguiente ciclo.
    await apiFetch('/api/onchain/sync', { method: 'POST', body: JSON.stringify({ signature }) }).catch(() => undefined);
    return signature;
  };

  const run = async (action: PendingAction) => {
    if (!data || !publicKey) return;
    setBusy(true);
    try {
      // Antes de firmar: lo que se ve tiene que ser lo que hay en la cadena
      // (ver matchesChain). Si el servidor enseñara otra cosa, no se firma.
      const checked = action.kind === 'propose' ? undefined : action.proposal;
      if (!(await matchesChain(connection, action.market, checked))) {
        throw new Error(t('admin.errors.mismatch', 'What the page shows does not match the blockchain, so nothing was signed. Refresh; if it happens again, report it.'));
      }
      const market = new PublicKey(action.market.pubkey);
      if (action.kind === 'propose') {
        const { tx } = buildProposeMarketResultTx({
          proposer: publicKey, market, result: action.result, proposalSeq: BigInt(data.multisig.proposalSeq),
        });
        await signAndSend(tx);
        addToast({ type: 'success', message: t('admin.proposed', 'Proposal sent. The other wallet now has to confirm it.') });
      } else if (action.kind === 'confirm') {
        await signAndSend(buildConfirmMarketResultTx({
          signer: publicKey, proposal: new PublicKey(action.proposal.pubkey), market, treasury: new PublicKey(data.treasury),
        }));
        addToast({ type: 'success', message: t('admin.resolved', 'Market resolved. Prizes are paid out automatically within a few seconds.') });
      } else {
        await signAndSend(buildRejectMarketResultTx({ signer: publicKey, proposal: new PublicKey(action.proposal.pubkey) }));
        addToast({
          type: 'success',
          message: action.kind === 'reject'
            ? t('admin.rejected', 'Proposal rejected. The market is waiting for a result again.')
            : t('admin.withdrawn', 'Proposal withdrawn.'),
        });
      }
      setPending(null);
    } catch (err) {
      addToast({ type: 'error', message: explainAdminError(err, (key, fallback) => t(key, fallback)) });
    } finally {
      setBusy(false);
      await load(true);
    }
  };

  const lock = async () => {
    await lockAdmin().catch(() => undefined);
    await onLocked();
  };

  const pendingText = (action: PendingAction) => {
    switch (action.kind) {
      case 'propose':
        return {
          title: t('admin.confirmProposeTitle', 'Propose “{{result}}” for this market?', { result: resultLabel(action.result) }),
          body: t('admin.confirmProposeBody', 'Nothing is paid out until the other wallet confirms it.'),
          button: t('admin.propose', 'Propose'),
        };
      case 'confirm':
        return {
          title: t('admin.confirmResolveTitle', 'Confirm “{{result}}”?', { result: resultLabel(action.proposal.result) }),
          body: t('admin.confirmResolveBody', 'The market will be resolved right away and the money paid out to the winners. This cannot be undone.'),
          button: t('admin.confirm', 'Confirm and pay out'),
        };
      case 'reject':
        return {
          title: t('admin.confirmRejectTitle', 'Reject this proposal?'),
          body: t('admin.confirmRejectBody', 'The market will be waiting for a result again, for either wallet to propose.'),
          button: t('admin.reject', 'Reject'),
        };
      case 'withdraw':
        return {
          title: t('admin.confirmWithdrawTitle', 'Withdraw your proposal?'),
          body: t('admin.confirmRejectBody', 'The market will be waiting for a result again, for either wallet to propose.'),
          button: t('admin.withdraw', 'Withdraw my proposal'),
        };
    }
  };

  return (
    <div className="p-4 md:p-8 max-w-7xl mx-auto">
      <Header>
        <div className="flex gap-3">
          <button onClick={() => void load(true)} className="flex items-center gap-2 px-4 py-2 border border-[#27272A] rounded text-[11px] font-bold uppercase tracking-widest text-[#A1A1AA] hover:text-white">
            <RefreshCw className="w-4 h-4" /> {t('admin.refresh', 'Refresh')}
          </button>
          <button onClick={() => void lock()} className="flex items-center gap-2 px-4 py-2 border border-[#27272A] rounded text-[11px] font-bold uppercase tracking-widest text-[#A1A1AA] hover:text-white">
            <LogOut className="w-4 h-4" /> {t('admin.lock', 'Leave administration')}
          </button>
        </div>
      </Header>

      {walletProblem && (
        <p className="mb-6 text-sm text-amber-400 border border-amber-400/20 bg-amber-400/5 rounded p-3">{walletProblem}</p>
      )}
      {loadError && <p role="alert" className="mb-6 text-sm text-red-400">{loadError}</p>}

      {!data ? (
        <div className="flex items-center gap-3 text-[#71717A] text-sm"><Loader2 className="w-5 h-5 animate-spin" /> {t('admin.loading', 'Loading markets…')}</div>
      ) : data.markets.length === 0 ? (
        <div className="rounded-xl p-8 border border-[#1F1F23] bg-[#0D0D0E] text-center text-[#71717A]">
          <CheckCircle2 className="w-8 h-8 text-[#00FFD1] mx-auto mb-3" />
          {t('admin.empty', 'No markets are waiting for a result.')}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {data.markets.map((market) => {
            const outcomes: OnChainOutcome[] = market.isTernary ? ['Yes', 'No', 'Draw'] : ['Yes', 'No'];
            const isPendingHere = pending && pending.market.pubkey === market.pubkey;
            return (
              <div key={market.pubkey} className="rounded-xl p-5 border border-[#1F1F23] bg-[#0D0D0E]">
                <div className="flex flex-col md:flex-row md:items-start justify-between gap-3">
                  <div>
                    <h3 className="text-lg font-bold text-white">{market.title}</h3>
                    <div className="text-xs text-[#71717A] mt-1">
                      {t('admin.endedAt', 'Betting closed on {{date}}', { date: formatDate(market.cutoffTs) })}
                    </div>
                  </div>
                  <div className="text-xs text-[#A1A1AA] font-mono md:text-right">
                    <div>{t('admin.pool', 'Pool')}: {formatAmount(market.poolTotal, market.currency)}</div>
                    <div>
                      {resultLabel('Yes')} {formatAmount(market.yesTotal, market.currency)} · {resultLabel('No')} {formatAmount(market.noTotal, market.currency)}
                      {market.isTernary && <> · {resultLabel('Draw')} {formatAmount(market.drawTotal, market.currency)}</>}
                    </div>
                  </div>
                </div>

                <div className="mt-4 border-t border-[#1F1F23] pt-4 space-y-3">
                  {market.proposals.length === 0 ? (
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="text-xs text-[#71717A]">{t('admin.proposeHint', 'Choose the result. The other wallet will have to confirm it.')}</span>
                      {outcomes.map((result) => (
                        <button
                          key={result}
                          disabled={busy || !!walletProblem}
                          onClick={() => setPending({ kind: 'propose', market, result })}
                          className="px-4 py-2 rounded border border-[#27272A] text-sm font-black text-white hover:border-[#00FFD1] hover:text-[#00FFD1] disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {resultLabel(result)}
                        </button>
                      ))}
                    </div>
                  ) : (
                    market.proposals.map((proposal) => {
                      const mine = !!me && proposal.approvals.includes(me);
                      // Ya tiene todas las firmas (p. ej. aprobada con el panel
                      // antiguo): el automatismo del servidor la ejecuta solo.
                      if (proposal.approvals.length >= data.multisig.threshold) {
                        return (
                          <div key={proposal.pubkey} className="flex items-center gap-2 text-sm text-[#00FFD1]">
                            <Loader2 className="w-4 h-4 animate-spin" />
                            {t('admin.fullyApproved', 'Approved by both wallets: {{result}}. It is being resolved and paid out automatically…', { result: resultLabel(proposal.result) })}
                          </div>
                        );
                      }
                      return (
                        <div key={proposal.pubkey} className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                          <div>
                            <div className="text-sm text-white font-bold">
                              {mine
                                ? t('admin.youProposed', 'You proposed: {{result}}', { result: resultLabel(proposal.result) })
                                : t('admin.otherProposed', 'The other wallet ({{wallet}}) proposes: {{result}}', { wallet: short(proposal.proposer), result: resultLabel(proposal.result) })}
                            </div>
                            <div className="text-xs text-[#71717A]">
                              {mine
                                ? t('admin.waitingOther', 'Waiting for the other wallet to confirm or reject it.')
                                : t('admin.checkAndDecide', 'Check the result: if it is right, confirm it and the winners get paid.')}
                              {' '}{t('admin.expiresAt', 'The proposal expires on {{date}}.', { date: formatDate(proposal.expiresTs) })}
                            </div>
                          </div>
                          <div className="flex gap-2">
                            {mine ? (
                              proposal.proposer === me && (
                                <button
                                  disabled={busy || !!walletProblem}
                                  onClick={() => setPending({ kind: 'withdraw', market, proposal })}
                                  className="px-4 py-2 rounded border border-[#27272A] text-xs font-bold uppercase tracking-widest text-[#A1A1AA] hover:text-white disabled:opacity-50"
                                >
                                  {t('admin.withdraw', 'Withdraw my proposal')}
                                </button>
                              )
                            ) : (
                              <>
                                <button
                                  disabled={busy || !!walletProblem}
                                  onClick={() => setPending({ kind: 'confirm', market, proposal })}
                                  className="flex items-center gap-2 px-4 py-2 rounded bg-[#00FFD1] text-black text-xs font-black uppercase tracking-tight disabled:opacity-50"
                                >
                                  <ShieldCheck className="w-4 h-4" /> {t('admin.confirm', 'Confirm and pay out')}
                                </button>
                                <button
                                  disabled={busy || !!walletProblem}
                                  onClick={() => setPending({ kind: 'reject', market, proposal })}
                                  className="flex items-center gap-2 px-4 py-2 rounded border border-red-500/40 text-red-400 text-xs font-bold uppercase tracking-widest hover:bg-red-500/10 disabled:opacity-50"
                                >
                                  <XCircle className="w-4 h-4" /> {t('admin.reject', 'Reject')}
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}

                  {isPendingHere && pending && (() => {
                    const text = pendingText(pending);
                    return (
                      <div className="rounded border border-[#00FFD1]/30 bg-[#00FFD1]/5 p-4">
                        <div className="text-white font-bold">{text.title}</div>
                        <p className="text-xs text-[#A1A1AA] mt-1">{text.body}</p>
                        <div className="flex gap-2 mt-3">
                          <button
                            disabled={busy}
                            onClick={() => void run(pending)}
                            className="flex items-center gap-2 px-4 py-2 rounded bg-[#00FFD1] text-black text-xs font-black uppercase tracking-tight disabled:opacity-50"
                          >
                            {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                            {busy ? t('admin.signing', 'Signing with Phantom…') : text.button}
                          </button>
                          <button
                            disabled={busy}
                            onClick={() => setPending(null)}
                            className="px-4 py-2 rounded border border-[#27272A] text-xs font-bold uppercase tracking-widest text-[#A1A1AA] hover:text-white disabled:opacity-50"
                          >
                            {t('admin.back', 'Back')}
                          </button>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <RiskLimitsPanel signAndSend={signAndSend} walletProblem={walletProblem} />
    </div>
  );
}
