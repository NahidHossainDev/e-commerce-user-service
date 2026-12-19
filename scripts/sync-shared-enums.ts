/**
 * Copies the backend enums that appear in API contracts into both frontends,
 * so the admin dashboard and storefront stop keeping hand-written copies.
 *
 *   yarn enums:sync    write src/generated/backend-enums.ts in each frontend
 *   yarn enums:check   exit 1 if a frontend copy is missing or out of date
 *
 * The enums are read with the TypeScript parser (no backend code is executed).
 * Frontend locations default to the sibling folders; override them with
 * ADMIN_FRONTEND_DIR / PUBLIC_FRONTEND_DIR. A frontend folder that does not
 * exist is skipped with a warning, so the backend can be checked on its own.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join, relative, resolve } from 'path';
import * as ts from 'typescript';

const ROOT = resolve(__dirname, '..');

/** [source file, enum name]: every enum a frontend reads or sends. */
const SHARED_ENUMS: Array<[string, string]> = [
  ['src/common/interface/user.interface.ts', 'UserRole'],
  ['src/modules/user-service/user/user.schema.ts', 'AccountStatus'],
  ['src/modules/user-service/user/user.schema.ts', 'RoleStatus'],
  ['src/modules/user-service/user/user.schema.ts', 'Gender'],
  ['src/modules/user-service/user/user.schema.ts', 'AuthProvider'],
  ['src/modules/user-service/address/address.schema.ts', 'AddressType'],
  ['src/modules/product-service/product/schemas/product.schema.ts', 'ProductStatus'],
  ['src/modules/product-service/product/schemas/product.schema.ts', 'ProductMediaType'],
  ['src/modules/product-service/review/schemas/review.schema.ts', 'ReviewStatus'],
  ['src/modules/product-service/unit/schemas/unit.schema.ts', 'UnitCategory'],
  [
    'src/modules/product-service/inventory/schemas/inventory-history.schema.ts',
    'InventoryTransactionType',
  ],
  ['src/common/interface/order.interface.ts', 'OrderStatus'],
  ['src/common/interface/payment.interface.ts', 'PaymentStatus'],
  ['src/common/interface/payment.interface.ts', 'PaymentMethod'],
  ['src/modules/order-service/coupon/schemas/coupon.schema.ts', 'DiscountType'],
  [
    'src/modules/order-service/delivery/schemas/delivery-config.schema.ts',
    'FreeDeliveryPolicy',
  ],
  ['src/modules/order-service/refund/schemas/refund.schema.ts', 'RefundStatus'],
  ['src/modules/order-service/refund/schemas/refund.schema.ts', 'RefundType'],
  ['src/modules/order-service/refund/schemas/refund.schema.ts', 'RefundReason'],
  ['src/modules/order-service/refund/schemas/refund.schema.ts', 'RefundMethod'],
  ['src/modules/order-service/issue/schemas/issue.schema.ts', 'IssueStatus'],
  ['src/modules/order-service/issue/schemas/issue.schema.ts', 'IssueType'],
  ['src/modules/order-service/issue/schemas/issue.schema.ts', 'IssuePriority'],
  ['src/modules/order-service/issue/schemas/issue.schema.ts', 'ResolutionAction'],
  [
    'src/modules/communication-service/notification/interfaces/notification.interface.ts',
    'NotificationType',
  ],
  [
    'src/modules/communication-service/notification/interfaces/notification.interface.ts',
    'NotificationCategory',
  ],
  [
    'src/modules/communication-service/notification/dto/admin-send-notification.dto.ts',
    'NotificationTargetType',
  ],
  ['src/modules/cms/pages/enums/page.enum.ts', 'CmsPageStatus'],
  ['src/modules/cms/pages/enums/page.enum.ts', 'CmsPageType'],
  ['src/modules/cms/components/enums/component.enum.ts', 'CmsComponentType'],
  ['src/modules/payment-service/wallet/interface/wallet.interface.ts', 'WalletTransactionType'],
  ['src/modules/payment-service/wallet/interface/wallet.interface.ts', 'WalletTransactionSource'],
  ['src/common/constants/currency.constants.ts', 'AppCurrency'],
  ['src/modules/order-service/blocklist/schemas/blocklist.schema.ts', 'BlocklistType'],
];

const TARGETS = [
  process.env.ADMIN_FRONTEND_DIR ?? join(ROOT, '..', 'e-commerce-admin-frontend'),
  process.env.PUBLIC_FRONTEND_DIR ?? join(ROOT, '..', 'e-commerce-public-frontend'),
].map((dir) => resolve(dir));

const OUTPUT_PATH = join('src', 'generated', 'backend-enums.ts');

function readEnum(file: string, name: string): Array<[string, string]> {
  const path = join(ROOT, file);
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest);
  const decl = source.statements.find(
    (s): s is ts.EnumDeclaration => ts.isEnumDeclaration(s) && s.name.text === name,
  );
  if (!decl) throw new Error(`enum ${name} not found in ${file}`);

  return decl.members.map((member) => {
    const key = member.name.getText(source);
    const init = member.initializer;
    if (!init || !ts.isStringLiteral(init)) {
      throw new Error(`${name}.${key} in ${file} must have a string value`);
    }
    return [key, init.text];
  });
}

function render(): string {
  const lines = [
    '// AUTO-GENERATED from e-commerce-user-service by scripts/sync-shared-enums.ts. Do not edit.',
    '// After changing a backend enum, run `yarn enums:sync` in e-commerce-user-service.',
    '',
  ];
  for (const [file, name] of SHARED_ENUMS) {
    lines.push(`/** Backend \`${name}\` (${file}) */`);
    lines.push(`export const ${name} = {`);
    for (const [key, value] of readEnum(file, name)) {
      lines.push(`\t${key}: ${JSON.stringify(value)},`);
    }
    lines.push('} as const;');
    lines.push(`export type ${name} = (typeof ${name})[keyof typeof ${name}];`);
    lines.push('');
  }
  return lines.join('\n');
}

function main() {
  const check = process.argv.includes('--check');
  const content = render();
  let stale = 0;

  for (const dir of TARGETS) {
    if (!existsSync(join(dir, 'package.json'))) {
      console.warn(`skip: ${dir} not found`);
      continue;
    }
    const out = join(dir, OUTPUT_PATH);
    const label = relative(join(ROOT, '..'), out);
    const current = existsSync(out) ? readFileSync(out, 'utf8') : null;

    if (current === content) {
      console.log(`ok: ${label}`);
    } else if (check) {
      console.error(`stale: ${label} (run \`yarn enums:sync\`)`);
      stale++;
    } else {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, content);
      console.log(`wrote: ${label}`);
    }
  }

  if (stale) process.exit(1);
}

main();
