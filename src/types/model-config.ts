import 'koishi';
import type {
  ModelConfigService,
  ModelRuntimeClient,
} from '../model-config/index.js';
import type { CodexOAuthBridgeService } from '../codex-oauth/index.js';
import type { CopilotOAuthBridgeService } from '../copilot-oauth/index.js';
import type { StickerMaintenanceServiceLike } from '../plugins/sticker/maintenance.js';

export type StickerMaintenanceService = StickerMaintenanceServiceLike;

declare module 'koishi' {
  interface Context {
    modelConfig: ModelConfigService;
    modelRuntime: ModelRuntimeClient;
    codexBridge: CodexOAuthBridgeService;
    copilotBridge: CopilotOAuthBridgeService;
    stickerMaintenance: StickerMaintenanceServiceLike;
  }
}
