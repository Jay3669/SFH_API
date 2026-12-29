import test from "node:test";
import assert from "node:assert/strict";
import { getCorsOptions } from "../src/config/cors.js";

test("CORS allows configured frontend origins with credentials and normalizes trailing paths", () => {
  assert.deepEqual(getCorsOptions({
    ENABLE_CORS: "true",
    FRONTEND_URL: "https://sfh-admin.onrender.com/",
    CORS_ORIGINS: "https://localhost:5173, https://sfh-admin.onrender.com",
  }), {
    origin: [
      "https://localhost:5173",
      "https://sfh-admin.onrender.com",
      "http://localhost:8081",
      "http://localhost:8082",
      "http://127.0.0.1:8081",
      "http://127.0.0.1:8082",
      "http://localhost",
      "https://localhost",
    ],
    credentials: true,
  });
});

test("CORS denies browser origins when the allowlist is empty or explicitly disabled", () => {
  assert.deepEqual(getCorsOptions({}), {
    origin: false,
    credentials: true,
  });
  assert.deepEqual(getCorsOptions({
    ENABLE_CORS: "false",
    FRONTEND_URL: "https://sfh-admin.onrender.com",
  }), { origin: false });
});

test("CORS rejects invalid or non-HTTP configured origins", () => {
  assert.throws(() => getCorsOptions({ FRONTEND_URL: "not-an-origin" }), /valid HTTP\(S\) origins/);
  assert.throws(() => getCorsOptions({ CORS_ORIGINS: "file:///tmp/app" }), /valid HTTP\(S\) origins/);
});
