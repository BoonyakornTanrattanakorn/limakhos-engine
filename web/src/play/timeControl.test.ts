import { describe, expect, it } from "vitest";
import {
  INCREMENT_STEPS,
  MINUTE_STEPS,
  UNLIMITED,
  clockShouldRun,
  clocksAfterMove,
  formatMinutes,
  isLowTime,
  lowTimeThresholdMs,
  makeTimeControl,
  nearestStepIndex,
  parseTimeControlId,
  timeCategory,
} from "./timeControl";

describe("makeTimeControl", () => {
  it("builds a control from minutes and increment", () => {
    expect(makeTimeControl(5, 3)).toEqual({
      id: "5+3",
      label: "5+3",
      initialMs: 300_000,
      incrementMs: 3000,
    });
  });

  it("uses fraction glyphs in the label", () => {
    expect(makeTimeControl(0.25, 0).label).toBe("¼+0");
    expect(formatMinutes(0.75)).toBe("¾");
    expect(formatMinutes(1.5)).toBe("1.5");
  });

  it("is unlimited without time and increment", () => {
    expect(makeTimeControl(0, 0)).toBe(UNLIMITED);
  });

  it("falls back to the smallest step when only an increment is set", () => {
    const tc = makeTimeControl(0, 2);
    expect(tc.initialMs).toBe(15_000);
    expect(tc.incrementMs).toBe(2000);
  });
});

describe("parseTimeControlId", () => {
  it("round-trips ids", () => {
    for (const m of MINUTE_STEPS) {
      for (const i of [0, 3, 30]) {
        const tc = makeTimeControl(m, i);
        expect(parseTimeControlId(tc.id)).toEqual(tc);
      }
    }
  });

  it("rejects garbage", () => {
    expect(parseTimeControlId("abc")).toBeNull();
    expect(parseTimeControlId("5+")).toBeNull();
    expect(parseTimeControlId("0+0")).toBeNull();
    expect(parseTimeControlId("-5+3")).toBeNull();
  });

  it("knows unlimited", () => {
    expect(parseTimeControlId("unlimited")).toBe(UNLIMITED);
  });
});

describe("timeCategory", () => {
  it("applies lichess' initial + 40 x increment estimate", () => {
    expect(timeCategory(60_000, 0)).toBe("bullet");
    expect(timeCategory(180_000, 2000)).toBe("blitz");
    expect(timeCategory(600_000, 0)).toBe("rapid");
    expect(timeCategory(1_800_000, 0)).toBe("classical");
    expect(timeCategory(0, 0)).toBe("unlimited");
  });
});

describe("clock increment", () => {
  const tc = makeTimeControl(5, 3);
  const clocks = { light: 100_000, dark: 90_000 };

  it("adds the increment after a move once the clock is running", () => {
    expect(clocksAfterMove(clocks, "light", 2, tc)).toEqual({ light: 103_000, dark: 90_000 });
    expect(clocksAfterMove(clocks, "dark", 5, tc)).toEqual({ light: 100_000, dark: 93_000 });
  });

  it("gives no increment for each side's first move", () => {
    expect(clocksAfterMove(clocks, "light", 0, tc)).toEqual(clocks);
    expect(clocksAfterMove(clocks, "dark", 1, tc)).toEqual(clocks);
  });

  it("does not mutate the input and ignores untimed controls", () => {
    const next = clocksAfterMove(clocks, "light", 4, tc);
    expect(next).not.toBe(clocks);
    expect(clocks.light).toBe(100_000);
    expect(clocksAfterMove(clocks, "light", 4, UNLIMITED)).toEqual(clocks);
    expect(clocksAfterMove(clocks, "light", 4, makeTimeControl(5, 0))).toEqual(clocks);
  });

  it("starts the clock after both sides have moved", () => {
    expect(clockShouldRun(tc, 0)).toBe(false);
    expect(clockShouldRun(tc, 1)).toBe(false);
    expect(clockShouldRun(tc, 2)).toBe(true);
    expect(clockShouldRun(UNLIMITED, 10)).toBe(false);
  });
});

describe("low time", () => {
  it("scales the threshold with the initial time", () => {
    expect(lowTimeThresholdMs(60_000)).toBe(10_000);
    expect(lowTimeThresholdMs(5 * 60_000)).toBe(37_500);
    expect(lowTimeThresholdMs(60 * 60_000)).toBe(60_000);
  });

  it("flags only timed clocks below the threshold", () => {
    expect(isLowTime(9_000, 60_000)).toBe(true);
    expect(isLowTime(11_000, 60_000)).toBe(false);
    expect(isLowTime(1_000, 0)).toBe(false);
  });
});

describe("steps", () => {
  it("are strictly increasing", () => {
    for (const steps of [MINUTE_STEPS, INCREMENT_STEPS]) {
      for (let i = 1; i < steps.length; i++) expect(steps[i]).toBeGreaterThan(steps[i - 1]);
    }
  });

  it("finds the nearest index", () => {
    expect(nearestStepIndex(MINUTE_STEPS, 5)).toBe(MINUTE_STEPS.indexOf(5));
    expect(nearestStepIndex(MINUTE_STEPS, 9)).toBe(MINUTE_STEPS.indexOf(8));
  });
});
