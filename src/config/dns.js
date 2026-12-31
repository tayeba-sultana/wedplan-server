const dns = require('node:dns');
const dnsPromises = require('node:dns').promises;
const { dnsServers } = require('./env');

let configured = false;

// Configure both callback-based and promise-based DNS before MongoDB SRV lookups.
function configureDns() {
  if (configured) return [...dns.getServers()];
  configured = true;

  if (dnsServers.length > 0) {
    dns.setServers(dnsServers);
    dnsPromises.setServers(dnsServers);
    console.log(`[wedplan-server] Using DNS servers: ${dnsServers.join(', ')}`);
  }

  return [...dns.getServers()];
}

module.exports = { configureDns };
