import { Router } from "express";
import { HomeBanner } from "../models/index.js";
import { authenticate, requireRoles } from "../middlewares/auth.js";
import { HTTP_STATUS } from "../config/httpStatus.js";
import { failure, success } from "../utils/response.js";
import {
  decodeHomeBannerImage,
  HOME_BANNER_TYPES,
  isHomeBannerScheduled,
  toPublicHomeBanner,
} from "../services/homeBanners.js";

const router = Router();
const publicBannerAttributes = [
  "id", "title", "campaign_type", "alt_text", "starts_at", "ends_at",
  "campaign_type_label", "display_order", "is_active", "is_default", "mobile_content_type",
];
const adminBannerAttributes = [
  "id", "title", "campaign_type", "campaign_type_label", "alt_text", "starts_at", "ends_at",
  "display_order", "is_active", "is_default", "content_type",
  "mobile_content_type", "created_at", "updated_at",
];

function bannerDto(banner) {
  return {
    id: String(banner.id),
    title: banner.title,
    campaignType: banner.campaign_type,
    customTypeLabel: banner.campaign_type_label,
    altText: banner.alt_text,
    startsAt: banner.starts_at,
    endsAt: banner.ends_at,
    displayOrder: banner.display_order,
    isActive: banner.is_active,
    isDefault: banner.is_default,
    contentType: banner.content_type,
    mobileContentType: banner.mobile_content_type,
    hasMobileImage: Boolean(banner.mobile_content_type),
    createdAt: banner.created_at,
    updatedAt: banner.updated_at,
  };
}

export function validateCampaign(body, { creating = false } = {}) {
  body = body && typeof body === "object" ? body : {};
  const errors = [];
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const campaignType = body.campaignType;
  const customTypeLabel = typeof body.customTypeLabel === "string" ? body.customTypeLabel.trim() : "";
  const altText = typeof body.altText === "string" ? body.altText.trim() : "";
  const displayOrder = Number(body.displayOrder ?? 0);
  const startsAt = body.startsAt ? new Date(body.startsAt) : null;
  const endsAt = body.endsAt ? new Date(body.endsAt) : null;

  if (!title || title.length > 120) errors.push("Enter a title of 1 to 120 characters.");
  if (!HOME_BANNER_TYPES.includes(campaignType)) errors.push("Choose a valid campaign type.");
  if (campaignType === "custom" && (!customTypeLabel || customTypeLabel.length > 48)) {
    errors.push("Enter a custom campaign type name of 1 to 48 characters.");
  }
  if (campaignType !== "custom" && customTypeLabel) {
    errors.push("A custom type name is only allowed for a custom campaign.");
  }
  if (altText.length > 180) errors.push("Alternative text must be 180 characters or fewer.");
  if (!Number.isInteger(displayOrder) || displayOrder < 0 || displayOrder > 9999) errors.push("Display order must be a whole number between 0 and 9999.");
  if (body.startsAt && Number.isNaN(startsAt.getTime())) errors.push("The start date is invalid.");
  if (body.endsAt && Number.isNaN(endsAt.getTime())) errors.push("The end date is invalid.");
  if (startsAt && endsAt && startsAt >= endsAt) errors.push("The end date must be after the start date.");
  if (creating && (typeof body.contentType !== "string" || typeof body.imageBase64 !== "string")) {
    errors.push("Upload a banner image.");
  }
  if (errors.length) throw Object.assign(new Error(errors[0]), { status: HTTP_STATUS.BAD_REQUEST });

  return {
    title,
    campaign_type: campaignType,
    campaign_type_label: campaignType === "custom" ? customTypeLabel : null,
    alt_text: altText || null,
    display_order: displayOrder,
    starts_at: startsAt,
    ends_at: endsAt,
  };
}

function sendBannerImage(res, banner, variant = "desktop", isPublic = true) {
  const isMobile = variant === "mobile" && banner.mobile_image_data;
  const image = isMobile ? banner.mobile_image_data : banner.image_data;
  const contentType = isMobile ? banner.mobile_content_type : banner.content_type;
  if (!image || !contentType) {
    return failure(res, HTTP_STATUS.NOT_FOUND, "Banner image not found.");
  }
  res.set("Content-Type", contentType);
  res.set("Cache-Control", isPublic ? "public, max-age=60" : "private, no-store");
  if (isPublic) res.set("Cross-Origin-Resource-Policy", "cross-origin");
  return res.status(HTTP_STATUS.OK).send(image);
}

router.get("/", async (req, res, next) => {
  try {
    const records = await HomeBanner.findAll({
      attributes: publicBannerAttributes,
      order: [["display_order", "ASC"], ["id", "ASC"]],
    });
    const defaultBanner = records.find((banner) => banner.is_default);
    const banners = records
      .filter((banner) => !banner.is_default && isHomeBannerScheduled(banner))
      .map(toPublicHomeBanner);
    return success(res, HTTP_STATUS.OK, "Home banners retrieved.", {
      defaultBannerEnabled: defaultBanner?.is_active === true,
      banners,
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/:id/image", async (req, res, next) => {
  try {
    const banner = await HomeBanner.findByPk(req.params.id, {
      attributes: [
        "id", "is_active", "is_default", "starts_at", "ends_at",
        "image_data", "content_type", "mobile_image_data", "mobile_content_type",
      ],
    });
    if (!banner || banner.is_default || !isHomeBannerScheduled(banner)) {
      return failure(res, HTTP_STATUS.NOT_FOUND, "Banner image not found.");
    }
    return sendBannerImage(res, banner, req.query.variant === "mobile" ? "mobile" : "desktop");
  } catch (error) {
    return next(error);
  }
});

router.use(authenticate, requireRoles("Admin"));

router.get("/admin/list", async (req, res, next) => {
  try {
    const banners = await HomeBanner.findAll({
      attributes: adminBannerAttributes,
      order: [["is_default", "DESC"], ["display_order", "ASC"], ["id", "ASC"]],
    });
    return success(res, HTTP_STATUS.OK, "Home banner campaigns retrieved.", banners.map(bannerDto));
  } catch (error) {
    return next(error);
  }
});

router.get("/admin/:id/image", async (req, res, next) => {
  try {
    const banner = await HomeBanner.findByPk(req.params.id, {
      attributes: [
        "id", "image_data", "content_type",
        "mobile_image_data", "mobile_content_type",
      ],
    });
    if (!banner || banner.is_default) return failure(res, HTTP_STATUS.NOT_FOUND, "Banner image not found.");
    return sendBannerImage(res, banner, req.query.variant === "mobile" ? "mobile" : "desktop", false);
  } catch (error) {
    return next(error);
  }
});

router.put("/admin/default", async (req, res, next) => {
  try {
    if (typeof req.body?.isActive !== "boolean") {
      return failure(res, HTTP_STATUS.BAD_REQUEST, "Choose whether the default home banner is enabled.");
    }
    const banner = await HomeBanner.findOne({ where: { is_default: true } });
    if (!banner) throw new Error("The default home banner record is missing.");
    await banner.update({ is_active: req.body.isActive });
    return success(res, HTTP_STATUS.OK, "Default home banner updated.", { isActive: banner.is_active });
  } catch (error) {
    return next(error);
  }
});

router.post("/admin", async (req, res, next) => {
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const values = validateCampaign(body, { creating: true });
    if (typeof body.isActive !== "boolean") {
      return failure(res, HTTP_STATUS.BAD_REQUEST, "Choose whether this banner is enabled.");
    }
    values.image_data = decodeHomeBannerImage(body.contentType, body.imageBase64);
    values.content_type = body.contentType;
    if (body.mobileImageBase64) {
      values.mobile_image_data = decodeHomeBannerImage(
        body.mobileContentType,
        body.mobileImageBase64,
      );
      values.mobile_content_type = body.mobileContentType;
    }
    values.is_active = body.isActive;
    values.is_default = false;
    const banner = await HomeBanner.create(values);
    return success(res, HTTP_STATUS.CREATED, "Home banner campaign created.", bannerDto(banner));
  } catch (error) {
    return next(error);
  }
});

router.put("/admin/:id", async (req, res, next) => {
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const banner = await HomeBanner.findByPk(req.params.id);
    if (!banner || banner.is_default) {
      return failure(res, HTTP_STATUS.NOT_FOUND, "Home banner campaign not found.");
    }
    const values = validateCampaign(body);
    if (typeof body.isActive !== "boolean") {
      return failure(res, HTTP_STATUS.BAD_REQUEST, "Choose whether this banner is enabled.");
    }
    values.is_active = body.isActive;
    if (body.imageBase64) {
      values.image_data = decodeHomeBannerImage(body.contentType, body.imageBase64);
      values.content_type = body.contentType;
    }
    if (body.mobileImageBase64) {
      values.mobile_image_data = decodeHomeBannerImage(
        body.mobileContentType,
        body.mobileImageBase64,
      );
      values.mobile_content_type = body.mobileContentType;
    } else if (body.removeMobileImage === true) {
      values.mobile_image_data = null;
      values.mobile_content_type = null;
    }
    await banner.update(values);
    return success(res, HTTP_STATUS.OK, "Home banner campaign updated.", bannerDto(banner));
  } catch (error) {
    return next(error);
  }
});

router.delete("/admin/:id", async (req, res, next) => {
  try {
    const banner = await HomeBanner.findByPk(req.params.id);
    if (!banner || banner.is_default) {
      return failure(res, HTTP_STATUS.NOT_FOUND, "Home banner campaign not found.");
    }
    await banner.destroy();
    return success(res, HTTP_STATUS.OK, "Home banner campaign deleted.", { id: String(banner.id) });
  } catch (error) {
    return next(error);
  }
});

export default router;
