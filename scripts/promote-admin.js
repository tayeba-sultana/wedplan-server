/**
 * Server-only admin promotion script.
 *
 * Usage:
 *   node scripts/promote-admin.js --email user@example.com
 *
 * Promotes an EXISTING account to admin by email.
 * - No public endpoint.
 * - Does not create users.
 * - Refuses to run without an explicit email argument.
 */
const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '..', '.env'), quiet: true });

const { configureDns } = require('../src/config/dns');
const { connectDatabase, closeDatabase, getDb } = require('../src/config/db');

function getArg(name) {
  const prefix = `--${name}=`;
  const inline = process.argv.find((a) => a.startsWith(prefix));
  if (inline) return inline.slice(prefix.length);
  const idx = process.argv.indexOf(`--${name}`);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  return null;
}

async function main() {
  const emailArg = getArg('email');
  const email = (emailArg || '').trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    console.error('Usage: node scripts/promote-admin.js --email user@example.com');
    process.exit(1);
  }

  configureDns();
  await connectDatabase();

  const db = getDb();
  const users = db.collection('user');
  const existing = await users.findOne({ email });
  if (!existing) {
    console.error(`No user found with email: ${email}`);
    await closeDatabase();
    process.exit(2);
  }

  if (existing.role === 'admin') {
    console.log(`User is already an admin: ${email}`);
    await closeDatabase();
    process.exit(0);
  }

  const result = await users.updateOne(
    { _id: existing._id },
    { $set: { role: 'admin', roleSelected: true, isBlocked: false, updatedAt: new Date() } }
  );

  if (result.modifiedCount === 1 || result.matchedCount === 1) {
    console.log(`Promoted to admin: ${email}`);
  } else {
    console.error('Failed to promote user.');
    await closeDatabase();
    process.exit(3);
  }

  await closeDatabase();
}

main().catch(async (err) => {
  console.error('Admin promotion failed:', err && err.message ? err.message : err);
  try { await closeDatabase(); } catch (_) {}
  process.exit(1);
});
