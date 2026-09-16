import { describe, it, expect } from 'vitest';
import i18n from '@/src/i18n';
import { getErrorMessage } from '@/src/lib/errors';

// The backend's rate-limit reply is a fixed English string; it reached the
// login modal verbatim, so Spanish users saw "Too many requests. Try again later."
describe('getErrorMessage', () => {
  it('translates the backend rate-limit message into the UI language', async () => {
    await i18n.changeLanguage('es');
    expect(getErrorMessage(new Error('Too many requests. Try again later.'))).toBe(
      'Demasiados intentos seguidos. Espera unos minutos y vuelve a probar.'
    );
  });

  it('leaves any other message untouched', () => {
    expect(getErrorMessage(new Error('Otro error cualquiera'))).toBe('Otro error cualquiera');
    expect(getErrorMessage('texto suelto')).toBe('texto suelto');
    expect(getErrorMessage(42)).toBeUndefined();
  });
});
