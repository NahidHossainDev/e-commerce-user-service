import { AccountStatus } from 'src/modules/user-service/user/user.schema';

/** Account states that must lose access immediately, not at token expiry. */
const LOCKED_OUT_STATUSES: ReadonlySet<string> = new Set([
  AccountStatus.SUSPENDED,
  AccountStatus.BLOCKED,
  AccountStatus.DELETED,
]);

export const isLockedOut = (user: {
  accountStatus?: string;
  isDeleted?: boolean;
}): boolean =>
  Boolean(user.isDeleted) || LOCKED_OUT_STATUSES.has(user.accountStatus ?? '');
