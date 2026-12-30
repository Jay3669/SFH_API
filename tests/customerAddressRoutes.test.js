import test from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import request from "supertest";
import { app } from "../src/app.js";
import { sequelize } from "../src/config/database.js";
import { HTTP_STATUS } from "../src/config/httpStatus.js";
import User from "../src/models/User.js";

test("updating a missing or unowned address does not clear the customer's default", async () => {
  const previousSecret = process.env.JWT_ACCESS_SECRET;
  const originalFindByPk = User.findByPk;
  const originalTransaction = sequelize.transaction;
  const originalQuery = sequelize.query;
  const statements = [];
  const transaction = {
    finished: undefined,
    commit: async () => { transaction.finished = "commit"; },
    rollback: async () => { transaction.finished = "rollback"; },
  };
  process.env.JWT_ACCESS_SECRET = "test-address-access-secret";
  User.findByPk = async (id) => ({ id, role: "Customer", status: "active" });
  sequelize.transaction = async () => transaction;
  sequelize.query = async (sql) => {
    statements.push(sql);
    return [];
  };

  try {
    const response = await request(app)
      .put("/api/customer/addresses/999")
      .set("Authorization", `Bearer ${jwt.sign({ sub: "42" }, process.env.JWT_ACCESS_SECRET)}`)
      .send({
        label: "Home",
        recipient_name: "Customer",
        phone_number: "9876543210",
        address_line_1: "1 Main Road",
        city: "Hyderabad",
        state: "Telangana",
        postal_code: "500001",
        latitude: 17.4,
        longitude: 78.4,
        is_default: true,
      });

    assert.equal(response.status, HTTP_STATUS.NOT_FOUND);
    assert.equal(transaction.finished, "rollback");
    assert.equal(statements.length, 1);
    assert.match(statements[0], /WHERE id = :id AND user_id = :userId\s+FOR UPDATE/);
  } finally {
    User.findByPk = originalFindByPk;
    sequelize.transaction = originalTransaction;
    sequelize.query = originalQuery;
    if (previousSecret === undefined) delete process.env.JWT_ACCESS_SECRET;
    else process.env.JWT_ACCESS_SECRET = previousSecret;
  }
});
