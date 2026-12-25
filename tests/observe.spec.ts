/**
 * NestJS Observe: with `@nestjs/observe` installed and its TracerService in the application, every MCP call names
 * the request's operation. The package is not a dependency, so the one class used is stood in for here.
 */
import { Injectable, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as z from 'zod';
import { McpModule, Prompt, ResourceTemplate, Tool } from '../lib/index.js';
import { connectMcpClient } from '../lib/testing/index.js';

@Injectable()
class TracerService {
  readonly operations: string[] = [];
  setOperationId(operationId: string) {
    this.operations.push(operationId);
  }
}

@Injectable()
class ObservedTools {
  @Tool({
    description: 'Adds',
    inputSchema: z.object({ a: z.number(), b: z.number() }),
  })
  add({ a, b }: { a: number; b: number }) {
    return String(a + b);
  }

  @ResourceTemplate({ uriTemplate: 'notes://{id}' })
  note({ id }: { id: string }) {
    return id;
  }

  @Prompt({ description: 'Greets' })
  greet() {
    return 'Hello.';
  }
}

@Module({
  imports: [McpModule.forRoot({ name: 'observed', version: '1.0.0' })],
  providers: [ObservedTools, TracerService],
})
class ObservedModule {}

it('names the Observe operation after each MCP call', async () => {
  const moduleRef = await Test.createTestingModule({
    imports: [ObservedModule],
  }).compile();
  const client = await connectMcpClient(moduleRef);
  try {
    await client.callTool({ name: 'add', arguments: { a: 1, b: 2 } });
    await client.readResource({ uri: 'notes://42' });
    await client.getPrompt({ name: 'greet' });
    expect(moduleRef.get(TracerService).operations).toEqual([
      'tools/call add',
      'resources/read notes://{id}',
      'prompts/get greet',
    ]);
  } finally {
    await client.close();
    await moduleRef.close();
  }
});

it("finds Observe's tracer next to similar services of the application", async () => {
  const OwnTracer = { TracerService: class {} }.TracerService;
  class OperationIds extends TracerService {}
  @Module({ imports: [ObservedModule], providers: [OwnTracer, OperationIds] })
  class AppModule {}
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const client = await connectMcpClient(moduleRef);
  try {
    await client.callTool({ name: 'add', arguments: { a: 1, b: 2 } });
    expect(moduleRef.get(TracerService, { strict: false }).operations).toEqual(['tools/call add']);
    expect(moduleRef.get(OperationIds).operations).toEqual([]);
  } finally {
    await client.close();
    await moduleRef.close();
  }
});

it('finds a tracer provided by another class', async () => {
  class StubTracer extends TracerService {}
  @Module({
    imports: [McpModule.forRoot({ name: 'stubbed', version: '1.0.0' })],
    providers: [ObservedTools, { provide: TracerService, useClass: StubTracer }],
  })
  class StubbedModule {}
  const moduleRef = await Test.createTestingModule({ imports: [StubbedModule] }).compile();
  const client = await connectMcpClient(moduleRef);
  try {
    await client.callTool({ name: 'add', arguments: { a: 1, b: 2 } });
    expect(moduleRef.get(TracerService).operations).toEqual(['tools/call add']);
  } finally {
    await client.close();
    await moduleRef.close();
  }
});

it('starts when the TracerService of the application cannot be read', async () => {
  const unreadable = new Proxy(
    {},
    {
      get(_, key) {
        if (key === 'setOperationId') throw new Error('no request is active');
      },
    },
  );
  @Module({
    imports: [McpModule.forRoot({ name: 'unreadable', version: '1.0.0' })],
    providers: [ObservedTools, { provide: TracerService, useValue: unreadable }],
  })
  class UnreadableModule {}
  const moduleRef = await Test.createTestingModule({ imports: [UnreadableModule] }).compile();
  const client = await connectMcpClient(moduleRef);
  try {
    const { content } = await client.callTool({ name: 'add', arguments: { a: 1, b: 2 } });
    expect(content).toEqual([{ type: 'text', text: '3' }]);
  } finally {
    await client.close();
    await moduleRef.close();
  }
});
