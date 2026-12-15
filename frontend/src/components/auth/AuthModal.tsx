import { getErrorMessage } from '@/src/lib/errors';
import React, { useEffect, useState, useRef } from "react";
import { X, Wallet, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { useWallet } from "@solana/wallet-adapter-react";
import { useAuth } from "@/src/context/AuthContext";
import { useFocusTrap } from "@/src/hooks/useFocusTrap";

// Since 2026-12-14 the only way in is the user's own wallet (Phantom, Solflare):
// LYNX never holds funds, and an email account had no wallet to sign with, so it
// could not bet. Signing the login message proves control of the wallet; it is
// not a transaction and moves no funds.
interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  onLoginSuccess?: () => void;
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = "";
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return window.btoa(binary);
}

export function AuthModal({ isOpen, onClose, onLoginSuccess }: AuthModalProps) {
  const { t } = useTranslation();
  const dialogRef = useFocusTrap<HTMLDivElement>(isOpen, onClose);
  const { setVisible } = useWalletModal();
  const { connected, publicKey, signMessage } = useWallet();
  const { loginWithWallet } = useAuth();

  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [walletLoginRequested, setWalletLoginRequested] = useState(false);
  const loginAttemptedRef = useRef(false);

  useEffect(() => {
    if (isOpen) {
      setError(null);
      setWalletLoginRequested(false);
      loginAttemptedRef.current = false;
    }
  }, [isOpen]);

  // Signs ONE login message, either right away (wallet already connected) or as
  // soon as the wallet picker connects one.
  const signIn = React.useCallback(async () => {
    if (!publicKey || !signMessage) {
      setError(t("auth.walletCannotSign", "This wallet cannot sign login messages."));
      return;
    }
    setIsSubmitting(true);
    setError(null);
    try {
      const message = JSON.stringify({
        app: "LYNX",
        action: "LYNX_LOGIN",
        wallet: publicKey.toBase58(),
        issuedAt: new Date().toISOString(),
      });
      const signatureBytes = await signMessage(new TextEncoder().encode(message));
      await loginWithWallet(publicKey.toBase58(), message, bytesToBase64(signatureBytes));
      onLoginSuccess?.();
      onClose();
    } catch (err) {
      setError(getErrorMessage(err) || t("auth.walletLoginFailed", "Wallet login failed"));
    } finally {
      setIsSubmitting(false);
      setWalletLoginRequested(false);
    }
  }, [loginWithWallet, onClose, onLoginSuccess, publicKey, signMessage, t]);

  useEffect(() => {
    if (!walletLoginRequested || !connected || !publicKey || !signMessage || !isOpen) return;
    if (loginAttemptedRef.current) return;
    loginAttemptedRef.current = true;
    void signIn();
  }, [connected, isOpen, publicKey, signIn, signMessage, walletLoginRequested]);

  if (!isOpen) return null;

  const handleWalletLogin = () => {
    setError(null);
    if (!connected) {
      // Not connected yet: open the wallet picker and let the effect above sign
      // once it connects (signing here as well would ask for two signatures).
      setWalletLoginRequested(true);
      setVisible(true);
      return;
    }
    void signIn();
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/65 backdrop-blur-sm">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-modal-title"
        tabIndex={-1}
        className="relative w-full max-w-md bg-[#0D0D0E] border border-[#1F1F23] rounded-xl shadow-2xl overflow-hidden"
      >
        <button
          type="button"
          aria-label={t("common.close", "Close")}
          onClick={onClose}
          className="absolute top-4 right-4 text-[#71717A] hover:text-white transition-colors"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="p-6 md:p-8">
          <div className="mb-6">
            <div className="w-12 h-12 mb-4 rounded-full bg-[#00FFD1]/10 border border-[#00FFD1]/30 flex items-center justify-center">
              <Wallet className="w-6 h-6 text-[#00FFD1]" />
            </div>
            <h2 id="auth-modal-title" className="text-xl md:text-2xl font-bold text-white mb-2">
              {t("auth.signIn", "Sign in")}
            </h2>
            <p className="text-xs text-[#A1A1AA]">
              {t("auth.walletOnlySubtitle", "Connect your Solana wallet (Phantom or Solflare) and sign a message to prove it is yours. Signing does not move any funds.")}
            </p>
          </div>

          {error && (
            <div className="mb-4 px-4 py-3 bg-red-950/40 border border-red-500/30 rounded text-xs text-red-200">
              {/* React escapes interpolated values, so {error} is safe from XSS. */}
              {error}
            </div>
          )}

          <button
            type="button"
            className="w-full flex items-center justify-center gap-3 bg-[#00FFD1] hover:bg-[#00E5BC] text-black py-3 px-4 rounded font-black text-sm transition-colors disabled:opacity-60"
            onClick={handleWalletLogin}
            disabled={isSubmitting}
          >
            {isSubmitting ? <Loader2 className="w-5 h-5 animate-spin" /> : <Wallet className="w-5 h-5" />}
            {t("auth.signInWithWallet", "Sign in with wallet")}
          </button>

          <p className="mt-5 text-center text-[11px] text-[#71717A]">
            {t("auth.noWalletHint", "No wallet yet? Install Phantom (phantom.app), create a wallet and come back. You can buy SOL by card from your portfolio.")}
          </p>
        </div>
      </div>
    </div>
  );
}
