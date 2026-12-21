import test from "node:test";
import assert from "node:assert/strict";
import { getNextAdminEmployeeId, getNextEmployeeId } from "../src/utils/employeeId.js";

test("employee IDs are generated per branch from the highest existing sequence", () => {
  assert.equal(
    getNextEmployeeId("bb01", ["BB01-EMP0001", "BB01-EMP0003", "BB02-EMP0011"]),
    "BB01-EMP0004",
  );
});

test("employee ID generation starts at one for a branch without employees", () => {
  assert.equal(getNextEmployeeId("BB02", []), "BB02-EMP0001");
});

test("admin employee IDs start at SFH-ADM-001 and advance from the highest admin ID", () => {
  assert.equal(getNextAdminEmployeeId([]), "SFH-ADM-001");
  assert.equal(getNextAdminEmployeeId(["SFH-ADM-001", "SFH-ADM-003"]), "SFH-ADM-004");
});
