import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { Market } from '@/src/types';
import { CreateDuelModal } from '@/src/components/duels/CreateDuelModal';

// ── external dependency mocks ────────────────────────────────────────────────

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallback: string) => fallback,
  }),
}));

// Stable references: fetchMarkets is an effect dependency in the modal, so a
// fresh vi.fn() per render would re-run the effect forever.
const programMock = vi.hoisted(() => ({ fetchMarkets: vi.fn(), markets: [] as unknown[] }));
vi.mock('@/src/hooks/useProgram', () => ({
  useProgram: () => ({ fetchMarkets: programMock.fetchMarkets, isLoading: false }),
}));

vi.mock('@/src/hooks/useBlockchainTransaction', () => ({
  useBlockchainTransaction: () => ({
    executeTransaction: async (fn: () => Promise<string>) => fn(),
  }),
}));

// motion/react animates with exit transitions that keep old steps mounted in
// jsdom; render its elements as plain divs so each step replaces the last.
vi.mock('motion/react', async () => {
  const React = await import('react');
  const Plain = React.forwardRef<HTMLDivElement, Record<string, unknown>>(
    ({ initial: _i, animate: _a, exit: _e, transition: _t, ...rest }, ref) =>
      React.createElement('div', { ref, ...rest })
  );
  return {
    motion: new Proxy({}, { get: () => Plain }),
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  };
});

// ── fixtures ─────────────────────────────────────────────────────────────────

const CUTOFF_MS = Date.parse('2030-01-01T12:00:00Z');

const binaryMarket = {
  id: 'market-binario',
  title: 'Madrid o Barsa',
  category: 'Deportes',
  status: 'ACTIVE',
  isTernary: false,
  currency: 'SOL',
  onChainMarket: 'GXc1tf5ZLQovAio3w2HqMzaVrwfWhKJgh7HXXUQt3NK',
  cutoffAt: CUTOFF_MS,
} as unknown as Market;

const ternaryMarket = {
  id: 'market-ternario',
  title: 'Final: A, B o empate',
  category: 'Deportes',
  status: 'ACTIVE',
  isTernary: true,
  currency: 'SOL',
  onChainMarket: '6RHig9L4Fgxq6tYkgtoF7SVk9ACVXhGLqrNytdYXfWpQ',
  cutoffAt: CUTOFF_MS,
} as unknown as Market;

async function createDuelThroughModal(onSubmit: ReturnType<typeof vi.fn>, marketTitle: string) {
  render(<CreateDuelModal onClose={vi.fn()} onSubmit={onSubmit} />);
  fireEvent.click(await screen.findByText(marketTitle));
  // First side button: "YES WINNER" on binary markets, "OPT A" on ternary ones.
  fireEvent.click(screen.getByText(/YES WINNER|OPT A/));
  fireEvent.click(screen.getByText('Confirm Side'));
  fireEvent.click(screen.getByText('Deploy to Chain'));
  await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
  return onSubmit.mock.calls[0][0];
}

// ── tests ────────────────────────────────────────────────────────────────────

describe('CreateDuelModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    programMock.fetchMarkets.mockResolvedValue([binaryMarket, ternaryMarket]);
  });

  // Regression: the modal submitted only marketId, and the pages attached the
  // on-chain address of whatever market was open in THEIR detail view — none
  // when opened from the duels section — so the duel silently fell back to the
  // off-chain path (and to /api/ledger/approve).
  it('sends the on-chain address of the market chosen in the modal', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const sent = await createDuelThroughModal(onSubmit, 'Madrid o Barsa');
    expect(sent).toMatchObject({
      marketId: 'market-binario',
      onChainMarket: 'GXc1tf5ZLQovAio3w2HqMzaVrwfWhKJgh7HXXUQt3NK',
      side: 'YES',
      currency: 'SOL',
      type: '1v1',
    });
  });

  // create_duel requires expires_ts <= the parent market's cutoff_ts. The old
  // default (+7 days) made every duel on a market closing sooner fail on-chain.
  it('makes the duel expire no later than the market cutoff', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const sent = await createDuelThroughModal(onSubmit, 'Madrid o Barsa');
    expect(sent.expiresTs).toBeDefined();
    expect(sent.expiresTs).toBeLessThanOrEqual(Math.floor(CUTOFF_MS / 1000));
  });

  it('marks a duel on a ternary market as 1v1vP', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<CreateDuelModal onClose={vi.fn()} onSubmit={onSubmit} />);
    fireEvent.click(screen.getByText('1v1vP Duel'));
    fireEvent.click(await screen.findByText('Final: A, B o empate'));
    fireEvent.click(screen.getByText('OPT A'));
    fireEvent.click(screen.getByText('Confirm Side'));
    fireEvent.click(screen.getByText('Deploy to Chain'));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      marketId: 'market-ternario',
      onChainMarket: '6RHig9L4Fgxq6tYkgtoF7SVk9ACVXhGLqrNytdYXfWpQ',
      type: '1v1vP',
    });
  });
});
