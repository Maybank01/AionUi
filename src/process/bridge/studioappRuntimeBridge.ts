/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { ipcBridge } from '@/common';
import { studioappRuntimeControlService, type StudioappRuntimeOperationResult } from '@process/services/studioapp';

const toBridgeResponse = (result: StudioappRuntimeOperationResult) => {
  return result.ok
    ? { success: true, data: result.status }
    : { success: false, msg: result.error, data: result.status };
};

export function initStudioappRuntimeBridge(): void {
  ipcBridge.studioapp.runtime.start.provider(async () => {
    return toBridgeResponse(await studioappRuntimeControlService.start());
  });

  ipcBridge.studioapp.runtime.status.provider(async () => {
    return toBridgeResponse(await studioappRuntimeControlService.statusCheck());
  });

  ipcBridge.studioapp.runtime.healthcheck.provider(async () => {
    return toBridgeResponse(await studioappRuntimeControlService.healthcheck());
  });

  ipcBridge.studioapp.runtime.stop.provider(async () => {
    return toBridgeResponse(await studioappRuntimeControlService.stop());
  });
}
