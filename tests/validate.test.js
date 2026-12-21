import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { validate } from "../src/middlewares/validate.js";

test("query validation stores parsed values without assigning to Express query getter", () => {
  const req = {};
  Object.defineProperty(req, "query", {
    get: () => Object.freeze({ branch_id: "12" }),
  });
  const res = { locals: {} };
  let nextCalled = false;

  validate(z.object({ branch_id: z.string() }), "query")(req, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, true);
  assert.deepEqual(res.locals.validatedQuery, { branch_id: "12" });
});
