/**
 * Límites de exposición (RiskLimits) dentro de «Administración».
 *
 * Tres topes en SOL que el programa aplica a cada apuesta y duelo: lo máximo que
 * una wallet puede tener en una posición o un duelo, lo máximo que puede
 * acumular un mercado y lo máximo que puede haber en juego en total. Los crea una
 * sola vez el administrador del protocolo; después solo se cambian con las dos
 * wallets: una propone, la otra aprueba y, pasada una hora (la espera del
 * gobierno), se aplican (el automatismo del servidor lo hace solo, o desde aquí).
 */
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { PublicKey, type Transaction } from '@solana/web3.js';
import { Gauge, Loader2 } from 'lucide-react';
import { useToast } from '@/src/context/ToastContext';
import { getErrorMessage } from '@/src/lib/errors';
import {
  explainAdminError,
  fetchAdminRiskLimits,
  riskLimitsProposalMatchesChain,
  type AdminRiskLimits,
  type AdminRiskLimitsProposal,
} from '@/src/lib/admin';
import {
  buildApproveProposalTx,
  buildExecuteSetRiskLimitsTx,
  buildInitRiskLimitsTx,
  buildProposeRiskLimitsTx,
  buildRejectMarketResultTx,
  type RiskLimitsSol,
} from '@/src/lib/lynxProgram';

// GOVERNANCE_EXECUTION_DELAY_SECONDS en constants.rs.
const GOVERNANCE_DELAY_SECONDS = 3_600;
const POLL_MS = 15_000;

const short = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;
const toSol = (lamports: string) => Number(lamports) / 1e9;
const formatSol = (lamports: string) => `${toSol(lamports).toLocaleString(undefined, { maximumFractionDigits: 4 })} SOL`;

type Props = {
  signAndSend: (tx: Transaction) => Promise<string>;
  walletProblem: string;
};

export function RiskLimitsPanel({ signAndSend, walletProblem }: Props) {
  const { t, i18n } = useTranslation();
  const { addToast } = useToast();
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const [data, setData] = useState<AdminRiskLimits | null>(null);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ maxUserSol: '', maxMarketSol: '', maxTvlSol: '' });

  const load = useCallback(async (fresh = false) => {
    try {
      setData(await fetchAdminRiskLimits(fresh));
      setLoadError('');
    } catch (err) {
      setLoadError(getErrorMessage(err) || t('admin.errors.unknown', 'Something went wrong. Refresh and try again.'));
    }
  }, [t]);

  useEffect(() => {
    void load();
    const id = setInterval(() => { void load(); }, POLL_MS);
    return () => clearInterval(id);
  }, [load]);

  const formatDate = (ts: number) => new Date(ts * 1000).toLocaleString(i18n.language);

  const parsedForm = (): RiskLimitsSol | null => {
    const values = [form.maxUserSol, form.maxMarketSol, form.maxTvlSol].map((v) => Number(v.replace(',', '.')));
    if (values.some((v) => !Number.isFinite(v) || v <= 0)) return null;
    return { maxUserSol: values[0], maxMarketSol: values[1], maxTvlSol: values[2] };
  };

  const act = async (label: string, build: () => Promise<Transaction> | Transaction) => {
    setBusy(true);
    try {
      await signAndSend(await build());
      addToast({ type: 'success', message: label });
    } catch (err) {
      addToast({ type: 'error', message: explainAdminError(err, (key, fallback) => t(key, fallback)) });
    } finally {
      setBusy(false);
      await load(true);
    }
  };

  // Antes de firmar sobre una propuesta: sus cifras en la cadena tienen que ser
  // las que se ven (si el servidor enseñara otras, no se firma nada).
  const checked = async (proposal: AdminRiskLimitsProposal) => {
    if (!(await riskLimitsProposalMatchesChain(connection, proposal))) {
      throw new Error(t('admin.errors.mismatch', 'What the page shows does not match the blockchain, so nothing was signed. Refresh; if it happens again, report it.'));
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const limits = parsedForm();
    if (!limits || !publicKey || !data) return;
    if (!data.limits) {
      void act(t('admin.limits.created', 'Limits created. From now on every bet and duel respects them.'),
        () => buildInitRiskLimitsTx({ admin: publicKey, limits }));
    } else {
      void act(t('admin.limits.proposed', 'Proposal sent. The other wallet now has to approve it.'),
        () => buildProposeRiskLimitsTx({ proposer: publicKey, limits, proposalSeq: BigInt(data.multisig.proposalSeq) }).tx);
    }
    setForm({ maxUserSol: '', maxMarketSol: '', maxTvlSol: '' });
  };

  const me = data?.me;
  const canCreate = !!data && !data.limits && me === data.configAdmin;
  const formValid = parsedForm() !== null;
  const usedPct = data?.limits && Number(data.limits.maxTvlLamports) > 0
    ? Math.min(100, (Number(data.limits.tvlLamports) / Number(data.limits.maxTvlLamports)) * 100)
    : 0;

  return (
    <section className="mt-10 rounded-xl p-5 border border-[#1F1F23] bg-[#0D0D0E]">
      <div className="flex items-center gap-3 mb-4">
        <div className="p-2 bg-[#00FFD1]/10 rounded"><Gauge className="w-5 h-5 text-[#00FFD1]" /></div>
        <div>
          <h3 className="text-lg font-bold text-white">{t('admin.limits.title', 'Exposure limits')}</h3>
          <p className="text-xs text-[#71717A]">
            {t('admin.limits.subtitle', 'Maximum per wallet in one bet or duel, per market and in total. Enforced by the program on every bet and duel.')}
          </p>
        </div>
      </div>

      {loadError && <p role="alert" className="mb-4 text-sm text-red-400">{loadError}</p>}

      {!data ? (
        <div className="flex items-center gap-3 text-[#71717A] text-sm"><Loader2 className="w-5 h-5 animate-spin" /> {t('admin.loading', 'Loading…')}</div>
      ) : (
        <>
          {data.limits ? (
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3 mb-5 font-mono text-sm">
              <div className="rounded border border-[#27272A] p-3">
                <div className="text-[10px] uppercase tracking-widest text-[#71717A] font-sans font-bold">{t('admin.limits.perUser', 'Per wallet (bet or duel)')}</div>
                <div className="text-white mt-1">{formatSol(data.limits.maxUserLamports)}</div>
              </div>
              <div className="rounded border border-[#27272A] p-3">
                <div className="text-[10px] uppercase tracking-widest text-[#71717A] font-sans font-bold">{t('admin.limits.perMarket', 'Per market')}</div>
                <div className="text-white mt-1">{formatSol(data.limits.maxMarketLamports)}</div>
              </div>
              <div className="rounded border border-[#27272A] p-3">
                <div className="text-[10px] uppercase tracking-widest text-[#71717A] font-sans font-bold">{t('admin.limits.total', 'Total at stake')}</div>
                <div className="text-white mt-1">{formatSol(data.limits.maxTvlLamports)}</div>
              </div>
              <div className="rounded border border-[#27272A] p-3">
                <div className="text-[10px] uppercase tracking-widest text-[#71717A] font-sans font-bold">{t('admin.limits.atStakeNow', 'At stake now')}</div>
                <div className="text-[#00FFD1] mt-1">{formatSol(data.limits.tvlLamports)} <span className="text-[#71717A]">({usedPct.toFixed(1)} %)</span></div>
              </div>
            </div>
          ) : (
            <p className="mb-5 text-sm text-amber-400 border border-amber-400/20 bg-amber-400/5 rounded p-3">
              {canCreate
                ? t('admin.limits.missingYouCreate', 'There are no limits on the blockchain yet: until they are created nobody can bet or enter duels. Create them below.')
                : t('admin.limits.missingOther', 'There are no limits on the blockchain yet: until they are created nobody can bet or enter duels. Only the protocol admin wallet ({{wallet}}) can create them.', { wallet: short(data.configAdmin) })}
            </p>
          )}

          {(data.limits || canCreate) && (
            <form onSubmit={submit} className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end mb-6">
              {([
                ['maxUserSol', t('admin.limits.perUser', 'Per wallet (bet or duel)')],
                ['maxMarketSol', t('admin.limits.perMarket', 'Per market')],
                ['maxTvlSol', t('admin.limits.total', 'Total at stake')],
              ] as const).map(([field, label]) => (
                <label key={field} className="block">
                  <span className="text-[11px] font-bold text-[#71717A] uppercase tracking-widest">{label} (SOL)</span>
                  <input
                    inputMode="decimal"
                    value={form[field]}
                    onChange={(e) => setForm({ ...form, [field]: e.target.value })}
                    className="mt-1 w-full bg-[#18181B] border border-[#27272A] rounded p-2 text-sm text-white outline-none focus:border-[#00FFD1]"
                  />
                </label>
              ))}
              <button
                type="submit"
                disabled={busy || !!walletProblem || !formValid}
                className="flex items-center justify-center gap-2 px-4 py-2 rounded bg-[#00FFD1] text-black text-xs font-black uppercase tracking-tight disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                {data.limits ? t('admin.limits.propose', 'Propose new limits') : t('admin.limits.create', 'Create limits')}
              </button>
            </form>
          )}

          {data.proposals.length > 0 && (
            <div className="space-y-3 border-t border-[#1F1F23] pt-4">
              {data.proposals.map((proposal) => {
                const mine = !!me && proposal.approvals.includes(me);
                const approved = proposal.approvals.length >= data.multisig.threshold;
                const executableAt = proposal.thresholdReachedTs + GOVERNANCE_DELAY_SECONDS;
                const canExecute = approved && proposal.thresholdReachedTs > 0 && data.now >= executableAt;
                return (
                  <div key={proposal.pubkey} className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                    <div>
                      <div className="text-sm text-white font-bold">
                        {proposal.limits
                          ? t('admin.limits.proposalValues', '{{user}} per wallet · {{market}} per market · {{total}} in total', {
                            user: formatSol(proposal.limits.maxUserLamports),
                            market: formatSol(proposal.limits.maxMarketLamports),
                            total: formatSol(proposal.limits.maxTvlLamports),
                          })
                          : '—'}
                      </div>
                      <div className="text-xs text-[#71717A]">
                        {t('admin.limits.proposedBy', 'Proposed by {{wallet}}.', { wallet: short(proposal.proposer) })}{' '}
                        {approved
                          ? (canExecute
                            ? t('admin.limits.ready', 'Approved by both wallets: it can be applied now (the server also applies it on its own).')
                            : t('admin.limits.waitingDelay', 'Approved by both wallets. It can be applied from {{date}}.', { date: formatDate(executableAt) }))
                          : t('admin.limits.waitingApproval', 'Waiting for the other wallet to approve it.')}
                      </div>
                    </div>
                    <div className="flex gap-2">
                      {!mine && !approved && (
                        <button
                          disabled={busy || !!walletProblem}
                          onClick={() => publicKey && void act(t('admin.limits.approved', 'Approved. The new limits apply one hour from now.'), async () => {
                            await checked(proposal);
                            return buildApproveProposalTx({ signer: publicKey, proposal: new PublicKey(proposal.pubkey) });
                          })}
                          className="px-4 py-2 rounded bg-[#00FFD1] text-black text-xs font-black uppercase tracking-tight disabled:opacity-50"
                        >
                          {t('admin.limits.approve', 'Approve')}
                        </button>
                      )}
                      {canExecute && (
                        <button
                          disabled={busy || !!walletProblem}
                          onClick={() => publicKey && void act(t('admin.limits.applied', 'New limits applied.'), async () => {
                            await checked(proposal);
                            return buildExecuteSetRiskLimitsTx({ payer: publicKey, proposal: new PublicKey(proposal.pubkey) });
                          })}
                          className="px-4 py-2 rounded bg-[#00FFD1] text-black text-xs font-black uppercase tracking-tight disabled:opacity-50"
                        >
                          {t('admin.limits.apply', 'Apply now')}
                        </button>
                      )}
                      {proposal.proposer === me && (
                        <button
                          disabled={busy || !!walletProblem}
                          onClick={() => publicKey && void act(t('admin.withdrawn', 'Proposal withdrawn.'),
                            () => buildRejectMarketResultTx({ signer: publicKey, proposal: new PublicKey(proposal.pubkey) }))}
                          className="px-4 py-2 rounded border border-[#27272A] text-xs font-bold uppercase tracking-widest text-[#A1A1AA] hover:text-white disabled:opacity-50"
                        >
                          {t('admin.withdraw', 'Withdraw my proposal')}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </section>
  );
}
