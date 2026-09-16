import { describe, it, expect } from 'vitest';
import { toOnChainDuelType, rivalOutcomeForDuel } from '@/src/lib/lynxProgram';

// The create-duel modal sends '1v1' / '1v1vP'. The mapping used to recognise
// only 'protocol' / 'OneVOneVProtocol', so every three-way duel was created
// on-chain as a plain OneVOne.
describe('toOnChainDuelType', () => {
  it('maps the modal\'s 1v1vP to the three-way on-chain duel', () => {
    expect(toOnChainDuelType('1v1vP')).toBe('OneVOneVProtocol');
  });

  it('keeps the older aliases working', () => {
    expect(toOnChainDuelType('protocol')).toBe('OneVOneVProtocol');
    expect(toOnChainDuelType('OneVOneVProtocol')).toBe('OneVOneVProtocol');
  });

  it('treats 1v1, anything else and a missing type as a plain duel', () => {
    expect(toOnChainDuelType('1v1')).toBe('OneVOne');
    expect(toOnChainDuelType('otro')).toBe('OneVOne');
    expect(toOnChainDuelType(undefined)).toBe('OneVOne');
  });
});

// The duel card accepts a plain 1v1 with no side (only one is possible). The
// on-chain accept used to require an explicit side, so every such accept fell
// back to the backend's off-chain store and failed with "Duel not found".
describe('rivalOutcomeForDuel', () => {
  it('gives the rival the opposite side in a plain 1v1', () => {
    expect(rivalOutcomeForDuel('Yes', 'OneVOne')).toBe('No');
    expect(rivalOutcomeForDuel('No', 'OneVOne')).toBe('Yes');
    expect(rivalOutcomeForDuel('Yes', undefined)).toBe('No');
  });

  it('asks for a choice in a three-way duel', () => {
    expect(rivalOutcomeForDuel('Yes', 'OneVOneVProtocol')).toBeNull();
  });

  it('respects the side the rival chose', () => {
    expect(rivalOutcomeForDuel('Yes', 'OneVOneVProtocol', 'Draw')).toBe('Draw');
    expect(rivalOutcomeForDuel('Draw', 'OneVOne', 'No')).toBe('No');
  });

  it('has no automatic side when the creator took the draw', () => {
    expect(rivalOutcomeForDuel('Draw', 'OneVOne')).toBeNull();
  });
});
