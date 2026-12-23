import { z } from 'zod';
import {
  ACCOUNT_DELETION_STATUSES,
  type AccountDeletionState,
  type DeleteAccountRequest,
} from '@parkio/types';
import { uuidSchema } from './primitives';

export const deleteAccountRequestSchema = z
  .object({ password: z.string().min(1) })
  .strict() satisfies z.ZodType<DeleteAccountRequest>;

export const accountDeletionStateResponseSchema = z
  .object({
    erasureRequestId: uuidSchema.nullable(),
    status: z.enum(ACCOUNT_DELETION_STATUSES),
  })
  .strip() satisfies z.ZodType<AccountDeletionState>;
