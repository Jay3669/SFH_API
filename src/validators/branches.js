import { z } from "zod";

export const branchIdSchema = z.object({
  id: z.string().regex(/^[1-9]\d*$/),
});

export const branchUpdateSchema = z.object({
  name: z.string().trim().min(1).max(160),
  address: z.string().trim().max(2000).nullable(),
  phone: z.string().trim().max(32).nullable(),
  email: z.string().trim().email().max(255).nullable(),
  latitude: z.number().finite().min(-90).max(90).nullable().optional(),
  longitude: z.number().finite().min(-180).max(180).nullable().optional(),
  deliveryEnabled: z.boolean().optional(),
  deliveryRadiusKm: z.number().finite().min(0).max(500).optional(),
  deliveryPolygon: z.array(z.object({
    latitude: z.number().finite().min(-90).max(90),
    longitude: z.number().finite().min(-180).max(180),
  })).min(3).max(500).nullable().optional(),
  operatingHours: z.record(z.string(), z.object({
    closed: z.boolean().optional(),
    open: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    close: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  }).nullable()).optional(),
  temporarilyUnavailable: z.boolean().optional(),
  temporaryUnavailableReason: z.string().trim().max(500).nullable().optional(),
  deliveryCharge: z.number().finite().min(0).max(100000).optional(),
  freeDeliveryMinimum: z.number().finite().min(0).max(1000000).optional(),
  estimatedDeliveryMin: z.number().int().min(1).max(1440).optional(),
  estimatedDeliveryMax: z.number().int().min(1).max(1440).optional(),
});
