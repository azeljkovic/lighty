import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import process from "node:process";
import { describe, it } from "node:test";
import { setImmediate as nextTick } from "node:timers/promises";
import { bodyContains, eventually } from "../../dist/index.js";
import { useFakeClock } from "../helpers/clock.js";

/** Records how a promise settles without leaving a rejection unhandled. */
function track(promise) {
  const outcome = { state: "pending" };
  promise.then(
    (value) => Object.assign(outcome, { state: "fulfilled", value }),
    (error) => Object.assign(outcome, { state: "rejected", error }),
  );
  return outcome;
}

function assertTimedOut(outcome) {
  assert.equal(outcome.state, "rejected");
  assert.ok(outcome.error instanceof assert.AssertionError);
  assert.equal(outcome.error.operator, "eventually");
  return outcome.error;
}

describe("eventually", () => {
  it("attempts immediately and returns the first successful value", async (t) => {
    const clock = useFakeClock(t);
    const value = { id: 1 };
    let calls = 0;

    const outcome = track(
      eventually(
        () => {
          calls += 1;
          return value;
        },
        { timeoutMs: 1_000 },
      ),
    );
    await clock.advance(0);

    assert.equal(outcome.state, "fulfilled");
    assert.equal(outcome.value, value);
    await clock.advance(2_000);
    assert.equal(calls, 1);
  });

  it("retries failed assertions every 100 ms by default", async (t) => {
    const clock = useFakeClock(t);
    const attemptedAt = [];

    const outcome = track(
      eventually(
        async () => {
          attemptedAt.push(clock.now());
          assert.equal(attemptedAt.length, 3);
          return "done";
        },
        { timeoutMs: 1_000 },
      ),
    );
    await clock.advance(2_000);

    assert.deepEqual(outcome, { state: "fulfilled", value: "done" });
    assert.deepEqual(attemptedAt, [0, 100, 200]);
  });

  it("waits for an attempt to finish before starting the interval", async (t) => {
    const clock = useFakeClock(t);
    const attemptedAt = [];
    let active = 0;

    const outcome = track(
      eventually(
        async () => {
          attemptedAt.push(clock.now());
          active += 1;
          assert.ok(active === 1);
          await new Promise((resolve) => setTimeout(resolve, 30));
          active -= 1;
          assert.equal(attemptedAt.length, 3);
        },
        { timeoutMs: 1_000, intervalMs: 10 },
      ),
    );
    await clock.advance(200);

    assert.equal(outcome.state, "fulfilled");
    assert.deepEqual(attemptedAt, [0, 40, 80]);
  });

  it("times out while waiting and reports the last assertion", async (t) => {
    const clock = useFakeClock(t);
    const failures = [];

    const outcome = track(
      eventually(
        () => {
          try {
            bodyContains({ attempt: failures.length }, { attempt: "done" });
          } catch (error) {
            failures.push(error);
            throw error;
          }
        },
        { timeoutMs: 250, intervalMs: 100 },
      ),
    );
    await clock.advance(249);
    assert.equal(outcome.state, "pending");
    await clock.advance(1);

    const error = assertTimedOut(outcome);
    assert.equal(
      error.message,
      [
        "eventually",
        "No attempt succeeded within 250 ms; made 3 attempts in 250 ms",
        "Last failed assertion:",
        "bodyContains",
        "Response body did not contain the expected partial body",
        "$.attempt expected 'done', received 2",
      ].join("\n"),
    );
    assert.equal(error.cause, failures[2]);

    await clock.advance(1_000);
    assert.equal(failures.length, 3);
  });

  it("does not attempt again at the deadline", async (t) => {
    const clock = useFakeClock(t);
    let calls = 0;

    const outcome = track(
      eventually(
        () => {
          calls += 1;
          assert.fail("not yet");
        },
        { timeoutMs: 200, intervalMs: 100 },
      ),
    );
    await clock.advance(500);

    assertTimedOut(outcome);
    assert.equal(calls, 2);
  });

  it("does not attempt again when a blocked event loop passed the deadline", async (t) => {
    const clock = useFakeClock(t);
    let calls = 0;

    const outcome = track(
      eventually(
        () => {
          calls += 1;
          assert.fail("not yet");
        },
        { timeoutMs: 200, intervalMs: 10 },
      ),
    );
    await clock.advance(5);
    clock.block(300);
    await clock.advance(5);

    assert.match(
      assertTimedOut(outcome).message,
      /within 200 ms; made 1 attempt in 310 ms/,
    );
    await clock.advance(500);
    assert.equal(calls, 1);
  });

  it("abandons a pending attempt at the deadline and aborts its signal", async (t) => {
    const clock = useFakeClock(t);
    const signals = [];
    let rejectLate;

    const outcome = track(
      eventually(
        (signal) => {
          signals.push(signal);
          if (signals.length === 1) {
            assert.fail("first failure");
          }
          return new Promise((_resolve, reject) => {
            rejectLate = reject;
          });
        },
        { timeoutMs: 500, intervalMs: 100 },
      ),
    );
    await clock.advance(499);
    assert.equal(signals[1].aborted, false);
    await clock.advance(1);

    const error = assertTimedOut(outcome);
    assert.match(
      error.message,
      /made 2 attempts in 500 ms, the last still running\nLast failed assertion:\nfirst failure$/,
    );
    assert.equal(error.cause.message, "first failure");
    assert.equal(signals[1].aborted, true);
    assert.equal(signals[1].reason.name, "TimeoutError");

    // node:test fails the test if this rejection is unhandled.
    rejectLate(new Error("late"));
    await nextTick();
    await clock.advance(500);
    assert.equal(signals.length, 2);
  });

  it("has no cause when no attempt failed before the deadline", async (t) => {
    const clock = useFakeClock(t);

    const outcome = track(
      eventually(() => new Promise(() => {}), { timeoutMs: 50 }),
    );
    await clock.advance(50);

    const error = assertTimedOut(outcome);
    assert.equal(
      error.message,
      "eventually\nNo attempt succeeded within 50 ms; made 1 attempt in 50 ms, the last still running",
    );
    assert.equal("cause" in error, false);
  });

  it("propagates other errors immediately", async (t) => {
    const clock = useFakeClock(t);
    const lookalike = Object.assign(new Error("not Node's"), {
      name: "AssertionError",
    });

    for (const error of [
      new TypeError("programming error"),
      new Error("wrapped", {
        cause: new assert.AssertionError({ message: "inner" }),
      }),
      lookalike,
      "string",
      undefined,
    ]) {
      for (const run of [
        () => {
          throw error;
        },
        () => Promise.reject(error),
      ]) {
        let calls = 0;
        const outcome = track(
          eventually(
            () => {
              calls += 1;
              return run();
            },
            { timeoutMs: 1_000 },
          ),
        );
        await clock.advance(200);

        assert.equal(outcome.state, "rejected");
        assert.equal(outcome.error, error);
        assert.equal(calls, 1);
      }
    }
  });

  it("does not call back when the caller's signal is already aborted", async () => {
    const reason = { stopped: true };
    let calls = 0;

    await assert.rejects(
      eventually(
        () => {
          calls += 1;
        },
        { timeoutMs: 1_000, signal: AbortSignal.abort(reason) },
      ),
      (error) => error === reason,
    );
    assert.equal(calls, 0);
  });

  it("stops waiting with the caller's abort reason", async (t) => {
    const clock = useFakeClock(t);
    const controller = new AbortController();
    const reason = new Error("test ended");
    let calls = 0;

    const outcome = track(
      eventually(
        () => {
          calls += 1;
          assert.fail("not yet");
        },
        { timeoutMs: 1_000, signal: controller.signal },
      ),
    );
    await clock.advance(150);
    controller.abort(reason);
    await nextTick();

    assert.equal(outcome.state, "rejected");
    assert.equal(outcome.error, reason);
    await clock.advance(2_000);
    assert.equal(calls, 2);
  });

  it("stops a pending attempt with the caller's abort reason", async (t) => {
    const clock = useFakeClock(t);
    const controller = new AbortController();
    const reason = new Error("test ended");
    let attemptSignal;

    const outcome = track(
      eventually(
        (signal) => {
          attemptSignal = signal;
          return new Promise(() => {});
        },
        { timeoutMs: 1_000, signal: controller.signal },
      ),
    );
    await clock.advance(10);
    controller.abort(reason);
    await nextTick();

    assert.equal(outcome.error, reason);
    assert.equal(attemptSignal.reason, reason);
  });

  it("prefers the abort reason when the callback aborts and then fails", async () => {
    const controller = new AbortController();
    const reason = new Error("test ended");

    await assert.rejects(
      eventually(
        () => {
          controller.abort(reason);
          assert.fail("not yet");
        },
        { timeoutMs: 1_000, signal: controller.signal },
      ),
      (error) => error === reason,
    );
  });

  it("releases its timers and listeners on every exit", async () => {
    const timers = () =>
      process.getActiveResourcesInfo().filter((name) => name === "Timeout")
        .length;
    const before = timers();

    const exits = {
      success: { run: () => {} },
      "unexpected error": {
        run: () => {
          throw new Error("unexpected");
        },
      },
      timeout: { run: () => assert.fail("not yet"), timeoutMs: 5 },
      "timeout with a pending attempt": {
        run: () => new Promise(() => {}),
        timeoutMs: 5,
      },
      "caller abort": {
        run: (_signal, controller) => {
          abortSoon(controller);
          assert.fail("not yet");
        },
      },
    };

    for (const [name, { run, timeoutMs = 60_000 }] of Object.entries(exits)) {
      const controller = new AbortController();
      let attemptSignal;

      await eventually(
        (signal) => {
          attemptSignal = signal;
          return run(signal, controller);
        },
        { timeoutMs, intervalMs: 60_000, signal: controller.signal },
      ).catch(() => {});

      assert.equal(timers(), before, name);
      assert.equal(
        getEventListeners(controller.signal, "abort").length,
        0,
        name,
      );
      assert.equal(getEventListeners(attemptSignal, "abort").length, 0, name);
    }
  });

  it("does not abort the attempt's signal after a success", async () => {
    const signal = await eventually((attemptSignal) => attemptSignal, {
      timeoutMs: 5,
    });
    await new Promise((resolve) => setTimeout(resolve, 15));

    assert.equal(signal.aborted, false);
  });

  it("rejects invalid arguments without calling back", async () => {
    let calls = 0;
    const run = () => {
      calls += 1;
    };
    const invalid = [0, -1, NaN, Infinity, 2 ** 31, "100", null];

    for (const timeoutMs of [...invalid, undefined]) {
      await assert.rejects(eventually(run, { timeoutMs }), {
        name: "TypeError",
        message: /^timeoutMs must be/,
      });
    }
    for (const intervalMs of invalid) {
      await assert.rejects(eventually(run, { timeoutMs: 10, intervalMs }), {
        name: "TypeError",
        message: /^intervalMs must be/,
      });
    }
    await assert.rejects(eventually(run), { name: "TypeError" });
    await assert.rejects(eventually(Promise.resolve(), { timeoutMs: 10 }), {
      name: "TypeError",
      message: /expects a function/,
    });
    assert.equal(calls, 0);
  });

  it("starts the failure's stack at the calling test", async () => {
    async function callingTest() {
      await eventually(() => assert.fail("not yet"), { timeoutMs: 5 });
    }

    await assert.rejects(callingTest(), (error) => {
      const [firstFrame] = error.stack
        .split("\n")
        .filter((line) => /^\s+at /.test(line));
      assert.match(firstFrame, /callingTest/);
      return true;
    });
  });
});

function abortSoon(controller) {
  nextTick().then(() => controller.abort());
}
