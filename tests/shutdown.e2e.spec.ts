/**
 * Shutting down while a client is subscribed to list changes (`subscriptions/listen`, revision 2026-07-28): the HTTP
 * server closes once its responses have ended, and that one lasts until one side ends it.
 */
import { EventEmitter, once } from 'node:events';
import { Injectable, Module, type INestApplication } from '@nestjs/common';
import type { Client } from '@modelcontextprotocol/client';
import { McpHttpService, McpModule, Tool } from '../lib/index.js';
import { adapters, createApp, isNestAtLeast, urlOf } from './support/adapters.js';
import { connect, text } from './support/clients.js';
import { messageOf, modernRequest } from './support/raw.js';

@Injectable()
class ReportTools {
  readonly events = new EventEmitter();

  @Tool({ description: 'Build a report' })
  async report() {
    this.events.emit('started');
    await once(this.events, 'finish');
    return 'ready';
  }
}

@Module({ imports: [McpModule.forRoot({ name: 'reports', version: '1.0.0' })], providers: [ReportTools] })
class ReportsModule {}

const subscribe = (url: URL) => modernRequest(url, 'subscriptions/listen', { notifications: { toolsListChanged: true } });

describe.each(adapters.map((adapter) => adapter.name))('shutdown on %s', (adapter) => {
  let app: INestApplication;
  let url: URL;
  let client: Client;

  beforeEach(async () => {
    app = await createApp(adapter, ReportsModule);
    url = await urlOf(app);
    client = await connect(url, 'modern');
  });

  afterEach(async () => {
    await client.close();
    await app.close();
  });

  it('ends the subscriptions, so that the application closes', async () => {
    const subscription = await client.listen({ toolsListChanged: true });
    const raw = await subscribe(url);

    await app.close();
    expect(await subscription.closed).toBe('graceful');
    expect(await messageOf(raw)).toMatchObject({ id: 1, result: { resultType: 'complete' } });
  });

  // Before 12.7.4, Fastify keeps the connection of a call that ends during the shutdown open for about 70 seconds.
  it.skipIf(adapter === 'fastify' && !isNestAtLeast(7, 4))('lets a call in progress finish', async () => {
    const { events } = app.get(ReportTools);
    await client.listen({ toolsListChanged: true });
    const started = once(events, 'started');
    const report = client.callTool({ name: 'report', arguments: {} });
    await started;

    const closed = app.close();
    // Past the shutdown hooks, with the HTTP server waiting for the call.
    await new Promise((resolve) => setTimeout(resolve, 100));
    events.emit('finish');
    expect(text(await report)).toBe('ready');
    await closed;
  });

  it('ends a subscription that was still being set up', async () => {
    const setup = new EventEmitter();
    @Module({
      imports: [
        McpModule.forRoot({
          name: 'reports',
          version: '1.0.0',
          filter: async (primitives) => {
            setup.emit('started');
            await once(setup, 'finish');
            return primitives;
          },
        }),
      ],
      providers: [ReportTools],
    })
    class SlowModule {}
    const slow = await createApp(adapter, SlowModule);
    const started = once(setup, 'started');
    const raw = subscribe(await urlOf(slow));
    await started;

    const closed = slow.close();
    // Past the shutdown hooks, with the HTTP server waiting for the subscription.
    await new Promise((resolve) => setTimeout(resolve, 100));
    setup.emit('finish');
    expect(await messageOf(await raw)).toMatchObject({ id: 1, result: { resultType: 'complete' } });
    await closed;
  });

  it('refuses a subscription once the shutdown has started', async () => {
    await app.get(McpHttpService).beforeApplicationShutdown();

    const response = await subscribe(url);
    expect(response.status).toBe(503);
    expect(await messageOf(response)).toMatchObject({ error: { message: 'The server is shutting down' } });
    expect((await client.listTools()).tools).toHaveLength(1);
  });
});
