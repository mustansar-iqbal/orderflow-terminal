import { expect, it } from "vitest";
import * as types from "./types";

it("ai/types is a type-only module (no runtime exports); importing it keeps the wire-type file covered", () => {
  expect(Object.keys(types)).toEqual([]);
});
