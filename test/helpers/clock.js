import { setImmediate as nextTick } from "node:timers/promises";

/**
 * Replaces setTimeout and performance.now for one test. `advance` moves both
 * one millisecond at a time and lets pending promises settle in between.
 */
export function useFakeClock(t) {
  let now = 0;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(performance, "now", () => now);

  return {
    now: () => now,
    /** Moves the time without running timers, like a blocked event loop. */
    block(ms) {
      now += ms;
    },
    async advance(ms) {
      await nextTick();
      for (let step = 0; step < ms; step += 1) {
        now += 1;
        t.mock.timers.tick(1);
        await nextTick();
      }
    },
  };
}
