// Reports turns and background tasks as Claude Code does. While a background subagent is open, the child reports idle
// after a turn only when its launch environment sets CLAUDE_CODE_BG_TASKS_REPORT_RUNNING to 0.
export function claudeBackgroundReports(say: (record: object) => void, env: () => Record<string, string | undefined>) {
  let tasks: string[] = [];
  let turnEnded = false;
  let results = 0;
  const state = (value: 'idle' | 'running') => say({ type: 'system', subtype: 'session_state_changed', state: value });
  const reportIdle = () => {
    if (!turnEnded || (tasks.includes('local_agent') && env().CLAUDE_CODE_BG_TASKS_REPORT_RUNNING !== '0')) return;
    turnEnded = false;
    state('idle');
  };
  return {
    running: () => state('running'),
    // Sends the complete list of open background tasks by type.
    list(...types: ('local_agent' | 'local_bash')[]) {
      tasks = types;
      say({
        type: 'system',
        subtype: 'background_tasks_changed',
        tasks: types.map((task_type, index) => ({ task_id: `task-${index}`, task_type, description: 'Work' })),
      });
      reportIdle();
    },
    endTurn(result: object = {}) {
      say({
        type: 'result',
        subtype: 'success',
        is_error: false,
        terminal_reason: 'completed',
        result: 'done',
        num_turns: 1,
        uuid: `result-${results}`,
        result_index: results++,
        ...result,
      });
      turnEnded = true;
      reportIdle();
    },
  };
}
