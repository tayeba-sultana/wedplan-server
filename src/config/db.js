const { MongoClient } = require('mongodb');
const { mongodbUri, dbName } = require('./env');
const { configureDns } = require('./dns');
const { COLLECTIONS, initializeCollections } = require('./collections');

const SERVER_SELECTION_TIMEOUT_MS = 5000;

let client = null;
let db = null;

async function connectDatabase() {
  if (db) return db;

  configureDns();
  const connection = new MongoClient(mongodbUri, {
    serverSelectionTimeoutMS: SERVER_SELECTION_TIMEOUT_MS,
  });

  try {
    await connection.connect();
    const database = connection.db(dbName);
    await initializeCollections(database);
    client = connection;
    db = database;
    return db;
  } catch (error) {
    await connection.close().catch(() => {});
    throw error;
  }
}

function getDb() {
  if (!db) throw new Error('Database is not connected. Call connectDatabase() first.');
  return db;
}

function getCollection(name) {
  return getDb().collection(name);
}

async function pingDatabase() {
  if (!db) throw new Error('Database is not connected.');
  return db.command({ ping: 1 });
}

async function closeDatabase() {
  if (client) {
    await client.close();
    client = null;
    db = null;
  }
}

module.exports = {
  connectDatabase,
  closeDatabase,
  getDb,
  getCollection,
  pingDatabase,
  COLLECTIONS,
};
