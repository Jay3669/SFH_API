import crypto from "node:crypto";
import { QueryTypes } from "sequelize";
import { sequelize } from "../config/database.js";

export function validateCoordinates(latitude, longitude) {
  return Number.isFinite(Number(latitude)) &&
    Number.isFinite(Number(longitude)) &&
    Number(latitude) >= -90 &&
    Number(latitude) <= 90 &&
    Number(longitude) >= -180 &&
    Number(longitude) <= 180;
}

export function createGuestSessionId() {
  return crypto.randomBytes(24).toString("hex");
}

export function normalizeGuestSessionId(value) {
  return typeof value === "string" && /^[a-f0-9]{48}$/.test(value) ? value : null;
}

function addressComponent(address, keys) {
  for (const key of keys) {
    if (address?.[key]) return address[key];
  }
  return null;
}

export async function reverseGeocode(latitude, longitude) {
  const provider = String(process.env.GEOCODING_PROVIDER || "nominatim").toLowerCase();
  if (provider === "google") {
    const apiKey = process.env.GOOGLE_GEOCODING_API_KEY;
    if (!apiKey) return null;
    const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
    url.searchParams.set("latlng", `${latitude},${longitude}`);
    url.searchParams.set("key", apiKey);
    const response = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    if (!response.ok) return null;
    const payload = await response.json();
    if (payload.status !== "OK" || !payload.results?.length) return null;
    const result = payload.results[0];
    const components = Object.fromEntries((result.address_components || []).map((item) => [
      item.types[0],
      item.long_name,
    ]));
    return {
      formattedAddress: result.formatted_address,
      buildingName: components.premise || components.subpremise || null,
      street: addressComponent(components, ["route"]),
      area: addressComponent(components, ["sublocality", "neighborhood"]),
      landmark: addressComponent(components, ["point_of_interest", "establishment"]),
      city: addressComponent(components, ["locality", "administrative_area_level_2"]),
      district: components.administrative_area_level_2 || null,
      state: components.administrative_area_level_1 || null,
      country: components.country || null,
      pincode: components.postal_code || null,
    };
  }

  const url = new URL("https://nominatim.openstreetmap.org/reverse");
  url.searchParams.set("lat", String(latitude));
  url.searchParams.set("lon", String(longitude));
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("addressdetails", "1");
  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": process.env.GEOCODING_USER_AGENT || "SuryaFoodHub/1.0",
    },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) return null;
  const payload = await response.json();
  const address = payload.address || {};
  return {
    formattedAddress: payload.display_name || null,
    buildingName: address.house_name || address.house_number || null,
    street: address.road || address.street || null,
    area: address.suburb || address.neighbourhood || address.village || address.town || null,
    landmark: address.attraction || address.amenity || null,
    city: address.city || address.town || address.village || address.county || null,
    district: address.state_district || address.county || null,
    state: address.state || null,
    country: address.country || null,
    pincode: address.postcode || null,
  };
}

export async function searchAddress(query) {
  const provider = String(process.env.GEOCODING_PROVIDER || "nominatim").toLowerCase();
  if (provider === "google") {
    const apiKey = process.env.GOOGLE_GEOCODING_API_KEY;
    if (!apiKey) return [];
    const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
    url.searchParams.set("address", query);
    url.searchParams.set("key", apiKey);
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return [];
    const payload = await response.json();
    return (payload.results || []).slice(0, 8).map((item) => ({
      label: item.formatted_address,
      latitude: item.geometry.location.lat,
      longitude: item.geometry.location.lng,
    }));
  }
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("q", query);
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("limit", "8");
  url.searchParams.set("addressdetails", "1");
  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": process.env.GEOCODING_USER_AGENT || "SuryaFoodHub/1.0",
    },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) return [];
  const payload = await response.json();
  return payload.map((item) => ({
    label: item.display_name,
    latitude: Number(item.lat),
    longitude: Number(item.lon),
  })).filter((item) => validateCoordinates(item.latitude, item.longitude));
}

export function distanceInKm(firstLatitude, firstLongitude, secondLatitude, secondLongitude) {
  const radians = (degrees) => degrees * Math.PI / 180;
  const latitudeDelta = radians(secondLatitude - firstLatitude);
  const longitudeDelta = radians(secondLongitude - firstLongitude);
  const value = Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(radians(firstLatitude)) * Math.cos(radians(secondLatitude)) *
    Math.sin(longitudeDelta / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

function pointInPolygon(latitude, longitude, polygon) {
  if (!Array.isArray(polygon) || polygon.length < 3) return null;
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
    const currentPoint = polygon[index];
    const previousPoint = polygon[previous];
    if (!currentPoint || !previousPoint) continue;
    const currentLat = Number(currentPoint.latitude);
    const currentLon = Number(currentPoint.longitude);
    const previousLat = Number(previousPoint.latitude);
    const previousLon = Number(previousPoint.longitude);
    if (!Number.isFinite(currentLat) || !Number.isFinite(currentLon) ||
        !Number.isFinite(previousLat) || !Number.isFinite(previousLon)) continue;
    const intersect = ((currentLon > longitude) !== (previousLon > longitude)) &&
      (latitude < (previousLat - currentLat) * (longitude - currentLon) /
        ((previousLon - currentLon) || Number.EPSILON) + currentLat);
    if (intersect) inside = !inside;
  }
  return inside;
}

function branchIsOperating(branch, now = new Date()) {
  const hours = branch.operating_hours;
  if (!hours || typeof hours !== "object" || Array.isArray(hours)) return true;
  const day = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][now.getDay()];
  const schedule = hours[day];
  if (!schedule) return true;
  if (schedule.closed) return false;
  if (!schedule.open || !schedule.close) return true;
  const timeZone = branch.timezone || "Asia/Kolkata";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const hour = parts.find((part) => part.type === "hour")?.value || "00";
  const minute = parts.find((part) => part.type === "minute")?.value || "00";
  const current = `${hour}:${minute}`;
  return schedule.close < schedule.open
    ? current >= schedule.open || current <= schedule.close
    : current >= schedule.open && current <= schedule.close;
}

export async function findEligibleBranches(latitude, longitude, { items = [], minimumOrder = 0 } = {}) {
  const rows = await sequelize.query(`
    SELECT id, name, code, status, timezone, latitude, longitude,
           delivery_enabled, delivery_radius_km, delivery_polygon,
           temporarily_unavailable, temporary_unavailable_reason,
           operating_hours, delivery_charge, free_delivery_minimum,
           estimated_delivery_min, estimated_delivery_max
      FROM branches
     WHERE status = 'active'
       AND delivery_enabled = true
     ORDER BY id
  `, { type: QueryTypes.SELECT });

  const eligible = [];
  for (const branch of rows) {
    if (branch.temporarily_unavailable) continue;
    if (!branchIsOperating(branch)) continue;
    if (branch.latitude == null || branch.longitude == null) continue;
    const distanceKm = distanceInKm(
      Number(latitude),
      Number(longitude),
      Number(branch.latitude),
      Number(branch.longitude),
    );
    const radius = Number(branch.delivery_radius_km || 0);
    if (radius <= 0 || distanceKm > radius) continue;
    const polygonResult = pointInPolygon(
      Number(latitude),
      Number(longitude),
      branch.delivery_polygon,
    );
    if (polygonResult === false) continue;
    eligible.push({
      branch,
      distanceKm,
      deliveryCharge: Number(branch.delivery_charge || 0),
      freeDeliveryMinimum: Number(branch.free_delivery_minimum || 0),
      estimatedDeliveryMin: Number(branch.estimated_delivery_min || 30),
      estimatedDeliveryMax: Number(branch.estimated_delivery_max || 45),
    });
  }
  eligible.sort((first, second) =>
    first.distanceKm - second.distanceKm ||
    Number(first.branch.id) - Number(second.branch.id));
  return eligible;
}
