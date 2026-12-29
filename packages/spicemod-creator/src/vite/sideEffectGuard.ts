import { AsyncLocalStorage } from "node:async_hooks";

const sideEffectStorage = new AsyncLocalStorage<{ disabled: boolean }>();

/**
 * Executes `fn` with Spicetify copy/apply side effects disabled for the async call tree
 * (used by `sc preview --build` so builds never overwrite installed artifacts before backup).
 */
export async function runWithoutSpicetifySideEffects<T>(fn: () => Promise<T>): Promise<T> {
  return sideEffectStorage.run({ disabled: true }, fn);
}

/**
 * Returns true when running inside `runWithoutSpicetifySideEffects`.
 */
export function isSpicetifySideEffectsDisabled(): boolean {
  return sideEffectStorage.getStore()?.disabled === true;
}
