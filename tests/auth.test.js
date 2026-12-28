import test from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import User from "../src/models/User.js";
import { authenticate } from "../src/middlewares/auth.js";

test("authentication forwards user lookup failures instead of reporting an invalid token", async () => {
  const previousSecret = process.env.JWT_ACCESS_SECRET;
  const originalFindByPk = User.findByPk;
  const databaseError = new Error("Database unavailable.");
  process.env.JWT_ACCESS_SECRET = "test-access-secret";
  User.findByPk = async () => { throw databaseError; };

  let responseStatus;
  let nextError;
  const response = {
    locals: {},
    status(status) {
      responseStatus = status;
      return this;
    },
    json() {
      return this;
    },
  };

  try {
    await authenticate(
      {
        headers: {
          authorization: `Bearer ${jwt.sign({ sub: "42" }, process.env.JWT_ACCESS_SECRET)}`,
        },
      },
      response,
      (error) => { nextError = error; },
    );

    assert.equal(nextError, databaseError);
    assert.equal(responseStatus, undefined);
  } finally {
    User.findByPk = originalFindByPk;
    if (previousSecret === undefined) delete process.env.JWT_ACCESS_SECRET;
    else process.env.JWT_ACCESS_SECRET = previousSecret;
  }
});
