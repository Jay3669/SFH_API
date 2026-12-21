import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { app } from "../src/app.js";
import { HTTP_STATUS } from "../src/config/httpStatus.js";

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

  const staffDraftsResponse = await request(app).get("/staff/drafts");
  assert.equal(staffDraftsResponse.status, HTTP_STATUS.UNAUTHORIZED);
  assert.equal(staffDraftsResponse.body.statusCode, staffDraftsResponse.status);

  const staffPasswordResponse = await request(app)
    .put("/staff/1/password")
    .send({ password: "new-password-123" });
  assert.equal(staffPasswordResponse.status, HTTP_STATUS.UNAUTHORIZED);
  assert.equal(staffPasswordResponse.body.statusCode, staffPasswordResponse.status);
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
