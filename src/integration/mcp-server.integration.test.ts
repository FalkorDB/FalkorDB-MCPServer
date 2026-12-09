import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

/**
 * End-to-end tests: the built MCP server (`dist/index.js`) is spawned over stdio,
 * exactly as an MCP client would run it, against a real FalkorDB
 * (FALKORDB_HOST/FALKORDB_PORT, default localhost:6379). Nothing is mocked, so a
 * FalkorDB change that breaks the server fails here.
 */

function repoRoot(): string {
  let dir = process.cwd();
  for (;;) {
    if (existsSync(join(dir, 'package.json'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) throw new Error(`could not find package.json above ${process.cwd()}`);
    dir = parent;
  }
}

type ToolResult = { isError?: boolean; content: Array<{ type: string; text: string }> };

const GRAPH = `mcp_it_${process.pid}_${Date.now()}`;

describe('MCP server end to end against FalkorDB', () => {
  let client: Client;
  let stderr = '';
  const extraGraphs = new Set<string>();

  async function callTool(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
    return (await client.callTool({ name, arguments: args })) as ToolResult;
  }

  async function callJson<T = any>(name: string, args: Record<string, unknown>): Promise<T> {
    const result = await callTool(name, args);
    if (result.isError) throw new Error(`${name} failed: ${result.content[0]?.text}`);
    return JSON.parse(result.content[0].text) as T;
  }

  beforeAll(async () => {
    const serverPath = join(repoRoot(), 'dist', 'index.js');
    if (!existsSync(serverPath)) {
      throw new Error(`${serverPath} not found; run \`npm run build\` (npm run test:integration does this)`);
    }

    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) env[key] = value;
    }
    env.MCP_TRANSPORT = 'stdio';
    env.FALKORDB_DEFAULT_READONLY = 'false';
    env.FALKORDB_STRICT_READONLY = 'false';

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [serverPath],
      env,
      stderr: 'pipe',
    });
    transport.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });

    client = new Client({ name: 'falkordb-mcp-integration-test', version: '1.0.0' });
    try {
      await client.connect(transport);
    } catch (error) {
      throw new Error(`MCP server failed to start: ${error}\n--- server stderr ---\n${stderr}`);
    }

    await callJson('query_graph', {
      graphName: GRAPH,
      query: `CREATE (a:Person {name: 'Alice', age: 30}), (b:Person {name: 'Bob'}),
                     (c:Company {name: 'FalkorDB'}),
                     (a)-[:KNOWS {since: 2020}]->(b), (a)-[:WORKS_AT]->(c)`,
    });
  });

  afterAll(async () => {
    if (!client) return;
    const errors: unknown[] = [];
    const deleteGraph = async (graphName: string) => {
      const result = await callTool('delete_graph', { graphName, confirmDelete: true });
      if (result.isError) throw new Error(`cleanup of ${graphName} failed: ${result.content[0]?.text}`);
    };
    try {
      // Scratch graphs a test may have left behind; ones it already deleted are skipped.
      if (extraGraphs.size > 0) {
        try {
          const listed = await callTool('list_graphs');
          if (listed.isError) throw new Error(`list_graphs failed during cleanup: ${listed.content[0]?.text}`);
          const present = new Set(listed.content[0].text.split('\n'));
          for (const graphName of extraGraphs) {
            if (!present.has(graphName)) continue;
            try {
              await deleteGraph(graphName);
            } catch (error) {
              errors.push(error);
            }
          }
        } catch (error) {
          errors.push(error);
        }
      }
      try {
        await deleteGraph(GRAPH);
      } catch (error) {
        errors.push(error);
      }
    } finally {
      await client.close();
    }
    if (errors.length > 0) throw new AggregateError(errors, 'integration test cleanup failed');
  });

  it('advertises every tool', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'delete_graph',
      'get_graph_schema',
      'get_node_schema',
      'get_relationship_schema',
      'list_graphs',
      'query_graph',
      'query_graph_readonly',
    ]);
  });

  it('query_graph returns rows and honours parameters', async () => {
    const result = await callJson('query_graph', {
      graphName: GRAPH,
      query: 'MATCH (p:Person {name: $name}) RETURN p.name AS name, p.age AS age',
      params: { name: 'Alice' },
    });
    expect(result.data).toEqual([{ name: 'Alice', age: 30 }]);
  });

  it('query_graph_readonly reads but rejects writes', async () => {
    const read = await callJson('query_graph_readonly', {
      graphName: GRAPH,
      query: 'MATCH (p:Person) RETURN count(p) AS people',
    });
    expect(read.data).toEqual([{ people: 2 }]);

    const write = await callTool('query_graph_readonly', {
      graphName: GRAPH,
      query: "CREATE (:Person {name: 'Mallory'})",
    });
    expect(write.isError).toBe(true);

    const after = await callJson('query_graph', {
      graphName: GRAPH,
      query: 'MATCH (p:Person) RETURN count(p) AS people',
    });
    expect(after.data).toEqual([{ people: 2 }]);
  });

  it('query_graph surfaces Cypher errors as tool errors', async () => {
    const result = await callTool('query_graph', { graphName: GRAPH, query: 'THIS IS NOT CYPHER' });
    expect(result.isError).toBe(true);
  });

  it('list_graphs and the graph_list resource include the graph', async () => {
    const listed = await callTool('list_graphs');
    expect(listed.isError).toBeFalsy();
    expect(listed.content[0].text.split('\n')).toContain(GRAPH);

    const resource = await client.readResource({ uri: 'graph://listing' });
    expect(resource.contents[0]).toMatchObject({ text: expect.stringContaining(`- ${GRAPH}`) });
  });

  it('get_graph_schema returns labels, types and connections', async () => {
    const schema = await callJson('get_graph_schema', { graphName: GRAPH });
    expect([...schema.nodeLabels].sort()).toEqual(['Company', 'Person']);
    expect([...schema.relationshipTypes].sort()).toEqual(['KNOWS', 'WORKS_AT']);
    expect(schema.connections).toEqual(expect.arrayContaining([
      { source: ['Person'], relationship: 'KNOWS', target: ['Person'] },
      { source: ['Person'], relationship: 'WORKS_AT', target: ['Company'] },
    ]));

    const noConnections = await callJson('get_graph_schema', { graphName: GRAPH, includeConnections: false });
    expect(noConnections.connections).toEqual([]);
  });

  it('get_node_schema ranks property keys by frequency', async () => {
    const schema = await callJson('get_node_schema', { graphName: GRAPH, label: 'Person' });
    expect(schema.sampledCount).toBe(2);
    expect(schema.properties).toEqual([
      { property: 'name', frequency: 2 },
      { property: 'age', frequency: 1 },
    ]);
  });

  it('get_relationship_schema ranks property keys by frequency', async () => {
    const schema = await callJson('get_relationship_schema', { graphName: GRAPH, relationshipType: 'KNOWS' });
    expect(schema.sampledCount).toBe(1);
    expect(schema.properties).toEqual([{ property: 'since', frequency: 1 }]);
  });

  it('delete_graph removes the graph', async () => {
    const scratch = `${GRAPH}_scratch`;
    extraGraphs.add(scratch);
    await callJson('query_graph', { graphName: scratch, query: 'CREATE (:Tmp)' });
    expect((await callTool('list_graphs')).content[0].text.split('\n')).toContain(scratch);

    const deleted = await callTool('delete_graph', { graphName: scratch, confirmDelete: true });
    expect(deleted.isError).toBeFalsy();
    expect((await callTool('list_graphs')).content[0].text.split('\n')).not.toContain(scratch);
  });
});
