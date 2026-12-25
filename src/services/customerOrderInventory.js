import { QueryTypes } from "sequelize";
import { HTTP_STATUS } from "../config/httpStatus.js";
import { sequelize } from "../config/database.js";

export async function deductCustomerOrderStock({ order, actorUserId, transaction }) {
  const existing = await sequelize.query(`
    SELECT 1 FROM stock_movements
     WHERE customer_order_id = :orderId
       AND movement_type = 'customer_order'
     LIMIT 1
  `, {
    type: QueryTypes.SELECT,
    replacements: { orderId: order.id },
    transaction,
  });
  if (existing.length) return;

  const ingredients = await sequelize.query(`
    WITH order_recipes AS (
      SELECT DISTINCT ON (recipe.menu_item_id)
             recipe.menu_item_id, recipe.id, recipe.current_version
        FROM order_items item
        JOIN recipes recipe ON recipe.menu_item_id = item.menu_item_id
       WHERE item.order_id = :orderId
         AND recipe.is_archived = false
         AND (recipe.branch_id IS NULL OR recipe.branch_id = :branchId)
       ORDER BY recipe.menu_item_id, (recipe.branch_id = :branchId) DESC, recipe.id DESC
    )
    SELECT ingredient.stock_item_id, ingredient.unit_id,
           ROUND(SUM(
             ingredient.quantity_base * item.quantity / NULLIF(version.expected_yield, 0)
           ), 3) AS quantity
      FROM order_items item
      JOIN order_recipes recipe ON recipe.menu_item_id = item.menu_item_id
      JOIN recipe_versions version
        ON version.recipe_id = recipe.id
       AND version.version = recipe.current_version
      JOIN recipe_ingredients ingredient ON ingredient.recipe_version_id = version.id
     WHERE item.order_id = :orderId
     GROUP BY ingredient.stock_item_id, ingredient.unit_id
     ORDER BY ingredient.stock_item_id
  `, {
    type: QueryTypes.SELECT,
    replacements: { orderId: order.id, branchId: order.branch_id },
    transaction,
  });

  for (const ingredient of ingredients) {
    const quantity = Number(ingredient.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw Object.assign(new Error("An order recipe has an invalid stock requirement."), {
        status: HTTP_STATUS.CONFLICT,
      });
    }
    const updated = await sequelize.query(`
      UPDATE stock_item_branches
         SET available_balance = available_balance - :quantity,
             updated_at = now()
       WHERE stock_item_id = :stockItemId
         AND branch_id = :branchId
         AND is_active = true
         AND available_balance >= :quantity
      RETURNING average_unit_cost
    `, {
      type: QueryTypes.SELECT,
      replacements: {
        quantity,
        stockItemId: ingredient.stock_item_id,
        branchId: order.branch_id,
      },
      transaction,
    });
    if (!updated[0]) {
      throw Object.assign(new Error("Branch stock changed before preparation. Reassign or update the order."), {
        status: HTTP_STATUS.CONFLICT,
      });
    }
    await sequelize.query(`
      INSERT INTO stock_movements(
        branch_id, stock_item_id, customer_order_id, movement_type,
        quantity_delta, unit_id, idempotency_key, unit_cost_snapshot,
        reason, created_by
      ) VALUES (
        :branchId, :stockItemId, :orderId, 'customer_order',
        :quantityDelta, :unitId, :idempotencyKey, :unitCost,
        :reason, :actorUserId
      )
    `, {
      replacements: {
        branchId: order.branch_id,
        stockItemId: ingredient.stock_item_id,
        orderId: order.id,
        quantityDelta: -quantity,
        unitId: ingredient.unit_id,
        idempotencyKey: `customer-order:${order.id}:${ingredient.stock_item_id}`,
        unitCost: updated[0].average_unit_cost,
        reason: `Customer order ${order.order_number}`,
        actorUserId,
      },
      transaction,
    });
  }
}
