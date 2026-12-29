/**
 * The `tracer` option: `@nestjs/observe` cannot be imported here, as in an application bundled with its dependencies,
 * so its TracerService is passed to the module.
 */
import { Injectable, Logger, Module, type DynamicModule, type Provider, type Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { McpModule, Prompt, Resource, Tool, type McpTracer } from '../lib/index.js';
import { connectMcpClient } from '../lib/testing/index.js';

/** Without a name, as a minifier may leave it. */
const Tracer = (() =>
  class {
    readonly operations: string[] = [];
    setOperationId(operationId: string) {
      this.operations.push(operationId);
    }
  })();

const server = { name: 'bundled', version: '1.0.0' };

@Injectable()
class BundledTools {
  @Tool({ description: 'Pings' })
  ping() {
    return 'pong';
  }

  @Resource({ uri: 'notes://all' })
  notes() {
    return 'milk';
  }

  @Prompt({ description: 'Greets' })
  greet() {
    return 'Hello.';
  }
}

/** Makes one call of each kind and returns the names the tracer was given. */
async function callEverything(mcp: DynamicModule, observe: Provider[]) {
  @Module({ providers: observe })
  class ObserveModule {}

  @Module({ imports: [ObserveModule, mcp], providers: [BundledTools] })
  class AppModule {}

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const client = await connectMcpClient(moduleRef);
  try {
    const { content } = await client.callTool({ name: 'ping' });
    expect(content).toEqual([{ type: 'text', text: 'pong' }]);
    await client.readResource({ uri: 'notes://all' });
    await client.getPrompt({ name: 'greet' });
    return observe.length > 0 ? moduleRef.get(Tracer, { strict: false }).operations : [];
  } finally {
    await client.close();
    await moduleRef.close();
  }
}

const everyName = ['tools/call ping', 'resources/read notes://all', 'prompts/get greet'];
const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

beforeEach(() => warn.mockClear());
afterAll(() => warn.mockRestore());

it('names MCP calls with the tracer passed to forRoot()', async () => {
  expect(await callEverything(McpModule.forRoot({ ...server, tracer: Tracer }), [Tracer])).toEqual(everyName);
  expect(warn).not.toHaveBeenCalled();
});

it('names MCP calls with the tracer returned by the forRootAsync() factory', async () => {
  const mcp = McpModule.forRootAsync({ useFactory: async () => ({ ...server, tracer: Tracer }) });
  expect(await callEverything(mcp, [Tracer])).toEqual(everyName);
});

it('leaves MCP calls unnamed, without a warning, when no tracer is passed', async () => {
  expect(await callEverything(McpModule.forRoot(server), [Tracer])).toEqual([]);
  expect(warn).not.toHaveBeenCalled();
});

it('warns, and still answers calls, when the application does not provide the tracer', async () => {
  expect(await callEverything(McpModule.forRoot({ ...server, tracer: Tracer }), [])).toEqual([]);
  expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('is ObserveModule imported?'));
});

it('warns that the method is missing when the class provided is not a tracer', async () => {
  class NotATracer {}
  const mcp = McpModule.forRoot({ ...server, tracer: NotATracer as Type<McpTracer> });
  expect(await callEverything(mcp, [Tracer, NotATracer])).toEqual([]);
  expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('`setOperationId()`'));
});
