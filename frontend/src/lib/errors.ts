import i18next from 'i18next';

/**
 * Narrow an unknown thrown value to a human-readable message.
 *
 * Lets catch blocks use the (safe) implicit `unknown` instead of `catch (e)`
 * while keeping the existing "err.message with fallback" UX. Handles the three
 * shapes actually thrown in this app: Error instances, plain strings, and
 * object payloads carrying a string `message` (e.g. parsed API error bodies).
 */
export function getErrorMessage(err: unknown): string | undefined {
  if (err instanceof Error) return translateKnown(err.message);
  if (typeof err === 'string') return translateKnown(err);
  if (
    err &&
    typeof err === 'object' &&
    'message' in err &&
    typeof (err as { message?: unknown }).message === 'string'
  ) {
    return translateKnown((err as { message: string }).message);
  }
  return undefined;
}

// The backend answers some errors with fixed English strings. Translate the
// ones a user can actually run into so they show up in the UI language. Uses
// the global i18next instance (initialised in src/i18n.ts) rather than
// importing that module, so components under test that mock react-i18next keep
// working; if i18next is not initialised the text is returned untouched.
const KNOWN_BACKEND_MESSAGES: Record<string, string> = {
  'Too many requests. Try again later.': 'errors.tooManyRequests',
};

export type ConnectionProblem = { key: string; fallback: string };

/**
 * Connection failures, explained instead of shown raw.
 *
 * web3.js wraps them as e.g. "failed to get recent blockhash: TypeError: Failed
 * to fetch" when the Solana node does not answer (the public devnet node drops
 * connections or rate-limits often). A bare "Failed to fetch" with no Solana call
 * in it means our own backend could not be reached. Both used to surface as
 * English jargon in the error toast.
 */
export function describeConnectionProblem(message: string): ConnectionProblem | null {
  const talksToSolana = /blockhash|failed to (get|send|simulate|confirm)|signature|rpc/i.test(message);
  if (talksToSolana && /\b429\b|too many requests/i.test(message)) {
    return { key: 'errors.solanaBusy', fallback: 'The Solana network is busy right now. Try again in a minute.' };
  }
  const isNetwork = /failed to fetch|fetch failed|networkerror|network request failed|load failed|err_connection|econnrefused|etimedout|socket hang up/i.test(message);
  if (!isNetwork) return null;
  return talksToSolana
    ? { key: 'errors.solanaUnreachable', fallback: 'Cannot reach the Solana network right now. Try again in a few minutes.' }
    : { key: 'errors.serverUnreachable', fallback: 'Cannot reach the LYNX server. Check your connection and try again.' };
}

// Exposure-limit refusals from the program (error.rs: 6059…6061), as the wallet
// reports them ("custom program error: 0x17ab"). The limits are decided by the
// admins (launch decision 4.3) and enforced on-chain.
const LIMIT_ERRORS: Record<string, ConnectionProblem> = {
  '0x17ab': { key: 'errors.userLimit', fallback: 'This would go over the maximum a single wallet can have in one bet or duel.' },
  '0x17ac': { key: 'errors.marketLimit', fallback: 'This market has reached its maximum pool. Try a smaller amount.' },
  '0x17ad': { key: 'errors.tvlLimit', fallback: 'The platform has reached its maximum amount at stake. Try again later or with a smaller amount.' },
};

export function describeLimitError(message: string): ConnectionProblem | null {
  const code = /custom program error: (0x[0-9a-f]+)/i.exec(message)?.[1]?.toLowerCase();
  return code ? LIMIT_ERRORS[code] ?? null : null;
}

function translateKnown(message: string): string {
  const problem = describeConnectionProblem(message) ?? describeLimitError(message);
  const key = problem?.key ?? KNOWN_BACKEND_MESSAGES[message];
  if (!key) return message;
  const fallback = problem?.fallback ?? message;
  if (!i18next.isInitialized) return fallback;
  return String(i18next.t(key, { defaultValue: fallback }));
}
