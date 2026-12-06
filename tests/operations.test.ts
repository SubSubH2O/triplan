import { describe, expect, it } from "vitest";
import { parseOperation } from "../src/shared/operations.js";

const validStop = {
  id: "stop-1",
  name: "AEON Mall",
  description: "Shopping centre",
  note: "Lunch at 1pm",
  lat: 2.99525,
  lng: 101.6751274,
  approximate: false,
};

describe("parseOperation", () => {
  it("accepts valid operations", () => {
    expect(parseOperation({ type: "addStop", stop: validStop })).toEqual({
      type: "addStop",
      stop: validStop,
    });
    expect(parseOperation({ type: "moveStop", stopId: "stop-1", afterId: null })).toEqual({
      type: "moveStop",
      stopId: "stop-1",
      afterId: null,
    });
    expect(
      parseOperation({ type: "updateStop", stopId: "stop-1", patch: { name: "New Name" } }),
    ).toEqual({
      type: "updateStop",
      stopId: "stop-1",
      patch: { name: "New Name" },
    });
    expect(parseOperation({ type: "removeStop", stopId: "stop-1" })).toEqual({
      type: "removeStop",
      stopId: "stop-1",
    });
    expect(parseOperation({ type: "setNote", stopId: "stop-1", note: "Updated" })).toEqual({
      type: "setNote",
      stopId: "stop-1",
      note: "Updated",
    });
    expect(parseOperation({ type: "replaceTrip", stops: [validStop] })).toEqual({
      type: "replaceTrip",
      stops: [validStop],
    });
    expect(parseOperation({ type: "undo", targetSeq: 3 })).toEqual({
      type: "undo",
      targetSeq: 3,
    });
  });

  it("rejects unknown or non-object payloads", () => {
    expect(parseOperation(null)).toBeNull();
    expect(parseOperation("addStop")).toBeNull();
    expect(parseOperation({ type: "dropDatabase" })).toBeNull();
  });

  it("rejects malformed stops and out-of-range coordinates", () => {
    expect(parseOperation({ type: "addStop", stop: { ...validStop, lat: 95 } })).toBeNull();
    expect(parseOperation({ type: "addStop", stop: { ...validStop, lat: 2.9, lng: null } })).toBeNull();
    expect(parseOperation({ type: "addStop", stop: { ...validStop, name: "" } })).toBeNull();
    expect(parseOperation({ type: "updateStop", stopId: "stop-1", patch: {} })).toBeNull();
    expect(parseOperation({ type: "undo", targetSeq: 0 })).toBeNull();
  });
});
