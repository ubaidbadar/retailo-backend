import mongoose, { Schema, type Model } from 'mongoose';
import { UNIT_VALUES, type Unit } from '@shared/units';
import tenantPlugin from './plugins/tenant_plugin';
import PhotoSizesSchema, { type IPhotoSizes } from './photo_sizes_schema';
import jsonOptions from '../utils/json_options';

/** One size or colour of a product: what is priced, counted and scanned. */
export interface IMenuSize {
  _id: string;
  /** What bills call it. With a code, colour or pack it is written from them (shared/size_name). */
  name: string;
  code?: string;
  colour?: string;
  pack?: string;
  /** Selling price for one unit. */
  price: number;
  /** Running average of what one unit cost. 0 until a purchase or the owner sets it. */
  cost: number;
  /** On the shelf now. May go below zero: a sale is never refused because a count is behind. */
  stock: number;
  /** At or below this it is low. */
  minStock: number;
  barcode?: string;
  /** Prices it had before, so a bill made offline is accepted at the price of that moment. */
  oldPrices?: { price: number; until: string }[];
}

export interface IMenuItem {
  _id?: string;
  restaurantId?: string;
  categoryId: string;
  name: string;
  brand?: string;
  unit: Unit;
  description?: string;
  /** The large photo (1200px). */
  photo?: string;
  photoSizes?: IPhotoSizes;
  sizes: IMenuSize[];
  /** The category's own filters for this product: Holder is Pin. */
  details?: { key: string; value: string }[];
  /** Not sold any more. Old bills, purchases and stock history keep pointing at it. */
  hidden: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

const MenuSizeSchema = new Schema<IMenuSize>(
  {
    name: { type: String, default: '', trim: true },
    code: { type: String, trim: true },
    colour: { type: String, trim: true },
    pack: { type: String, trim: true },
    price: { type: Number, required: true, min: 0 },
    cost: { type: Number, default: 0, min: 0 },
    stock: { type: Number, default: 0 },
    minStock: { type: Number, default: 0, min: 0 },
    barcode: { type: String, trim: true },
    oldPrices: { type: [{ _id: false, price: { type: Number }, until: { type: String } }], default: undefined },
  },
  { _id: true }
);

const MenuItemSchema = new Schema<IMenuItem>(
  {
    categoryId: { type: String, required: true, index: true },
    name: { type: String, required: true, trim: true },
    brand: { type: String, trim: true },
    unit: { type: String, enum: UNIT_VALUES, default: 'pc' },
    description: { type: String, trim: true, default: '' },
    photo: { type: String },
    photoSizes: { type: PhotoSizesSchema },
    sizes: { type: [MenuSizeSchema], default: [] },
    details: { type: [{ _id: false, key: { type: String, required: true }, value: { type: String, required: true, trim: true } }], default: undefined },
    hidden: { type: Boolean, default: false },
  },
  jsonOptions
);

MenuItemSchema.plugin(tenantPlugin);
MenuItemSchema.index({ restaurantId: 1, categoryId: 1 });
MenuItemSchema.index({ restaurantId: 1, 'sizes.barcode': 1 });
// Devices ask only for what changed since they last looked.
MenuItemSchema.index({ restaurantId: 1, updatedAt: 1 });

const MenuItem: Model<IMenuItem> = mongoose.models.MenuItem || mongoose.model<IMenuItem>('MenuItem', MenuItemSchema);

export default MenuItem;
