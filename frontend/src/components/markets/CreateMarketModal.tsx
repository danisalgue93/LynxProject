import { getErrorMessage } from '@/src/lib/errors';
import { useState } from 'react';
import { X, Loader2, ShieldCheck } from 'lucide-react';
import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { useFocusTrap } from '@/src/hooks/useFocusTrap';

type CreateMarketModalProps = {
  onClose: () => void;
  onSubmit: (market: {
    title: string;
    description: string;
    category: string;
    currency: 'SOL' | 'LYNX';
    isTernary: boolean;
    oracleId: string;
    cutoffAt: number;
    resolveAt: number;
  }) => Promise<void>;
};

export function CreateMarketModal({ onClose, onSubmit }: CreateMarketModalProps) {
  const { t } = useTranslation();
  const dialogRef = useFocusTrap<HTMLDivElement>(true, onClose);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('Sports');
  const [currency, setCurrency] = useState<'SOL' | 'LYNX'>('SOL');
  const [isTernary, setIsTernary] = useState(false);
  // Todos los mercados los resuelven a mano las dos wallets administradoras desde
  // «Administración» (el programa pone como oráculo la firma múltiple). El
  // servidor tampoco usa este campo, así que no se pide en el formulario.
  const oracleId = 'manual:admin';
  const [cutoffLocal, setCutoffLocal] = useState('');
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const submit = async () => {
    setError('');
    // Si no se especifica, las apuestas se cierran en 24 h (antes era 1 h, lo que
    // provocaba que los mercados de prueba "desaparecieran" sin aviso).
    const cutoffAt = cutoffLocal ? new Date(cutoffLocal).getTime() : Date.now() + 24 * 60 * 60 * 1000;
    // Ya no se pide una fecha de resolución: el mercado se puede resolver en
    // cuanto se cierran las apuestas. El programa sigue guardando una hora de
    // resolución, que tiene que ser posterior al cierre: un segundo después.
    const resolveAt = cutoffAt + 1000;
    if (!title.trim()) {
      setError(t('createMarket.errorTitleRequired', 'The event needs a title.'));
      return;
    }
    if (cutoffAt <= Date.now()) {
      setError(t('createMarket.errorCutoffPast', 'Cut-off date must be in the future.'));
      return;
    }
    if (description.length > 2000) {
      setError(t('createMarket.errorDescriptionTooLong', 'Description must be 2000 characters or less.'));
      return;
    }
    setIsSubmitting(true);
    try {
      await onSubmit({
        title: title.trim(),
        description: description.trim(),
        category: category.trim() || 'General',
        currency,
        isTernary,
        oracleId,
        cutoffAt,
        resolveAt,
      });
      onClose();
    } catch (err) {
      setError(getErrorMessage(err) || t('createMarket.errorGeneric', 'Could not create the market.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 text-white">
      <motion.div aria-hidden="true" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />
      <motion.div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="create-market-title" tabIndex={-1} initial={{ opacity: 0, y: 24, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 24, scale: 0.98 }} className="relative w-full max-w-xl bg-[#0D0D0E] border border-[#27272A] rounded-xl shadow-2xl overflow-hidden">
        <div className="p-5 border-b border-[#1F1F23] flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded bg-[#00FFD1]/10 border border-[#00FFD1]/20 text-[#00FFD1] flex items-center justify-center">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 id="create-market-title" className="text-sm font-black uppercase tracking-widest">{t('createMarket.title', 'Create Market')}</h2>
              <p className="text-[10px] text-[#71717A] uppercase tracking-widest">{t('createMarket.subtitle', 'Admin only + wallet signature')}</p>
            </div>
          </div>
          <button type="button" aria-label={t('createMarket.closeModal', 'Close modal')} onClick={onClose} className="p-2 text-[#71717A] hover:text-white"><X className="w-5 h-5" /></button>
        </div>

        <div className="p-6 space-y-4">
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('createMarket.titlePlaceholder', 'Event title')} className="w-full bg-[#18181B] border border-[#27272A] rounded p-3 text-sm outline-none focus:border-[#00FFD1]" />
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t('createMarket.descriptionPlaceholder', 'Settlement rules')} rows={3} className="w-full bg-[#18181B] border border-[#27272A] rounded p-3 text-sm outline-none focus:border-[#00FFD1] resize-none" />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input value={category} onChange={(e) => setCategory(e.target.value)} placeholder={t('createMarket.categoryPlaceholder', 'Category')} className="bg-[#18181B] border border-[#27272A] rounded p-3 text-sm outline-none focus:border-[#00FFD1]" />
            <div className="bg-[#18181B] border border-[#27272A] rounded p-3 text-xs text-[#A1A1AA] flex items-center">
              {t('createMarket.manualResolution', 'Resolved manually by both admin wallets, from “Administration”')}
            </div>
          </div>
          <label className="block text-[10px] text-[#71717A] uppercase font-bold tracking-widest">
            {t('createMarket.cutoff', 'Cut-off')}
            <input type="datetime-local" value={cutoffLocal} onChange={(e) => setCutoffLocal(e.target.value)} className="mt-2 w-full bg-[#18181B] border border-[#27272A] rounded p-3 text-sm text-white outline-none focus:border-[#00FFD1]" />
            <p className="mt-1 normal-case font-normal tracking-normal text-[10px] text-[#A1A1AA]">
              {t('createMarket.cutoffHelp', 'Bets close at this time; from then on the admins can resolve it.')}
            </p>
            {!cutoffLocal && (
              <p className="mt-1 normal-case font-normal tracking-normal text-[10px] text-yellow-400/80">
                {t('createMarket.cutoffDefaultWarning', 'Sin fecha, caduca en 24h: {{date}}', { date: new Date(Date.now() + 24 * 60 * 60 * 1000).toLocaleString() })}
              </p>
            )}
          </label>
          <div className="grid grid-cols-2 gap-3">
            <select value={currency} onChange={(e) => setCurrency(e.target.value as 'SOL' | 'LYNX')} className="bg-[#18181B] border border-[#27272A] rounded p-3 text-sm outline-none focus:border-[#00FFD1]">
              <option value="SOL">SOL</option>
              <option value="LYNX">LYNX</option>
            </select>
            <button onClick={() => setIsTernary((v) => !v)} className="bg-[#18181B] border border-[#27272A] rounded p-3 text-sm font-bold uppercase tracking-widest hover:border-[#00FFD1]">
              {isTernary ? t('createMarket.ternary', 'Ternary A/B/Draw') : t('createMarket.binary', 'Binary Yes/No')}
            </button>
          </div>
          {error && <div className="text-red-400 text-xs font-mono bg-red-400/10 border border-red-400/20 rounded p-3">{error}</div>}
          <button onClick={submit} disabled={isSubmitting} className="w-full py-4 rounded bg-[#00FFD1] text-black font-black uppercase tracking-widest text-xs flex items-center justify-center gap-2 disabled:opacity-60">
            {isSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
            {t('createMarket.submit', 'Sign and Register Market')}
          </button>
        </div>
      </motion.div>
    </div>
  );
}
