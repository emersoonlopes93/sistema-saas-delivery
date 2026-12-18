import { z } from "zod";
import { operationalNotificationEventTypeSchema } from "./notifications.js";

export const nativeInstallationSchema = z
  .object({
    installationId: z.string().uuid(),
    installationSecret: z.string().regex(/^[a-f0-9]{64}$/),
    expectedGeneration: z.number().int().nonnegative().safe(),
  })
  .strict();
export const registerNativeDeviceSchema = nativeInstallationSchema
  .extend({
    token: z
      .string()
      .min(20)
      .max(4096)
      .regex(/^[A-Za-z0-9_:.-]+$/),
    consent: z.literal(true),
    sound: z.boolean(),
    vibration: z.boolean(),
    categories: z.array(operationalNotificationEventTypeSchema).min(1).max(18),
    appKind: z.enum(["merchant_mobile", "driver_mobile"]).optional(),
  })
  .strict();
export type RegisterNativeDevice = z.infer<typeof registerNativeDeviceSchema>;
export interface NativeDeviceSummary {
  id: string;
  installation_id: string;
  generation: number;
  active: boolean;
  sound: boolean;
  vibration: boolean;
  updated_at: string;
}
