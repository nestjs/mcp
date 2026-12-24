import { Injectable, type InjectionToken, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';

/** The part of `@nestjs/observe`'s `TracerService` used here. */
interface ObserveTracer {
  setOperationId(operationId: string): void;
}

function isNamed(token: InjectionToken, name: string): boolean {
  return typeof token === 'function' && token.name === name;
}

/**
 * Names NestJS Observe operations after MCP calls (`tools/call add`), when the application imports its module: every
 * call arrives as the same `POST /mcp`, which would otherwise be all an operation is called.
 */
@Injectable()
export class McpObserve implements OnApplicationBootstrap {
  private readonly logger = new Logger('McpModule');
  private tracer: ObserveTracer | undefined;

  constructor(private readonly discovery: DiscoveryService) {}

  onApplicationBootstrap() {
    this.tracer = this.findTracer();
  }

  /** Found by name: importing the optional package fails in a bundle, or adds it to apps that don't use it. */
  private findTracer(): ObserveTracer | undefined {
    const tracers = this.discovery.getProviders().filter(({ token }) => isNamed(token, 'TracerService'));
    try {
      return tracers.map(({ instance }) => instance).find((instance) => typeof instance?.setOperationId === 'function');
    } catch {
      return undefined; // another TracerService, which can't be read yet
    }
  }

  /** Names the current request's operation. Never fails the call. */
  nameOperation(operationId: string): void {
    if (!this.tracer) {
      return;
    }
    try {
      this.tracer.setOperationId(operationId);
    } catch (error) {
      this.tracer = undefined;
      this.logger.warn(`NestJS Observe could not name the operation; MCP calls are no longer named: ${String(error)}`);
    }
  }
}
