import test from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import request from "supertest";
import { app } from "../src/app.js";
import { HTTP_STATUS } from "../src/config/httpStatus.js";
import User from "../src/models/User.js";

test("health endpoint returns a successful response", async () => {
  const response = await request(app).get("/health");
  assert.equal(response.status, HTTP_STATUS.OK);
  assert.equal(response.body.success, true);
  assert.equal(response.body.statusCode, response.status);
  assert.equal(response.body.data.status, "ok");
});

test("unknown routes return a consistent 404 response", async () => {
  const response = await request(app).get("/does-not-exist");
  assert.equal(response.status, HTTP_STATUS.NOT_FOUND);
  assert.equal(response.body.success, false);
  assert.equal(response.body.statusCode, response.status);
});

test("validation and authentication errors include their HTTP status", async () => {
  const validationResponse = await request(app).post("/api/auth/login").send({});
  assert.equal(validationResponse.status, HTTP_STATUS.BAD_REQUEST);
  assert.equal(validationResponse.body.statusCode, validationResponse.status);

  const authenticationResponse = await request(app).get("/api/inventory");
  assert.equal(authenticationResponse.status, HTTP_STATUS.UNAUTHORIZED);
  assert.equal(authenticationResponse.body.statusCode, authenticationResponse.status);

  const invalidAccessToken = await request(app)
    .get("/api/inventory")
    .set("Authorization", "Bearer invalid-token");
  assert.equal(invalidAccessToken.status, HTTP_STATUS.UNAUTHORIZED);
  assert.equal(invalidAccessToken.body.message, "Invalid or expired access token.");

  const missingRefreshToken = await request(app).post("/api/auth/refresh").send({});
  assert.equal(missingRefreshToken.status, HTTP_STATUS.BAD_REQUEST);
  assert.equal(missingRefreshToken.body.statusCode, missingRefreshToken.status);

  const invalidRefreshToken = await request(app)
    .post("/api/auth/refresh")
    .send({ refreshToken: "invalid-token" });
  assert.equal(invalidRefreshToken.status, HTTP_STATUS.UNAUTHORIZED);
  assert.equal(invalidRefreshToken.body.message, "Invalid or expired refresh token.");

  const staffDraftsResponse = await request(app).get("/staff/drafts");
  assert.equal(staffDraftsResponse.status, HTTP_STATUS.UNAUTHORIZED);
  assert.equal(staffDraftsResponse.body.statusCode, staffDraftsResponse.status);

  const staffPasswordResponse = await request(app)
    .put("/staff/1/password")
    .send({ password: "new-password-123" });
  assert.equal(staffPasswordResponse.status, HTTP_STATUS.UNAUTHORIZED);
  assert.equal(staffPasswordResponse.body.statusCode, staffPasswordResponse.status);
});

test("refresh endpoint exchanges a valid refresh token for a new token pair", async () => {
  const keys = ["JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET"];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const originalFindByPk = User.findByPk;
  process.env.JWT_ACCESS_SECRET = "test-access-secret";
  process.env.JWT_REFRESH_SECRET = "test-refresh-secret";
  User.findByPk = async (id) => ({ id, role: "Customer", status: "active" });

  try {
    const refreshToken = jwt.sign(
      { sub: "42", tokenType: "refresh" },
      process.env.JWT_REFRESH_SECRET,
      { expiresIn: "1h" },
    );
    const response = await request(app)
      .post("/api/auth/refresh")
      .send({ refreshToken });

    assert.equal(response.status, HTTP_STATUS.OK);
    assert.equal(response.body.data.token.length > 0, true);
    assert.equal(response.body.data.refreshToken.length > 0, true);
    assert.equal(jwt.verify(response.body.data.token, process.env.JWT_ACCESS_SECRET).sub, "42");
    assert.equal(
      jwt.verify(response.body.data.refreshToken, process.env.JWT_REFRESH_SECRET).tokenType,
      "refresh",
    );
  } finally {
    User.findByPk = originalFindByPk;
    keys.forEach((key) => {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    });
  }
});

test("push key endpoint reports unavailable configuration consistently", async () => {
  const keys = ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  keys.forEach((key) => { delete process.env[key]; });
  try {
    const response = await request(app).get("/api/notifications/vapid-public-key");
    assert.equal(response.status, HTTP_STATUS.SERVICE_UNAVAILABLE);
    assert.equal(response.body.success, false);
    assert.equal(response.body.statusCode, response.status);
  } finally {
    keys.forEach((key) => {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    });
  }
});
