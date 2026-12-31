// Strip credentials from MongoDB connection strings before logging errors.
const redact = (value) => {
  if (typeof value !== 'string') return value;
  return value.replace(/(mongodb(?:\+srv)?:\/\/)[^\s@/]+@/gi, '$1***@');
};

module.exports = { redact };
