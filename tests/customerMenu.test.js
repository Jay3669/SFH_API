import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { app } from "../src/app.js";
import { sequelize } from "../src/config/database.js";
import { HTTP_STATUS } from "../src/config/httpStatus.js";

test("customer menu only queries active items in active menu categories", async () => {
  const originalQuery = sequelize.query;
  const statements = [];
  sequelize.query = async (sql) => {
    statements.push(sql);
    if (sql.includes("FROM restaurant_settings")) return [];
    if (sql.includes("FROM categories")) return [{ id: "2", name: "Meals", sort_order: 1 }];
    if (sql.includes("FROM menu_items")) {
      return [{
        id: "10",
        category_id: "2",
        name: "Biryani",
        description: null,
        price: "220",
        metadata: {},
      }];
    }
    throw new Error("Unexpected customer menu query.");
  };

  try {
    const response = await request(app).get("/api/customer/menu");

    assert.equal(response.status, HTTP_STATUS.OK);
    assert.deepEqual(response.body.data.categories.map((category) => category.name), ["Meals"]);
    assert.deepEqual(response.body.data.categories[0].items.map((item) => item.name), ["Biryani"]);
    const categoryQuery = statements.find((sql) => sql.includes("FROM categories"));
    const itemQuery = statements.find((sql) => sql.includes("FROM menu_items"));
    assert.match(categoryQuery, /category_type = 'menu' AND is_active = true/);
    assert.match(itemQuery, /WHERE is_active = true/);
  } finally {
    sequelize.query = originalQuery;
  }
});
