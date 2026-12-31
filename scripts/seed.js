/**
 * Idempotent development seed for WedPlan.
 *
 * Creates demo vendor users (if missing) and at least 6 approved, active
 * wedding services across all required categories.
 *
 * Usage:
 *   node scripts/seed.js
 *
 * Safe to run multiple times: uses deterministic identifiers and upserts.
 * Does NOT violate the free-plan limit (max 3 active services per free vendor).
 */
const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '..', '.env'), quiet: true });

const { ObjectId } = require('mongodb');
const { MAX_FREE_ACTIVE_SERVICES } = require('../src/utils/domain');
const { configureDns } = require('../src/config/dns');
const { connectDatabase, closeDatabase, getDb, COLLECTIONS } = require('../src/config/db');

const DEMO_VENDORS = [
  {
    key: 'vendor-aurora',
    name: 'Aurora Events',
    email: 'aurora.vendor@wedplan.demo',
    businessName: 'Aurora Events',
    subscriptionPlan: 'free',
  },
  {
    key: 'vendor-luna',
    name: 'Luna Celebrations',
    email: 'luna.vendor@wedplan.demo',
    businessName: 'Luna Celebrations',
    subscriptionPlan: 'free',
  },
];

// 6 services across the 6 required categories. 3 per vendor = within free limit.
const DEMO_SERVICES = [
  {
    key: 'svc-photography-aurora',
    vendorKey: 'vendor-aurora',
    name: 'Golden Hour Wedding Photography',
    category: 'photography',
    price: 1200,
    location: 'Dhaka',
    shortDescription: 'Full-day wedding coverage with cinematic edits.',
    description: 'Capture every moment of your wedding day with our full-day photography package. Includes pre-wedding consultation, 8 hours of coverage, professionally edited photos, and a private online gallery.',
    images: [
      'https://images.unsplash.com/photo-1628626664285-c4892adaacd6?w=1200&q=82&auto=format&fit=crop',
      'https://images.unsplash.com/photo-1624242527444-522b6acf6813?w=1200&q=82&auto=format&fit=crop',
    ],
  },
  {
    key: 'svc-makeup-aurora',
    vendorKey: 'vendor-aurora',
    name: 'Bridal Glow Makeup Studio',
    category: 'makeup',
    price: 350,
    location: 'Chattogram',
    shortDescription: 'Elegant bridal makeup tailored to your style.',
    description: 'Professional bridal makeup service including skin prep, HD makeup, hairstyling, and a touch-up kit. We create timeless looks that photograph beautifully and last all day.',
    images: [
      'https://images.unsplash.com/photo-1512206375328-39c0d295e698?w=1200&q=82&auto=format&fit=crop',
      'https://images.unsplash.com/photo-1532948006887-4d8a57c24672?w=1200&q=82&auto=format&fit=crop',
    ],
  },
  {
    key: 'svc-venue-aurora',
    vendorKey: 'vendor-aurora',
    name: 'Lakeside Garden Venue',
    category: 'venue',
    price: 3500,
    location: 'Sylhet',
    shortDescription: 'A serene lakeside venue for unforgettable ceremonies.',
    description: 'Host your dream wedding at our lakeside garden venue. Features include outdoor ceremony space, indoor reception hall, bridal suite, parking, and on-site coordination support for up to 300 guests.',
    images: [
      'https://images.unsplash.com/photo-1776267890135-e1488ad505f2?w=1200&q=82&auto=format&fit=crop',
      'https://images.unsplash.com/photo-1768851244529-39180171a168?w=1200&q=82&auto=format&fit=crop',
    ],
  },
  {
    key: 'svc-decor-luna',
    vendorKey: 'vendor-luna',
    name: 'Enchanted Floral Decor',
    category: 'decor',
    price: 900,
    location: 'Dhaka',
    shortDescription: 'Bespoke floral arrangements and stage decor.',
    description: 'Transform your wedding venue with our bespoke decor service. We design minimalist Nikah stages, floral arches, table centerpieces, and ambient lighting tailored to your theme and color palette.',
    images: [
      'https://images.unsplash.com/photo-1738025277440-5415dcfadd51?w=1200&q=82&auto=format&fit=crop',
      'https://images.unsplash.com/photo-1685613855257-338b499f2ae4?w=1200&q=82&auto=format&fit=crop',
    ],
  },
  {
    key: 'svc-catering-luna',
    vendorKey: 'vendor-luna',
    name: 'Royal Feast Catering',
    category: 'catering',
    price: 1500,
    location: 'Rajshahi',
    shortDescription: 'A rich multi-cuisine wedding menu for your guests.',
    description: 'Delight your guests with our premium wedding catering. Packages include welcome drinks, multi-course buffet, live stations, dessert table, and professional service staff for events of all sizes.',
    images: [
      'https://images.unsplash.com/photo-1768701544932-03984e192380?w=1200&q=82&auto=format&fit=crop',
      'https://images.unsplash.com/photo-1792488954372-f73e2e660964?w=1200&q=82&auto=format&fit=crop',
    ],
  },
  {
    // Preserve the seed key so Harmony keeps its ID and booking references.
    key: 'svc-music-luna',
    vendorKey: 'vendor-luna',
    name: 'Modest Wedding Fashion',
    category: 'wedding-fashion',
    price: 800,
    location: 'Khulna',
    shortDescription: 'Custom bridal tailoring, hijab styling and jewellery selection.',
    description: 'Choose fabrics, lining and embroidery for a modest Nikah ensemble. Our package includes two fittings, a coordinated hijab and a jewellery styling consultation.',
    images: [
      'https://images.unsplash.com/photo-1767391255584-763f98ced9d0?w=1200&q=82&auto=format&fit=crop',
      'https://images.unsplash.com/photo-1764513168260-391d5a3ea21a?w=1200&q=82&auto=format&fit=crop',
      'https://images.unsplash.com/photo-1706614452468-d9d7c5b967b6?w=1200&q=82&auto=format&fit=crop',
    ],
  },
];

function now() {
  return new Date();
}

async function upsertVendor(db, vendor) {
  const users = db.collection('user');
  const existing = await users.findOne({ email: vendor.email.toLowerCase() });
  if (existing) {
    if (existing.seedKey !== vendor.key || existing.role !== 'vendor' || existing.isBlocked) {
      throw new Error('Demo email unavailable: ' + vendor.email);
    }
    return existing;
  }

  const doc = {
    _id: new ObjectId(),
    name: vendor.name,
    email: vendor.email.toLowerCase(),
    emailVerified: true,
    image: null,
    role: 'vendor',
    roleSelected: true,
    isBlocked: false,
    businessName: vendor.businessName,
    subscriptionPlan: vendor.subscriptionPlan,
    subscriptionExpiresAt: null,
    seedKey: vendor.key,
    createdAt: now(),
    updatedAt: now(),
  };
  await users.insertOne(doc);
  return doc;
}

async function upsertService(db, service, vendorId) {
  const services = db.collection(COLLECTIONS.SERVICES);
  const existing = await services.findOne({ seedKey: service.key });
  if (existing && String(existing.vendorId) !== vendorId) throw new Error('Seed ownership mismatch');
  if (!existing?.isActive && await services.countDocuments({ vendorId, isActive: true }) >= MAX_FREE_ACTIVE_SERVICES) {
    throw new Error('Demo vendor has no free service slots');
  }
  const base = {
    vendorId: String(vendorId),
    name: service.name,
    category: service.category,
    price: service.price,
    location: service.location,
    shortDescription: service.shortDescription,
    description: service.description,
    images: service.images,
    status: 'approved',
    isActive: true,
    seedKey: service.key,
    updatedAt: now(),
  };

  if (existing) {
    await services.updateOne({ _id: existing._id }, { $set: base });
    return { action: 'updated', id: existing._id };
  }

  const doc = { ...base, createdAt: now() };
  const result = await services.insertOne(doc);
  return { action: 'inserted', id: result.insertedId };
}

async function main() {
  configureDns();
  await connectDatabase();
  const db = getDb();

  console.log('[seed] Seeding demo vendors...');
  const vendorIdByKey = new Map();
  for (const vendor of DEMO_VENDORS) {
    const doc = await upsertVendor(db, vendor);
    vendorIdByKey.set(vendor.key, String(doc._id));
    console.log(`[seed] vendor ${vendor.email} -> ${doc._id}`);
  }

  console.log('[seed] Seeding demo services...');
  let inserted = 0;
  let updated = 0;
  for (const service of DEMO_SERVICES) {
    const vendorId = vendorIdByKey.get(service.vendorKey);
    if (!vendorId) throw new Error(`Missing vendor for ${service.key}`);
    const result = await upsertService(db, service, vendorId);
    if (result.action === 'inserted') inserted++;
    else updated++;
    console.log(`[seed] ${result.action} service: ${service.name} (${service.category})`);
  }

  for (const vendor of DEMO_VENDORS) {
    const vendorId = vendorIdByKey.get(vendor.key);
    const activeCount = await db.collection(COLLECTIONS.SERVICES).countDocuments({ vendorId, isActive: true });
    console.log(`[seed] ${vendor.email} active services: ${activeCount}`);
    if (vendor.subscriptionPlan !== 'premium' && activeCount > MAX_FREE_ACTIVE_SERVICES) {
      throw new Error(`Seed violated free plan limit for ${vendor.email}`);
    }
  }

  console.log(`[seed] Done. inserted=${inserted} updated=${updated} total=${DEMO_SERVICES.length}`);
  await closeDatabase();
}

module.exports = { DEMO_SERVICES, DEMO_VENDORS, upsertVendor, upsertService };

if (require.main === module) main().catch(async (err) => {
  console.error('[seed] Failed:', err.code || err.name);
  try { await closeDatabase(); } catch (_) {}
  process.exit(1);
});
