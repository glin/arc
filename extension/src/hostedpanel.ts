import type { AgentSession, HostOptions, SessionState } from './agenthost';
import { runningKey } from './composerview';
import type { HostedSessionObservation } from './sessionreads';

// The panel calls that the agent children of one window reach.
export interface HostedPanel {
  setRunning(keys: readonly string[], hosted: readonly HostedSessionObservation[]): void;
  setExited(keys: readonly string[], hosted: readonly HostedSessionObservation[]): void;
  noteHostedStop(state: SessionState, exited: Promise<void>): void;
}

// The agent host reads that a publication needs.
export interface HostedChildren {
  states(): SessionState[];
  get(key: string): AgentSession | null;
}

export interface HostedPanelLink {
  // Publishes every hosted child with a session id to the panel, with one token for each child instance.
  publish(host: HostedChildren): void;
  // Passes each busy child that host disposal closes to the panel, which saves a stop record for it.
  onBusyStop: NonNullable<HostOptions['onBusyStop']>;
}

// Connects the agent children of one window to its panel.
export function hostedPanelLink(panel: HostedPanel): HostedPanelLink {
  const tokens = new WeakMap<AgentSession, number>();
  let next = 1;
  return {
    publish(host) {
      const observations = new Map<string, HostedSessionObservation>();
      for (const state of host.states()) {
        const instance = host.get(state.key);
        const current = instance?.state();
        if (!instance || current?.agent !== state.agent || current.sessionId !== state.sessionId) continue;
        let token = tokens.get(instance);
        if (token === undefined) {
          token = next++;
          tokens.set(instance, token);
        }
        if (!state.sessionId) continue;
        const key = runningKey(state.agent, state.sessionId);
        const held = observations.get(key);
        if (!held || (held.exited && (!state.exited || token > held.token))) {
          observations.set(key, {
            key,
            token,
            busy: state.busy,
            exited: state.exited,
            ...(state.modelChangeWaiting ? { modelChangeWaiting: true } : {}),
            ...(state.effortCacheRebuild ? { effortCacheRebuild: state.effortCacheRebuild } : {}),
            ...(state.backgroundAgents ? { backgroundAgents: true } : {}),
          });
        }
      }
      const hosted = [...observations.values()];
      panel.setRunning(
        hosted.filter((one) => one.busy && !one.exited).map((one) => one.key),
        hosted,
      );
      panel.setExited(
        hosted.filter((one) => one.exited).map((one) => one.key),
        hosted,
      );
    },
    onBusyStop: (state, exited) => panel.noteHostedStop(state, exited),
  };
}
