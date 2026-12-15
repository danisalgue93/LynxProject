import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AuthModal } from '@/src/components/auth/AuthModal';

// ── external dependency mocks ────────────────────────────────────────────────

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallback: string) => fallback,
  }),
}));

vi.mock('@solana/wallet-adapter-react-ui', () => ({
  useWalletModal: () => ({ setVisible: vi.fn() }),
}));

// Mutable so a test can simulate an already-connected wallet; reset to
// "disconnected" before every test.
const walletMock = vi.hoisted(() => ({
  state: { connected: false, publicKey: null, signMessage: undefined } as {
    connected: boolean;
    publicKey: { toBase58: () => string } | null;
    signMessage: ((message: Uint8Array) => Promise<Uint8Array>) | undefined;
  },
}));
const authMock = vi.hoisted(() => ({ loginWithWallet: vi.fn() }));

vi.mock('@solana/wallet-adapter-react', () => ({
  useWallet: () => walletMock.state,
}));

vi.mock('@/src/context/AuthContext', () => ({
  useAuth: () => ({
    loginWithWallet: authMock.loginWithWallet,
  }),
}));

// ── helpers ──────────────────────────────────────────────────────────────────

const baseProps = {
  isOpen: true,
  onClose: vi.fn(),
};

// ── tests ────────────────────────────────────────────────────────────────────

describe('AuthModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    walletMock.state = { connected: false, publicKey: null, signMessage: undefined };
    authMock.loginWithWallet.mockResolvedValue(undefined);
  });

  it('renders nothing when isOpen is false', () => {
    const { container } = render(<AuthModal {...baseProps} isOpen={false} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders the "Sign in" heading', () => {
    render(<AuthModal {...baseProps} />);
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('calls onClose when the close button is clicked', () => {
    const onClose = vi.fn();
    render(<AuthModal {...baseProps} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('shows the wallet sign-in button', () => {
    render(<AuthModal {...baseProps} />);
    expect(screen.getByText('Sign in with wallet')).toBeInTheDocument();
  });

  // Since 2026-12-14 the only way in is a wallet: no email, password,
  // account creation or password recovery anywhere in the modal.
  it('offers no email or password sign-in', () => {
    render(<AuthModal {...baseProps} />);
    expect(screen.queryByPlaceholderText('Email')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Password')).not.toBeInTheDocument();
    expect(screen.queryByText('Create account')).not.toBeInTheDocument();
    expect(screen.queryByText('Forgot password?')).not.toBeInTheDocument();
  });

  it('opens the wallet picker when no wallet is connected', () => {
    render(<AuthModal {...baseProps} />);
    fireEvent.click(screen.getByText('Sign in with wallet'));
    expect(authMock.loginWithWallet).not.toHaveBeenCalled();
  });

  // Regression: with the wallet already connected, one click used to trigger
  // both the button handler and the "sign once connected" effect — two
  // signature prompts in the wallet and two /auth/wallet-login calls.
  it('asks the wallet to sign only once when it is already connected', async () => {
    const signMessage = vi.fn().mockResolvedValue(new Uint8Array(64));
    walletMock.state = {
      connected: true,
      publicKey: { toBase58: () => 'So11111111111111111111111111111111111111112' },
      signMessage,
    };
    render(<AuthModal {...baseProps} />);
    fireEvent.click(screen.getByText('Sign in with wallet'));

    await waitFor(() => expect(authMock.loginWithWallet).toHaveBeenCalled());
    // Give any effect scheduled by the click a chance to run before counting.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(signMessage).toHaveBeenCalledTimes(1);
    expect(authMock.loginWithWallet).toHaveBeenCalledTimes(1);
  });
});
