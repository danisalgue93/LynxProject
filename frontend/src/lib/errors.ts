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

function translateKnown(message: string): string {
  const key = KNOWN_BACKEND_MESSAGES[message];
  if (!key || !i18next.isInitialized) return message;
  return String(i18next.t(key, { defaultValue: message }));
}
