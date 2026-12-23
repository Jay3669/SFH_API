const disabledValues = new Set(["false", "0", "no", "off"]);

function normalizeOrigin(value) {
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("CORS_ORIGINS and FRONTEND_URL must contain valid HTTP(S) origins.");
  }

  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("CORS_ORIGINS and FRONTEND_URL must contain valid HTTP(S) origins.");
  }
  return url.origin;
}

export function getCorsOptions(environment = process.env) {
  const enabled = !disabledValues.has(String(environment.ENABLE_CORS ?? "true").trim().toLowerCase());
  if (!enabled) return { origin: false };

  const configuredOrigins = [environment.CORS_ORIGINS, environment.FRONTEND_URL]
    .filter((value) => typeof value === "string" && value.trim())
    .flatMap((value) => value.split(","))
    .map(normalizeOrigin);

  return {
    origin: configuredOrigins.length ? [...new Set(configuredOrigins)] : false,
    credentials: true,
  };
}
