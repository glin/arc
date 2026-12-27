const itemTypes = new Set(['message', 'reasoning', 'configuration_update']);

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function contextNumber(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function retainedContextTokens(usage) {
  if (usage.input_tokens !== 0 || usage.output_tokens !== 0) return null;
  const counters = [usage.cached_input_tokens, usage.cache_write_input_tokens, usage.reasoning_output_tokens];
  if (!counters.every((count) => count === 0 || count === undefined)) return null;
  return contextNumber(usage.total_tokens) && usage.total_tokens > 0 ? usage.total_tokens : null;
}

export function estimateCodexContext(records, session) {
  let items = [];
  let model = '';
  let used = null;
  let capacity = null;
  let measured = false;
  let incomplete = false;
  let compacted = false;
  let signature = '';
  let basis = 'request';

  for (const record of records) {
    const payload = object(record?.payload);
    if (!payload) return null;
    if (record.type === 'session_meta') {
      if (payload.id !== session) return null;
    } else if (record.type === 'compacted') {
      if (!Array.isArray(payload.replacement_history) || !contextNumber(payload.window_number)) return null;
      if (!payload.replacement_history.every((item) => itemTypes.has(item?.type))) return null;
      items = [...payload.replacement_history];
      used = null;
      measured = false;
      incomplete = false;
      compacted = true;
      signature = '';
      const settings = object(object(payload.resume_metadata)?.previous_turn_settings);
      if (typeof settings?.model === 'string') model = settings.model;
    } else if (record.type === 'turn_context') {
      if (typeof payload.model !== 'string' || !payload.model) return null;
      if (model && model !== payload.model) measured = false;
      model = payload.model;
    } else if (record.type === 'response_item') {
      if (!itemTypes.has(payload.type)) return null;
      items.push(payload);
      const input =
        (payload.type === 'message' && payload.role !== 'assistant' && payload.role !== 'system') ||
        payload.type === 'configuration_update';
      if (input) measured = false;
      if (payload.type === 'configuration_update') incomplete = true;
    } else if (record.type === 'event_msg') {
      if (payload.type === 'thread_rolled_back') return null;
      if (payload.type !== 'token_count') continue;
      const info = object(payload.info);
      const usage = object(info?.last_token_usage);
      if (!usage) continue;
      if (
        !contextNumber(usage.input_tokens) ||
        !contextNumber(usage.output_tokens) ||
        !contextNumber(info.model_context_window) ||
        info.model_context_window === 0
      )
        return null;
      const total = usage.input_tokens + usage.output_tokens;
      const retained = compacted ? retainedContextTokens(usage) : null;
      if (usage.total_tokens !== undefined && retained === null && usage.total_tokens !== total) return null;
      const nextSignature = JSON.stringify([
        usage.input_tokens,
        usage.output_tokens,
        usage.cached_input_tokens ?? 0,
        usage.cache_write_input_tokens ?? 0,
        usage.reasoning_output_tokens ?? 0,
        usage.total_tokens ?? total,
      ]);
      if (nextSignature === signature) continue;
      signature = nextSignature;
      used = retained ?? total;
      basis = retained === null ? 'request' : 'retained-estimate';
      capacity = info.model_context_window;
      measured = true;
    } else {
      return null;
    }
  }

  if (!measured || incomplete || used === null || capacity === null || !model || !contextNumber(used)) return null;
  const tokens = new Map();
  for (const item of items) {
    if (item.type !== 'message' || item.role === 'system') continue;
    if (!['developer', 'user', 'assistant'].includes(item.role) || !Array.isArray(item.content)) return null;
    const name = item.role === 'developer' ? 'Instructions' : 'Messages';
    for (const part of item.content) {
      if (!object(part)) return null;
      if (part.type !== 'input_text' && part.type !== 'output_text') continue;
      if (typeof part.text !== 'string') return null;
      tokens.set(name, (tokens.get(name) ?? 0) + Math.ceil(Buffer.byteLength(part.text, 'utf8') / 4));
    }
  }

  const categories = [...tokens]
    .filter(([, count]) => count > 0)
    .map(([name, count]) => ({ key: name, name, tokens: count, relationship: 'used' }));
  if (!categories.length) return null;
  const attributed = categories.reduce((sum, row) => sum + row.tokens, 0);
  if (used > attributed) {
    categories.push({
      key: 'unattributed',
      name: 'Unattributed context',
      tokens: used - attributed,
      relationship: 'used',
    });
  }
  return { kind: 'codex-retained-context', session, model, used, capacity, basis, categories };
}
