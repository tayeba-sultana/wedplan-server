const path = require('path');
const net = require('node:net');
const dotenv = require('dotenv');

// Load .env from the project root without overriding already-set process variables.
dotenv.config({ path: path.resolve(__dirname, '..', '..', '.env'), quiet: true });

const requiredKeys = ['MONGODB_URI', 'DB_NAME'];
const missingKeys = requiredKeys.filter((key) => !process.env[key] || !process.env[key].trim());

if (missingKeys.length > 0) {
  throw new Error(`Missing required environment variables: ${missingKeys.join(', ')}`);
}

const parsedPort = Number(process.env.PORT);
const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 3000;

const clientUrl = (process.env.CLIENT_URL || 'http://localhost:3000').trim();
const environment = process.env.NODE_ENV || 'development';

const GOOGLE_DNS = Object.freeze(['8.8.8.8', '8.8.4.4']);

const parseDnsServers = (value) => {
  if (!value) return [];
  return [...new Set(value.split(',').map((entry) => entry.trim()).filter((entry) => net.isIP(entry) > 0))];
};

const dnsServersSetting = (process.env.DNS_SERVERS || '').trim();
const customDnsServers = parseDnsServers(dnsServersSetting);
// Optional DNS_SERVERS overrides the defaults; "system" (or production without an override) keeps system DNS.
const dnsServers =
  dnsServersSetting.toLowerCase() === 'system'
    ? []
    : customDnsServers.length > 0
      ? customDnsServers
      : environment === 'production'
        ? []
        : GOOGLE_DNS;

const betterAuthUrl = (process.env.BETTER_AUTH_URL || 'http://localhost:3000').trim().replace(/\/$/, '');
const jwtIssuer = (process.env.JWT_ISSUER || betterAuthUrl).trim();
const jwtAudience = (process.env.JWT_AUDIENCE || 'wedplan-api').trim();
const authJwksUrl = (process.env.AUTH_JWKS_URL || `${betterAuthUrl}/api/auth/jwks`).trim();

module.exports = Object.freeze({
  env: environment,
  port,
  mongodbUri: process.env.MONGODB_URI.trim(),
  dbName: process.env.DB_NAME.trim(),
  clientUrl,
  allowedOrigins: clientUrl.split(',').map((origin) => origin.trim()).filter(Boolean),
  dnsServers,
  betterAuthUrl,
  jwtIssuer,
  jwtAudience,
  authJwksUrl,
});
