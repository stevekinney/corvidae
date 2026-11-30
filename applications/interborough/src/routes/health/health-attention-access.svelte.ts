import type { QueryClient } from '@tanstack/svelte-query';

/**
 * The permission state for Health's shared attention query. A Health tab can remount while the
 * query cache retains its last successful result, so a refusal belongs to the Health feature, not
 * to one tab's component instance. Only a later authorized result releases this latch.
 */
class HealthAttentionAccess {
  denied = $state(false);
  #scope: string | undefined;

  observe(scope: string, forbidden: boolean, succeeded: boolean): void {
    if (scope !== this.#scope) {
      this.#scope = scope;
      this.denied = false;
    }
    if (forbidden) this.denied = true;
    else if (this.denied && succeeded) this.denied = false;
  }
}

const accessByQueryClient = new WeakMap<QueryClient, HealthAttentionAccess>();

/** The attention permission latch for one application's query cache. */
export function healthAttentionAccess(queryClient: QueryClient): HealthAttentionAccess {
  const existing = accessByQueryClient.get(queryClient);
  if (existing !== undefined) return existing;
  const access = new HealthAttentionAccess();
  accessByQueryClient.set(queryClient, access);
  return access;
}
