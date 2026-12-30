import mongoose, { Schema, type Document, type Model } from 'mongoose';
import tenantPlugin from './plugins/tenant_plugin';

/** What tells a category's products apart. `company`, `colour` and `size` are built in and may be renamed ("Watt"); any other key is the owner's own. */
export interface ICategoryFilter {
  key: string;
  label: string;
  on: boolean;
}

export interface IMenuCategory {
  _id?: string;
  restaurantId?: string;
  name: string;
  sortOrder?: number;
  /** Not set until the owner chooses: then company, colour and size are used. */
  filters?: ICategoryFilter[];
  createdAt?: Date;
  updatedAt?: Date;
}

const MenuCategorySchema = new Schema<IMenuCategory>(
  {
    name: { type: String, required: true, trim: true },
    sortOrder: { type: Number, default: 0 },
    filters: { type: [{ _id: false, key: { type: String, required: true }, label: { type: String, required: true, trim: true }, on: { type: Boolean, default: true } }], default: undefined },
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

MenuCategorySchema.plugin(tenantPlugin);
MenuCategorySchema.index({ restaurantId: 1, sortOrder: 1 });

const MenuCategory: Model<IMenuCategory> = mongoose.models.MenuCategory || mongoose.model<IMenuCategory>('MenuCategory', MenuCategorySchema);

export default MenuCategory;
