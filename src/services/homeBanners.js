export const MAX_HOME_BANNER_BYTES = 5 * 1024 * 1024;
export const HOME_BANNER_TYPES = [
  "festival",
  "offer",
  "weekend",
  "combo",
  "new_offers",
  "user_offers",
  "custom",
];
export const HOME_BANNER_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];

const imageSignatures = {
  "image/jpeg": (buffer) => buffer.length >= 4 &&
    buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff &&
    buffer[buffer.length - 2] === 0xff && buffer[buffer.length - 1] === 0xd9,
  "image/png": (buffer) => buffer.length >= 24 &&
    buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    buffer.toString("ascii", 12, 16) === "IHDR",
  "image/webp": (buffer) => buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP",
  "image/gif": (buffer) => buffer.length >= 14 &&
    ["GIF87a", "GIF89a"].includes(buffer.toString("ascii", 0, 6)),
};

export function decodeHomeBannerImage(contentType, imageBase64) {
  if (!HOME_BANNER_IMAGE_TYPES.includes(contentType)) {
    throw Object.assign(new Error("Choose a JPEG, PNG, WebP, or GIF image."), { status: 400 });
  }
  if (typeof imageBase64 === "string" && imageBase64.length > Math.ceil(MAX_HOME_BANNER_BYTES / 3) * 4) {
    throw Object.assign(new Error("Each banner image must be 5 MB or smaller."), { status: 413 });
  }
  if (typeof imageBase64 !== "string" || imageBase64.length % 4 !== 0) {
    throw Object.assign(new Error("The uploaded image data is invalid."), { status: 400 });
  }
  const padding = imageBase64.endsWith("==") ? 2 : imageBase64.endsWith("=") ? 1 : 0;
  for (let index = 0; index < imageBase64.length - padding; index += 1) {
    const code = imageBase64.charCodeAt(index);
    if (!(
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      code === 43 ||
      code === 47
    )) {
      throw Object.assign(new Error("The uploaded image data is invalid."), { status: 400 });
    }
  }
  if (padding && imageBase64.slice(0, -padding).includes("=")) {
    throw Object.assign(new Error("The uploaded image data is invalid."), { status: 400 });
  }
  const image = Buffer.from(imageBase64, "base64");
  if (!image.length || image.length > MAX_HOME_BANNER_BYTES) {
    throw Object.assign(new Error("Each banner image must be between 1 byte and 5 MB."), { status: 413 });
  }
  if (!imageSignatures[contentType](image)) {
    throw Object.assign(new Error("The image content does not match its selected file type."), { status: 400 });
  }
  return image;
}

export function isHomeBannerScheduled(banner, now = new Date()) {
  const startsAt = banner.starts_at ? new Date(banner.starts_at).getTime() : Number.NEGATIVE_INFINITY;
  const endsAt = banner.ends_at ? new Date(banner.ends_at).getTime() : Number.POSITIVE_INFINITY;
  const currentTime = now.getTime();
  return banner.is_active === true && startsAt <= currentTime && currentTime < endsAt;
}

export function toPublicHomeBanner(banner) {
  return {
    id: String(banner.id),
    title: banner.title,
    campaignType: banner.campaign_type,
    customTypeLabel: banner.campaign_type_label,
    altText: banner.alt_text,
    startsAt: banner.starts_at,
    endsAt: banner.ends_at,
    displayOrder: banner.display_order,
    imageUrl: `/api/customer/home-banners/${banner.id}/image`,
    mobileImageUrl: banner.mobile_content_type
      ? `/api/customer/home-banners/${banner.id}/image?variant=mobile`
      : null,
  };
}
