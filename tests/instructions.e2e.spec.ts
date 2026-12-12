/**
 * The `instructions` option as a function: the instructions the server instance built for one request or connection
 * sends, picked from what it is built for, as `filter` picks its primitives.
 */
import { PassThrough } from 'node:stream';
import { Injectable, Module, type INestApplication, type Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { McpModule, McpStdioServer, Tool, type McpModuleOptions, type McpServing } from '../lib/index.js';
import { connectMcpClient } from '../lib/testing/index.js';
import { createApp, urlOf } from './support/adapters.js';
import { connect, eras } from './support/clients.js';

@Injectable()
class CatalogTools {
  @Tool({ description: 'Lists the catalog' })
  browse() {
    return 'browsed';
  }
}

/** The `x-plan` header of the request the server is built for, whatever the platform's request looks like. */
function planOf(serving: McpServing): string | undefined {
  const headers = (serving.request as { headers?: Record<string, string | string[] | undefined> } | undefined)?.headers;
  const plan = headers?.['x-plan'];
  return Array.isArray(plan) ? plan[0] : plan;
}

function moduleWith(instructions: McpModuleOptions['instructions']): Type<unknown> {
  @Module({
    imports: [McpModule.forRoot({ name: 'instructed', version: '1.0.0', instructions })],
    providers: [CatalogTools],
  })
  class InstructedModule {}
  return InstructedModule;
}

async function init(module: Type<unknown>) {
  const moduleRef = await Test.createTestingModule({
    imports: [module],
  }).compile();
  return moduleRef.init();
}

describe('instructions over HTTP', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createApp(
      'express',
      moduleWith((serving) => (planOf(serving) === 'pro' ? 'Browse the catalog, then order.' : 'Browse the catalog.')),
    );
  });

  afterAll(async () => {
    await app?.close();
  });

  it.each(eras)('sends each request the instructions picked for it, %s client', async (era) => {
    const url = await urlOf(app);
    const free = await connect(url, era);
    const pro = await connect(url, era, { 'x-plan': 'pro' });

    expect(free.getInstructions()).toBe('Browse the catalog.');
    expect(pro.getInstructions()).toBe('Browse the catalog, then order.');

    await free.close();
    await pro.close();
  });
});

describe('instructions', () => {
  it('keeps sending a static string', async () => {
    const moduleRef = await init(moduleWith('Browse the catalog.'));
    const client = await connectMcpClient(moduleRef);

    expect(client.getInstructions()).toBe('Browse the catalog.');

    await client.close();
    await moduleRef.close();
  });

  it('receives what the server is built for, and may be async', async () => {
    const servings: McpServing[] = [];
    const moduleRef = await init(
      moduleWith(async (serving) => {
        servings.push(serving);
        await new Promise((resolve) => setTimeout(resolve, 5));
        return `Plan: ${planOf(serving)}.`;
      }),
    );
    const client = await connectMcpClient(moduleRef, {
      headers: { 'x-plan': 'free' },
    });

    expect(client.getInstructions()).toBe('Plan: free.');
    expect(servings[0]).toMatchObject({ transport: 'http', era: 'modern' });

    await client.close();
    await moduleRef.close();
  });

  it('sends no instructions when it returns undefined', async () => {
    const instructions = vi.fn(() => undefined);
    const moduleRef = await init(moduleWith(instructions));
    const client = await connectMcpClient(moduleRef);

    expect(instructions).toHaveBeenCalled();
    expect(client.getInstructions()).toBeUndefined();
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(['browse']);

    await client.close();
    await moduleRef.close();
  });

  it('fails the request when it throws', async () => {
    const app = await createApp(
      'express',
      moduleWith(() => {
        throw new Error('policy service is down');
      }),
    );
    await expect(connect(await urlOf(app), 'legacy')).rejects.toThrow();
    await app.close();
  });

  it('fails the request when it returns something other than a string', async () => {
    const app = await createApp('express', moduleWith((() => 42) as unknown as McpModuleOptions['instructions']));
    await expect(connect(await urlOf(app), 'legacy')).rejects.toThrow();
    await app.close();
  });
});

describe('instructions over stdio', () => {
  it('sends the connection the instructions picked for it', async () => {
    const servings: McpServing[] = [];
    const moduleRef = await init(
      moduleWith((serving) => {
        servings.push(serving);
        return 'Browse the catalog.';
      }),
    );
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const listening = moduleRef.get(McpStdioServer).listen({ stdin, stdout });
    let buffer = '';
    const response = new Promise<any>((resolve) =>
      stdout.on('data', (chunk) => {
        buffer += String(chunk);
        const newline = buffer.indexOf('\n');
        if (newline >= 0) {
          resolve(JSON.parse(buffer.slice(0, newline)));
        }
      }),
    );

    stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'raw', version: '1.0.0' } },
      })}\n`,
    );

    expect((await response).result.instructions).toBe('Browse the catalog.');
    expect(servings).toEqual([{ transport: 'stdio', era: 'legacy' }]);

    stdin.end();
    await listening;
    await moduleRef.close();
  });
});
