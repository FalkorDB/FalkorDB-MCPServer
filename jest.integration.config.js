import baseConfig from './jest.config.js';

/**
 * End-to-end MCP suite: spawns the built server (`dist/index.js`) over stdio and
 * talks to a real FalkorDB (FALKORDB_HOST/FALKORDB_PORT, default localhost:6379).
 * Run with `npm run test:integration`, which builds first.
 */
/** @type {import('ts-jest').JestConfigWithTsJest} */
export default {
  ...baseConfig,
  testRegex: '\\.integration\\.test\\.ts$',
  testPathIgnorePatterns: ['/node_modules/', '/dist/'],
  testTimeout: 60000,
  collectCoverage: false,
};
