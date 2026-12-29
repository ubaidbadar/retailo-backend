import { z } from 'zod';
import PAYMENT_METHODS from '../constants/payment_methods';

export const cashEntrySchema = z.object({
  type: z.enum(['expense', 'in', 'out']),
  amount: z.coerce.number({ error: 'Enter the amount' }).finite().transform(Math.round).pipe(z.number().min(1, 'Enter the amount')),
  method: z.enum(PAYMENT_METHODS).default('cash'),
  note: z.string().trim().min(1, 'Say what it was for').max(200),
  clientId: z.string().trim().min(8).max(64).optional(),
});

export default cashEntrySchema;
