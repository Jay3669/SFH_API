import test from "node:test";
import assert from "node:assert/strict";
import { getNextBranchCode } from "../src/utils/branchCode.js";

test("branch codes start at BB01 and advance from the highest existing code", () => {
  assert.equal(getNextBranchCode([]), "BB01");
  assert.equal(getNextBranchCode(["BB01", "BB02"]), "BB03");
  assert.equal(getNextBranchCode(["BB01", "BB03", "MAIN"]), "BB04");
});

test("branch code numbering continues beyond two digits", () => {
  assert.equal(getNextBranchCode(["BB99"]), "BB100");
});
