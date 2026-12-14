export type TurnStatus = 'done' | 'failed' | 'interrupted' | 'running' | 'stopped';

interface TurnStatusInput {
  error: boolean | string | null;
  finished: boolean;
  interrupted: boolean;
  endedAt: number;
  processEndedAt?: number;
}

// Maximum silence before an unfinished newest turn reads stopped.
// A later record restores running status if no terminal outcome exists.
export const TURN_QUIET_MS = 60 * 60 * 1000;

export function statusOf(turn: TurnStatusInput, isLatest: boolean, now: number = Date.now()): TurnStatus {
  if (turn.error) {
    return 'failed';
  }
  if (turn.finished) {
    return 'done';
  }
  if (turn.interrupted) {
    return 'interrupted';
  }
  if (turn.processEndedAt !== undefined) {
    return 'stopped';
  }
  if (!isLatest) {
    return 'stopped';
  }
  // An unreadable end timestamp retains running status instead of expiring against time zero.
  return turn.endedAt <= 0 || now - turn.endedAt <= TURN_QUIET_MS ? 'running' : 'stopped';
}

export function turnDelegationText(turn: { delegation?: { text: string } }): string {
  return turn.delegation?.text || '';
}
