import { z } from 'zod';
import sizeName, { colourName } from '@shared/size_name';
import { UNIT_VALUES } from '@shared/units';
import { qtyField, rateField } from './order';

const sizeFields = {
  _id: z.string().optional(),
  name: z.string().trim().max(90).default(''),
  /** For a product in colours or codes. Left out by an app that does not know them: then the saved ones stay. */
  code: z.string().trim().max(20).optional(),
  colour: z.string().trim().max(40).optional(),
  pack: z.string().trim().max(20).optional(),
  price: rateField,
  minStock: z.coerce.number().min(0).max(1_000_000).optional(),
  barcode: z.string().trim().max(60).nullish().transform((code) => code || undefined),
  /** Only used by people who may see costs. */
  cost: rateField.optional(),
  /** What is on the shelf now; only when the size is new. Later it is counted or bought. */
  stock: z.coerce.number().finite().min(0).max(1_000_000).optional(),
};
export const menuSizeSchema = z.object(sizeFields).transform((size) => ({ ...size, name: sizeName(size) || size.name }));

export const sizesSchema = z
  .array(menuSizeSchema)
  .min(1, 'Add at least one price')
  .max(500, 'Up to 500 sizes and colours in one product')
  .superRefine((list, ctx) => {
    const seen = new Set<string>();
    const colours = new Map<string, string>();
    list.forEach((size, index) => {
      const key = size.name.toLowerCase();
      if (list.length > 1 && !size.name) ctx.addIssue({ code: 'custom', path: [index, 'name'], message: 'Name this size or colour' });
      else if (seen.has(key)) ctx.addIssue({ code: 'custom', path: [index, 'name'], message: 'Two sizes have this name' });
      seen.add(key);
      if (!size.code) return;
      const code = size.code.toLowerCase();
      const colour = colourName(size).toLowerCase();
      if ((colours.get(code) ?? colour) !== colour) ctx.addIssue({ code: 'custom', path: [index, 'code'], message: `Code ${size.code} is used for two colours` });
      colours.set(code, colour);
    });
    const codes = list.map((size) => size.barcode).filter(Boolean);
    if (new Set(codes).size !== codes.length) ctx.addIssue({ code: 'custom', path: [0, 'barcode'], message: 'Two sizes have the same barcode' });
  });

const filterKey = z.string().regex(/^[a-z][a-z0-9]{0,30}$/, 'Unknown filter');
/** Values of the owner's own filters; an empty one is simply not there. */
const details = z
  .array(z.object({ key: filterKey, value: z.string().trim().max(40) }))
  .max(20)
  .transform((list) => list.filter((entry) => entry.value));

export const menuItemSchema = z.object({
  categoryId: z.string().min(1, 'Pick a category'),
  name: z.string().trim().min(1, 'Enter the product name').max(80),
  brand: z.string().trim().max(60).default(''),
  unit: z.enum(UNIT_VALUES).default('pc'),
  description: z.string().trim().max(200).default(''),
  photo: z.string().optional().nullable(),
  sizes: sizesSchema,
  details: details.optional(),
  hidden: z.boolean().default(false),
});

/** Editing changes only the fields sent: no defaults, so a rename does not clear anything or unhide it. */
export const menuItemUpdateSchema = z.object({
  categoryId: z.string().min(1, 'Pick a category').optional(),
  name: z.string().trim().min(1, 'Enter the product name').max(80).optional(),
  brand: z.string().trim().max(60).optional(),
  unit: z.enum(UNIT_VALUES).optional(),
  description: z.string().trim().max(200).optional(),
  photo: z.string().optional().nullable(),
  sizes: sizesSchema.optional(),
  details: details.optional(),
  hidden: z.boolean().optional(),
});

export const menuPrioritySchema = z.object({
  priority: z.coerce.number().int().min(1, 'Priority must be at least 1').max(10000),
});

export const menuCategorySchema = z.object({
  name: z.string().trim().min(1, 'Enter the category name').max(40),
  priority: z.coerce.number().int().min(1, 'Priority must be at least 1').max(10000).optional(),
  filters: z
    .array(z.object({ key: filterKey, label: z.string().trim().min(1, 'Name this filter').max(20), on: z.boolean() }))
    .max(12, 'Up to 12 filters in one category')
    .superRefine((list, ctx) => {
      for (const field of ['key', 'label'] as const) {
        const values = list.map((entry) => entry[field].toLowerCase());
        const twice = values.findIndex((value, index) => values.indexOf(value) !== index);
        if (twice >= 0) ctx.addIssue({ code: 'custom', path: [twice, 'label'], message: 'Two filters have this name' });
      }
    })
    .optional(),
});

export const menuCategoryUpdateSchema = menuCategorySchema.partial();

/** Counting the shelf: how many there really are. */
export const stockCountSchema = z.object({
  counts: z
    .array(z.object({ itemId: z.string().min(1), sizeId: z.string().min(1), counted: z.union([z.literal(0), qtyField]) }))
    .min(1, 'Count at least one product')
    .max(500),
  note: z.string().trim().max(200).optional().nullable(),
});

export const bulkMenuSchema = z.object({
  items: z
    .array(
      z.object({
        category: z.string().trim().min(1).max(40),
        name: z.string().trim().min(1).max(80),
        brand: z.string().trim().max(60).default(''),
        unit: z.enum(UNIT_VALUES).default('pc'),
        description: z.string().trim().max(200).default(''),
        sizes: sizesSchema,
      })
    )
    .min(1)
    .max(1000),
  /** What to do with a product the store already has: nothing, or take its prices and new sizes. Its stock never changes. */
  onExisting: z.enum(['skip', 'update']).default('skip'),
});

export default menuItemSchema;
