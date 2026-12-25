/**
 * MongoDB Atlas Connection & Mock Fallback Provider
 * Ground Rule: Single source of state in MongoDB Atlas so server is disposable and rebuildable.
 */

const { MongoClient } = require('mongodb');
const { config } = require('../config');
const { logger } = require('../utils/logger');

let client = null;
let db = null;
let isConnected = false;
let mockMode = false;

// In-Memory store for tests / offline mock mode
const inMemoryCollections = new Map();

class MockCursor {
  constructor(docs) {
    this.docs = [...docs];
  }

  sort(sortSpec) {
    return this;
  }

  limit(n) {
    this.docs = this.docs.slice(0, n);
    return this;
  }

  async toArray() {
    return JSON.parse(JSON.stringify(this.docs));
  }
}

class InMemoryCollection {
  constructor(name) {
    this.name = name;
    this.documents = [];
  }

  async insertOne(doc) {
    const _id = doc._id || Math.random().toString(36).substring(2, 15);
    const cloned = JSON.parse(JSON.stringify({ ...doc, _id }));
    this.documents.push(cloned);
    return { insertedId: _id, acknowledged: true };
  }

  async find(query = {}) {
    let docs = this.documents;
    for (const [k, v] of Object.entries(query)) {
      if (k === '$or' && Array.isArray(v)) {
        docs = docs.filter(d => v.some(sub => Object.entries(sub).every(([sk, sv]) => String(d[sk]) === String(sv))));
      } else if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
        if (v.$ne !== undefined) {
          docs = docs.filter(d => d[k] !== v.$ne);
        } else if (v.$lte !== undefined) {
          docs = docs.filter(d => d[k] <= v.$lte);
        } else if (v.$gte !== undefined) {
          docs = docs.filter(d => d[k] >= v.$gte);
        } else if (v.$in !== undefined && Array.isArray(v.$in)) {
          docs = docs.filter(d => v.$in.includes(d[k]));
        }
      } else {
        docs = docs.filter(d => d[k] === v);
      }
    }
    return new MockCursor(docs);
  }

  async findOne(query = {}) {
    const cursor = await this.find(query);
    const items = await cursor.toArray();
    return items.length > 0 ? items[0] : null;
  }

  async updateOne(query, update) {
    const doc = await this.findOne(query);
    if (!doc) return { matchedCount: 0, modifiedCount: 0 };
    const idx = this.documents.findIndex(d => d._id === doc._id);
    if (update.$set) {
      Object.assign(this.documents[idx], JSON.parse(JSON.stringify(update.$set)));
    }
    return { matchedCount: 1, modifiedCount: 1, acknowledged: true };
  }

  async deleteOne(query) {
    const doc = await this.findOne(query);
    if (doc) {
      const idx = this.documents.findIndex(d => d._id === doc._id);
      if (idx !== -1) {
        this.documents.splice(idx, 1);
        return { deletedCount: 1 };
      }
    }
    return { deletedCount: 0 };
  }

  async countDocuments(query = {}) {
    const cursor = await this.find(query);
    const results = await cursor.toArray();
    return results.length;
  }

  async createIndex() {
    return 'idx_ok';
  }
}

async function connectToDatabase() {
  if (isConnected && db) return db;

  if (!config.database.uri || config.env === 'test') {
    logger.info('DATABASE_USING_IN_MEMORY_MOCK_STORE', {
      reason: !config.database.uri ? 'NO_URI_SUPPLIED' : 'TEST_ENVIRONMENT'
    });
    mockMode = true;
    isConnected = true;
    db = {
      collection: (name) => {
        if (!inMemoryCollections.has(name)) {
          inMemoryCollections.set(name, new InMemoryCollection(name));
        }
        return inMemoryCollections.get(name);
      },
      command: async () => ({ ok: 1 })
    };
    return db;
  }

  try {
    client = new MongoClient(config.database.uri, {
      maxPoolSize: 10,
      minPoolSize: 2,
      serverSelectionTimeoutMS: 5000,
      connectTimeoutMS: 10000
    });

    await client.connect();
    db = client.db(config.database.dbName);
    isConnected = true;
    mockMode = false;
    logger.info('MONGODB_ATLAS_CONNECTED_SUCCESSFULLY', {
      database: config.database.dbName
    });
    return db;
  } catch (err) {
    logger.error('MONGODB_CONNECTION_FAILED', { error: err.message });
    throw err;
  }
}

function getDatabase() {
  if (!isConnected || !db) {
    mockMode = true;
    isConnected = true;
    db = {
      collection: (name) => {
        if (!inMemoryCollections.has(name)) {
          inMemoryCollections.set(name, new InMemoryCollection(name));
        }
        return inMemoryCollections.get(name);
      },
      command: async () => ({ ok: 1 })
    };
  }
  return db;
}

async function closeDatabase() {
  if (client) {
    await client.close();
    client = null;
  }
  db = null;
  isConnected = false;
  inMemoryCollections.clear();
}

function resetInMemoryDatabase() {
  inMemoryCollections.clear();
}

module.exports = {
  connectToDatabase,
  getDatabase,
  closeDatabase,
  resetInMemoryDatabase,
  isMockMode: () => mockMode
};
