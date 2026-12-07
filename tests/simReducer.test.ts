import { describe, expect, it } from "vitest";
import {
  INITIAL_SIM_STATE,
  MAX_SIM_MINUTE,
  getDueWave,
  simReducer
} from "../client/src/state/simReducer.js";

describe("simReducer", () => {
  it("advances simMinute proportionally to speed and clamps at 510 (05:30)", () => {
    let state = simReducer(INITIAL_SIM_STATE, { type: "play" });
    state = simReducer(state, { type: "tick", elapsedRealMs: 2500 });
    expect(state.simMinute).toBeCloseTo(2.5);

    state = simReducer(state, { type: "setSpeed", speed: 20 });
    state = simReducer(state, { type: "tick", elapsedRealMs: 60_000 });
    expect(state.simMinute).toBe(MAX_SIM_MINUTE);
  });

  it("ignores ticks while paused or idle", () => {
    const idleTick = simReducer(INITIAL_SIM_STATE, { type: "tick", elapsedRealMs: 5000 });
    expect(idleTick.simMinute).toBe(0);

    const playing = simReducer(INITIAL_SIM_STATE, { type: "play" });
    const paused = simReducer(playing, { type: "pause" });
    const pausedTick = simReducer(paused, { type: "tick", elapsedRealMs: 5000 });
    expect(pausedTick.simMinute).toBe(0);
  });

  it("returns due wave once simMinute reaches wave first event time and enforces single inFlight", () => {
    let state = simReducer(INITIAL_SIM_STATE, { type: "play" });
    expect(getDueWave(state)).toBeNull(); // 21:00 < 21:02 (2m)

    state = simReducer(state, { type: "tick", elapsedRealMs: 2000 });
    const due1 = getDueWave(state);
    expect(due1?.wave).toBe(1);

    state = simReducer(state, { type: "waveSent", wave: 1 });
    expect(state.inFlight).toBe(1);
    expect(state.nextWave).toBe(2);
    expect(getDueWave(state)).toBeNull(); // blocked while wave 1 is in flight
  });

  it("transitions to done when wave 6 finishes and resets cleanly", () => {
    let state = simReducer(INITIAL_SIM_STATE, { type: "play" });
    for (let w = 1; w <= 6; w += 1) {
      state = simReducer(state, { type: "waveSent", wave: w });
      state = simReducer(state, { type: "waveDone", wave: w, ok: true, mode: "ai" });
    }
    expect(state.status).toBe("done");
    expect(state.inFlight).toBeNull();
    expect(state.log).toHaveLength(12);

    const reset = simReducer(state, { type: "reset" });
    expect(reset).toEqual(INITIAL_SIM_STATE);
  });
});
