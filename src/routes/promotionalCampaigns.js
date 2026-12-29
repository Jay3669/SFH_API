import { Router } from "express";
import { QueryTypes } from "sequelize";
import { sequelize, databaseSchema } from "../config/database.js";
import { authenticate, requireRoles } from "../middlewares/auth.js";
import { validate } from "../middlewares/validate.js";
import { HTTP_STATUS } from "../config/httpStatus.js";
import { failure, success } from "../utils/response.js";
import { chooseFulfillmentBranch, getCustomerOrderingSettings } from "../services/customerOrdering.js";
import {
  campaignCollectionSchema,
  campaignBulkStatusSchema,
  campaignIdSchema,
  campaignSchema,
  campaignStatusSchema,
  campaignUpdateSchema,
  campaignValidationSchema,
  membershipTiersSchema,
  welcomeOfferValidationSchema,
} from "../validators/promotionalCampaigns.js";
import {
  evaluateCampaign,
  findCampaignByCode,
  getAutomaticWelcomeOfferEligibility,
  getCustomerCampaignContext,
  getCustomerMembershipInfo,
  writeCampaignAudit,
} from "../services/promotionalCampaigns.js";

const router = Router();
const db = `"${databaseSchema}"`;
const idParams = (req, res, next) => {
  const parsed = campaignIdSchema.safeParse(req.params);
  if (!parsed.success) return failure(res, HTTP_STATUS.BAD_REQUEST, "A valid campaign id is required.");
  req.params.id = String(parsed.data.id);
  return next();
};

router.get("/offers", async (req, res, next) => {
  try {
    const campaignRows = await sequelize.query(`
      SELECT id, name, description, code, campaign_type, status, starts_at, ends_at,
             timezone, pause_reason, configuration
        FROM ${db}.promotional_campaigns
       WHERE status IN ('active','scheduled') AND ends_at > now()
         AND (
           (configuration->>'audience' = 'all'
             AND COALESCE(jsonb_array_length(configuration->'segments'), 0) = 0)
           OR configuration->>'automaticApplication' = 'true'
         )
       ORDER BY starts_at, created_at DESC
    `, { type: QueryTypes.SELECT });
    const campaigns = campaignRows.map((campaign) => ({
      ...campaign,
      code: campaign.configuration?.automaticApplication === true ? null : campaign.code,
    }));
    return success(res, HTTP_STATUS.OK, "Public offers retrieved.", { campaigns });
  } catch (error) {
    return next(error);
  }
});

router.get("/customer", authenticate, requireRoles("Customer"), async (req, res, next) => {
  try {
    const context = await getCustomerCampaignContext(req.user.id);
    const rows = await sequelize.query(`
      SELECT campaign.*,
             (collection.id IS NOT NULL) AS is_collected
        FROM ${db}.promotional_campaigns campaign
        LEFT JOIN ${db}.campaign_customer_collections collection
          ON collection.campaign_id = campaign.id AND collection.customer_id = :customerId
       WHERE campaign.status IN ('active','scheduled','paused')
         AND campaign.ends_at > now()
       ORDER BY campaign.starts_at, campaign.created_at DESC
    `, { type: QueryTypes.SELECT, replacements: { customerId: req.user.id } });
    const campaigns = rows.filter((campaign) => {
      const config = campaign.configuration || {};
      if (config.audience === "selected_customers" &&
          !(config.customerIds || []).some((id) => String(id) === String(req.user.id))) return false;
      if (config.audience === "new_customers" && context.completedOrderCount > 0) return false;
      if (config.audience === "existing_customers" && context.completedOrderCount === 0) return false;
      return !config.segments?.length || config.segments.some((segment) => context.segments.includes(segment));
    }).map((campaign) => ({
      id: String(campaign.id),
      name: campaign.name,
      description: campaign.description,
      code: campaign.configuration?.automaticApplication === true ? null : campaign.code,
      status: campaign.status === "scheduled" && new Date(campaign.starts_at) <= new Date() ? "active" : campaign.status,
      starts_at: campaign.starts_at,
      ends_at: campaign.ends_at,
      timezone: campaign.timezone,
      pause_reason: campaign.pause_reason,
      is_collected: campaign.is_collected,
      campaign_type: campaign.campaign_type,
      configuration: campaign.configuration,
    }));
    return success(res, HTTP_STATUS.OK, "Promotional offers retrieved.", {
      campaigns,
      membership: {
        tier: context.membershipTier,
        qualifyingOrders: context.monthlyOrderCount,
        qualifyingSpend: context.monthlySpend,
        segments: context.segments,
      },
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/customer/welcome-offers", authenticate, requireRoles("Customer"), async (req, res, next) => {
  try {
    const result = await getAutomaticWelcomeOfferEligibility({ customerId: req.user.id });
    const offers = result.offers.map(({ campaign, eligible, reason, configuration }) => ({
      id: String(campaign.id),
      name: campaign.name,
      description: campaign.description,
      status: campaign.status,
      startsAt: campaign.starts_at,
      endsAt: campaign.ends_at,
      minimumOrderAmount: configuration.minimumOrderAmount,
      maximumDiscount: configuration.maximumDiscount,
      discountTarget: configuration.discountTarget,
      eligible,
      reason,
    }));
    return success(res, HTTP_STATUS.OK, "Welcome offers retrieved.", {
      offers,
      eligibility: { eligible: offers.some((offer) => offer.eligible), reason: result.reason },
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/customer/welcome-offers/eligibility", authenticate, requireRoles("Customer"), async (req, res, next) => {
  try {
    const result = await getAutomaticWelcomeOfferEligibility({ customerId: req.user.id });
    const offer = result.offers.find((candidate) => candidate.eligible);
    return success(res, HTTP_STATUS.OK, "Welcome offer eligibility retrieved.", {
      eligible: Boolean(offer),
      reason: offer?.reason || result.reason,
      offer: offer ? {
        id: String(offer.campaign.id),
        name: offer.campaign.name,
        description: offer.campaign.description,
      } : null,
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/customer/welcome-offers/validate", authenticate, requireRoles("Customer"), validate(welcomeOfferValidationSchema), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    const requestedIds = [...new Set(req.body.items.map((item) => String(item.menuItemId)))];
    const catalog = await sequelize.query(`
      SELECT id, category_id, price
        FROM ${db}.menu_items
       WHERE id IN (:ids) AND is_active = true
    `, { type: QueryTypes.SELECT, replacements: { ids: requestedIds }, transaction });
    const byId = new Map(catalog.map((item) => [String(item.id), item]));
    if (byId.size !== requestedIds.length) {
      await transaction.rollback();
      return failure(res, HTTP_STATUS.CONFLICT, "One or more selected menu items are unavailable.");
    }
    const items = req.body.items.map((item) => {
      const row = byId.get(String(item.menuItemId));
      return {
        menuItemId: String(row.id),
        categoryId: String(row.category_id),
        quantity: item.quantity,
        price: Number(row.price),
      };
    });
    const settings = await getCustomerOrderingSettings(transaction);
    let address = null;
    if (req.body.fulfillmentType === "delivery") {
      const [addressRow] = await sequelize.query(`
        SELECT latitude, longitude FROM ${db}.customer_addresses
         WHERE id = :addressId AND user_id = :customerId
      `, {
        type: QueryTypes.SELECT,
        replacements: { addressId: req.body.addressId, customerId: req.user.id },
        transaction,
      });
      if (!addressRow) {
        await transaction.rollback();
        return failure(res, HTTP_STATUS.BAD_REQUEST, "Choose a saved delivery address.");
      }
      address = addressRow;
    }
    const branch = await chooseFulfillmentBranch({
      settings,
      fulfillmentType: req.body.fulfillmentType,
      address,
      items,
      transaction,
    });
    const result = await getAutomaticWelcomeOfferEligibility({
      customerId: req.user.id,
      fulfillmentType: req.body.fulfillmentType,
      branchId: branch.branchId,
      items,
      subtotal: items.reduce((sum, item) => sum + item.price * item.quantity, 0),
      deliveryFee: req.body.fulfillmentType === "delivery" ? settings.deliveryCharge : 0,
      scheduledAt: req.body.scheduledAt,
      transaction,
    });
    const otherCampaign = req.body.otherCampaignCode
      ? await findCampaignByCode(req.body.otherCampaignCode, transaction, true)
      : null;
    const canStack = !req.body.otherCampaignCode || Boolean(
      otherCampaign?.configuration?.allowWithOtherCampaign,
    );
    const offer = req.body.campaignId
      ? result.offers.find((candidate) =>
        String(candidate.campaign.id) === String(req.body.campaignId) &&
        candidate.eligible &&
        canStack &&
        (!otherCampaign || candidate.configuration.allowWithOtherCampaign))
      : result.offers.find((candidate) =>
        candidate.eligible &&
        canStack &&
        (!otherCampaign || candidate.configuration.allowWithOtherCampaign));
    await transaction.commit();
    return success(res, HTTP_STATUS.OK, "Welcome offer eligibility evaluated.", {
      eligible: Boolean(offer),
      reason: offer?.reason || result.reason,
      campaignId: offer ? String(offer.campaign.id) : null,
      name: offer?.campaign.name || null,
      discountAmount: offer?.discountAmount || 0,
      discountTarget: offer?.configuration.discountTarget || null,
      allowWithGeneralDiscount: offer?.configuration.allowWithGeneralDiscount || false,
      message: offer ? "Welcome to Surya Food Hub! Enjoy FREE DELIVERY on your first eligible order." : null,
    });
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }
});

router.post("/customer/collect", authenticate, requireRoles("Customer"), validate(campaignCollectionSchema), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    const rows = await sequelize.query(`
      SELECT * FROM ${db}.promotional_campaigns WHERE id = :id FOR UPDATE
    `, { type: QueryTypes.SELECT, replacements: { id: req.body.campaignId }, transaction });
    const campaign = rows[0];
    const scheduledNowActive = campaign?.status === "scheduled" &&
      new Date(campaign.starts_at) <= new Date() && new Date(campaign.ends_at) > new Date();
    if (!campaign || (campaign.status !== "active" && !scheduledNowActive) ||
        new Date(campaign.starts_at) > new Date() || new Date(campaign.ends_at) <= new Date()) {
      throw Object.assign(new Error("This offer is not currently available to collect."), { status: HTTP_STATUS.CONFLICT });
    }
    const context = await getCustomerCampaignContext(req.user.id, transaction);
    const config = campaign.configuration || {};
    const customerEligible =
      (config.audience !== "selected_customers" || config.customerIds?.some((id) => String(id) === String(req.user.id))) &&
      (config.audience !== "new_customers" || context.completedOrderCount === 0) &&
      (config.audience !== "existing_customers" || context.completedOrderCount > 0) &&
      (!config.segments?.length || config.segments.some((segment) => context.segments.includes(segment)));
    if (!customerEligible) {
      throw Object.assign(new Error("This offer is not available to your account."), { status: HTTP_STATUS.FORBIDDEN });
    }
    const collected = await sequelize.query(`
      INSERT INTO ${db}.campaign_customer_collections(campaign_id, customer_id)
      VALUES (:campaignId, :customerId)
      ON CONFLICT (campaign_id, customer_id) DO NOTHING
      RETURNING id
    `, {
      type: QueryTypes.SELECT,
      replacements: { campaignId: campaign.id, customerId: req.user.id },
      transaction,
    });
    await transaction.commit();
    return success(res, HTTP_STATUS.OK, collected.length ? "Offer collected." : "Offer is already collected.", {
      campaignId: String(campaign.id),
      isCollected: true,
    });
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }
});

router.get("/customer/membership", authenticate, requireRoles("Customer"), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    const membership = await getCustomerMembershipInfo(req.user.id, transaction);
    await transaction.commit();
    return success(res, HTTP_STATUS.OK, "Customer membership retrieved.", { membership });
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }
});

router.post("/customer/validate", authenticate, requireRoles("Customer"), validate(campaignValidationSchema), async (req, res, next) => {
  try {
    const campaign = await findCampaignByCode(req.body.code);
    if (!campaign) return failure(res, HTTP_STATUS.NOT_FOUND, "Offer code was not found.");
    if (campaign.configuration?.automaticApplication === true) {
      return failure(res, HTTP_STATUS.BAD_REQUEST, "This welcome offer is applied automatically and does not require a code.");
    }
    const requestedIds = [...new Set(req.body.items.map((item) => String(item.menuItemId)))];
    const catalog = await sequelize.query(`
      SELECT id, category_id, price
        FROM ${db}.menu_items
       WHERE id IN (:ids) AND is_active = true
    `, { type: QueryTypes.SELECT, replacements: { ids: requestedIds } });
    const byId = new Map(catalog.map((item) => [String(item.id), item]));
    if (byId.size !== requestedIds.length) {
      return failure(res, HTTP_STATUS.CONFLICT, "One or more selected menu items are unavailable.");
    }
    const items = req.body.items.map((item) => {
      const row = byId.get(String(item.menuItemId));
      return {
        menuItemId: String(row.id),
        categoryId: String(row.category_id),
        quantity: item.quantity,
        price: Number(row.price),
      };
    });
    const settings = await getCustomerOrderingSettings();
    let address = null;
    if (req.body.fulfillmentType === "delivery") {
      const addressRows = await sequelize.query(`
        SELECT latitude, longitude FROM ${db}.customer_addresses
         WHERE id = :addressId AND user_id = :customerId
      `, {
        type: QueryTypes.SELECT,
        replacements: { addressId: req.body.addressId, customerId: req.user.id },
      });
      if (!addressRows[0]) {
        return failure(res, HTTP_STATUS.BAD_REQUEST, "Choose a saved delivery address.");
      }
      address = addressRows[0];
    }
    const branch = await chooseFulfillmentBranch({
      settings,
      fulfillmentType: req.body.fulfillmentType,
      address,
      items,
    });
    const context = await getCustomerCampaignContext(req.user.id);
    const collected = await sequelize.query(`
      SELECT id FROM ${db}.campaign_customer_collections
       WHERE campaign_id = :campaignId AND customer_id = :customerId
    `, { type: QueryTypes.SELECT, replacements: { campaignId: campaign.id, customerId: req.user.id } });
    const result = evaluateCampaign(campaign, {
      ...context,
      isCollected: Boolean(collected.length),
      scheduledAt: req.body.scheduledAt,
      fulfillmentType: req.body.fulfillmentType,
      branchId: branch.branchId,
      items,
      subtotal: items.reduce((sum, item) => sum + item.price * item.quantity, 0),
    });
    return success(res, HTTP_STATUS.OK, "Offer eligibility evaluated.", {
      eligible: result.eligible,
      reason: result.reason,
      discountAmount: result.discountAmount,
      code: campaign.code,
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/admin", authenticate, requireRoles("Admin"), async (req, res, next) => {
  try {
    const campaigns = await sequelize.query(`
      SELECT campaign.*,
             COUNT(DISTINCT redemption.id) FILTER (WHERE redemption.status = 'redeemed')::integer AS redemptions,
             COALESCE(SUM(redemption.discount_amount) FILTER (WHERE redemption.status = 'redeemed'), 0)::numeric AS discount_given
        FROM ${db}.promotional_campaigns campaign
        LEFT JOIN ${db}.campaign_redemptions redemption ON redemption.campaign_id = campaign.id
       GROUP BY campaign.id
       ORDER BY campaign.created_at DESC
    `, { type: QueryTypes.SELECT });
    return success(res, HTTP_STATUS.OK, "Campaigns retrieved.", { campaigns });
  } catch (error) {
    return next(error);
  }
});

router.post("/admin", authenticate, requireRoles("Admin"), validate(campaignSchema), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    const body = req.body;
    const rows = await sequelize.query(`
      INSERT INTO ${db}.promotional_campaigns(
        name, description, code, campaign_type, status, starts_at, ends_at,
        timezone, configuration, created_by, updated_by
      ) VALUES (
        :name, :description, :code, :campaignType, :status, :startsAt, :endsAt,
        :timezone, CAST(:configuration AS jsonb), :actor, :actor
      ) RETURNING *
    `, {
      type: QueryTypes.SELECT,
      replacements: {
        ...body,
        configuration: JSON.stringify(body.configuration),
        actor: req.user.id,
      },
      transaction,
    });
    await writeCampaignAudit({
      campaignId: rows[0].id,
      actorUserId: req.user.id,
      action: "created",
      newValues: rows[0],
      transaction,
    });
    await transaction.commit();
    return success(res, HTTP_STATUS.CREATED, "Campaign created.", { campaign: rows[0] });
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    if (error.name === "SequelizeUniqueConstraintError") {
      return failure(res, HTTP_STATUS.CONFLICT, "A campaign already uses that code.");
    }
    return next(error);
  }
});

router.get("/admin/analytics", authenticate, requireRoles("Admin"), async (req, res, next) => {
  try {
    const metrics = await sequelize.query(`
      SELECT campaign.id AS campaign_id, campaign.name, campaign.code, campaign.campaign_type,
             COALESCE(collections.total, 0)::integer AS collections,
             COALESCE(redemptions.total, 0)::integer AS redemptions,
             COALESCE(redemptions.discount_given, 0)::numeric AS discount_given,
             COALESCE(redemptions.average_order_value, 0)::numeric AS average_order_value,
             COALESCE(redemptions.revenue_generated, 0)::numeric AS revenue_generated
        FROM ${db}.promotional_campaigns campaign
        LEFT JOIN (
          SELECT campaign_id, COUNT(*)::integer AS total
            FROM ${db}.campaign_customer_collections
           WHERE (:fromDate IS NULL OR collected_at >= CAST(:fromDate AS timestamptz))
             AND (:toDate IS NULL OR collected_at < CAST(:toDate AS timestamptz))
           GROUP BY campaign_id
        ) collections ON collections.campaign_id = campaign.id
        LEFT JOIN (
          SELECT redemption.campaign_id,
                 COUNT(*) FILTER (WHERE redemption.status = 'redeemed')::integer AS total,
                 COALESCE(SUM(redemption.discount_amount) FILTER (WHERE redemption.status = 'redeemed'), 0)::numeric AS discount_given,
                 COALESCE(AVG(order_row.total_amount) FILTER (WHERE redemption.status = 'redeemed'), 0)::numeric AS average_order_value,
                 COALESCE(SUM(order_row.total_amount) FILTER (WHERE redemption.status = 'redeemed'), 0)::numeric AS revenue_generated
            FROM ${db}.campaign_redemptions redemption
            LEFT JOIN ${db}.orders order_row ON order_row.id = redemption.order_id
           WHERE (:fromDate IS NULL OR COALESCE(order_row.created_at, redemption.reserved_at) >= CAST(:fromDate AS timestamptz))
             AND (:toDate IS NULL OR COALESCE(order_row.created_at, redemption.reserved_at) < CAST(:toDate AS timestamptz))
             AND (:branchId IS NULL OR order_row.branch_id = :branchId)
           GROUP BY redemption.campaign_id
        ) redemptions ON redemptions.campaign_id = campaign.id
       WHERE (:campaignId IS NULL OR campaign.id = :campaignId)
       ORDER BY campaign.created_at DESC
    `, {
      type: QueryTypes.SELECT,
      replacements: {
        fromDate: req.query.from || null,
        toDate: req.query.to || null,
        branchId: req.query.branchId || null,
        campaignId: req.query.campaignId || null,
      },
    });
    return success(res, HTTP_STATUS.OK, "Campaign analytics retrieved.", { metrics });
  } catch (error) {
    return next(error);
  }
});

router.get("/admin/membership-tiers", authenticate, requireRoles("Admin"), async (req, res, next) => {
  try {
    const tiers = await sequelize.query(`
      SELECT id, name, minimum_monthly_orders, minimum_monthly_spend, benefits, is_active
        FROM ${db}.customer_membership_tiers
       ORDER BY minimum_monthly_orders, minimum_monthly_spend, name
    `, { type: QueryTypes.SELECT });
    return success(res, HTTP_STATUS.OK, "Membership tiers retrieved.", { tiers });
  } catch (error) {
    return next(error);
  }
});

router.put("/admin/membership-tiers", authenticate, requireRoles("Admin"), validate(membershipTiersSchema), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    await sequelize.query(`
      UPDATE ${db}.customer_membership_tiers SET is_active = false, updated_by = :actor, updated_at = now()
    `, { replacements: { actor: req.user.id }, transaction });
    const tiers = [];
    for (const tier of req.body.tiers) {
      const [saved] = await sequelize.query(`
        INSERT INTO ${db}.customer_membership_tiers(
          name, minimum_monthly_orders, minimum_monthly_spend, benefits, is_active, updated_by
        ) VALUES (:name, :orders, :spend, CAST(:benefits AS jsonb), :active, :actor)
        ON CONFLICT (name) DO UPDATE SET
          minimum_monthly_orders = EXCLUDED.minimum_monthly_orders,
          minimum_monthly_spend = EXCLUDED.minimum_monthly_spend,
          benefits = EXCLUDED.benefits,
          is_active = EXCLUDED.is_active,
          updated_by = EXCLUDED.updated_by,
          updated_at = now()
        RETURNING id, name, minimum_monthly_orders, minimum_monthly_spend, benefits, is_active
      `, {
        type: QueryTypes.SELECT,
        replacements: {
          name: tier.name,
          orders: tier.minimumMonthlyOrders,
          spend: tier.minimumMonthlySpend,
          benefits: JSON.stringify(tier.benefits),
          active: tier.isActive,
          actor: req.user.id,
        },
        transaction,
      });
      tiers.push(saved);
      await sequelize.query(`
        INSERT INTO ${db}.audit_logs(branch_id, actor_user_id, entity_type, entity_id, action, changes)
        VALUES (NULL, :actor, 'customer_membership_tier', :tierId, 'membership_tier_updated', CAST(:changes AS jsonb))
      `, {
        replacements: {
          actor: req.user.id,
          tierId: saved.id,
          changes: JSON.stringify({
            minimum_monthly_orders: tier.minimumMonthlyOrders,
            minimum_monthly_spend: tier.minimumMonthlySpend,
            benefits: tier.benefits,
            is_active: tier.isActive,
          }),
        },
        transaction,
      });
    }
    await transaction.commit();
    return success(res, HTTP_STATUS.OK, "Membership tiers updated.", { tiers });
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }
});

router.put("/admin/:id", authenticate, requireRoles("Admin"), idParams, validate(campaignUpdateSchema), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    const [current] = await sequelize.query(`
      SELECT * FROM ${db}.promotional_campaigns WHERE id = :id FOR UPDATE
    `, { type: QueryTypes.SELECT, replacements: { id: req.params.id }, transaction });
    if (!current) {
      await transaction.rollback();
      return failure(res, HTTP_STATUS.NOT_FOUND, "Campaign not found.");
    }
    const body = req.body;
    const merged = {
      ...current,
      ...body,
      configuration: body.configuration
        ? { ...current.configuration, ...body.configuration }
        : current.configuration,
    };
    const updates = await sequelize.query(`
      UPDATE ${db}.promotional_campaigns
         SET name = :name, description = :description, code = :code,
             campaign_type = :campaignType, status = :status,
             starts_at = :startsAt, ends_at = :endsAt, timezone = :timezone,
             configuration = CAST(:configuration AS jsonb), updated_by = :actor, updated_at = now()
       WHERE id = :id RETURNING *
    `, {
      type: QueryTypes.SELECT,
      replacements: {
        id: req.params.id,
        name: merged.name,
        description: merged.description,
        code: merged.code || current.code,
        campaignType: merged.campaignType || current.campaign_type,
        status: merged.status,
        startsAt: merged.startsAt || current.starts_at,
        endsAt: merged.endsAt || current.ends_at,
        timezone: merged.timezone || current.timezone,
        configuration: JSON.stringify(merged.configuration),
        actor: req.user.id,
      },
      transaction,
    });
    await writeCampaignAudit({
      campaignId: current.id,
      actorUserId: req.user.id,
      action: "updated",
      previousValues: current,
      newValues: updates[0],
      transaction,
    });
    await transaction.commit();
    return success(res, HTTP_STATUS.OK, "Campaign updated.", { campaign: updates[0] });
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    if (error.name === "SequelizeUniqueConstraintError") {
      return failure(res, HTTP_STATUS.CONFLICT, "A campaign already uses that code.");
    }
    return next(error);
  }
});

router.post("/admin/:id/clone", authenticate, requireRoles("Admin"), idParams, async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    const [source] = await sequelize.query(`
      SELECT * FROM ${db}.promotional_campaigns WHERE id = :id
    `, { type: QueryTypes.SELECT, replacements: { id: req.params.id }, transaction });
    if (!source) {
      await transaction.rollback();
      return failure(res, HTTP_STATUS.NOT_FOUND, "Campaign not found.");
    }
    const result = await sequelize.query(`
      INSERT INTO ${db}.promotional_campaigns(
        name, description, code, campaign_type, status, starts_at, ends_at,
        timezone, configuration, created_by, updated_by
      ) VALUES (:name, :description, :code, :type, 'draft', :startsAt, :endsAt, :timezone, CAST(:configuration AS jsonb), :actor, :actor)
      RETURNING *
    `, {
      type: QueryTypes.SELECT,
      replacements: {
        name: `${source.name} (copy)`,
        description: source.description,
        code: `${source.code}_COPY`,
        type: source.campaign_type,
        startsAt: source.starts_at,
        endsAt: source.ends_at,
        timezone: source.timezone,
        configuration: JSON.stringify(source.configuration),
        actor: req.user.id,
      },
      transaction,
    });
    await writeCampaignAudit({
      campaignId: result[0].id,
      actorUserId: req.user.id,
      action: "cloned",
      newValues: { sourceCampaignId: source.id },
      transaction,
    });
    await transaction.commit();
    return success(res, HTTP_STATUS.CREATED, "Campaign cloned as a draft.", { campaign: result[0] });
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }
});

router.patch("/admin/:id/status", authenticate, requireRoles("Admin"), idParams, validate(campaignStatusSchema), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    const [current] = await sequelize.query(`
      SELECT * FROM ${db}.promotional_campaigns WHERE id = :id FOR UPDATE
    `, { type: QueryTypes.SELECT, replacements: { id: req.params.id }, transaction });
    if (!current) {
      await transaction.rollback();
      return failure(res, HTTP_STATUS.NOT_FOUND, "Campaign not found.");
    }
    const previous = {
      status: current.status,
      pause_reason: current.pause_reason,
      reactivate_at: current.reactivate_at,
    };
    const reason = req.body.status === "paused" ? req.body.reason : null;
    const [updated] = await sequelize.query(`
      UPDATE ${db}.promotional_campaigns
         SET status = :status, pause_reason = :reason, reactivate_at = :reactivateAt,
             updated_by = :actor, updated_at = now()
       WHERE id = :id RETURNING *
    `, {
      type: QueryTypes.SELECT,
      replacements: {
        id: current.id,
        status: req.body.status,
        reason,
        reactivateAt: req.body.status === "paused" ? req.body.reactivateAt || null : null,
        actor: req.user.id,
      },
      transaction,
    });
    await writeCampaignAudit({
      campaignId: current.id,
      actorUserId: req.user.id,
      action: req.body.status,
      reason,
      previousValues: previous,
      newValues: { status: updated.status, pause_reason: updated.pause_reason, reactivate_at: updated.reactivate_at },
      transaction,
    });
    await transaction.commit();
    return success(res, HTTP_STATUS.OK, "Campaign status updated.", { campaign: updated });
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }
});

router.patch("/admin/bulk-status", authenticate, requireRoles("Admin"), validate(campaignBulkStatusSchema), async (req, res, next) => {
  const transaction = await sequelize.transaction();
  try {
    const currentCampaigns = await sequelize.query(`
      SELECT * FROM ${db}.promotional_campaigns
       WHERE id IN (:ids) ORDER BY id FOR UPDATE
    `, {
      type: QueryTypes.SELECT,
      replacements: { ids: req.body.campaignIds.map(String) },
      transaction,
    });
    if (currentCampaigns.length !== req.body.campaignIds.length) {
      await transaction.rollback();
      return failure(res, HTTP_STATUS.NOT_FOUND, "One or more campaigns were not found.");
    }
    const reason = req.body.status === "paused" ? req.body.reason : null;
    const campaigns = [];
    for (const current of currentCampaigns) {
      const [updated] = await sequelize.query(`
        UPDATE ${db}.promotional_campaigns
           SET status = :status, pause_reason = :reason, reactivate_at = NULL,
               updated_by = :actor, updated_at = now()
         WHERE id = :id RETURNING *
      `, {
        type: QueryTypes.SELECT,
        replacements: { id: current.id, status: req.body.status, reason, actor: req.user.id },
        transaction,
      });
      await writeCampaignAudit({
        campaignId: current.id,
        actorUserId: req.user.id,
        action: req.body.status,
        reason,
        previousValues: { status: current.status, pause_reason: current.pause_reason },
        newValues: { status: updated.status, pause_reason: updated.pause_reason },
        transaction,
      });
      campaigns.push(updated);
    }
    await transaction.commit();
    return success(res, HTTP_STATUS.OK, "Campaign statuses updated.", { campaigns });
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    return next(error);
  }
});

router.get("/admin/:id/audit", authenticate, requireRoles("Admin"), idParams, async (req, res, next) => {
  try {
    const logs = await sequelize.query(`
      SELECT * FROM ${db}.campaign_audit_logs
       WHERE campaign_id = :id ORDER BY created_at DESC LIMIT 200
    `, { type: QueryTypes.SELECT, replacements: { id: req.params.id } });
    return success(res, HTTP_STATUS.OK, "Campaign audit history retrieved.", { logs });
  } catch (error) {
    return next(error);
  }
});

router.get("/admin/:id/redemptions", authenticate, requireRoles("Admin"), idParams, async (req, res, next) => {
  try {
    const redemptions = await sequelize.query(`
      SELECT redemption.id, redemption.status, redemption.discount_amount,
             redemption.order_id, redemption.reserved_at, redemption.redeemed_at,
             customer.first_name, customer.last_name, customer.email, customer.phone_number
        FROM ${db}.campaign_redemptions redemption
        JOIN ${db}.users customer ON customer.id = redemption.customer_id
       WHERE redemption.campaign_id = :campaignId
       ORDER BY redemption.reserved_at DESC, redemption.id DESC
       LIMIT 5000
    `, { type: QueryTypes.SELECT, replacements: { campaignId: req.params.id } });
    return success(res, HTTP_STATUS.OK, "Campaign redemptions retrieved.", { redemptions });
  } catch (error) {
    return next(error);
  }
});

export default router;