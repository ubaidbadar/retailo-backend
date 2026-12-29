const transform = (_doc: unknown, ret: Record<string, unknown>) => {
  if (ret._id) ret._id = String(ret._id);
  delete ret.__v;
  return ret;
};

/** Schema options every store record shares: timestamps, and plain JSON with a string `_id`. */
const jsonOptions = { timestamps: true, toJSON: { virtuals: true, transform }, toObject: { virtuals: true, transform } } as const;

export default jsonOptions;
