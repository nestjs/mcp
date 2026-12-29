import { Inject, Injectable, Logger, type OnApplicationBootstrap, type Type } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { McpModuleOptions, McpTracer } from '../interfaces/mcp-module-options.interface.js';
import { MCP_MODULE_OPTIONS } from '../mcp.constants.js';

/** A variable, so that bundlers and the compiler leave the optional package alone. */
const OBSERVE_PACKAGE: string = '@nestjs/observe';

/**
 * Names NestJS Observe operations after MCP calls (`tools/call add`), when `@nestjs/observe` is installed and its
 * module imported: every call arrives as the same `POST /mcp`, which would otherwise be all an operation is called.
 * Nothing happens without it; it is never a dependency. A bundled application passes the class as `tracer`.
 */
@Injectable()
export class McpObserve implements OnApplicationBootstrap {
  private readonly logger = new Logger('McpModule');
  private tracer: McpTracer | undefined;

  constructor(
    private readonly moduleRef: ModuleRef,
    @Inject(MCP_MODULE_OPTIONS) private readonly options: McpModuleOptions,
  ) {}

  async onApplicationBootstrap() {
    const passed = this.options.tracer;
    this.tracer = this.findTracer(passed ?? (await importTracerClass()));
    if (passed && !this.tracer) {
      this.logger.warn(
        'The application provides no `tracer` with a `setOperationId()` method (is ObserveModule imported?); MCP calls are not named.',
      );
    }
  }

  /** The application's instance of the class: none when it does not import ObserveModule. */
  private findTracer(tracerClass: Type<McpTracer> | undefined): McpTracer | undefined {
    if (!tracerClass) {
      return undefined;
    }
    try {
      const tracer = this.moduleRef.get(tracerClass, { strict: false });
      return typeof tracer?.setOperationId === 'function' ? tracer : undefined;
    } catch {
      return undefined;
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

/** Observe's `TracerService`, when the package is installed and not part of a bundle. */
async function importTracerClass(): Promise<Type<McpTracer> | undefined> {
  try {
    const observe: { TracerService?: Type<McpTracer> } = await import(OBSERVE_PACKAGE);
    return observe.TracerService;
  } catch {
    return undefined;
  }
}
