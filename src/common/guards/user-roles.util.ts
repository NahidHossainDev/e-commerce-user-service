import { UserRole } from 'src/common/interface';
import {
  RoleStatus,
  UserDocument,
} from '../../modules/user-service/user/user.schema';

/** True when the user's primary role or any ACTIVE extra role is `role`. */
export function hasRole(
  user: Pick<UserDocument, 'primaryRole' | 'roles'> | null | undefined,
  role: UserRole,
): boolean {
  if (!user) return false;
  return (
    user.primaryRole === role ||
    (user.roles ?? []).some(
      (r) => r.type === role && r.status === RoleStatus.ACTIVE,
    )
  );
}

export function isAdminUser(
  user: Pick<UserDocument, 'primaryRole' | 'roles'> | null | undefined,
): boolean {
  return hasRole(user, UserRole.ADMIN) || hasRole(user, UserRole.SUPER_ADMIN);
}
