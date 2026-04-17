/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { access } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type {
  IStudioappRuntimeError,
  IStudioappRuntimeHealthcheckResult,
  IStudioappRuntimeStatus,
} from '@/common/adapter/ipcBridge';
import { getSystemDir } from '@process/utils/initStorage';

type RuntimeState = Exclude<IStudioappRuntimeStatus['state'], 'unknown'>;

type RuntimeErrorInfo = {
  code: string;
  message: string;
  recoverable: boolean;
  cause?: string;
};

type RuntimeConfig = {
  command?: string;
  host?: '127.0.0.1';
  port?: number;
  stateRoot: string;
  configContent?: string;
  disableProjectConfig?: boolean;
  serverPassword?: string;
  startupTimeoutMs?: number;
};

type RuntimeHealthcheckResult = {
  ok: boolean;
  checkedAt: number;
  endpoint: string;
  statusCode?: number;
  latencyMs?: number;
  detail?: string;
};

type RuntimeStatus = {
  state: RuntimeState;
  pid?: number;
  host: string;
  port?: number;
  baseUrl?: string;
  startedAt?: number;
  stoppedAt?: number;
  health?: RuntimeHealthcheckResult | null;
  error?: RuntimeErrorInfo | null;
};

type StartRuntimeResult = {
  ok: boolean;
  reused: boolean;
  status: RuntimeStatus;
};

type StopRuntimeResult = {
  ok: boolean;
  forced: boolean;
  status: RuntimeStatus;
};

type RuntimeController = {
  startRuntime(config: RuntimeConfig): Promise<StartRuntimeResult>;
  getRuntimeStatus(): Promise<RuntimeStatus>;
  healthcheck(): Promise<RuntimeHealthcheckResult>;
  stopRuntime(): Promise<StopRuntimeResult>;
};

type RuntimeControlAdapterModule = {
  defaultRuntimeControlAdapter?: RuntimeController;
  createRuntimeControlAdapter?: () => RuntimeController;
  RuntimeControlAdapter?: new () => RuntimeController;
};

export type StudioappRuntimeOperationResult = {
  ok: boolean;
  status: IStudioappRuntimeStatus;
  error?: string;
};

const STUDIOAPP_ADAPTER_SPECIFIER = 'studioapp-workspace/opencode-adapter';
const SIBLING_ADAPTER_DIST_PATH = path.resolve(
  process.cwd(),
  '..',
  'workspace-integration',
  'dist',
  'packages',
  'opencode-adapter',
  'src',
  'index.js'
);
const DEFAULT_RUNTIME_HOST = '127.0.0.1' as const;
const DEFAULT_STARTUP_TIMEOUT_MS = 15000;

const DEFAULT_STATUS: IStudioappRuntimeStatus = {
  state: 'idle',
  pid: null,
  port: null,
  baseUrl: null,
  lastHealthResult: null,
  lastError: null,
};

const getErrorMessage = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
};

class StudioappRuntimeControlService {
  private adapterPromise: Promise<RuntimeController> | null = null;

  private status = { ...DEFAULT_STATUS };

  public async start(): Promise<StudioappRuntimeOperationResult> {
    try {
      const adapter = await this.getAdapter();
      const result = await adapter.startRuntime(this.buildRuntimeConfig());
      const status = this.applyRuntimeStatus(result.status, { clearError: result.ok });
      if (!result.ok) {
        return {
          ok: false,
          status,
          error: this.getStatusErrorMessage(status) ?? 'StudioAPP runtime failed to start.',
        };
      }

      return { ok: true, status };
    } catch (error) {
      return this.buildFailureResult(error, 'ADAPTER_UNAVAILABLE', false);
    }
  }

  public async statusCheck(): Promise<StudioappRuntimeOperationResult> {
    try {
      const adapter = await this.getAdapter();
      const status = this.applyRuntimeStatus(await adapter.getRuntimeStatus());
      return { ok: true, status };
    } catch (error) {
      return this.buildFailureResult(error, 'ADAPTER_UNAVAILABLE', false);
    }
  }

  public async healthcheck(): Promise<StudioappRuntimeOperationResult> {
    try {
      const adapter = await this.getAdapter();
      const health = await adapter.healthcheck();
      const status = this.applyRuntimeStatus(await adapter.getRuntimeStatus(), {
        lastHealthResult: this.normalizeHealthcheckResult(health),
        clearError: health.ok,
      });

      if (!health.ok) {
        return {
          ok: false,
          status,
          error: this.getStatusErrorMessage(status) ?? 'StudioAPP runtime healthcheck failed.',
        };
      }

      return { ok: true, status };
    } catch (error) {
      const message = getErrorMessage(error);
      const status = this.recordFailure(message, 'HEALTHCHECK_FAILED', true, {
        lastHealthResult: {
          ok: false,
          checkedAt: Date.now(),
          endpoint: `${this.status.baseUrl ?? 'http://127.0.0.1:0'}/global/health`,
          statusCode: null,
          latencyMs: null,
          detail: message,
        },
      });

      return { ok: false, status, error: message };
    }
  }

  public async stop(): Promise<StudioappRuntimeOperationResult> {
    try {
      const adapter = await this.getAdapter();
      const result = await adapter.stopRuntime();
      const status = this.applyRuntimeStatus(result.status, { clearError: result.ok });
      if (!result.ok) {
        return {
          ok: false,
          status,
          error: this.getStatusErrorMessage(status) ?? 'StudioAPP runtime failed to stop cleanly.',
        };
      }

      return { ok: true, status };
    } catch (error) {
      return this.buildFailureResult(error, 'STOP_FAILED', false);
    }
  }

  private async getAdapter(): Promise<RuntimeController> {
    if (!this.adapterPromise) {
      this.adapterPromise = this.loadAdapter();
    }

    try {
      return await this.adapterPromise;
    } catch (error) {
      this.adapterPromise = null;
      throw error;
    }
  }

  private async loadAdapter(): Promise<RuntimeController> {
    const failures: string[] = [];

    try {
      const imported = (await import(/* @vite-ignore */ STUDIOAPP_ADAPTER_SPECIFIER)) as unknown;
      return this.instantiateAdapter(imported);
    } catch (error) {
      failures.push(`${STUDIOAPP_ADAPTER_SPECIFIER}: ${getErrorMessage(error)}`);
    }

    try {
      await access(SIBLING_ADAPTER_DIST_PATH);
      const imported = (await import(/* @vite-ignore */ pathToFileURL(SIBLING_ADAPTER_DIST_PATH).href)) as unknown;
      return this.instantiateAdapter(imported);
    } catch (error) {
      failures.push(`${SIBLING_ADAPTER_DIST_PATH}: ${getErrorMessage(error)}`);
    }

    throw new Error(
      `StudioAPP runtime adapter is unavailable. Install studioapp-workspace or build the sibling workspace package first. Tried ${failures.join(' | ')}`
    );
  }

  private instantiateAdapter(imported: unknown): RuntimeController {
    if (this.isRuntimeController(imported)) {
      return imported;
    }

    if (typeof imported !== 'object' || imported === null) {
      throw new Error('StudioAPP runtime adapter module shape is invalid.');
    }

    const module = imported as RuntimeControlAdapterModule;

    if (this.isRuntimeController(module.defaultRuntimeControlAdapter)) {
      return module.defaultRuntimeControlAdapter;
    }

    if (typeof module.createRuntimeControlAdapter === 'function') {
      return module.createRuntimeControlAdapter();
    }

    if (typeof module.RuntimeControlAdapter === 'function') {
      return new module.RuntimeControlAdapter();
    }

    throw new Error('StudioAPP runtime adapter did not expose a usable runtime controller.');
  }

  private isRuntimeController(value: unknown): value is RuntimeController {
    if (typeof value !== 'object' || value === null) {
      return false;
    }

    return (
      'startRuntime' in value &&
      typeof value.startRuntime === 'function' &&
      'getRuntimeStatus' in value &&
      typeof value.getRuntimeStatus === 'function' &&
      'healthcheck' in value &&
      typeof value.healthcheck === 'function' &&
      'stopRuntime' in value &&
      typeof value.stopRuntime === 'function'
    );
  }

  private buildRuntimeConfig(): RuntimeConfig {
    return {
      host: DEFAULT_RUNTIME_HOST,
      stateRoot: path.join(getSystemDir().cacheDir, 'studioapp-runtime'),
      disableProjectConfig: true,
      startupTimeoutMs: DEFAULT_STARTUP_TIMEOUT_MS,
    };
  }

  private buildFailureResult(error: unknown, code: string, recoverable: boolean): StudioappRuntimeOperationResult {
    const message = getErrorMessage(error);
    const status = this.recordFailure(message, code, recoverable);
    return { ok: false, status, error: message };
  }

  private applyRuntimeStatus(
    runtimeStatus: RuntimeStatus,
    options?: {
      lastHealthResult?: IStudioappRuntimeHealthcheckResult | null;
      clearError?: boolean;
    }
  ): IStudioappRuntimeStatus {
    const nextError = this.normalizeRuntimeError(runtimeStatus.error ?? null);
    this.status = {
      state: this.normalizeState(runtimeStatus.state),
      pid: runtimeStatus.pid ?? null,
      port: runtimeStatus.port ?? this.extractPortFromBaseUrl(runtimeStatus.baseUrl),
      baseUrl: runtimeStatus.baseUrl ?? null,
      lastHealthResult:
        options?.lastHealthResult ??
        this.normalizeHealthcheckResult(runtimeStatus.health ?? null) ??
        this.status.lastHealthResult,
      lastError: nextError ?? (options?.clearError ? null : this.status.lastError),
    };

    return this.snapshotStatus();
  }

  private recordFailure(
    message: string,
    code: string,
    recoverable: boolean,
    overrides?: Partial<IStudioappRuntimeStatus>
  ): IStudioappRuntimeStatus {
    this.status = {
      ...this.status,
      state: this.status.state === 'idle' ? 'error' : this.status.state,
      lastError: {
        code,
        message,
        recoverable,
        cause: null,
      },
      ...overrides,
    };

    return this.snapshotStatus();
  }

  private snapshotStatus(): IStudioappRuntimeStatus {
    return {
      ...this.status,
      lastHealthResult: this.status.lastHealthResult ? { ...this.status.lastHealthResult } : null,
      lastError: this.status.lastError ? { ...this.status.lastError } : null,
    };
  }

  private normalizeState(state: RuntimeState): IStudioappRuntimeStatus['state'] {
    switch (state) {
      case 'idle':
      case 'starting':
      case 'running':
      case 'stopping':
      case 'stopped':
      case 'error':
        return state;
      default:
        return 'unknown';
    }
  }

  private normalizeHealthcheckResult(
    result: RuntimeHealthcheckResult | null | undefined
  ): IStudioappRuntimeHealthcheckResult | null {
    if (!result) {
      return null;
    }

    return {
      ok: result.ok,
      checkedAt: result.checkedAt,
      endpoint: result.endpoint,
      statusCode: result.statusCode ?? null,
      latencyMs: result.latencyMs ?? null,
      detail: result.detail ?? null,
    };
  }

  private normalizeRuntimeError(error: RuntimeErrorInfo | null): IStudioappRuntimeError | null {
    if (!error) {
      return null;
    }

    return {
      code: error.code,
      message: error.message,
      recoverable: error.recoverable,
      cause: error.cause ?? null,
    };
  }

  private extractPortFromBaseUrl(baseUrl: string | undefined): number | null {
    if (!baseUrl) {
      return null;
    }

    try {
      const parsedUrl = new URL(baseUrl);
      return parsedUrl.port ? Number(parsedUrl.port) : null;
    } catch {
      return null;
    }
  }

  private getStatusErrorMessage(status: IStudioappRuntimeStatus): string | undefined {
    return status.lastError?.message || status.lastHealthResult?.detail || undefined;
  }
}

export const studioappRuntimeControlService = new StudioappRuntimeControlService();
