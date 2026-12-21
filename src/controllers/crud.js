import { Op } from "sequelize";
import { HTTP_STATUS } from "../config/httpStatus.js";
import { failure, success } from "../utils/response.js";
import { logApplicationError } from "../utils/logger.js";

async function runNotificationHook(hook, details) {
  if (!hook) return;
  try {
    await hook(details);
  } catch (error) {
    logApplicationError(error, { operation: "notification_event_hook" });
  }
}

export function createCrudController(Model, name, allowedCreate = [], allowedUpdate = allowedCreate, hooks = {}) {
  return {
    async list(req, res, next) {
      try {
        const page = Math.max(Number(req.query.page) || 1, 1);
        const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
        const search = String(req.query.search || req.query.q || "").trim();
        const where = {};
        if (req.query.category_type) where.category_type = req.query.category_type;
        if (req.query.is_active !== undefined) where.is_active = req.query.is_active === "true";
        if (search && Model.rawAttributes.name) where.name = { [Op.iLike]: `%${search}%` };
        const result = await Model.findAndCountAll({ where, offset: (page - 1) * limit, limit, order: [["id","ASC"]] });
        return success(res, HTTP_STATUS.OK, `${name} retrieved.`, {
          [name.toLowerCase().replaceAll(" ","_")]: result.rows,
          rows: result.rows,
          pagination: { page, limit, total: result.count, pages: Math.ceil(result.count / limit) },
        });
      } catch (error) { return next(error); }
    },
    async getById(req, res, next) {
      try {
        const record = await Model.findByPk(req.params.id);
        if (!record) return failure(res, HTTP_STATUS.NOT_FOUND, `${name} not found.`);
        return success(res, HTTP_STATUS.OK, `${name} retrieved.`, record);
      } catch (error) { return next(error); }
    },
    async create(req, res, next) {
      try {
        const values = Object.fromEntries(Object.entries(req.body).filter(([key]) => allowedCreate.includes(key)));
        if (req.user && values.created_by === undefined) values.created_by = req.user.id;
        const record = await Model.create(values);
        await runNotificationHook(hooks.afterCreate, { record, req });
        return success(res, HTTP_STATUS.CREATED, `${name} created.`, record);
      } catch (error) { return next(error); }
    },
    async update(req, res, next) {
      try {
        const record = await Model.findByPk(req.params.id);
        if (!record) return failure(res, HTTP_STATUS.NOT_FOUND, `${name} not found.`);
        const previous = record.toJSON();
        const values = Object.fromEntries(Object.entries(req.body).filter(([key]) => allowedUpdate.includes(key)));
        const changedFields = Object.keys(values).filter((key) => JSON.stringify(previous[key] ?? null) !== JSON.stringify(values[key] ?? null));
        await record.update(values);
        if (changedFields.length) {
          await runNotificationHook(hooks.afterUpdate, { record, previous, changedFields, req });
        }
        return success(res, HTTP_STATUS.OK, `${name} updated.`, record);
      } catch (error) { return next(error); }
    },
    async remove(req, res, next) {
      try {
        const record = await Model.findByPk(req.params.id);
        if (!record) return failure(res, HTTP_STATUS.NOT_FOUND, `${name} not found.`);
        const previous = record.toJSON();
        const softDeleted = Boolean(record.rawAttributes?.is_active);
        if (softDeleted) await record.update({ is_active: false });
        else await record.destroy();
        await runNotificationHook(hooks.afterDelete, { record, previous, softDeleted, req });
        return success(res, HTTP_STATUS.OK, `${name} deleted.`, {});
      } catch (error) { return next(error); }
    },
  };
}
