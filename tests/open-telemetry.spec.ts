/**
 * The `openTelemetry` option: the SDK's spans for every MCP request, including the errors it answers itself.
 */
import { Injectable, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { trace, type Span, type Tracer, type TracerProvider } from '@opentelemetry/api';
import * as z from 'zod';
import { McpModule, Tool } from '../lib/index.js';
import { connectMcpClient } from '../lib/testing/index.js';

interface RecordedSpan {
  name: string;
  attributes: Record<string, unknown>;
}

const recorded: RecordedSpan[] = [];

function recordingSpan(name: string, attributes: Record<string, unknown> = {}): Span {
  const span: RecordedSpan = { name, attributes: { ...attributes } };
  recorded.push(span);
  const self: Span = {
    spanContext: () => ({ traceId: '0'.repeat(32), spanId: '0'.repeat(16), traceFlags: 1 }),
    setAttribute: (key, value) => ((span.attributes[key] = value), self),
    setAttributes: (values) => (Object.assign(span.attributes, values), self),
    addEvent: () => self,
    addLink: () => self,
    addLinks: () => self,
    setStatus: () => self,
    updateName: (next) => ((span.name = next), self),
    end: () => undefined,
    isRecording: () => true,
    recordException: () => undefined,
  };
  return self;
}

const tracer: Tracer = {
  startSpan: (name, options) => recordingSpan(name, options?.attributes),
  startActiveSpan: ((name: string, ...args: unknown[]) => (args.at(-1) as (span: Span) => unknown)(recordingSpan(name))) as Tracer['startActiveSpan'],
};
const provider: TracerProvider = { getTracer: () => tracer };

@Injectable()
class Tools {
  @Tool({ description: 'Adds', inputSchema: z.object({ a: z.number(), b: z.number() }) })
  add({ a, b }: { a: number; b: number }) {
    return String(a + b);
  }
}

function moduleWith(openTelemetry: boolean | undefined) {
  @Module({ imports: [McpModule.forRoot({ name: 'traced', version: '1.0.0', openTelemetry })], providers: [Tools] })
  class TracedModule {}
  return TracedModule;
}

async function callUnknownTool(openTelemetry: boolean | undefined) {
  const moduleRef = await Test.createTestingModule({ imports: [moduleWith(openTelemetry)] }).compile();
  const client = await connectMcpClient(moduleRef);
  try {
    await client.callTool({ name: 'missing', arguments: {} }).catch(() => undefined);
  } finally {
    await client.close();
    await moduleRef.close();
  }
}

beforeAll(() => {
  trace.setGlobalTracerProvider(provider);
});

afterAll(() => {
  trace.disable();
});

beforeEach(() => {
  recorded.length = 0;
});

it('records a server span with the JSON-RPC error the SDK answers itself', async () => {
  await callUnknownTool(true);
  const call = recorded.find((span) => span.attributes['mcp.method.name'] === 'tools/call');
  expect(call?.attributes).toMatchObject({ 'gen_ai.tool.name': 'missing', 'rpc.response.status_code': '-32602' });
});

it('records nothing by default', async () => {
  await callUnknownTool(undefined);
  expect(recorded.filter((span) => span.attributes['mcp.method.name'] !== undefined)).toEqual([]);
});
