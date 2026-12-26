import type { CopilotMode } from '@pairux/meeting-copilot/types';
import type { CopilotKeys } from './account';

/**
 * Free self-hosted models first; the c0mpute network or the owner's own keys as
 * the fallback or, by the owner's choice, the override (plans/MEETING-COPILOT.md §4).
 *
 *   local:     our self-hosted open-source model (free)
 *   own:       the owner's own key (BYOK, never charged by us)
 *   c0mpute:   larger open models on the c0mpute network (free). We hold no paid
 *              provider keys: nothing here ever calls OpenAI or Claude for us.
 */
export type ProviderStep =
  | { kind: 'local' }
  | { kind: 'own'; provider: 'anthropic' | 'openai' | 'elevenlabs' }
  | { kind: 'c0mpute' };

export interface ProviderContext {
  userId: string;
  sessionId: string;
  mode: CopilotMode;
  keys: CopilotKeys;
  /**
   * The owner has own keys saved but they are not unlocked for this meeting:
   * self-hosted models only, never the network in their place.
   */
  keysLocked?: boolean;
  admin: boolean;
}

/** The order to try providers in for one capability. */
export function providerChain(
  mode: CopilotMode,
  options: {
    /** Is the free self-hosted model configured? */
    local: boolean;
    /** The owner's own keys usable for this capability, in preference order. */
    own: ('anthropic' | 'openai' | 'elevenlabs')[];
    /** Can the c0mpute network do this, and is it configured? */
    c0mpute: boolean;
  }
): ProviderStep[] {
  const local: ProviderStep[] = options.local ? [{ kind: 'local' }] : [];
  const own: ProviderStep[] = options.own.map((provider) => ({ kind: 'own', provider }));
  const network: ProviderStep[] = options.c0mpute ? [{ kind: 'c0mpute' }] : [];
  switch (mode) {
    case 'free':
      return local;
    case 'byok':
      return [...own, ...local];
    case 'cloud':
      return [...own, ...network, ...local];
    case 'auto':
      return [...local, ...own, ...network];
  }
}

/** A provider's cooldown key: shared for ours, per owner for their own keys. */
export const stepKey = (step: ProviderStep, userId: string): string =>
  step.kind === 'own' ? `own:${step.provider}:${userId}` : step.kind;

/** How a provider is named to the owner. */
export function stepLabel(step: ProviderStep, detail: string): string {
  if (step.kind === 'local') return `${detail} (free, self-hosted)`;
  if (step.kind === 'own') return `${detail} (your key)`;
  return `${detail} (free, c0mpute)`;
}

/**
 * A provider that failed is skipped for a while, so a dead local model does not
 * add its timeout to every phrase. Keyed per provider (and per owner for keys).
 */
export class Cooldowns {
  private readonly until = new Map<string, number>();
  constructor(private readonly now: () => number = Date.now) {}
  down(key: string): boolean {
    const until = this.until.get(key);
    if (until === undefined) return false;
    if (until <= this.now()) {
      this.until.delete(key);
      return false;
    }
    return true;
  }
  fail(key: string, ms = 60_000): void {
    this.until.set(key, this.now() + ms);
  }
  ok(key: string): void {
    this.until.delete(key);
  }
}

/** Configured base URL of an OpenAI-compatible endpoint, or null when turned off. */
export function endpoint(value: string | undefined, fallback: string): string | null {
  const url = (value ?? fallback).trim();
  if (!url || url === 'off') return null;
  return url.replace(/\/+$/, '');
}
