import crypto from "node:crypto";
import { QueryTypes } from "sequelize";
import { databaseSchema, sequelize } from "../config/database.js";
import { campaignConfigurationSchema } from "../validators/promotionalCampaigns.js";
import { logger } from "../utils/logger.js";

const schema = `"${databaseSchema}"`;

function localizedParts(date, timezone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  return Object.fromEntries(parts.map(({ type, value }) => [type, value]));
}

function clockMatches(clock, startsAt, endsAt) {
  if (!startsAt || !endsAt) return true;
  if (startsAt <= endsAt) return clock >= startsAt && clock <= endsAt;
  return clock >= startsAt || clock <= endsAt;
}

function campaignConfig(campaign) {
  return campaignConfigurationSchema.parse(campaign.configuration || {});
}

function customerIdentityHash(context) {
  const contact = context.phoneNumber
    ? `phone:${context.phoneNumber.replace(/\D/g, "")}`
    : context.email
      ? `email:${context.email.trim().toLowerCase()}`
      : null;
  if (!contact) return null;
  const secret = process.env.JWT_ACCESS_SECRET;
  if (!secret) {
    throw Object.assign(new Error("Welcome offers require the customer identity-hash secret to be configured."), { status: 503 });
  }
  return crypto.createHmac("sha256", secret).update(contact).digest("hex");
}

async function calculateCustomerMembership(customerId, transaction) {
  const [summary] = await sequelize.query(`
    SELECT COUNT(*) FILTER (
             WHERE upper(order_row.status) = 'COMPLETED'
                 AND upper(COALESCE(order_row.payment_status, '')) <> 'REFUNDED'
           )::integer AS qualifying_orders,
           COALESCE(SUM(order_row.total_amount) FILTER (
             WHERE upper(order_row.status) = 'COMPLETED'
               AND upper(COALESCE(order_row.payment_status, '')) <> 'REFUNDED'
           ), 0)::numeric AS qualifying_spend
      FROM ${schema}.orders order_row
     WHERE order_row.customer_user_id = :customerId
       AND COALESCE(order_row.completed_at, order_row.updated_at) >= date_trunc('month', now())
       AND COALESCE(order_row.completed_at, order_row.updated_at) < date_trunc('month', now()) + interval '1 month'
  `, { type: QueryTypes.SELECT, replacements: { customerId }, transaction });
  const tiers = await sequelize.query(`
    SELECT id, name, minimum_monthly_orders, minimum_monthly_spend, benefits
      FROM ${schema}.customer_membership_tiers
     WHERE is_active = true
     ORDER BY minimum_monthly_orders DESC, minimum_monthly_spend DESC, id DESC
  `, {
    type: QueryTypes.SELECT,
    transaction,
  });
  const tier = tiers.find((candidate) =>
    Number(candidate.minimum_monthly_orders) <= Number(summary.qualifying_orders) &&
    Number(candidate.minimum_monthly_spend) <= Number(summary.qualifying_spend));
  return {
    qualifyingOrders: Number(summary.qualifying_orders),
    qualifyingSpend: Number(summary.qualifying_spend),
    tier: tier || null,
    tiers,
  };
}

async function campaignCapacityReason(campaign, customerId, discountAmount, transaction) {
  const configuration = campaignConfig(campaign);
  const [counts] = await sequelize.query(`
    SELECT COUNT(*)::integer AS total,
           COUNT(*) FILTER (WHERE customer_id = :customerId)::integer AS customer_total,
           COUNT(DISTINCT customer_id)::integer AS eligible_customers,
           COALESCE(SUM(discount_amount), 0)::numeric AS budget_used
      FROM ${schema}.campaign_redemptions
     WHERE campaign_id = :campaignId AND status IN ('reserved', 'redeemed')
  `, {
    type: QueryTypes.SELECT,
    replacements: { campaignId: campaign.id, customerId },
    transaction,
  });
  if (configuration.maximumUsage != null && counts.total >= configuration.maximumUsage) {
    return "This offer has reached its redemption limit.";
  }
  if (configuration.maxEligibleCustomers != null &&
      counts.eligible_customers >= configuration.maxEligibleCustomers &&
      counts.customer_total === 0) {
    return "This offer has reached its customer limit.";
  }
  if (configuration.perCustomerUsageLimit != null &&
      counts.customer_total >= configuration.perCustomerUsageLimit) {
    return "You have reached the usage limit for this offer.";
  }
  if (configuration.maximumBudget != null &&
      Number(counts.budget_used) + Number(discountAmount) > configuration.maximumBudget) {
    return "This offer has reached its discount budget.";
  }
  return null;
}

export function evaluateCampaign(campaign, context, now = new Date()) {
  const configuration = campaignConfig(campaign);
  const reject = (reason) => ({ eligible: false, reason, discountAmount: 0 });
  const scheduledNowActive = campaign.status === "scheduled" &&
    now >= new Date(campaign.starts_at) && now < new Date(campaign.ends_at);
  if (campaign.status !== "active" && !scheduledNowActive) {
    return reject(campaign.status === "paused" ? campaign.pause_reason || "This offer is temporarily paused." : "This offer is not active.");
  }
  if (now < new Date(campaign.starts_at) || now >= new Date(campaign.ends_at)) {
    return reject("This offer is not currently available.");
  }
  if (configuration.audience === "selected_customers" &&
      !configuration.customerIds.some((id) => String(id) === String(context.customerId))) {
    return reject("This offer is not available to your account.");
  }
  if (configuration.audience === "new_customers" && context.completedOrderCount > 0) {
    return reject("This offer is only available to new customers.");
  }
  if (configuration.audience === "existing_customers" && context.completedOrderCount < 1) {
    return reject("This offer is only available to existing customers.");
  }
  if (configuration.automaticApplication && !context.identityVerified) {
    return reject("Verify your account before using a new-customer welcome offer.");
  }
  if (configuration.segments.length &&
      !configuration.segments.some((segment) => context.segments?.includes(segment))) {
    return reject("Your account does not meet this offer's customer eligibility.");
  }
  if (configuration.audience === "segments" &&
      !configuration.segments.some((segment) => context.segments?.includes(segment))) {
    return reject("Your account does not meet this offer's customer eligibility.");
  }
  if (configuration.requiresCollection && !context.isCollected) {
    return reject("Collect this offer before applying it.");
  }
  if (configuration.branchIds.length &&
      !configuration.branchIds.some((id) => String(id) === String(context.branchId))) {
    return reject("This offer is not available at the selected branch.");
  }
  if (configuration.fulfillmentTypes.length && !configuration.fulfillmentTypes.includes(context.fulfillmentType)) {
    return reject("This offer is not available for the selected fulfillment type.");
  }
  if (configuration.discountTarget === "delivery_fee" && context.fulfillmentType !== "delivery") {
    return reject("This welcome offer is only available on delivery orders.");
  }

  const scheduledAt = context.scheduledAt ? new Date(context.scheduledAt) : null;
  if (campaign.campaign_type === "preorder") {
    if (!scheduledAt || Number.isNaN(scheduledAt.getTime()) || scheduledAt <= now) {
      return reject("A future scheduled order is required for this pre-order offer.");
    }
    const advanceHours = (scheduledAt.getTime() - now.getTime()) / 3_600_000;
    if (advanceHours < configuration.minAdvanceBookingHours) {
      return reject(`Book at least ${configuration.minAdvanceBookingHours} hours in advance.`);
    }
    if (configuration.maxAdvanceBookingDays != null &&
        advanceHours > configuration.maxAdvanceBookingDays * 24) {
      return reject("The scheduled date is outside this offer's advance booking window.");
    }
    if (configuration.bookingCutoffAt && now >= new Date(configuration.bookingCutoffAt)) {
      return reject("The booking cutoff for this offer has passed.");
    }
  } else if (scheduledAt && scheduledAt <= now) {
    return reject("Scheduled orders must be in the future.");
  }

  const eventDate = scheduledAt || now;
  const local = localizedParts(eventDate, campaign.timezone);
  if (configuration.blackoutDates.includes(`${local.year}-${local.month}-${local.day}`)) {
    return reject("This offer is unavailable on the selected date.");
  }
  if (configuration.eligibleDates.length &&
      !configuration.eligibleDates.includes(`${local.year}-${local.month}-${local.day}`)) {
    return reject("This offer is unavailable on the selected date.");
  }
  if (configuration.weekdays.length) {
    const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    if (!configuration.weekdays.includes(weekdays.indexOf(local.weekday))) {
      return reject("This offer is not available on this day.");
    }
  }
  const localClock = `${local.hour}:${local.minute}`;
  if (!clockMatches(localClock, configuration.startTime, configuration.endTime)) {
    return reject("This offer is outside its available time.");
  }
  if (scheduledAt && configuration.timeSlots.length &&
      !configuration.timeSlots.some((slot) => clockMatches(localClock, slot.startsAt, slot.endsAt))) {
    return reject("This offer is not available for the selected time slot.");
  }

  const totalQuantity = context.items.reduce((sum, item) => sum + Number(item.quantity), 0);
  if (totalQuantity < configuration.minimumQuantity) {
    return reject(`Add at least ${configuration.minimumQuantity} items to use this offer.`);
  }
  const selectedItemIds = new Set(configuration.menuItemIds.map(String));
  const selectedCategoryIds = new Set(configuration.categoryIds.map(String));
  const eligibleItems = context.items.filter((item) =>
    (!selectedItemIds.size || selectedItemIds.has(String(item.menuItemId))) &&
    (!selectedCategoryIds.size || selectedCategoryIds.has(String(item.categoryId))));
  if ((selectedItemIds.size || selectedCategoryIds.size) && !eligibleItems.length) {
    return reject("Add an eligible menu item to use this offer.");
  }
  if (Number(context.subtotal) < configuration.minimumOrderAmount) {
    return reject(`The minimum order amount for this offer is ₹${configuration.minimumOrderAmount.toFixed(2)}.`);
  }

  const eligibleSubtotal = eligibleItems.length
    ? eligibleItems.reduce((sum, item) => sum + Number(item.price) * Number(item.quantity), 0)
    : Number(context.subtotal);
  const discountBase = configuration.discountTarget === "delivery_fee"
    ? Number(context.deliveryFee || 0)
    : eligibleSubtotal;
  let discountAmount = configuration.discountType === "percentage"
    ? discountBase * configuration.discountValue / 100
    : configuration.discountValue;
  if (configuration.maximumDiscount != null) discountAmount = Math.min(discountAmount, configuration.maximumDiscount);
  discountAmount = Math.floor(Math.min(discountAmount, discountBase) * 100) / 100;
  return { eligible: discountAmount > 0, reason: discountAmount > 0 ? null : "This offer does not apply a discount to this order.", discountAmount, configuration };
}

export async function getCustomerCampaignContext(customerId, transaction) {
  const [customer] = await sequelize.query(`
    SELECT u.id, u.created_at, u.profile_picture_url, u.birth_date,
           u.is_verified, u.status, u.phone_number, u.email,
           COUNT(o.id) FILTER (
             WHERE upper(o.status) = 'COMPLETED' AND upper(COALESCE(o.payment_status, '')) <> 'REFUNDED'
           )::integer AS completed_order_count,
           COALESCE(SUM(o.total_amount) FILTER (
             WHERE upper(o.status) = 'COMPLETED' AND upper(COALESCE(o.payment_status, '')) <> 'REFUNDED'
           ), 0)::numeric AS completed_spend,
           MAX(o.completed_at) FILTER (
             WHERE upper(o.status) = 'COMPLETED' AND upper(COALESCE(o.payment_status, '')) <> 'REFUNDED'
           ) AS last_completed_order_at,
           COUNT(o.id) FILTER (WHERE o.scheduled_at IS NOT NULL)::integer AS scheduled_order_count
      FROM ${schema}.users u
      LEFT JOIN ${schema}.orders o ON o.customer_user_id = u.id
     WHERE u.id = :customerId
     GROUP BY u.id
  `, { type: QueryTypes.SELECT, replacements: { customerId }, transaction });
  if (!customer) return null;
  const count = Number(customer.completed_order_count);
  const membership = await calculateCustomerMembership(customerId, transaction);
  const segments = [];
  if (count === 0) segments.push("new_customers", "first_time_buyers");
  else segments.push("existing_customers");
  const silverThreshold = membership.tiers.find((tier) => tier.name.toLowerCase() === "silver");
  const platinumThreshold = membership.tiers.find((tier) => tier.name.toLowerCase() === "platinum");
  if (silverThreshold && membership.qualifyingOrders >= Number(silverThreshold.minimum_monthly_orders)) {
    segments.push("regular_customers");
  }
  if (platinumThreshold && membership.qualifyingOrders >= Number(platinumThreshold.minimum_monthly_orders)) {
    segments.push("high_frequency");
  }
  if (membership.tiers.some((tier) =>
    Number(tier.minimum_monthly_spend) > 0 && membership.qualifyingSpend >= Number(tier.minimum_monthly_spend))) {
    segments.push("high_spending");
  }
  if (Number(customer.scheduled_order_count) > 0) segments.push("preorder");
  if (customer.birth_date) {
    const birthMonthDay = String(customer.birth_date).slice(5, 10);
    if (birthMonthDay === new Date().toISOString().slice(5, 10)) segments.push("birthday");
  }
  if (customer.last_completed_order_at &&
      new Date(customer.last_completed_order_at).getTime() < Date.now() - 90 * 86400000) {
    segments.push("inactive");
  }
  if (membership.tier) segments.push(membership.tier.name.toLowerCase());
  return {
    customerId: String(customer.id),
    identityVerified: customer.is_verified === true && String(customer.status).toLowerCase() === "active",
    phoneNumber: customer.phone_number || null,
    email: customer.email || null,
    completedOrderCount: count,
    completedSpend: Number(customer.completed_spend),
    monthlyOrderCount: membership.qualifyingOrders,
    monthlySpend: membership.qualifyingSpend,
    membershipTier: membership.tier?.name || null,
    segments,
  };
}

export async function getAutomaticWelcomeOfferEligibility({
  customerId,
  fulfillmentType,
  branchId,
  items,
  subtotal,
  deliveryFee,
  scheduledAt,
  transaction,
}) {
  const context = await getCustomerCampaignContext(customerId, transaction);
  if (!context) return { offers: [], reason: "Customer account was not found.", identityHash: null };
  const campaigns = await sequelize.query(`
    SELECT * FROM ${schema}.promotional_campaigns
     WHERE campaign_type = 'customer'
       AND configuration->>'automaticApplication' = 'true'
       AND status IN ('active', 'scheduled', 'paused')
       AND ends_at > now()
     ORDER BY COALESCE((configuration->>'priority')::integer, 0) DESC, starts_at, id
     ${transaction ? "FOR UPDATE" : ""}
  `, { type: QueryTypes.SELECT, transaction });
  if (!campaigns.length) {
    return { offers: [], reason: "No welcome offers are currently available.", identityHash: null, context };
  }
  if (context.phoneNumber || context.email) {
    const identityLockKeys = [
      context.phoneNumber ? `welcome-phone:${context.phoneNumber.replace(/\D/g, "")}` : null,
      context.email ? `welcome-email:${context.email.trim().toLowerCase()}` : null,
    ].filter(Boolean).sort();
    if (transaction) {
      for (const lockKey of identityLockKeys) {
        await sequelize.query("SELECT pg_advisory_xact_lock(hashtext(:lockKey))", {
          replacements: { lockKey },
          transaction,
        });
      }
    }
  }
  if (!context.identityVerified) {
    return {
      offers: [],
      reason: "Verify your account and contact details to unlock new-customer offers.",
      identityHash: null,
      context,
    };
  }
  let identityHash;
  try {
    identityHash = customerIdentityHash(context);
  } catch (error) {
    if (error.status !== 503) throw error;
    return {
      offers: [],
      reason: "New-customer offers are temporarily unavailable. Please continue without the offer.",
      identityHash: null,
      context,
    };
  }
  if (!identityHash) {
    return {
      offers: [],
      reason: "Verify your account and contact details to unlock new-customer offers.",
      identityHash,
      context,
    };
  }

  const normalizedPhone = context.phoneNumber?.replace(/\D/g, "") || null;
  const normalizedEmail = context.email?.trim().toLowerCase() || null;
  const duplicateAccounts = await sequelize.query(`
    SELECT EXISTS (
      SELECT 1 FROM ${schema}.users other_user
       WHERE other_user.id <> :customerId
         AND (
           (:phone IS NOT NULL AND regexp_replace(COALESCE(other_user.phone_number, ''), '[^0-9]', '', 'g') = :phone)
           OR (:email IS NOT NULL AND lower(COALESCE(other_user.email, '')) = :email)
         )
    ) AS has_duplicate
  `, {
    type: QueryTypes.SELECT,
    replacements: { customerId, phone: normalizedPhone, email: normalizedEmail },
    transaction,
  });
  if (duplicateAccounts[0]?.has_duplicate) {
    return {
      offers: [],
      reason: "This verified contact is already linked to another account and cannot claim a new-customer offer.",
      identityHash,
      context,
    };
  }

  const priorWelcomeRedemptions = await sequelize.query(`
    SELECT redemption.id
      FROM ${schema}.campaign_redemptions redemption
      JOIN ${schema}.promotional_campaigns campaign ON campaign.id = redemption.campaign_id
     WHERE (redemption.customer_id = :customerId OR redemption.identity_hash = :identityHash)
       AND redemption.status IN ('reserved', 'redeemed')
       AND campaign.configuration->>'automaticApplication' = 'true'
     LIMIT 1
  `, {
    type: QueryTypes.SELECT,
    replacements: { customerId, identityHash },
    transaction,
  });
  if (context.completedOrderCount > 0 || priorWelcomeRedemptions.length) {
    return {
      offers: [],
      reason: context.completedOrderCount > 0
        ? "New-customer offers are only available before your first completed order."
        : "A first-order welcome benefit has already been reserved or redeemed for this account.",
      identityHash,
      context,
    };
  }

  const offers = [];
  for (const campaign of campaigns) {
    const configuration = campaignConfig(campaign);
    const eligibility = items
      ? evaluateCampaign(campaign, {
          ...context,
          identityVerified: true,
          fulfillmentType,
          branchId,
          items,
          subtotal,
          deliveryFee,
          scheduledAt,
          isCollected: false,
        })
      : null;
    let reason = eligibility?.reason ||
      (campaign.status === "paused"
        ? campaign.pause_reason || "This offer is temporarily paused."
        : campaign.status === "scheduled" ? "This offer is scheduled and is not active yet." : null);
    let eligible = eligibility?.eligible ?? (
      campaign.status === "active" &&
      new Date(campaign.starts_at) <= new Date() &&
      new Date(campaign.ends_at) > new Date()
    );
    if (eligible) {
      reason = await campaignCapacityReason(campaign, customerId, eligibility?.discountAmount || 0, transaction);
      if (reason) eligible = false;
    }
    offers.push({
      campaign,
      eligible,
      reason,
      discountAmount: eligibility?.discountAmount || 0,
      configuration,
    });
  }
  return {
    offers,
    identityHash,
    context,
    reason: offers.find((offer) => offer.eligible)?.reason ||
      offers.find((offer) => offer.reason)?.reason || "No welcome offers are currently available.",
  };
}

export async function getCustomerMembershipInfo(customerId, transaction) {
  const membership = await calculateCustomerMembership(customerId, transaction);
  await sequelize.query(`
    INSERT INTO ${schema}.customer_membership_history(
      customer_id, tier_id, evaluated_month, qualifying_orders, qualifying_spend
    ) VALUES (
      :customerId, :tierId, date_trunc('month', current_date)::date, :orders, :spend
    )
    ON CONFLICT (customer_id, evaluated_month)
    DO UPDATE SET tier_id = EXCLUDED.tier_id,
                  qualifying_orders = EXCLUDED.qualifying_orders,
                  qualifying_spend = EXCLUDED.qualifying_spend
  `, {
    replacements: {
      customerId,
      tierId: membership.tier?.id || null,
      orders: membership.qualifyingOrders,
      spend: membership.qualifyingSpend,
    },
    transaction,
  });
  return {
    tier: membership.tier ? {
      id: String(membership.tier.id),
      name: membership.tier.name,
      benefits: membership.tier.benefits,
    } : null,
    qualifyingOrders: membership.qualifyingOrders,
    qualifyingSpend: membership.qualifyingSpend,
    evaluationPolicy: "calendar_month_completed_orders_excluding_refunds",
  };
}

export async function findCampaignByCode(code, transaction, lock = false) {
  const rows = await sequelize.query(`
    SELECT * FROM ${schema}.promotional_campaigns
     WHERE lower(code) = lower(:code)
     ${lock ? "FOR UPDATE" : ""}
  `, { type: QueryTypes.SELECT, replacements: { code }, transaction });
  return rows[0] || null;
}

export async function reserveCampaignRedemption({
  campaign,
  customerId,
  orderId,
  idempotencyKey,
  discountAmount,
  identityHash = null,
  transaction,
}) {
  const previous = await sequelize.query(`
    SELECT id, status, discount_amount, order_id
      FROM ${schema}.campaign_redemptions
     WHERE customer_id = :customerId AND idempotency_key = :idempotencyKey
     FOR UPDATE
  `, {
    type: QueryTypes.SELECT,
    replacements: { customerId, idempotencyKey },
    transaction,
  });
  if (previous[0]) {
    if (String(previous[0].order_id) === String(orderId) && previous[0].status !== "released") {
      return Number(previous[0].discount_amount);
    }
    throw Object.assign(new Error("This checkout has already reserved a campaign offer."), { status: 409 });
  }
  const configuration = campaignConfig(campaign);
  const counts = await sequelize.query(`
    SELECT COUNT(*)::integer AS total,
           COUNT(*) FILTER (WHERE customer_id = :customerId)::integer AS customer_total,
           COUNT(DISTINCT customer_id)::integer AS eligible_customers,
           COALESCE(SUM(discount_amount), 0)::numeric AS budget_used
      FROM ${schema}.campaign_redemptions
     WHERE campaign_id = :campaignId AND status IN ('reserved','redeemed')
  `, {
    type: QueryTypes.SELECT,
    replacements: { campaignId: campaign.id, customerId },
    transaction,
  });
  if (configuration.maximumUsage != null && counts[0].total >= configuration.maximumUsage) {
    throw Object.assign(new Error("This offer has reached its redemption limit."), { status: 409 });
  }
  if (configuration.maxEligibleCustomers != null &&
      counts[0].eligible_customers >= configuration.maxEligibleCustomers &&
      counts[0].customer_total === 0) {
    throw Object.assign(new Error("This offer has reached its customer limit."), { status: 409 });
  }
  if (configuration.maximumBudget != null &&
      Number(counts[0].budget_used) + Number(discountAmount) > configuration.maximumBudget) {
    throw Object.assign(new Error("This offer has reached its discount budget."), { status: 409 });
  }
  if (configuration.perCustomerUsageLimit != null &&
      counts[0].customer_total >= configuration.perCustomerUsageLimit) {
    throw Object.assign(new Error("You have reached the usage limit for this offer."), { status: 409 });
  }
  const rows = await sequelize.query(`
    INSERT INTO ${schema}.campaign_redemptions(
      campaign_id, customer_id, order_id, idempotency_key, status, discount_amount, identity_hash
    ) VALUES (:campaignId, :customerId, :orderId, :idempotencyKey, 'reserved', :discountAmount, :identityHash)
    RETURNING id
  `, {
    type: QueryTypes.SELECT,
    replacements: {
      campaignId: campaign.id, customerId, orderId, idempotencyKey, discountAmount,
      identityHash,
    },
    transaction,
  });
  return Number(discountAmount);
}

export async function attachCampaignRedemptionToOrder(customerId, idempotencyKey, orderId, transaction) {
  await sequelize.query(`
    UPDATE ${schema}.campaign_redemptions
       SET order_id = :orderId
     WHERE customer_id = :customerId AND idempotency_key = :idempotencyKey
       AND status = 'reserved'
  `, { replacements: { customerId, idempotencyKey, orderId }, transaction });
}

export async function releaseCampaignRedemptionsForOrder(orderId, transaction) {
  await sequelize.query(`
    UPDATE ${schema}.campaign_redemptions redemption
       SET status = 'released', released_at = now()
      FROM ${schema}.promotional_campaigns campaign
     WHERE redemption.campaign_id = campaign.id
       AND redemption.order_id = :orderId
       AND redemption.status = 'reserved'
       AND COALESCE((campaign.configuration->>'reservationReleaseOnCancellation')::boolean, true)
  `, { replacements: { orderId }, transaction });
}

export async function finalizeCampaignRedemptionsForOrder(orderId, transaction) {
  await sequelize.query(`
    UPDATE ${schema}.campaign_redemptions
       SET status = 'redeemed', redeemed_at = now()
     WHERE order_id = :orderId AND status = 'reserved'
  `, { replacements: { orderId }, transaction });
}

export async function writeCampaignAudit({
  campaignId,
  actorUserId = null,
  action,
  reason = null,
  previousValues = {},
  newValues = {},
  transaction,
}) {
  await sequelize.query(`
    INSERT INTO ${schema}.campaign_audit_logs(
      campaign_id, actor_user_id, action, reason, previous_values, new_values
    ) VALUES (:campaignId, :actorUserId, :action, :reason, CAST(:previousValues AS jsonb), CAST(:newValues AS jsonb))
  `, {
    replacements: {
      campaignId, actorUserId, action, reason,
      previousValues: JSON.stringify(previousValues),
      newValues: JSON.stringify(newValues),
    },
    transaction,
  });
}

export function startCampaignScheduler() {
  let running = false;
  const activateDueCampaigns = async () => {
    if (running) return;
    running = true;
    let transaction;
    try {
      transaction = await sequelize.transaction();
      const activated = await sequelize.query(`
        WITH due AS (
          SELECT id, status AS previous_status, pause_reason AS previous_reason
            FROM ${schema}.promotional_campaigns
           WHERE (status = 'scheduled' AND starts_at <= now() AND ends_at > now())
              OR (status = 'paused' AND reactivate_at <= now() AND ends_at > now())
           FOR UPDATE SKIP LOCKED
        )
        UPDATE ${schema}.promotional_campaigns campaign
           SET status = 'active', pause_reason = NULL, reactivate_at = NULL, updated_at = now()
          FROM due
         WHERE campaign.id = due.id
        RETURNING campaign.id, due.previous_status, due.previous_reason
      `, { type: QueryTypes.SELECT, transaction });
      for (const campaign of activated) {
        await writeCampaignAudit({
          campaignId: campaign.id,
          action: campaign.previous_status === "paused" ? "auto_reactivated" : "auto_activated",
          reason: campaign.previous_reason,
          previousValues: { status: campaign.previous_status, pause_reason: campaign.previous_reason },
          newValues: { status: "active", pause_reason: null },
          transaction,
        });
      }
      await transaction.commit();
    } catch (error) {
      if (transaction && !transaction.finished) await transaction.rollback();
      logger.error("Promotional campaign scheduler failed", {
        eventType: "application_error",
        error,
      });
    } finally {
      running = false;
    }
  };
  void activateDueCampaigns();
  return setInterval(activateDueCampaigns, 60 * 1000);
}