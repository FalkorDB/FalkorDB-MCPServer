# Project Guidelines

## Overview
FalkorDB-MCPServer is a [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server that enables AI models to interact with [FalkorDB](https://github.com/FalkorDB/FalkorDB) graph databases through natural language. It communicates via stdio transport and exposes graph operations as MCP tools.

## Build & Install
```bash
npm install          # install dependencies
npm run build        # compile TypeScript to JavaScript in dist/
```

## Development
```bash
npm run dev          # start dev server with hot-reloading (nodemon)
npm start            # run the built application from dist/index.js
```

## Testing
Unit tests mock the `falkordb` client and need no database:
```bash
npm test
npm run test:coverage   # with coverage
```
Integration tests (`*.integration.test.ts`, under `src/integration/`) build the server, spawn `dist/index.js` over stdio with the MCP SDK client, and exercise every tool against a real FalkorDB (`FALKORDB_HOST`/`FALKORDB_PORT`, default `localhost:6379`):
```bash
docker run -p 6379:6379 -d falkordb/falkordb:edge
npm run test:integration
```
- **Framework**: Jest with ts-jest preset (`jest.config.js` for unit, `jest.integration.config.js` for integration)
- **Test files**: Located alongside source files with `.test.ts` extension; `npm test` ignores `*.integration.test.ts`

## Pre-commit Checks
Always run these checks before every commit:
```bash
npm run lint         # ESLint on TypeScript files
npm run build        # ensure TypeScript compiles without errors
npm test             # ensure all tests pass
npm run test:integration  # end-to-end suite (needs a running FalkorDB)
```

## Code Style
- **Linter**: ESLint (configured in `eslint.config.js`)
- **Language**: TypeScript (ES modules, `"type": "module"` in package.json)
- **Node.js**: requires a recent LTS version
- **Imports**: use `.js` specifiers in TypeScript source (ESM convention)

## Project Structure
```
src/
├── index.ts                    # MCP server entry point — tool/resource registration, stdio transport
├── services/
│   ├── falkordb.service.ts     # FalkorDB connection and graph operations (singleton)
│   └── logger.service.ts       # Logging and MCP notifications
├── config/
│   └── index.ts                # Centralized configuration using dotenv
├── models/
│   ├── mcp.types.ts            # MCP protocol interfaces
│   └── mcp-client-config.ts    # Configuration models
└── utils/
    └── connection-parser.ts    # Utility functions
```

## Architecture Patterns

### MCP Tools Registered
| Tool | Description |
|------|-------------|
| `query_graph` | Execute OpenCypher queries on a specific graph (with optional read-only mode) |
| `query_graph_readonly` | Execute read-only OpenCypher queries |
| `list_graphs` | List all available graphs in the database |
| `delete_graph` | Delete a specific graph |
| `get_graph_schema` | Get node labels, relationship types, and (optional, bounded) connection topology for a graph |
| `get_node_schema` | Sample nodes of a label and rank their property keys by frequency (reveals the de-facto schema) |
| `get_relationship_schema` | Sample relationships of a type and rank their property keys by frequency |

Schema-discovery tools (`get_graph_schema`, `get_node_schema`, `get_relationship_schema`) always execute via `executeReadOnlyQuery` (`GRAPH.RO_QUERY`), since discovery is inherently read-only and must work on replica/read-only deployments.

### MCP Resources
- `graph_list` — provides a markdown-formatted listing of all graphs

### Service Pattern
- Services are exported as singleton instances
- **FalkorDB Service** (`src/services/falkordb.service.ts`): manages connections, retries, and pooling; exposes `executeQuery()`, `executeReadOnlyQuery()`, `listGraphs()`, `deleteGraph()`

### stdio Transport
- The server communicates via **stdio**, not HTTP — console methods are redirected to stderr to prevent MCP protocol corruption
- Build output in `dist/` is executed directly by MCP clients

### Error Handling
- MCP tool handlers use `errorHandler.toMcpErrorResult()` to sanitize errors before returning to clients (never throw from a tool handler)

### TypeScript / Zod Schemas
- Extract Zod schemas as standalone `const` variables with `as const` to prevent TypeScript deep-recursion errors (TS2589) in MCP SDK registration functions
- Cast `inputSchema`/`argsSchema` to `any` where needed, and validate args inside handlers using `z.object().parse()`

## Configuration
Environment variables (copy `.env.example` to `.env`):
| Variable | Default | Description |
|----------|---------|-------------|
| `FALKORDB_HOST` | `localhost` | FalkorDB hostname |
| `FALKORDB_PORT` | `6379` | FalkorDB port |
| `FALKORDB_USERNAME` | — | Optional authentication |
| `FALKORDB_PASSWORD` | — | Optional authentication |
| `REDIS_ARGS` | — | Docker Compose only: extra `redis-server` flags for the bundled FalkorDB container, split on whitespace. The auth flags built from `FALKORDB_USERNAME`/`FALKORDB_PASSWORD` are appended after it, so they win on conflict. Not read by the MCP server itself |
| `FALKORDB_DEFAULT_READONLY` | `false` | Set to 'true' for read-only mode (useful for replicas) |

## MCP Client Integration

### Claude Desktop
Add to `claude_desktop_config.json`:
```json
{
  "mcpServers": {
    "falkordb": {
      "command": "node",
      "args": ["/absolute/path/to/falkordb-mcpserver/dist/index.js"]
    }
  }
}
```

## CI/CD
- `node.yml` runs lint, unit tests, build and the integration suite against a `falkordb/falkordb` service container
  - Push and PR runs use `latest`; a nightly `schedule` (02:00 UTC) uses `edge`; `workflow_dispatch` takes a `falkordb_image_tag` input
  - A failed or cancelled nightly is reported via the SHA-pinned shared `FalkorDB/.github` `report-scheduled-failure.yml` workflow
- Build and lint checks validate TypeScript compilation and code style
- Docker images are automatically published to `falkordb/mcpserver`:
  - `edge` tag: published on every push to `main`
  - `x.y.z` and `latest` tags: published when a version tag is pushed or release is published
  - Multi-platform builds: `linux/amd64`, `linux/arm64`

## Before Finishing a Task
After completing any task, review whether your changes require updates to:
- **`README.md`** — if public API, usage examples, or installation instructions changed
- **`AGENTS.md`** — if project structure, build commands, architecture patterns, or conventions changed
