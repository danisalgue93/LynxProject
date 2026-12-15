// Los fallos de conexión se explican en vez de enseñar el texto técnico en inglés.
import { describe, expect, it } from 'vitest';
import { describeConnectionProblem, describeLimitError, getErrorMessage } from './errors';

describe('describeConnectionProblem', () => {
  it('recognises the Solana node not answering (the duel-accept error)', () => {
    expect(describeConnectionProblem('failed to get recent blockhash: TypeError: Failed to fetch')?.key)
      .toBe('errors.solanaUnreachable');
    expect(describeConnectionProblem('failed to get info about account X: TypeError: fetch failed')?.key)
      .toBe('errors.solanaUnreachable');
  });

  it('tells a busy Solana node apart from an unreachable one', () => {
    expect(describeConnectionProblem('failed to get recent blockhash: 429 Too Many Requests')?.key)
      .toBe('errors.solanaBusy');
  });

  it('a bare network failure means our own server could not be reached', () => {
    expect(describeConnectionProblem('TypeError: Failed to fetch')?.key).toBe('errors.serverUnreachable');
  });

  it('leaves every other message alone', () => {
    expect(describeConnectionProblem('Duel not found')).toBeNull();
    expect(getErrorMessage(new Error('Duel not found'))).toBe('Duel not found');
  });

  it('never shows the raw connection text, even before translations load', () => {
    expect(getErrorMessage(new Error('failed to get recent blockhash: TypeError: Failed to fetch')))
      .not.toMatch(/blockhash|TypeError/);
    expect(getErrorMessage('failed to get recent blockhash: TypeError: Failed to fetch'))
      .not.toMatch(/blockhash|TypeError/);
  });
});

describe('describeLimitError', () => {
  it('explains the three exposure-limit refusals of the program', () => {
    expect(describeLimitError('Transaction simulation failed: custom program error: 0x17ab')?.key).toBe('errors.userLimit');
    expect(describeLimitError('custom program error: 0x17AC')?.key).toBe('errors.marketLimit');
    expect(describeLimitError('custom program error: 0x17ad')?.key).toBe('errors.tvlLimit');
  });

  it('leaves any other program error alone', () => {
    expect(describeLimitError('custom program error: 0x1773')).toBeNull();
    expect(describeLimitError('User rejected the request')).toBeNull();
  });
});
