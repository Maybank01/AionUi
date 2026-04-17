/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { ipcBridge } from '@/common';
import type { IStudioappRuntimeError, IStudioappRuntimeStatus } from '@/common/adapter/ipcBridge';
import { Alert, Button, Message, Tag, Tooltip } from '@arco-design/web-react';
import { Copy, Link } from '@icon-park/react';
import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import useSWR from 'swr';
import PreferenceRow from './PreferenceRow';

type RuntimeAction = 'start' | 'healthcheck' | 'stop';

type RuntimeResponse = {
  success: boolean;
  data?: IStudioappRuntimeStatus;
  msg?: string;
};

const EMPTY_VALUE = '—';

const STATE_COLOR_MAP = {
  idle: 'gray',
  starting: 'orangered',
  running: 'green',
  stopping: 'arcoblue',
  stopped: 'gray',
  error: 'red',
  unknown: 'gray',
} as const;

const STATE_LABEL_KEY_MAP = {
  idle: 'settings.studioappRuntime.stateIdle',
  starting: 'settings.studioappRuntime.stateStarting',
  running: 'settings.studioappRuntime.stateRunning',
  stopping: 'settings.studioappRuntime.stateStopping',
  stopped: 'settings.studioappRuntime.stateStopped',
  error: 'settings.studioappRuntime.stateError',
  unknown: 'settings.studioappRuntime.stateUnknown',
} as const;

const ACTION_SUCCESS_KEY_MAP = {
  start: 'settings.studioappRuntime.startSuccess',
  healthcheck: 'settings.studioappRuntime.healthcheckSuccess',
  stop: 'settings.studioappRuntime.stopSuccess',
} as const;

const ACTION_FAILED_KEY_MAP = {
  start: 'settings.studioappRuntime.startFailed',
  healthcheck: 'settings.studioappRuntime.healthcheckFailed',
  stop: 'settings.studioappRuntime.stopFailed',
} as const;

const formatLastError = (error: IStudioappRuntimeError | null | undefined): string => {
  if (!error) {
    return EMPTY_VALUE;
  }

  return [error.code, error.message, error.cause].filter(Boolean).join(' · ');
};

const formatTimestamp = (timestamp: number): string => {
  return new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(new Date(timestamp));
};

const StudioappRuntimeControl: React.FC = () => {
  const { t } = useTranslation();
  const {
    data: runtimeResponse,
    isLoading,
    mutate,
  } = useSWR<RuntimeResponse>('studioapp.runtime.status', () => ipcBridge.studioapp.runtime.status.invoke());
  const [actionLoading, setActionLoading] = useState<RuntimeAction | null>(null);

  const runtimeStatus = runtimeResponse?.data;
  const state = runtimeStatus?.state ?? (isLoading ? 'unknown' : 'idle');
  const lastError = runtimeStatus?.lastError ?? null;

  useEffect(() => {
    if (state !== 'starting' && state !== 'stopping') {
      return;
    }

    const timer = window.setTimeout(() => {
      void mutate();
    }, 1000);

    return () => window.clearTimeout(timer);
  }, [mutate, state]);

  const lastHealthLabel = useMemo(() => {
    if (!runtimeStatus?.lastHealthResult) {
      return t('settings.studioappRuntime.neverChecked');
    }

    const result = runtimeStatus.lastHealthResult;
    const parts = [result.ok ? t('settings.studioappRuntime.healthy') : t('settings.studioappRuntime.unhealthy')];

    parts.push(formatTimestamp(result.checkedAt));

    if (result.statusCode !== null) {
      parts.push(`HTTP ${result.statusCode}`);
    }

    if (result.latencyMs !== null) {
      parts.push(`${result.latencyMs} ms`);
    }

    if (result.detail) {
      parts.push(result.detail);
    }

    return parts.join(' · ');
  }, [runtimeStatus?.lastHealthResult, t]);

  const copyBaseUrl = () => {
    if (!runtimeStatus?.baseUrl) {
      return;
    }

    void navigator.clipboard.writeText(runtimeStatus.baseUrl).then(() => {
      Message.success(t('common.copySuccess'));
    });
  };

  const openBaseUrl = () => {
    if (!runtimeStatus?.baseUrl) {
      return;
    }

    ipcBridge.shell.openExternal.invoke(runtimeStatus.baseUrl).catch(console.error);
  };

  const handleAction = async (action: RuntimeAction) => {
    setActionLoading(action);

    try {
      const result =
        action === 'start'
          ? await ipcBridge.studioapp.runtime.start.invoke()
          : action === 'healthcheck'
            ? await ipcBridge.studioapp.runtime.healthcheck.invoke()
            : await ipcBridge.studioapp.runtime.stop.invoke();

      await mutate(result, { revalidate: false });

      if (result.success) {
        Message.success(t(ACTION_SUCCESS_KEY_MAP[action]));
      } else {
        Message.error(result.msg || t(ACTION_FAILED_KEY_MAP[action]));
      }
    } catch (error) {
      console.error(`[StudioappRuntimeControl] ${action} failed:`, error);
      Message.error(t(ACTION_FAILED_KEY_MAP[action]));
      await mutate();
    } finally {
      setActionLoading(null);
    }
  };

  const canStart = state !== 'starting' && state !== 'running';
  const canHealthcheck = Boolean(runtimeStatus?.baseUrl) && state === 'running';
  const canStop = ['starting', 'running', 'stopping', 'error'].includes(state);

  return (
    <div className='px-[12px] md:px-[32px] py-16px bg-2 rd-16px space-y-12px'>
      <div className='text-14px font-medium text-t-primary'>{t('settings.studioappRuntime.title')}</div>

      <div className='w-full flex flex-col divide-y divide-border-2'>
        <PreferenceRow label={t('settings.studioappRuntime.state')}>
          <Tag color={STATE_COLOR_MAP[state]}>{t(STATE_LABEL_KEY_MAP[state])}</Tag>
        </PreferenceRow>
        <PreferenceRow label={t('settings.studioappRuntime.pid')}>
          <span className='text-14px text-t-primary'>{runtimeStatus?.pid ?? EMPTY_VALUE}</span>
        </PreferenceRow>
        <PreferenceRow label={t('settings.studioappRuntime.port')}>
          <span className='text-14px text-t-primary'>{runtimeStatus?.port ?? EMPTY_VALUE}</span>
        </PreferenceRow>
        <PreferenceRow label={t('settings.studioappRuntime.baseUrl')}>
          {runtimeStatus?.baseUrl ? (
            <div className='flex items-center gap-4px max-w-360px md:max-w-480px'>
              <span className='text-13px text-t-primary font-mono break-all text-right'>{runtimeStatus.baseUrl}</span>
              <Tooltip content={t('settings.cdp.openInBrowser')}>
                <Button type='text' size='small' icon={<Link theme='outline' size='16' />} onClick={openBaseUrl} />
              </Tooltip>
              <Tooltip content={t('common.copy')}>
                <Button type='text' size='small' icon={<Copy theme='outline' size='16' />} onClick={copyBaseUrl} />
              </Tooltip>
            </div>
          ) : (
            <span className='text-14px text-t-tertiary'>{EMPTY_VALUE}</span>
          )}
        </PreferenceRow>
        <PreferenceRow label={t('settings.studioappRuntime.lastHealthResult')}>
          <span className='text-13px text-t-secondary max-w-360px md:max-w-480px break-all text-right'>
            {lastHealthLabel}
          </span>
        </PreferenceRow>
        <PreferenceRow label={t('settings.studioappRuntime.lastError')}>
          <span className='text-13px text-t-secondary max-w-360px md:max-w-480px break-all text-right'>
            {formatLastError(lastError)}
          </span>
        </PreferenceRow>
      </div>

      {lastError && (
        <Alert
          type='error'
          content={<div className='break-all'>{formatLastError(lastError)}</div>}
          className='mt-4px'
        />
      )}

      <div className='flex flex-wrap justify-end gap-8px'>
        <Button
          size='small'
          type='primary'
          loading={actionLoading === 'start'}
          disabled={!canStart || actionLoading !== null}
          onClick={() => void handleAction('start')}
        >
          {t('settings.studioappRuntime.start')}
        </Button>
        <Button
          size='small'
          loading={actionLoading === 'healthcheck'}
          disabled={!canHealthcheck || actionLoading !== null}
          onClick={() => void handleAction('healthcheck')}
        >
          {t('settings.studioappRuntime.healthcheck')}
        </Button>
        <Button
          size='small'
          status='danger'
          loading={actionLoading === 'stop'}
          disabled={!canStop || actionLoading !== null}
          onClick={() => void handleAction('stop')}
        >
          {t('settings.studioappRuntime.stop')}
        </Button>
      </div>
    </div>
  );
};

export default StudioappRuntimeControl;
