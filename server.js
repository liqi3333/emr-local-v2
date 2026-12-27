const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');

// Load .env from writable EMR_DATA_DIR when running as a packaged desktop app,
// otherwise load from project root (default dev/server behavior).
const envPath = process.env.EMR_DATA_DIR
  ? path.join(process.env.EMR_DATA_DIR, '.env')
  : path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  dotenv.config({ path: envPath });
} else {
  dotenv.config();
}

const express = require('express');
const cors = require('cors');
const apiRouter = require('./src/routes/api');
const crudRouter = require('./src/routes/crud');
const promptsRouter = require('./src/routes/prompts');
const recordTypesRouter = require('./src/routes/recordTypes');
const settingsRouter = require('./src/routes/settings');
const diseasesRouter = require('./src/routes/diseases');
const knowledgeRouter = require('./src/routes/knowledge');
const evolutionRouter = require('./src/routes/evolution');
const {
  ensureDefaultRegistry,
  migrateLegacyTypes,
  migrateDependencyChain,
  migrateDailyCourseType,
  migratePostopFirstCourseType,
  migrateSurgeryDateField,
  migratePostopDailyCourseType,
  migrateRemoveSignatures,
  migrateRoundPrecautionsFields,
  migrateDiscussionModeratorField,
  migrateDeathSummaryType,
  migrateDeathDiscussionType,
  migrateDifficultDiscussionType,
  migrateClearContextDependencies,
  migrateDiscussionFieldsV2,
} = require('./src/services/recordRegistry');
const { ensureDefaultDiseaseCategories } = require('./src/services/diseaseRegistry');

let _initialized = false;

function initData() {
  if (_initialized) return;
  _initialized = true;
  ensureDefaultRegistry();
  migrateLegacyTypes();
  migrateDependencyChain();
  migrateDailyCourseType();
  migratePostopFirstCourseType();
  migrateSurgeryDateField();
  migratePostopDailyCourseType();
  migrateRemoveSignatures();
  migrateRoundPrecautionsFields();
  migrateDiscussionModeratorField();
  migrateDeathSummaryType();
  migrateDeathDiscussionType();
  migrateDifficultDiscussionType();
  migrateClearContextDependencies();
  migrateDiscussionFieldsV2();
  ensureDefaultDiseaseCategories();
}

function createApp() {
  const app = express();

  // ── CORS ──
  app.use(cors({
    origin: true,
    credentials: true,
  }));

  // ── Body parsing ──
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true }));

  // ── Static files ──
  app.use(express.static(path.join(__dirname, 'public')));

  // ── API routes ──
  app.use('/api', apiRouter);
  app.use('/api', crudRouter);
  app.use('/api', promptsRouter);
  app.use('/api', recordTypesRouter);
  app.use('/api', settingsRouter);
  app.use('/api', diseasesRouter);
  app.use('/api', knowledgeRouter);
  app.use('/api', evolutionRouter);

  // ── Prompt editor page ──
  app.get('/prompts', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'prompts.html'));
  });

  // ── Record type manager page ──
  app.get('/record-types', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'record-types.html'));
  });

  // ── Disease manager page ──
  app.get('/diseases', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'diseases.html'));
  });

  // ── SPA fallback: all unknown routes → index.html ──
  app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
  });

  return app;
}

function startServer({ port = process.env.PORT || 8000, host = undefined } = {}) {
  initData();
  const app = createApp();
  return new Promise((resolve, reject) => {
    const server = host ? app.listen(port, host) : app.listen(port);
    server.once('listening', () => {
      const addr = server.address();
      const actualPort = addr && typeof addr === 'object' ? addr.port : port;
      const displayHost = host || 'localhost';
      console.log(`[EMR v2] Server running on http://${displayHost}:${actualPort}`);
      resolve({ app, server, port: actualPort });
    });
    server.once('error', reject);
  });
}

if (require.main === module) {
  startServer().catch((err) => {
    console.error('[EMR v2] Failed to start server:', err);
    process.exit(1);
  });
}

module.exports = { createApp, startServer, initData };
