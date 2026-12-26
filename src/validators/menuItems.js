import { z } from "zod";

const idValue = z.union([
  z.string().trim().regex(/^[1-9]\d*$/),
  z.number().int().positive(),
]);
const imageUrl = z.string().trim().url().max(2048).nullable();

export const menuItemGroupBodySchema = z.object({
  branch_id: idValue.nullable().optional(),
  category_id: idValue,
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().max(2000).nullable(),
  image_url: imageUrl,
  display_order: z.number().int().min(0),
  is_vegetarian: z.boolean(),
  price: z.number().finite().nonnegative().optional(),
  fulfillment_type: z.enum(["prepared", "stock"]).optional(),
  stock_item_id: idValue.nullable().optional(),
}).superRefine((menuItem, context) => {
  if (menuItem.price === undefined) {
    context.addIssue({ code: "custom", path: ["price"], message: "A price is required for the menu item." });
  }
  if (!menuItem.fulfillment_type) {
    context.addIssue({ code: "custom", path: ["fulfillment_type"], message: "A fulfillment type is required for the menu item." });
  }
  if (menuItem.fulfillment_type === "stock" && menuItem.stock_item_id == null) {
    context.addIssue({ code: "custom", path: ["stock_item_id"], message: "A stock item is required for a stock-backed menu item." });
  }
});
