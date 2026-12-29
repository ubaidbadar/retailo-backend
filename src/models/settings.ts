import mongoose, { Schema, type Model } from 'mongoose';
import type { PaymentMethod } from '../constants/payment_methods';
import type { TemplateKey } from '../constants/template_keys';
import tenantPlugin from './plugins/tenant_plugin';
import type { StoredRestaurantSettings } from './restaurant';

export interface ISettings {
  _id?: string;
  restaurantId?: string;
  restaurantName: string;
  logo?: string;
  onboarded?: boolean;
  taxSet?: boolean;
  taxByPaymentMethod?: Record<PaymentMethod, number>;
  whatsappTemplates?: Record<TemplateKey, string>;
  /** Printed on customer receipts; each line is left off while empty. */
  receipt?: { ntn?: string; strn?: string; footer?: string; showVerificationQr?: boolean };
  /** The restaurant's theme, light or dark, and sidebar (see shared/restaurant_settings). */
  appearance?: { theme?: string; mode?: string; sidebar?: string };
  updatedAt?: string;
  createdAt?: string;
}

const SettingsSchema = new Schema<ISettings>(
  {
    restaurantId: { type: String, required: true, unique: true },
    restaurantName: { type: String, required: true, trim: true },
    logo: { type: String },
    onboarded: { type: Boolean, default: false },
    taxSet: { type: Boolean, default: false },
    taxByPaymentMethod: {
      cash: { type: Number, default: 0 },
      card: { type: Number, default: 0 },
      jazzcash: { type: Number, default: 0 },
      easypaisa: { type: Number, default: 0 },
      bank: { type: Number, default: 0 },
    },
    receipt: {
      ntn: { type: String, trim: true },
      strn: { type: String, trim: true },
      footer: { type: String, trim: true },
      showVerificationQr: { type: Boolean, default: false },
    },
    appearance: {
      theme: { type: String, enum: ['indigo', 'saffron', 'emerald', 'ocean', 'bordeaux', 'onyx'], default: 'indigo' },
      mode: { type: String, enum: ['light', 'dark', 'system'], default: 'light' },
      sidebar: { type: String, enum: ['theme', 'plain'], default: 'plain' },
    },
    whatsappTemplates: {
      winback: {
        type: String,
        default: 'Assalam o Alaikum {name}! It has been a while since your last visit to {store}. Please visit us again.',
      },
      khata: {
        type: String,
        default: 'Assalam o Alaikum {name}, your khata balance at {store} is {balance}. Please pay it when convenient. Thank you.',
      },
    },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform: (_doc, ret: Record<string, unknown>) => {
        if (ret._id) ret._id = String(ret._id);
        delete ret.__v;
        return ret;
      },
    },
    toObject: {
      virtuals: true,
      transform: (_doc, ret: Record<string, unknown>) => {
        if (ret._id) ret._id = String(ret._id);
        delete ret.__v;
        return ret;
      },
    },
  }
);

SettingsSchema.plugin(tenantPlugin);

const Settings: Model<ISettings> =
  mongoose.models.Settings || mongoose.model<ISettings>('Settings', SettingsSchema);

// Existing restaurants keep their legacy settings until the first write to the restaurant document.
export function restaurantSettingsSnapshot(saved?: Partial<StoredRestaurantSettings>): StoredRestaurantSettings {
  const defaults = new Settings();
  return {
    onboarded: saved?.onboarded ?? false,
    taxSet: saved?.taxSet ?? false,
    taxByPaymentMethod: { ...defaults.taxByPaymentMethod!, ...saved?.taxByPaymentMethod },
    whatsappTemplates: { ...defaults.whatsappTemplates!, ...saved?.whatsappTemplates },
    receipt: { showVerificationQr: false, ...saved?.receipt },
    orderActions: { customPrices: saved?.orderActions?.customPrices !== false },
    appearance: { theme: 'indigo', mode: 'light', sidebar: 'plain', ...saved?.appearance },
    ...(saved?.updatedAt && { updatedAt: new Date(saved.updatedAt).toISOString() }),
  };
}

export default Settings;
