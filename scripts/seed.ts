/**
 * Development seed: loads a starter catalog so a fresh database is usable.
 *
 *   SEED_ADMIN_EMAIL=you@example.com SEED_ADMIN_PASSWORD='...' yarn seed
 *
 * Creates (only what is missing, so running it again is safe):
 *   - a SUPER_ADMIN user (only when SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD are set)
 *   - units, brands, a small category tree, ACTIVE products with stock + inventory
 *   - the default delivery config (Inside Dhaka / Outside Dhaka zones)
 *   - a WELCOME10 coupon
 *   - a published CMS home page
 *
 * It boots the Nest application context and goes through the real services, so
 * slugs, category paths, SKUs, inventory records and password hashing follow
 * the same rules as the API. It reads the same env vars as the app (`.env` via
 * src/config.ts) and refuses to run with NODE_ENV=production unless
 * SEED_ALLOW_PRODUCTION=true.
 *
 * Product images point at files in the storefront's `public/images`, so they
 * show on the storefront (http://localhost:3001) but not in the admin preview.
 */
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Connection, Model } from 'mongoose';
import { AppModule } from 'src/app.module';
import { AppCurrency } from 'src/common/constants/currency.constants';
import { UserRole } from 'src/common/interface';
import { CmsComponentsService } from 'src/modules/cms/components/components.service';
import { CmsComponentType } from 'src/modules/cms/components/enums/component.enum';
import { CmsPagesService } from 'src/modules/cms/pages/pages.service';
import { CmsPageStatus, CmsPageType } from 'src/modules/cms/pages/enums/page.enum';
import { CmsPage } from 'src/modules/cms/pages/schemas/page.schema';
import { CouponService } from 'src/modules/order-service/coupon/coupon.service';
import {
  Coupon,
  DiscountType,
} from 'src/modules/order-service/coupon/schemas/coupon.schema';
import { DeliveryConfigService } from 'src/modules/order-service/delivery/delivery-config.service';
import { BrandService } from 'src/modules/product-service/brand/brand.service';
import { Brand } from 'src/modules/product-service/brand/schemas/brand.schema';
import { CategoryService } from 'src/modules/product-service/category/category.service';
import { Category } from 'src/modules/product-service/category/schemas/category.schema';
import { ProductService } from 'src/modules/product-service/product/product.service';
import {
  Product,
  ProductStatus,
} from 'src/modules/product-service/product/schemas/product.schema';
import {
  Unit,
  UnitCategory,
} from 'src/modules/product-service/unit/schemas/unit.schema';
import { UnitService } from 'src/modules/product-service/unit/unit.service';
import {
  AccountStatus,
  RoleStatus,
  User,
} from 'src/modules/user-service/user/user.schema';
import { UserService } from 'src/modules/user-service/user/user.service';

const log = new Logger('Seed');

const UNITS = [
  { name: 'Piece', symbol: 'pcs', category: UnitCategory.COUNT, allowsDecimal: false },
  { name: 'Kilogram', symbol: 'kg', category: UnitCategory.WEIGHT, allowsDecimal: true },
  { name: 'Litre', symbol: 'L', category: UnitCategory.VOLUME, allowsDecimal: true },
];

const BRANDS = [
  { name: 'Golden Harvest Foods', description: 'Rice, flour and pantry staples.', country: 'Bangladesh' },
  { name: 'Padma Fresh', description: 'Fresh produce from local farms.', country: 'Bangladesh' },
  { name: 'Nova Electronics', description: 'Everyday gadgets and accessories.', country: 'Bangladesh' },
];

/** parent name → child names (keeps within the 4-level limit) */
const CATEGORIES: Record<string, string[]> = {
  Groceries: ['Rice & Grains', 'Fruits & Vegetables'],
  Electronics: ['Mobile Accessories'],
  'Home & Living': [],
};

interface SeedProduct {
  title: string;
  description: string;
  category: string;
  brand: string;
  unit: string;
  unitValue: number;
  basePrice: number;
  discountPrice?: number;
  stock: number;
  thumbnail: string;
  isBestSeller?: boolean;
  isFeatured?: boolean;
}

const PRODUCTS: SeedProduct[] = [
  {
    title: 'Premium Miniket Rice 5kg',
    description: 'Polished miniket rice, ideal for everyday meals.',
    category: 'Rice & Grains',
    brand: 'Golden Harvest Foods',
    unit: 'kg',
    unitValue: 5,
    basePrice: 450,
    discountPrice: 420,
    stock: 120,
    thumbnail: '/images/best_products/kohinoorRice.png',
    isBestSeller: true,
  },
  {
    title: 'Basmati Rice 1kg',
    description: 'Long grain aromatic basmati rice.',
    category: 'Rice & Grains',
    brand: 'Golden Harvest Foods',
    unit: 'kg',
    unitValue: 1,
    basePrice: 280,
    stock: 80,
    thumbnail: '/images/best_products/indianGate.png',
    isFeatured: true,
  },
  {
    title: 'Fresh Tomatoes 1kg',
    description: 'Ripe red tomatoes, sourced daily.',
    category: 'Fruits & Vegetables',
    brand: 'Padma Fresh',
    unit: 'kg',
    unitValue: 1,
    basePrice: 90,
    discountPrice: 80,
    stock: 60,
    thumbnail: '/images/top_products/top_Product1.jpg',
  },
  {
    title: 'Green Bananas (Dozen)',
    description: 'Sagor bananas, one dozen.',
    category: 'Fruits & Vegetables',
    brand: 'Padma Fresh',
    unit: 'pcs',
    unitValue: 12,
    basePrice: 120,
    stock: 40,
    thumbnail: '/images/top_products/top_Product2.jpg',
  },
  {
    title: 'Fast Charging USB-C Cable 1m',
    description: 'Braided 60W USB-C to USB-C cable.',
    category: 'Mobile Accessories',
    brand: 'Nova Electronics',
    unit: 'pcs',
    unitValue: 1,
    basePrice: 650,
    discountPrice: 499,
    stock: 200,
    thumbnail: '/images/top_products/top_Product3.jpg',
    isBestSeller: true,
  },
  {
    title: '20W Wall Charger',
    description: 'Compact USB-C PD wall charger.',
    category: 'Mobile Accessories',
    brand: 'Nova Electronics',
    unit: 'pcs',
    unitValue: 1,
    basePrice: 1200,
    stock: 0,
    thumbnail: '/images/top_products/top_Product4.jpg',
  },
];

async function main() {
  if (
    process.env.NODE_ENV === 'production' &&
    process.env.SEED_ALLOW_PRODUCTION !== 'true'
  ) {
    throw new Error(
      'Refusing to seed with NODE_ENV=production (set SEED_ALLOW_PRODUCTION=true to override).',
    );
  }

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn', 'log'],
  });

  try {
    // Collections and indexes are created in the background on startup; a
    // transaction that touches a collection mid-build fails with a lock error.
    const connection = app.get<Connection>(getConnectionToken());
    for (const name of connection.modelNames()) {
      const m = connection.model(name);
      await m.createCollection().catch(() => undefined);
      await m.init().catch((err: Error) =>
        log.warn(`index build for ${name} failed: ${err.message}`),
      );
    }

    await seedAdmin(app);
    const units = await seedUnits(app);
    const brands = await seedBrands(app);
    const categories = await seedCategories(app);
    const productIds = await seedProducts(app, { units, brands, categories });
    await seedDelivery(app);
    await seedCoupon(app);
    await seedHomePage(app, productIds);
    await seedPolicyPages(app);
    log.log('Done.');
  } finally {
    await app.close();
  }
}

type App = Awaited<ReturnType<typeof NestFactory.createApplicationContext>>;

const model = <T>(app: App, name: string) =>
  app.get<Model<T>>(getModelToken(name), { strict: false });

async function seedAdmin(app: App) {
  const email = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD;
  if (!email || !password) {
    log.warn('SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD not set: skipping admin user.');
    return;
  }
  if (password.length < 8) throw new Error('SEED_ADMIN_PASSWORD must be at least 8 characters.');

  const users = model<User>(app, User.name);
  if (await users.exists({ email })) {
    log.log(`admin: ${email} already exists (left unchanged)`);
    return;
  }

  await app.get(UserService).create({
    email,
    password,
    accountStatus: AccountStatus.ACTIVE,
    primaryRole: UserRole.SUPER_ADMIN,
    roles: [{ type: UserRole.SUPER_ADMIN, status: RoleStatus.ACTIVE }],
    profile: { fullName: 'Super Admin' },
    verification: { emailVerified: true, emailVerifiedAt: new Date() },
  } as any);
  log.log(`admin: created ${email} (SUPER_ADMIN)`);
}

async function seedUnits(app: App) {
  const units = model<Unit>(app, Unit.name);
  const service = app.get(UnitService);
  const bySymbol = new Map<string, { id: string; symbol: string }>();

  for (const u of UNITS) {
    let doc: any = await units.findOne({ symbol: u.symbol });
    if (!doc) {
      doc = await service.create(u as any);
      log.log(`unit: created ${u.name}`);
    }
    bySymbol.set(u.symbol, { id: String(doc._id), symbol: u.symbol });
  }
  return bySymbol;
}

async function seedBrands(app: App) {
  const brands = model<Brand>(app, Brand.name);
  const service = app.get(BrandService);
  const byName = new Map<string, string>();

  for (const b of BRANDS) {
    let doc: any = await brands.findOne({ name: b.name });
    if (!doc) {
      doc = await service.create(b as any);
      log.log(`brand: created ${b.name}`);
    }
    byName.set(b.name, String(doc._id));
  }
  return byName;
}

async function seedCategories(app: App) {
  const categories = model<Category>(app, Category.name);
  const service = app.get(CategoryService);
  const byName = new Map<string, { id: string; parentId?: string }>();

  const ensure = async (name: string, parentId?: string) => {
    let doc: any = await categories.findOne({ name });
    if (!doc) {
      doc = await service.create({ name, parentCategoryId: parentId } as any);
      log.log(`category: created ${name}`);
    }
    byName.set(name, { id: String(doc._id), parentId });
    return String(doc._id);
  };

  for (const [parent, children] of Object.entries(CATEGORIES)) {
    const parentId = await ensure(parent);
    for (const child of children) await ensure(child, parentId);
  }
  return byName;
}

async function seedProducts(
  app: App,
  refs: {
    units: Map<string, { id: string; symbol: string }>;
    brands: Map<string, string>;
    categories: Map<string, { id: string; parentId?: string }>;
  },
) {
  const products = model<Product>(app, Product.name);
  const service = app.get(ProductService);
  const ids: string[] = [];

  for (const p of PRODUCTS) {
    let doc: any = await products.findOne({ title: p.title });
    if (!doc) {
      const category = refs.categories.get(p.category)!;
      const unit = refs.units.get(p.unit)!;
      doc = await service.create({
        title: p.title,
        description: p.description,
        status: ProductStatus.ACTIVE,
        thumbnail: p.thumbnail,
        media: [],
        // Leaf category as the main one; its parent as a sub-category link.
        categoryId: category.id,
        subCategoryIds: category.parentId ? [category.parentId] : [],
        brandId: refs.brands.get(p.brand),
        unit: { unitId: unit.id, value: p.unitValue, symbol: unit.symbol },
        price: {
          basePrice: p.basePrice,
          discountPrice: p.discountPrice,
          currency: AppCurrency.BDT,
        },
        stock: p.stock,
        isBestSeller: p.isBestSeller ?? false,
        isFeatured: p.isFeatured ?? false,
        isOnOffer: p.discountPrice !== undefined,
        tags: [p.category.toLowerCase()],
      } as any);
      log.log(`product: created ${p.title}`);
    }
    ids.push(String(doc._id));
  }
  return ids;
}

async function seedDelivery(app: App) {
  // The service creates its built-in defaults (Inside Dhaka / Outside Dhaka
  // zones) on first access; seeding just makes sure that has happened.
  const config: any = await app.get(DeliveryConfigService).getOrCreateConfig();
  log.log(`delivery: config ready (${config.zones?.length ?? 0} zones)`);
}

async function seedCoupon(app: App) {
  const coupons = model<Coupon>(app, Coupon.name);
  if (await coupons.exists({ code: 'WELCOME10' })) return;

  const now = new Date();
  await app.get(CouponService).create({
    code: 'WELCOME10',
    name: 'Welcome 10% off',
    description: '10% off your first order (max ৳200).',
    isActive: true,
    isPublic: true,
    isFirstOrderOnly: true,
    discountType: DiscountType.PERCENTAGE,
    discountValue: 10,
    maxDiscountAmount: 200,
    minOrderAmount: 500,
    validFrom: now,
    validTo: new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000),
    usageLimitPerUser: 1,
  } as any);
  log.log('coupon: created WELCOME10');
}

const STORE_NAME = process.env.SEED_STORE_NAME || 'E-Commerce';

const PLACEHOLDER_NOTE =
  '<p><em>Placeholder text. The store owner must replace this page in the admin CMS before launch.</em></p>';

// The storefront footer links to these five slugs (SITE_CONFIG / Footer).
const POLICY_PAGES = [
  { slug: 'terms-and-conditions', title: 'Terms and Conditions', body: '<p>The terms that apply when you order from us.</p>' },
  { slug: 'privacy-policy', title: 'Privacy Policy', body: '<p>How we collect and use your personal information.</p>' },
  { slug: 'return-policy', title: 'Return Policy', body: '<p>When and how an order can be returned or refunded.</p>' },
  { slug: 'faq', title: 'FAQ', body: '<p>Answers to common questions about ordering and delivery.</p>' },
  { slug: 'contact-us', title: 'Contact Us', body: '<p>How to reach us about your order.</p>' },
];

async function seedPolicyPages(app: App) {
  const pages = model<CmsPage>(app, CmsPage.name);
  for (const policy of POLICY_PAGES) {
    if (await pages.exists({ slug: policy.slug })) {
      log.log(`cms: ${policy.slug} already exists (left unchanged)`);
      continue;
    }
    const page: any = await app.get(CmsPagesService).create({
      title: policy.title,
      slug: policy.slug,
      type: CmsPageType.CUSTOM,
      status: CmsPageStatus.PUBLISHED,
      seo: { title: policy.title, description: policy.title },
    });
    await app.get(CmsComponentsService).create(String(page._id), {
      componentType: CmsComponentType.RICH_TEXT,
      data: { content: `<h1>${policy.title}</h1>${policy.body}${PLACEHOLDER_NOTE}` },
      order: 0,
      isVisible: true,
    } as any);
    log.log(`cms: created published placeholder page ${policy.slug}`);
  }
}

async function seedHomePage(app: App, productIds: string[]) {
  const pages = model<CmsPage>(app, CmsPage.name);
  if (await pages.exists({ isHomePage: true })) {
    log.log('cms: a home page already exists (left unchanged)');
    return;
  }

  const page: any = await app.get(CmsPagesService).create({
    title: 'Home',
    slug: 'home',
    type: CmsPageType.SYSTEM,
    status: CmsPageStatus.PUBLISHED,
    isHomePage: true,
    seo: {
      title: `${STORE_NAME} | Online Shop`,
      description: 'Groceries, gadgets and more, delivered.',
    },
  });
  const pageId = String(page._id);
  const components = app.get(CmsComponentsService);

  const sections = [
    {
      componentType: CmsComponentType.HERO_SLIDER,
      data: {
        slides: [1, 2, 3].map((n) => ({
          image: { imageUrl: `/images/banner/banner${n}.jpg`, altText: `Banner ${n}` },
          showTitle: false,
          showButton: false,
        })),
        sliderSettings: { autoplay: true, interval: 4000, showArrows: true, showDots: true },
      },
    },
    {
      componentType: CmsComponentType.SECTION_HEADER,
      data: {
        title: 'Popular products',
        titleAlign: 'left',
        showButton: true,
        button: { label: 'View all', link: '/products' },
      },
    },
    {
      componentType: CmsComponentType.PRODUCT_SECTION,
      data: { productIds, cardType: 'half_border', enableSlider: false, slidesPerView: 4 },
    },
    {
      componentType: CmsComponentType.RICH_TEXT,
      data: {
        content:
          '<h2>Delivery across Bangladesh</h2><p>Pay cash on delivery. Delivery charges and any free-delivery offer are shown at checkout.</p>',
      },
    },
  ];

  for (const [order, section] of sections.entries()) {
    await components.create(pageId, { ...section, order, isVisible: true } as any);
  }
  log.log(`cms: created published home page with ${sections.length} components`);
}

main().catch((err) => {
  log.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
