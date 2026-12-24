import { obj, num, type Json } from './agentwire';

export interface OutputRate {
  output: number;
  milliseconds: number;
}

export const RESPONSE_RATE_LIMIT = 512;

// `request` times a Claude response from the recorded request send time to its last recorded content block.
// A Codex turn records no basis.
export type OutputRateBasis = 'request';

export function validRate(value: OutputRate): boolean {
  return (
    Number.isSafeInteger(value.output) &&
    value.output >= 0 &&
    Number.isFinite(value.milliseconds) &&
    value.milliseconds > 0
  );
}

function identity(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 ? value : null;
}

// Sums one source's measured turns. Interrupted and unmeasured turns add nothing. An invalid
// rate, a missing model, or a second model leaves the source without a measurement.
export function summedTurnRate(
  turns: readonly { interrupted: boolean; outputRate?: OutputRate; outputRateModel?: string }[],
): { outputRate: OutputRate; outputRateModel: string } | undefined {
  const outputRate = { output: 0, milliseconds: 0 };
  let outputRateModel: string | undefined;
  for (const turn of turns) {
    if (turn.interrupted || !turn.outputRate) continue;
    const model = turn.outputRateModel;
    if (!model || model.length > 512 || !validRate(turn.outputRate) || (outputRateModel && outputRateModel !== model))
      return undefined;
    outputRateModel = model;
    outputRate.output += turn.outputRate.output;
    outputRate.milliseconds += turn.outputRate.milliseconds;
  }
  return outputRateModel && outputRate.output > 0 && validRate(outputRate)
    ? { outputRate, outputRateModel }
    : undefined;
}

function tokensPerSecond(rate: OutputRate | undefined): number | null {
  if (!rate || !validRate(rate) || rate.output === 0) return null;
  const value = (rate.output * 1000) / rate.milliseconds;
  return Number.isFinite(value) ? value : null;
}

export function outputRateText(rate: OutputRate | undefined): string | null {
  const value = tokensPerSecond(rate);
  return value === null ? null : `${value.toFixed(1)} tok/s`;
}

// The figure's face, in whole tokens per second. A measured rate that rounds to zero reads `<1 tok/s`.
export function outputRateFigure(rate: OutputRate | undefined): string | null {
  const value = tokensPerSecond(rate);
  if (value === null) return null;
  const whole = Math.round(value);
  return whole > 0 ? `${whole} tok/s` : '<1 tok/s';
}

export interface CodexResponseClock {
  turnId: string | null;
  model: string | null;
  boundary: number | null;
  calls: string[];
  blocking: string[];
  seen: string[];
  rates: Array<OutputRate & { responseId: string; model?: string }>;
  contaminated: boolean;
}

export function emptyCodexResponseClock(): CodexResponseClock {
  return {
    turnId: null,
    model: null,
    boundary: null,
    calls: [],
    blocking: [],
    seen: [],
    rates: [],
    contaminated: false,
  };
}

export function reduceCodexResponseClock(
  state: CodexResponseClock,
  record: { kind: string; at: number; payload: Json },
  owner: { sessionId: string | null; turnId: string | null; model: string | null; eligible: boolean },
): OutputRate | null {
  const { kind, payload, at } = record;
  if (kind === 'task_started') {
    Object.assign(state, emptyCodexResponseClock(), { turnId: owner.turnId });
    return null;
  }
  if (!owner.eligible || !owner.turnId || state.turnId !== owner.turnId || !Number.isFinite(at) || at <= 0) {
    state.boundary = null;
    state.contaminated = true;
    return null;
  }
  if (kind === 'compacted' || kind === 'turn_aborted' || kind === 'task_complete') {
    if (kind === 'compacted')
      state.rates = state.rates.filter((rate) => rate.responseId !== payload.compaction_response_id);
    if (kind === 'turn_aborted') state.rates = [];
    state.boundary = null;
    state.calls = [];
    state.blocking = [];
    return null;
  }
  if (kind === 'user_message' || (kind === 'message' && payload.role === 'user')) state.contaminated = true;
  if (kind === 'function_call' || kind === 'custom_tool_call') {
    const id = identity(payload.call_id);
    if (!id || state.calls.includes(id) || state.blocking.includes(id) || state.calls.length >= 256)
      state.contaminated = true;
    else state.calls.push(id);
  }
  if (kind === 'function_call_output' || kind === 'custom_tool_call_output') {
    const id = identity(payload.call_id);
    if (id && state.blocking.includes(id)) {
      state.blocking = state.blocking.filter((call) => call !== id);
      if (state.boundary !== null) state.boundary = Math.max(state.boundary, at);
    } else if (id && state.calls.includes(id)) state.calls = state.calls.filter((call) => call !== id);
    else state.contaminated = true;
  }
  if (kind !== 'token_usage_record') return null;
  const id = identity(payload.response_id);
  if (id && state.seen.includes(id)) return null;
  const usage = obj(payload.usage);
  const output = num(usage?.output_tokens);
  const reasoning = num(usage?.reasoning_output_tokens);
  if (
    !id ||
    payload.thread_id !== owner.sessionId ||
    payload.turn_id !== owner.turnId ||
    !owner.model ||
    output === null ||
    !Number.isSafeInteger(output) ||
    output < 0 ||
    reasoning === null ||
    !Number.isSafeInteger(reasoning) ||
    reasoning < 0 ||
    reasoning > output
  ) {
    state.boundary = null;
    state.contaminated = true;
    return null;
  }
  if (state.boundary !== null && at <= state.boundary) {
    state.boundary = null;
    state.contaminated = true;
    return null;
  }
  const rate =
    state.boundary !== null && state.model === owner.model && !state.contaminated && !state.blocking.length
      ? { output, milliseconds: at - state.boundary }
      : null;
  state.boundary = at;
  state.model = owner.model;
  state.blocking = state.calls;
  state.calls = [];
  state.contaminated = false;
  state.seen.push(id);
  if (state.seen.length > RESPONSE_RATE_LIMIT) state.seen.shift();
  if (rate && validRate(rate)) {
    state.rates.push({ ...rate, responseId: id, ...(identity(owner.model) ? { model: owner.model } : {}) });
    if (state.rates.length > RESPONSE_RATE_LIMIT) state.rates.shift();
  }
  return rate && validRate(rate) ? rate : null;
}
