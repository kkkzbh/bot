<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
} from 'vue';
import { onBeforeRouteLeave, useRoute } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Activity, BrainCircuit, ChevronRight, Copy, ExternalLink, KeyRound, LogOut, MessageCircleMore, MessagesSquare, NotebookPen, Plus, RefreshCw, Smile, Trash2 } from '@lucide/vue';
import openAiIcon from '@lobehub/icons-static-svg/icons/openai.svg?url';
import githubCopilotIcon from '@lobehub/icons-static-svg/icons/githubcopilot.svg?url';
import deepSeekIcon from '@lobehub/icons-static-svg/icons/deepseek-color.svg?url';
import siliconFlowIcon from '@lobehub/icons-static-svg/icons/siliconcloud-color.svg?url';
import volcengineIcon from '@lobehub/icons-static-svg/icons/volcengine-color.svg?url';
import xiaomiMimoIcon from '@lobehub/icons-static-svg/icons/xiaomimimo.svg?url';
import {
  connectionIdSchema,
  emptyRequestSchema,
  modelAdminAggregateSchema,
  modelCatalogResponseSchema,
  modelConfigPutSchema,
  modelConnectionAuthStateSchema,
  modelConnectionProbeResponseSchema,
  modelIdSchema,
  modelOAuthPollRequestSchema,
  type ModelCatalogEntry,
  type ModelCatalogResponse,
  type ModelConfigAdminAggregate,
  type ModelConfigDraft,
  type ModelConnectionAuthState,
} from '@contracts';
import { ApiError, api, jsonBody } from '@/api/client';
import PendingChangesBar from '@/components/PendingChangesBar.vue';
import { useRuntimeStore } from '@/stores/runtime';
import { ModelCatalogState, type CatalogEntry } from './model-catalog-state';
import { refreshRuntimeOverview } from '@/stores/runtime-refresh';
import {
  allowedBindingModes,
  buildModelConfigPutInput,
  compatibleConnectionIds,
  createCatalogModelProfile,
  createModelConfigDraft,
  createSecretDrafts,
  errorMessage,
  incompatibleWorkloadsForModel,
  isModelCompatible,
  isModelDraftDirty,
  isSavedConnectionOperationTarget,
  loadModelPageConfiguration,
  orderModelSettingBindings,
  replaceBindingMode,
  structuredOutputProtocolsForRequestMode,
  trimUnreferencedCatalogModels,
  withModelRequestMode,
  withStructuredOutputProtocol,
  type SecretDraft,
  type SecretDrafts,
} from './model-page-state';

type ConnectionDraft = ModelConfigDraft['connections'][number];
type ModelProfileDraft = ModelConfigDraft['models'][number];
type BindingDraft = ModelConfigDraft['bindings'][number];
type BindingMode = BindingDraft['mode'];
type AdapterType = ConnectionDraft['adapter'];
type ManualAuthKind = Extract<ConnectionDraft['auth'], { kind: 'none' | 'apiKey' }>['kind'];
type ModelChoice = {
  key: string;
  value: string;
  label: string;
};

type ConnectionBrand = {
  icon: string;
  tone: 'openai' | 'copilot' | 'deepseek' | 'siliconflow' | 'volcengine' | 'xiaomi';
};

const WORKLOAD_DETAILS: Record<string, {
  label: string;
  desc: string;
  icon: typeof MessagesSquare;
}> = {
  'main.chat': { label: '主对话', desc: '群聊回复与 Agent 工具调用', icon: MessagesSquare },
  'naturalTrigger.decision': { label: '自然触发判断', desc: '判断是否主动参与群聊', icon: MessageCircleMore },
  'sticker.index': { label: '表情索引', desc: '为表情包生成检索描述', icon: Smile },
  'groupSummary.generate': { label: '群聊总结', desc: '定期生成群聊摘要', icon: NotebookPen },
};

const route = useRoute();
const runtime = useRuntimeStore();
const requestedWorkload = computed(() => typeof route.query.workload === 'string'
  ? route.query.workload
  : '');
const MODE_LABELS: Record<BindingMode, string> = {
  dedicated: '专用模型',
  disabled: '禁用',
  inheritMain: '继承主对话',
  inheritInvocation: '继承调用会话',
};

const catalogEntries = reactive<Record<string, CatalogEntry>>({});
const catalogs = new ModelCatalogState(catalogEntries, (id, signal) => api(
  `/models/connections/${encodeURIComponent(id)}/catalog`, modelCatalogResponseSchema,
  { method: 'POST', body: jsonBody(emptyRequestSchema, {}), signal },
), catalogFailureMessage);

const saved = ref<ModelConfigAdminAggregate | null>(null);
const draft = ref<ModelConfigDraft | null>(null);
const secretDrafts = reactive<SecretDrafts>({});
const selectedConnectionId = ref('');
const connectionQuery = ref('');
const modelLoadError = ref<string | null>(null);
const loading = ref(false);
const saving = ref(false);
const operationBusy = ref<string | null>(null);
const probeByConnection = reactive<Record<string, {
  checkedAt: string;
  latencyMs: number;
} | undefined>>({});
const createConnectionOpen = ref(false);
const drawerOpen = ref(false);
const createConnection = reactive<{
  id: string;
  displayName: string;
  adapter: AdapterType;
  baseUrl: string;
}>({
  id: '',
  displayName: '',
  adapter: 'openaiCompatible',
  baseUrl: '',
});

const selectedConnection = computed(() => draft.value?.connections.find(
  (connection) => connection.id === selectedConnectionId.value,
) ?? null);
const selectedConnectionModels = computed(() => draft.value?.models.filter(
  (model) => model.connectionId === selectedConnectionId.value,
) ?? []);
const selectedCatalog = computed(() => (
  catalogEntries[selectedConnectionId.value]?.catalog ?? null
));
const selectedCatalogError = computed(() => (
  catalogEntries[selectedConnectionId.value]?.error ?? null
));
const filteredConnections = computed(() => {
  const query = connectionQuery.value.trim().toLocaleLowerCase();
  const connections = draft.value?.connections ?? [];
  if (!query) return connections;
  return connections.filter((connection) => (
    `${connection.displayName} ${connection.id} ${connection.adapter}`
      .toLocaleLowerCase()
      .includes(query)
  ));
});
const hasUnsavedChanges = computed(() => Boolean(
  saved.value
  && draft.value
  && isModelDraftDirty(saved.value, draft.value, secretDrafts),
));
const savedConnection = computed(() => saved.value?.connections.find(
  (connection) => connection.id === selectedConnectionId.value,
) ?? null);
const canOperateSelectedConnection = computed(() => Boolean(
  saved.value
  && draft.value
  && isSavedConnectionOperationTarget(
    saved.value,
    draft.value,
    secretDrafts,
    selectedConnectionId.value,
  ),
));
const selectedAuthState = computed(() => connectionAuthState(selectedConnectionId.value));
const orderedBindings = computed(() => orderModelSettingBindings(
  draft.value?.bindings ?? [],
).filter(({ binding }) => Object.hasOwn(WORKLOAD_DETAILS, binding.workload)));

function openConnection(connectionId: string): void {
  selectedConnectionId.value = connectionId;
  drawerOpen.value = true;
}

function connectionStatus(connectionId: string): { tone: string; text: string } {
  if (!saved.value?.connections.some((connection) => connection.id === connectionId)) {
    return { tone: 'warn', text: '未保存' };
  }
  const state = connectionAuthState(connectionId);
  switch (state?.status) {
    case 'ready': return { tone: 'ok', text: state.accountLabel || '已连接' };
    case 'not_required': return { tone: 'ok', text: '已连接' };
    case 'pending': return { tone: 'warn', text: '登录中' };
    case 'expired': return { tone: 'error', text: '登录已过期' };
    case 'error': return { tone: 'error', text: state.error || '连接异常' };
    case 'unauthenticated': return { tone: 'error', text: '需要登录' };
    default: return { tone: '', text: '未读取' };
  }
}

function connectionModelCount(connection: ConnectionDraft): number | null {
  if (connection.catalogDriver === 'static') {
    return draft.value?.models.filter((model) => model.connectionId === connection.id).length ?? 0;
  }
  return catalogEntries[connection.id]?.catalog?.models.length ?? null;
}

function bindingSummary(binding: BindingDraft): string {
  if (binding.mode === 'disabled') return '';
  if (binding.mode === 'inheritInvocation') return '使用发起调用的会话所用的模型';
  if (binding.mode === 'inheritMain') {
    const main = draft.value?.bindings.find((item) => item.workload === 'main.chat');
    return main ? `跟随主对话：${bindingSummary(main)}` : '跟随主对话';
  }
  const connection = draft.value?.connections.find((item) => item.id === binding.connectionId);
  const model = draft.value?.models.find((item) => (
    item.connectionId === binding.connectionId && item.id === binding.modelId
  ));
  if (!connection) return '尚未选择服务';
  return model ? `${connection.displayName} · ${model.displayName}` : `${connection.displayName} · 尚未选择模型`;
}

function connectionConfigured(connectionId: string): boolean {
  const status = connectionAuthState(connectionId)?.status;
  return status === 'ready' || status === 'not_required';
}

function connectionBrand(connection: ConnectionDraft): ConnectionBrand {
  if (connection.adapter === 'codexBridge') {
    return { icon: openAiIcon, tone: 'openai' };
  }
  if (connection.adapter === 'copilotBridge') {
    return { icon: githubCopilotIcon, tone: 'copilot' };
  }
  let hostname = '';
  try {
    hostname = new URL(connection.baseUrl ?? '').hostname.toLocaleLowerCase();
  } catch {
    return { icon: openAiIcon, tone: 'openai' };
  }
  if (hostname === 'api.siliconflow.cn') {
    return { icon: siliconFlowIcon, tone: 'siliconflow' };
  }
  if (hostname === 'api.deepseek.com') {
    return { icon: deepSeekIcon, tone: 'deepseek' };
  }
  if (hostname.endsWith('.volces.com')) {
    return { icon: volcengineIcon, tone: 'volcengine' };
  }
  if (hostname.endsWith('.xiaomimimo.com')) {
    return { icon: xiaomiMimoIcon, tone: 'xiaomi' };
  }
  return { icon: openAiIcon, tone: 'openai' };
}

function hydrate(aggregate: ModelConfigAdminAggregate): void {
  const previousSelection = selectedConnectionId.value;
  reconcileCatalogs(aggregate);
  saved.value = aggregate;
  draft.value = createModelConfigDraft(aggregate);
  for (const key of Object.keys(secretDrafts)) delete secretDrafts[key];
  Object.assign(secretDrafts, createSecretDrafts(aggregate));
  const connections = draft.value.connections;
  selectedConnectionId.value = connections.some((item) => item.id === previousSelection)
    ? previousSelection
    : connections[0]?.id ?? '';
  for (const key of Object.keys(probeByConnection)) delete probeByConnection[key];
  void nextTick(() => ensureCatalog(selectedConnectionId.value));
  if (requestedWorkload.value) {
    void nextTick(() => {
      const target = [...document.querySelectorAll<HTMLElement>('[data-workload]')]
        .find((element) => element.dataset.workload === requestedWorkload.value);
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }
}

async function load(): Promise<void> {
  if (loading.value) return;
  loading.value = true;
  try {
    const result = await loadModelPageConfiguration(
      api('/models', modelAdminAggregateSchema),
      hydrate,
    );
    modelLoadError.value = result.requiredError;
  } finally {
    loading.value = false;
  }
}

async function discardChanges(): Promise<void> {
  if (!hasUnsavedChanges.value) return;
  try {
    await ElMessageBox.confirm(
      '将丢弃尚未保存的认证、模型、绑定和密钥修改。',
      '放弃未保存修改？',
      { type: 'warning', confirmButtonText: '放弃修改', cancelButtonText: '继续编辑' },
    );
  } catch {
    return;
  }
  await load();
}

async function save(): Promise<void> {
  if (
    !saved.value
    || !draft.value
    || !hasUnsavedChanges.value
    || saving.value
    || runtime.restartInProgress
  ) return;
  saving.value = true;
  try {
    const input = buildModelConfigPutInput(saved.value, draft.value, secretDrafts);
    const aggregate = await api('/models', modelAdminAggregateSchema, {
      method: 'PUT',
      body: jsonBody(modelConfigPutSchema, input),
    });
    for (const operation of input.secretOperations) {
      if (operation.operation !== 'retain') catalogs.invalidate(operation.connectionId);
    }
    hydrate(aggregate);
    await refreshRuntimeOverview();
    ElMessage.success('模型配置已保存，可从右上角重启使其生效。');
  } catch (error) {
    if (isStaleRevisionConflict(error)) {
      try {
        await ElMessageBox.confirm(
          '服务端 revision 已变化。重新载入会丢弃当前草稿，避免覆盖其他管理员的修改。',
          '配置冲突',
          { type: 'warning', confirmButtonText: '重新载入', cancelButtonText: '保留草稿' },
        );
        await load();
      } catch {
        ElMessage.warning('当前草稿已保留，请核对服务端变更后再保存。');
      }
      return;
    }
    ElMessage.error(errorMessage(error, '模型配置保存失败'));
  } finally {
    saving.value = false;
  }
}

function isStaleRevisionConflict(error: unknown): boolean {
  if (!(error instanceof ApiError) || error.status !== 409) return false;
  if (!error.details || typeof error.details !== 'object' || Array.isArray(error.details)) {
    return false;
  }
  const details = error.details as Record<string, unknown>;
  return details.modelConfigErrorCode === 'revision_conflict'
    && typeof details.expectedRevision === 'number'
    && typeof details.actualRevision === 'number'
    && details.expectedRevision !== details.actualRevision;
}

function catalogFailureMessage(error: unknown): string {
  const message = errorMessage(error, '模型目录刷新失败');
  if (
    !(error instanceof ApiError)
    || !error.details
    || typeof error.details !== 'object'
    || Array.isArray(error.details)
  ) {
    return message;
  }
  const details = error.details as Record<string, unknown>;
  const diagnostics = [
    typeof details.operation === 'string' ? `操作 ${details.operation}` : null,
    typeof details.stage === 'string' ? `阶段 ${details.stage}` : null,
    typeof details.upstreamStatus === 'number' ? `上游 HTTP ${details.upstreamStatus}` : null,
    typeof details.providerCode === 'string' ? `Provider ${details.providerCode}` : null,
  ].filter((item): item is string => item !== null);
  return diagnostics.length > 0
    ? `${message}（${diagnostics.join(' · ')}）`
    : message;
}

function connectionAuthState(connectionId: string): ModelConnectionAuthState | null {
  return saved.value?.connectionStates.find((state) => state.connectionId === connectionId) ?? null;
}

function secretFor(connectionId: string): SecretDraft {
  const existing = secretDrafts[connectionId];
  if (existing) return existing;
  const created: SecretDraft = { operation: 'clear', value: '' };
  secretDrafts[connectionId] = created;
  return created;
}

function manualAuthKind(connection: ConnectionDraft): ManualAuthKind {
  return connection.auth.kind === 'apiKey' ? 'apiKey' : 'none';
}

function setManualAuthKind(connection: ConnectionDraft, value: unknown): void {
  if (value === 'apiKey') {
    connection.auth = {
      kind: 'apiKey',
      secretRef: `${connection.id}.api-key`,
    };
    if (!secretDrafts[connection.id]) {
      secretDrafts[connection.id] = { operation: 'set', value: '' };
    }
    return;
  }
  connection.auth = { kind: 'none' };
  delete secretDrafts[connection.id];
}

function setConnectionAdapter(connection: ConnectionDraft, value: unknown): void {
  if (saved.value?.connections.some((item) => item.id === connection.id)) {
    ElMessage.warning('已保存 connection 的 adapter 不可修改；请创建新的 canonical connection。');
    return;
  }
  if (draft.value?.models.some((model) => model.connectionId === connection.id)) {
    ElMessage.warning('请先删除该 connection 下的模型档案，再修改 adapter。');
    return;
  }
  if (!['openaiCompatible', 'codexBridge', 'copilotBridge'].includes(String(value))) return;
  const adapter = value as AdapterType;
  connection.adapter = adapter;
  if (adapter === 'openaiCompatible') {
    connection.baseUrl = '';
    connection.auth = { kind: 'none' };
    connection.catalogDriver = 'openaiModels';
    delete secretDrafts[connection.id];
    return;
  }
  connection.baseUrl = null;
  connection.auth = {
    kind: 'oauth',
    provider: adapter === 'codexBridge' ? 'codex' : 'copilot',
  };
  connection.catalogDriver = adapter === 'codexBridge' ? 'codexBridge' : 'copilotBridge';
  delete secretDrafts[connection.id];
}

function createConnectionDraft(): void {
  if (!draft.value) return;
  const id = createConnection.id.trim();
  const displayName = createConnection.displayName.trim();
  if (!connectionIdSchema.safeParse(id).success) {
    ElMessage.error('Connection ID 只能使用小写字母、数字和短横线。');
    return;
  }
  if (!displayName) {
    ElMessage.error('显示名称不能为空。');
    return;
  }
  if (draft.value.connections.some((connection) => connection.id === id)) {
    ElMessage.error(`Connection ID ${id} 已存在。`);
    return;
  }
  const adapter = createConnection.adapter;
  if (adapter === 'openaiCompatible' && !createConnection.baseUrl.trim()) {
    ElMessage.error('OpenAI-compatible connection 需要明确填写 Base URL。');
    return;
  }
  const connection: ConnectionDraft = adapter === 'openaiCompatible'
    ? {
        id,
        displayName,
        adapter,
        baseUrl: createConnection.baseUrl.trim(),
        auth: { kind: 'apiKey', secretRef: `${id}.api-key` },
        catalogDriver: 'openaiModels',
      }
    : {
        id,
        displayName,
        adapter,
        baseUrl: null,
        auth: {
          kind: 'oauth',
          provider: adapter === 'codexBridge' ? 'codex' : 'copilot',
        },
        catalogDriver: adapter === 'codexBridge' ? 'codexBridge' : 'copilotBridge',
      };
  draft.value.connections.push(connection);
  if (connection.auth.kind === 'apiKey') {
    secretDrafts[id] = { operation: 'set', value: '' };
  }
  selectedConnectionId.value = id;
  createConnectionOpen.value = false;
  drawerOpen.value = true;
  Object.assign(createConnection, {
    id: '',
    displayName: '',
    adapter: 'openaiCompatible',
    baseUrl: '',
  });
}

async function removeSelectedConnection(): Promise<void> {
  const connection = selectedConnection.value;
  if (!connection || !draft.value) return;
  const bindings = draft.value.bindings.filter(
    (binding) => binding.mode === 'dedicated' && binding.connectionId === connection.id,
  );
  if (bindings.length > 0) {
    ElMessage.error(`请先调整 ${bindings.length} 个正在使用 ${connection.displayName} 的模型设置。`);
    return;
  }
  const models = draft.value.models.filter((model) => model.connectionId === connection.id);
  if (connection.catalogDriver === 'static' && models.length > 0) {
    ElMessage.error(`请先删除 ${models.length} 个属于 ${connection.displayName} 的模型档案。`);
    return;
  }
  try {
    await ElMessageBox.confirm(
      `删除 connection ${connection.displayName}（${connection.id}）？`,
      '删除接口连接',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }
  draft.value.connections = draft.value.connections.filter((item) => item.id !== connection.id);
  draft.value.models = draft.value.models.filter((model) => model.connectionId !== connection.id);
  delete secretDrafts[connection.id];
  catalogs.remove(connection.id);
  drawerOpen.value = false;
  selectedConnectionId.value = draft.value.connections[0]?.id ?? '';
}

async function addStaticModelProfile(): Promise<void> {
  if (!draft.value || !selectedConnection.value) return;
  try {
    const result = await ElMessageBox.prompt(
      '输入当前 connection 内唯一的 canonical model ID。创建后可在下方完整编辑 transport contract。',
      '新增模型档案',
      {
        confirmButtonText: '新增',
        cancelButtonText: '取消',
        inputPlaceholder: '例如 openai-gpt-5',
        inputPattern: /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/,
        inputErrorMessage: 'Model ID 只能使用小写字母、数字、点、下划线和短横线。',
      },
    );
    const id = result.value.trim();
    if (!modelIdSchema.safeParse(id).success) {
      ElMessage.error('Model ID 不符合 canonical ID 约束。');
      return;
    }
    if (draft.value.models.some((model) => (
      model.connectionId === selectedConnection.value?.id && model.id === id
    ))) {
      ElMessage.error(`当前 connection 已存在 Model ID ${id}。`);
      return;
    }
    draft.value.models.push({
      id,
      connectionId: selectedConnection.value.id,
      displayName: id,
      transportModel: '',
      contextSize: 128_000,
      requestMode: selectedConnection.value.adapter === 'codexBridge'
        ? 'responses'
        : 'chat_completions',
      structuredOutputProtocol: null,
      capabilities: {
        vision: false,
        tools: false,
        structuredOutput: false,
      },
      timeoutMs: 180_000,
      requestDefaults: {},
    });
  } catch {
    // Dialog cancelled.
  }
}

const CATALOG_CHOICE_PREFIX = '__catalog__:';

function catalogChoiceValue(transportModel: string): string {
  return `${CATALOG_CHOICE_PREFIX}${transportModel}`;
}

function pruneUnusedCatalogModels(): void {
  if (!draft.value) return;
  draft.value.models = trimUnreferencedCatalogModels(draft.value).models;
}

function catalogProfile(
  connection: ConnectionDraft,
  entry: ModelCatalogEntry,
): ModelProfileDraft {
  const existing = draft.value?.models.find((model) => (
    model.connectionId === connection.id
    && model.transportModel === entry.transportModel
  ));
  if (existing) return existing;
  return createCatalogModelProfile({
    connection,
    entry,
    existingIds: draft.value?.models
      .filter((model) => model.connectionId === connection.id)
      .map((model) => model.id) ?? [],
  });
}

function modelConnectionAdapter(model: ModelProfileDraft): AdapterType | null {
  return draft.value?.connections.find(
    (connection) => connection.id === model.connectionId,
  )?.adapter ?? null;
}

function applyModelContractCandidate(
  model: ModelProfileDraft,
  candidate: ModelProfileDraft,
): boolean {
  if (!draft.value) return false;
  const incompatible = incompatibleWorkloadsForModel(draft.value, candidate);
  if (incompatible.length > 0) {
    ElMessage.error(`该修改会破坏用途绑定：${incompatible.join('、')}。请先调整绑定。`);
    return false;
  }
  Object.assign(model, candidate);
  return true;
}

function setRequestMode(model: ModelProfileDraft, value: unknown): void {
  if (value !== 'chat_completions' && value !== 'responses') return;
  if (modelConnectionAdapter(model) === 'codexBridge' && value !== 'responses') {
    ElMessage.warning('Codex bridge 只支持 responses request mode。');
    return;
  }
  applyModelContractCandidate(model, withModelRequestMode(model, value));
}

function structuredOutputOptions(model: ModelProfileDraft) {
  return structuredOutputProtocolsForRequestMode(model.requestMode);
}

function setStructuredOutput(model: ModelProfileDraft, value: unknown): void {
  const protocol = value === null || value === ''
    ? null
    : String(value) as ModelProfileDraft['structuredOutputProtocol'];
  try {
    applyModelContractCandidate(model, withStructuredOutputProtocol(model, protocol));
  } catch (error) {
    ElMessage.error(errorMessage(error, 'Structured output protocol 无效'));
  }
}

function setModelCapability(
  model: ModelProfileDraft,
  capability: 'vision' | 'tools',
  value: unknown,
): void {
  if (typeof value !== 'boolean') return;
  applyModelContractCandidate(model, {
    ...model,
    capabilities: {
      ...model.capabilities,
      [capability]: value,
    },
    requestDefaults: { ...model.requestDefaults },
  });
}

async function removeModelProfile(model: ModelProfileDraft): Promise<void> {
  if (!draft.value) return;
  const references = draft.value.bindings.filter(
    (binding) => (
      binding.mode === 'dedicated'
      && binding.connectionId === model.connectionId
      && binding.modelId === model.id
    ),
  );
  if (references.length > 0) {
    ElMessage.error(`模型仍被 ${references.map((binding) => binding.workload).join('、')} 引用。`);
    return;
  }
  try {
    await ElMessageBox.confirm(`删除模型档案 ${model.displayName}（${model.id}）？`, '删除模型档案', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }
  draft.value.models = draft.value.models.filter((item) => (
    item.connectionId !== model.connectionId || item.id !== model.id
  ));
}

function bindingMeta(workload: string): { label: string; desc: string; icon?: typeof MessagesSquare } {
  return WORKLOAD_DETAILS[workload] ?? { label: workload, desc: '' };
}

function setBindingMode(index: number, value: unknown): void {
  if (!draft.value) return;
  const binding = draft.value.bindings[index];
  if (!binding || !['dedicated', 'disabled', 'inheritMain', 'inheritInvocation'].includes(String(value))) return;
  try {
    draft.value.bindings[index] = replaceBindingMode(binding, value as BindingMode);
    pruneUnusedCatalogModels();
  } catch (error) {
    ElMessage.error(errorMessage(error, '绑定模式无效'));
  }
}

function setBindingConnection(binding: BindingDraft, value: unknown): void {
  if (binding.mode !== 'dedicated') return;
  binding.connectionId = String(value);
  binding.modelId = '';
  pruneUnusedCatalogModels();
  void ensureCatalog(binding.connectionId);
}

function compatibleConnections(binding: BindingDraft): ConnectionDraft[] {
  if (!draft.value || binding.mode !== 'dedicated') return [];
  const compatibleIds = compatibleConnectionIds(draft.value, binding.workload);
  return draft.value.connections.filter((connection) => (
    connectionConfigured(connection.id)
    && (
      connection.catalogDriver !== 'static'
      || compatibleIds.has(connection.id)
    )
  ));
}

function compatibleModelChoices(binding: BindingDraft): ModelChoice[] {
  if (!draft.value || binding.mode !== 'dedicated' || !binding.connectionId) return [];
  const connection = draft.value.connections.find(
    (item) => item.id === binding.connectionId,
  );
  if (!connection) return [];
  const existing = draft.value.models.filter((model) => (
    model.connectionId === binding.connectionId
    && isModelCompatible(binding.workload, model)
  ));
  const choices = new Map<string, ModelChoice>();
  for (const model of existing) {
    choices.set(model.transportModel, {
      key: `model:${model.id}`,
      value: model.id,
      label: model.displayName,
    });
  }
  if (connection.catalogDriver === 'static') return [...choices.values()];
  for (const entry of catalogEntries[connection.id]?.catalog?.models ?? []) {
    const profile = catalogProfile(connection, entry);
    if (!isModelCompatible(binding.workload, profile)) continue;
    const savedProfile = existing.find(
      (model) => model.transportModel === entry.transportModel,
    );
    choices.set(entry.transportModel, {
      key: `catalog:${entry.transportModel}`,
      value: savedProfile?.id ?? catalogChoiceValue(entry.transportModel),
      label: entry.displayName,
    });
  }
  return [...choices.values()];
}

function setBindingModel(binding: BindingDraft, value: unknown): void {
  if (!draft.value || binding.mode !== 'dedicated') return;
  const selection = String(value);
  if (!selection.startsWith(CATALOG_CHOICE_PREFIX)) {
    binding.modelId = selection;
    pruneUnusedCatalogModels();
    return;
  }
  const connection = draft.value.connections.find(
    (item) => item.id === binding.connectionId,
  );
  const transportModel = selection.slice(CATALOG_CHOICE_PREFIX.length);
  const entry = catalogEntries[binding.connectionId]?.catalog?.models.find(
    (item) => item.transportModel === transportModel,
  );
  if (!connection || !entry) {
    ElMessage.error('模型目录已变化，请重新打开模型选择。');
    return;
  }
  try {
    const profile = catalogProfile(connection, entry);
    if (!isModelCompatible(binding.workload, profile)) {
      ElMessage.error('该模型不满足当前用途。');
      return;
    }
    if (!draft.value.models.some((model) => (
      model.connectionId === profile.connectionId
      && model.id === profile.id
    ))) {
      draft.value.models.push(profile);
    }
    binding.modelId = profile.id;
    pruneUnusedCatalogModels();
  } catch (error) {
    ElMessage.error(errorMessage(error, '模型选择失败'));
  }
}

function handleModelSelectVisibility(binding: BindingDraft, visible: boolean): void {
  if (!visible || binding.mode !== 'dedicated') return;
  void ensureCatalog(binding.connectionId);
}

async function probeConnection(connectionId: string): Promise<void> {
  if (operationBusy.value) return;
  operationBusy.value = `probe:${connectionId}`;
  try {
    const result = await api(
      `/models/connections/${encodeURIComponent(connectionId)}/probe`,
      modelConnectionProbeResponseSchema,
      { method: 'POST', body: jsonBody(emptyRequestSchema, {}) },
    );
    probeByConnection[connectionId] = {
      checkedAt: result.checkedAt,
      latencyMs: result.latencyMs,
    };
    ElMessage.success(`连接探测成功，${result.latencyMs} ms。`);
  } catch (error) {
    ElMessage.error(errorMessage(error, '连接探测失败'));
  } finally {
    operationBusy.value = null;
  }
}

function reasoningOptions(model: ModelProfileDraft) {
  return (catalogEntries[model.connectionId]?.catalog?.models.find(
    (entry) => entry.transportModel === model.transportModel.replace(/^openai\//, ''),
  )?.reasoningEfforts ?? []).filter(effort => effort !== 'ultra');
}

function setReasoningEffort(model: ModelProfileDraft, value: ModelProfileDraft['requestDefaults']['reasoningEffort'] | ''): void {
  if (value) model.requestDefaults.reasoningEffort = value;
  else delete model.requestDefaults.reasoningEffort;
}

function reconcileCatalogs(aggregate: ModelConfigAdminAggregate): void {
  catalogs.reconcile(Object.fromEntries(aggregate.connections
    .filter((connection) => connection.catalogDriver !== 'static')
    .map((connection) => {
      const auth = aggregate.connectionStates.find((state) => state.connectionId === connection.id);
      return [connection.id, JSON.stringify({
        adapter: connection.adapter, baseUrl: connection.baseUrl, catalogDriver: connection.catalogDriver,
        auth: connection.auth, hasSecret: connection.hasSecret,
        credentialState: connection.credentialState, account: auth?.accountLabel,
        authStatus: auth?.status,
      })];
    })));
}

async function refreshCatalog(connectionId: string, notify = true): Promise<ModelCatalogResponse | null> {
  const result = await catalogs.load(connectionId, true);
  if (notify) {
    if (result) ElMessage.success('模型目录已刷新');
    else if (catalogEntries[connectionId]?.error) ElMessage.error(catalogEntries[connectionId].error);
  }
  return result;
}

async function ensureCatalog(connectionId: string): Promise<void> {
  if (!draft.value || !saved.value) return;
  const connection = draft.value.connections.find((item) => item.id === connectionId);
  if (!connection || connection.catalogDriver === 'static'
    || !isSavedConnectionOperationTarget(saved.value, draft.value, secretDrafts, connectionId)) return;
  const auth = connectionAuthState(connectionId);
  if (auth && auth.status !== 'ready' && auth.status !== 'not_required') return;
  await catalogs.load(connectionId);
}

async function oauth(connectionId: string, action: 'start' | 'poll' | 'logout'): Promise<void> {
  if (operationBusy.value) return;
  const state = connectionAuthState(connectionId);
  let reloadCatalog = false;
  operationBusy.value = `oauth:${connectionId}:${action}`;
  try {
    const body = action === 'poll'
      ? jsonBody(modelOAuthPollRequestSchema, { attemptId: state?.attempt?.attemptId })
      : jsonBody(emptyRequestSchema, {});
    const result = await api(
      `/models/connections/${encodeURIComponent(connectionId)}/oauth/${action}`,
      modelConnectionAuthStateSchema,
      { method: 'POST', body },
    );
    if (saved.value) {
      const index = saved.value.connectionStates.findIndex((item) => item.connectionId === connectionId);
      if (index >= 0) saved.value.connectionStates[index] = result;
      else saved.value.connectionStates.push(result);
    }
    if (saved.value) reconcileCatalogs(saved.value);
    catalogs.invalidate(connectionId);
    reloadCatalog = result.status === 'ready';
    ElMessage.success(action === 'start' ? 'OAuth 登录已启动。' : action === 'logout' ? 'OAuth 已退出。' : 'OAuth 状态已更新。');
  } catch (error) {
    ElMessage.error(errorMessage(error, 'OAuth 操作失败'));
  } finally {
    operationBusy.value = null;
  }
  if (reloadCatalog) await ensureCatalog(connectionId);
}

function copyOAuthCode(): void {
  const code = selectedAuthState.value?.attempt?.userCode;
  if (!code) return;
  void navigator.clipboard.writeText(code)
    .then(() => ElMessage.success('设备码已复制'))
    .catch(() => ElMessage.error('设备码复制失败，请手动复制。'));
}

function openOAuthVerification(): void {
  const url = selectedAuthState.value?.attempt?.verificationUri;
  if (url) window.open(url, '_blank', 'noopener,noreferrer');
}

function beforeUnload(event: BeforeUnloadEvent): void {
  if (!hasUnsavedChanges.value) return;
  event.preventDefault();
  event.returnValue = '';
}

onBeforeRouteLeave(async () => {
  if (!hasUnsavedChanges.value) return true;
  try {
    await ElMessageBox.confirm(
      '当前模型配置草稿尚未保存，离开页面会丢失这些修改。',
      '离开模型配置？',
      { type: 'warning', confirmButtonText: '放弃并离开', cancelButtonText: '继续编辑' },
    );
    return true;
  } catch {
    return false;
  }
});

function handleSave(): void {
  void save();
}

function refreshPageWhenVisible(): void {
  if (
    document.visibilityState === 'visible'
    && !hasUnsavedChanges.value
    && !saving.value
    && !runtime.restartInProgress
  ) {
    void load();
  }
}

watch(
  [selectedConnectionId, canOperateSelectedConnection, () => catalogEntries[selectedConnectionId.value]?.source],
  ([connectionId, canOperate]) => {
    if (connectionId && canOperate) void ensureCatalog(connectionId);
  },
  { flush: 'post' },
);
watch(
  () => runtime.restartGeneration,
  () => {
    if (!hasUnsavedChanges.value) void load();
  },
);

onMounted(() => {
  void load();
  window.addEventListener('admin-save', handleSave);
  window.addEventListener('beforeunload', beforeUnload);
  window.addEventListener('focus', refreshPageWhenVisible);
  document.addEventListener('visibilitychange', refreshPageWhenVisible);
});
onBeforeUnmount(() => {
  catalogs.dispose();
  window.removeEventListener('admin-save', handleSave);
  window.removeEventListener('beforeunload', beforeUnload);
  window.removeEventListener('focus', refreshPageWhenVisible);
  document.removeEventListener('visibilitychange', refreshPageWhenVisible);
});
</script>

<template>
  <section v-if="modelLoadError" class="panel load-error">
    <div><strong>模型配置加载失败</strong><p>{{ modelLoadError }}</p></div>
    <el-button type="primary" plain :loading="loading" @click="load">重试加载</el-button>
  </section>

  <div v-else-if="loading && (!saved || !draft)" class="models-loading" role="status">
    <div v-for="n in 4" :key="n" class="qqbot-skeleton" />
  </div>

  <div v-if="saved && draft" class="models">
    <section>
      <header class="section-head">
        <h2>模型用途</h2>
        <p>为每项任务指定使用的模型</p>
      </header>
      <div class="workloads">
        <article
          v-for="({ binding, sourceIndex }, index) in orderedBindings"
          :key="binding.workload"
          class="workload"
          :class="{ targeted: binding.workload === requestedWorkload, off: binding.mode === 'disabled' }"
          :data-workload="binding.workload"
          :style="{ '--delay': `${index * 50}ms` }"
        >
          <div class="workload-head">
            <span class="workload-icon"><component :is="bindingMeta(binding.workload).icon ?? BrainCircuit" :size="19" /></span>
            <div class="workload-title">
              <strong>{{ bindingMeta(binding.workload).label }}</strong>
              <small>{{ bindingMeta(binding.workload).desc }}</small>
            </div>
            <el-select
              class="mode-select"
              :model-value="binding.mode"
              size="small"
              aria-label="使用方式"
              @change="setBindingMode(sourceIndex, $event)"
            >
              <el-option v-for="mode in allowedBindingModes(binding.workload)" :key="mode" :value="mode" :label="MODE_LABELS[mode]" />
            </el-select>
          </div>
          <div v-if="binding.mode === 'dedicated'" class="workload-controls">
            <el-select
              :model-value="binding.connectionId"
              filterable
              placeholder="选择服务"
              aria-label="模型服务"
              @change="setBindingConnection(binding, $event)"
            >
              <el-option v-for="connection in compatibleConnections(binding)" :key="connection.id" :value="connection.id" :label="connection.displayName">
                <span class="option-with-mark">
                  <img :src="connectionBrand(connection).icon" alt="" />{{ connection.displayName }}
                </span>
              </el-option>
            </el-select>
            <el-select
              :model-value="binding.modelId"
              filterable
              placeholder="选择模型"
              aria-label="模型"
              :loading="catalogEntries[binding.connectionId]?.status === 'loading'"
              @change="setBindingModel(binding, $event)"
              @visible-change="handleModelSelectVisibility(binding, $event)"
            >
              <el-option v-for="choice in compatibleModelChoices(binding)" :key="choice.key" :value="choice.value" :label="choice.label" />
            </el-select>
          </div>
          <p v-else-if="bindingSummary(binding)" class="workload-summary">{{ bindingSummary(binding) }}</p>
        </article>
      </div>
    </section>

    <section>
      <header class="section-head">
        <h2>模型服务</h2>
        <p>认证凭据与可用模型</p>
      </header>
      <div class="providers">
        <button
          v-for="(connection, index) in draft.connections"
          :key="connection.id"
          type="button"
          class="provider"
          :class="{ active: drawerOpen && connection.id === selectedConnectionId }"
          :style="{ '--delay': `${index * 35}ms` }"
          @click="openConnection(connection.id)"
        >
          <span class="provider-mark" :class="`provider-${connectionBrand(connection).tone}`" aria-hidden="true">
            <img :src="connectionBrand(connection).icon" alt="" />
          </span>
          <span class="provider-text">
            <strong>{{ connection.displayName }}</strong>
            <small><i class="status-dot" :class="connectionStatus(connection.id).tone" />{{ connectionStatus(connection.id).text }}</small>
          </span>
          <span v-if="connectionModelCount(connection) !== null" class="provider-count" :title="`${connectionModelCount(connection)} 个模型`">{{ connectionModelCount(connection) }}</span>
          <ChevronRight :size="16" class="provider-arrow" />
        </button>
        <button type="button" class="provider provider-add" @click="createConnectionOpen = true">
          <span class="provider-mark"><Plus :size="18" /></span>
          <span class="provider-text"><strong>添加服务</strong><small>OpenAI 兼容接口或 OAuth 桥接</small></span>
        </button>
      </div>
    </section>

    <PendingChangesBar
      v-if="hasUnsavedChanges"
      :saving="saving"
      :disabled="runtime.restartInProgress"
      @discard="discardChanges"
      @save="save"
    />
  </div>

  <el-drawer v-model="drawerOpen" size="min(620px, 94vw)" :with-header="false" class="provider-drawer">
    <div v-if="selectedConnection" class="drawer">
      <header class="drawer-head">
        <span class="provider-mark large" :class="`provider-${connectionBrand(selectedConnection).tone}`" aria-hidden="true">
          <img :src="connectionBrand(selectedConnection).icon" alt="" />
        </span>
        <div class="drawer-title">
          <h3>{{ selectedConnection.displayName }}</h3>
          <span><i class="status-dot" :class="connectionStatus(selectedConnection.id).tone" />{{ connectionStatus(selectedConnection.id).text }}</span>
        </div>
        <el-button text circle aria-label="关闭" @click="drawerOpen = false">✕</el-button>
      </header>

      <div class="drawer-actions">
        <el-button :loading="operationBusy === `probe:${selectedConnection.id}`" :disabled="!canOperateSelectedConnection" @click="probeConnection(selectedConnection.id)">
          <Activity :size="15" />探测连接
        </el-button>
        <el-button
          v-if="selectedConnection.catalogDriver !== 'static'"
          :loading="catalogEntries[selectedConnection.id]?.status === 'loading'"
          :disabled="!canOperateSelectedConnection"
          @click="refreshCatalog(selectedConnection.id)"
        >
          <RefreshCw :size="15" />刷新模型
        </el-button>
        <span class="spacer" />
        <el-button type="danger" text @click="removeSelectedConnection"><Trash2 :size="15" />删除</el-button>
      </div>
      <p v-if="probeByConnection[selectedConnection.id]" class="probe-result">
        连接正常 · {{ probeByConnection[selectedConnection.id]?.latencyMs }} ms · {{ new Date(probeByConnection[selectedConnection.id]?.checkedAt || '').toLocaleTimeString() }}
      </p>
      <el-alert
        v-if="savedConnection && !canOperateSelectedConnection"
        type="warning"
        :closable="false"
        show-icon
        title="先保存或放弃当前修改，再执行连接操作。"
      />

      <section class="drawer-section">
        <h4>基本信息</h4>
        <el-form label-position="top" class="drawer-form">
          <el-form-item label="名称">
            <el-input v-model="selectedConnection.displayName" />
          </el-form-item>
          <el-form-item v-if="savedConnection === null" label="接入方式">
            <el-select :model-value="selectedConnection.adapter" style="width:100%" @change="setConnectionAdapter(selectedConnection, $event)">
              <el-option value="openaiCompatible" label="OpenAI 兼容接口" />
              <el-option value="codexBridge" label="Codex 桥接" />
              <el-option value="copilotBridge" label="Copilot 桥接" />
            </el-select>
          </el-form-item>
          <el-form-item v-if="selectedConnection.adapter === 'openaiCompatible'" label="接口地址" class="span-2">
            <el-input v-model="selectedConnection.baseUrl" placeholder="https://provider.example.com/v1" />
          </el-form-item>
          <el-form-item v-if="selectedConnection.adapter === 'openaiCompatible'" label="模型列表">
            <el-select v-model="selectedConnection.catalogDriver" style="width:100%">
              <el-option value="openaiModels" label="自动读取" />
              <el-option value="static" label="手动维护" />
            </el-select>
          </el-form-item>
          <el-form-item v-if="selectedConnection.adapter === 'openaiCompatible'" label="认证">
            <el-segmented
              :model-value="manualAuthKind(selectedConnection)"
              :options="[{ label: 'API Key', value: 'apiKey' }, { label: '无需认证', value: 'none' }]"
              @change="setManualAuthKind(selectedConnection, $event)"
            />
          </el-form-item>
        </el-form>
      </section>

      <section v-if="selectedConnection.auth.kind === 'apiKey'" class="drawer-section">
        <h4><KeyRound :size="15" />API Key
          <el-tag size="small" round :type="savedConnection?.credentialState === 'configured' ? 'success' : 'danger'">
            {{ savedConnection?.credentialState === 'configured' ? '已配置' : '未配置' }}
          </el-tag>
        </h4>
        <el-segmented
          v-model="secretFor(selectedConnection.id).operation"
          :options="[{ label: '保持不变', value: 'retain' }, { label: '更换', value: 'set' }, { label: '清空', value: 'clear' }]"
        />
        <el-input
          v-if="secretFor(selectedConnection.id).operation === 'set'"
          v-model="secretFor(selectedConnection.id).value"
          class="secret-input"
          type="password"
          show-password
          placeholder="输入新的 API Key"
        />
      </section>

      <section v-if="selectedConnection.auth.kind === 'oauth'" class="drawer-section">
        <h4><KeyRound :size="15" />{{ selectedConnection.auth.provider === 'codex' ? 'Codex' : 'GitHub Copilot' }} 账号</h4>
        <div class="oauth">
          <div class="oauth-account">
            <i class="status-dot" :class="connectionStatus(selectedConnection.id).tone" />
            <span>{{ selectedAuthState?.accountLabel || connectionStatus(selectedConnection.id).text }}</span>
          </div>
          <el-button
            v-if="selectedAuthState?.status !== 'ready'"
            type="primary"
            :loading="operationBusy === `oauth:${selectedConnection.id}:start`"
            :disabled="!canOperateSelectedConnection"
            @click="oauth(selectedConnection.id, 'start')"
          >
            登录
          </el-button>
          <el-button
            v-else
            text
            type="danger"
            :loading="operationBusy === `oauth:${selectedConnection.id}:logout`"
            :disabled="!canOperateSelectedConnection"
            @click="oauth(selectedConnection.id, 'logout')"
          >
            <LogOut :size="15" />退出
          </el-button>
        </div>
        <div v-if="selectedAuthState?.attempt" class="oauth-attempt">
          <span>在验证页输入设备码</span>
          <code>{{ selectedAuthState.attempt.userCode }}</code>
          <div>
            <el-button text @click="copyOAuthCode"><Copy :size="15" />复制</el-button>
            <el-button @click="openOAuthVerification"><ExternalLink :size="15" />打开验证页</el-button>
            <el-button type="primary" :loading="operationBusy === `oauth:${selectedConnection.id}:poll`" :disabled="!canOperateSelectedConnection" @click="oauth(selectedConnection.id, 'poll')">我已完成登录</el-button>
          </div>
        </div>
      </section>

      <section v-if="selectedConnection.catalogDriver !== 'static'" class="drawer-section">
        <h4>可用模型<span v-if="selectedCatalog" class="count">{{ selectedCatalog.models.length }}</span></h4>
        <div v-if="selectedCatalogError" class="catalog-error" role="alert">
          <span>{{ selectedCatalogError }}</span>
          <el-button size="small" :loading="catalogEntries[selectedConnection.id]?.status === 'loading'" :disabled="!canOperateSelectedConnection" @click="refreshCatalog(selectedConnection.id)">重试</el-button>
        </div>
        <div v-if="catalogEntries[selectedConnection.id]?.status === 'loading' && !selectedCatalog" class="catalog-loading">
          <span v-for="n in 6" :key="n" class="qqbot-skeleton" />
        </div>
        <TransitionGroup v-else-if="selectedCatalog?.models.length" tag="ul" name="chip" class="catalog" appear>
          <li v-for="(model, index) in selectedCatalog.models" :key="model.transportModel" :style="{ '--delay': `${index * 25}ms` }" :title="model.transportModel">
            {{ model.displayName }}
          </li>
        </TransitionGroup>
        <p v-else-if="selectedCatalog" class="muted-note">这个服务没有返回可用模型。</p>
        <p v-else-if="!selectedCatalogError" class="muted-note">
          {{ canOperateSelectedConnection ? '点击“刷新模型”读取可用模型。' : '保存并完成认证后即可读取可用模型。' }}
        </p>
      </section>

      <section v-if="selectedConnection.adapter === 'codexBridge' && selectedConnectionModels.length" class="drawer-section">
        <h4>思考程度</h4>
        <div class="effort-list">
          <div v-for="model in selectedConnectionModels" :key="model.id" class="effort-row">
            <span>{{ model.displayName }}</span>
            <el-select :model-value="model.requestDefaults.reasoningEffort ?? ''" size="small" :aria-label="`${model.displayName} 思考程度`" @change="setReasoningEffort(model, $event)">
              <el-option label="模型默认" value="" />
              <el-option v-for="effort in reasoningOptions(model)" :key="effort" :value="effort" :label="effort" />
            </el-select>
          </div>
        </div>
      </section>

      <section v-if="selectedConnection.catalogDriver === 'static'" class="drawer-section">
        <h4>模型<span class="count">{{ selectedConnectionModels.length }}</span>
          <el-button size="small" class="head-action" @click="addStaticModelProfile"><Plus :size="14" />添加模型</el-button>
        </h4>
        <el-collapse class="static-models">
          <el-collapse-item v-for="model in selectedConnectionModels" :key="model.id" :name="model.id">
            <template #title>
              <span class="static-title"><strong>{{ model.displayName }}</strong><small>{{ model.transportModel || '未填写模型名' }}</small></span>
            </template>
            <el-form label-position="top" class="drawer-form">
              <el-form-item label="显示名称"><el-input v-model="model.displayName" /></el-form-item>
              <el-form-item label="服务商模型名"><el-input v-model="model.transportModel" /></el-form-item>
              <el-form-item label="上下文长度"><el-input-number v-model="model.contextSize" :min="1" :controls="false" style="width:100%" /></el-form-item>
              <el-form-item label="超时（毫秒）"><el-input-number v-model="model.timeoutMs" :min="1000" :max="600000" :controls="false" style="width:100%" /></el-form-item>
              <el-form-item label="请求接口">
                <el-select :model-value="model.requestMode" style="width:100%" @change="setRequestMode(model, $event)">
                  <el-option value="chat_completions" label="Chat Completions" />
                  <el-option value="responses" label="Responses" />
                </el-select>
              </el-form-item>
              <el-form-item label="结构化输出">
                <el-select :model-value="model.structuredOutputProtocol" clearable placeholder="不支持" style="width:100%" @change="setStructuredOutput(model, $event)">
                  <el-option v-for="protocol in structuredOutputOptions(model)" :key="protocol" :value="protocol" :label="protocol" />
                </el-select>
              </el-form-item>
              <el-form-item label="能力" class="span-2">
                <el-checkbox :model-value="model.capabilities.vision" @change="setModelCapability(model, 'vision', $event)">图像理解</el-checkbox>
                <el-checkbox :model-value="model.capabilities.tools" @change="setModelCapability(model, 'tools', $event)">工具调用</el-checkbox>
                <el-checkbox :model-value="model.capabilities.structuredOutput" disabled>结构化输出</el-checkbox>
              </el-form-item>
              <p class="span-2 muted-note">以下参数用于群聊总结等独立请求；主对话的输出上限由人设决定。</p>
              <el-form-item label="温度"><el-input-number v-model="model.requestDefaults.temperature" :min="0" :max="2" :step="0.1" :controls="false" style="width:100%" /></el-form-item>
              <el-form-item label="Top P"><el-input-number v-model="model.requestDefaults.topP" :min="0.01" :max="1" :step="0.05" :controls="false" style="width:100%" /></el-form-item>
              <el-form-item label="输出上限"><el-input-number v-model="model.requestDefaults.maxOutputTokens" :min="1" :controls="false" style="width:100%" /></el-form-item>
              <el-form-item label="思考程度">
                <el-select :model-value="model.requestDefaults.reasoningEffort" clearable placeholder="模型默认" style="width:100%" @change="setReasoningEffort(model, $event)">
                  <el-option v-for="effort in ['none','minimal','low','medium','high','xhigh','max']" :key="effort" :value="effort" :label="effort" />
                </el-select>
              </el-form-item>
              <el-form-item label="思考模式">
                <el-select v-model="model.requestDefaults.thinkingMode" clearable placeholder="模型默认" style="width:100%">
                  <el-option value="enabled" label="开启" />
                  <el-option value="disabled" label="关闭" />
                </el-select>
              </el-form-item>
              <div class="span-2 remove-model"><el-button type="danger" text @click="removeModelProfile(model)"><Trash2 :size="15" />删除这个模型</el-button></div>
            </el-form>
          </el-collapse-item>
        </el-collapse>
        <p v-if="!selectedConnectionModels.length" class="muted-note">还没有模型，点击“添加模型”。</p>
      </section>

      <p v-if="hasUnsavedChanges" class="drawer-hint">修改会在页面底部统一保存。</p>
    </div>
  </el-drawer>

  <el-dialog v-model="createConnectionOpen" title="添加模型服务" width="min(480px, 92vw)">
    <el-form label-position="top">
      <el-form-item label="接入方式">
        <el-segmented
          v-model="createConnection.adapter"
          :options="[{ label: 'OpenAI 兼容', value: 'openaiCompatible' }, { label: 'Codex', value: 'codexBridge' }, { label: 'Copilot', value: 'copilotBridge' }]"
        />
      </el-form-item>
      <el-form-item label="名称"><el-input v-model="createConnection.displayName" placeholder="例如 DeepSeek" /></el-form-item>
      <el-form-item label="标识"><el-input v-model="createConnection.id" placeholder="小写字母、数字和短横线，例如 deepseek" /></el-form-item>
      <el-form-item v-if="createConnection.adapter === 'openaiCompatible'" label="接口地址">
        <el-input v-model="createConnection.baseUrl" placeholder="https://provider.example.com/v1" />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="createConnectionOpen = false">取消</el-button>
      <el-button type="primary" @click="createConnectionDraft">添加</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.models { display: grid; gap: 28px; max-width: 1240px; }
.models-loading { display: grid; grid-template-columns: repeat(2, 1fr); gap: 14px; max-width: 1240px; }
.models-loading > div { height: 120px; border-radius: 16px; }
.load-error { display: flex; align-items: center; justify-content: space-between; gap: 20px; padding: 18px 20px; color: var(--danger); }
.load-error p { margin: 4px 0 0; font-size: 12px; }
.section-head { display: flex; align-items: baseline; gap: 12px; margin: 0 0 12px; }
.section-head h2 { margin: 0; font-size: 16px; font-weight: 700; }
.section-head p { margin: 0; color: var(--muted); font-size: 12px; }

.workloads { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
.workload { display: grid; gap: 14px; padding: 16px 18px; border-radius: 16px; background: var(--surface); border: 1px solid var(--line); box-shadow: var(--qq-shadow-sm); animation: rise var(--qq-medium) var(--qq-ease) both; animation-delay: var(--delay); transition: border-color var(--qq-fast), box-shadow var(--qq-medium) var(--qq-ease); }
.workload:hover { box-shadow: var(--qq-shadow-md); }
.workload.targeted { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
.workload.off { background: var(--qq-surface-2); box-shadow: none; }
.workload.off .workload-icon { color: var(--muted); background: var(--k-hover-bg); }
.workload.off .workload-title strong { color: var(--muted); }
.workload-head { display: flex; align-items: center; gap: 12px; }
.workload-icon { flex: none; display: grid; place-content: center; width: 38px; height: 38px; border-radius: 12px; color: var(--accent); background: var(--accent-soft); transition: color var(--qq-fast), background-color var(--qq-fast); }
.workload-title { flex: 1; min-width: 0; display: grid; gap: 2px; }
.workload-title strong { font-size: 14px; }
.workload-title small { color: var(--muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mode-select { width: 118px; flex: none; }
.workload-controls { display: grid; grid-template-columns: minmax(0, .8fr) minmax(0, 1.2fr); gap: 8px; }
.workload-summary { margin: 0; padding: 9px 12px; border-radius: 10px; color: var(--muted); background: var(--qq-surface-2); font-size: 13px; }
.option-with-mark { display: inline-flex; align-items: center; gap: 8px; }
.option-with-mark img { width: 16px; height: 16px; object-fit: contain; }

.providers { display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 12px; }
.provider { display: flex; align-items: center; gap: 12px; min-width: 0; padding: 14px; border-radius: 14px; border: 1px solid var(--line); background: var(--surface); color: inherit; font: inherit; text-align: left; cursor: pointer; box-shadow: var(--qq-shadow-sm); animation: rise var(--qq-medium) var(--qq-ease) both; animation-delay: var(--delay); transition: transform var(--qq-medium) var(--qq-ease), box-shadow var(--qq-medium) var(--qq-ease), border-color var(--qq-fast); }
.provider:hover { transform: translateY(-2px); box-shadow: var(--qq-shadow-md); border-color: color-mix(in srgb, var(--accent) 30%, var(--line)); }
.provider.active { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
.provider-text { flex: 1; min-width: 0; display: grid; gap: 3px; }
.provider-text strong { font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.provider-text small { display: flex; align-items: center; gap: 6px; min-width: 0; color: var(--muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.provider-count { flex: none; min-width: 24px; padding: 2px 7px; box-sizing: border-box; border-radius: 999px; text-align: center; font-size: 12px; font-weight: 600; color: var(--accent); background: var(--accent-soft); }
.provider-arrow { flex: none; color: var(--muted); opacity: 0; transform: translateX(-4px); transition: opacity var(--qq-fast), transform var(--qq-fast) var(--qq-ease); }
.provider:hover .provider-arrow { opacity: 1; transform: none; }
.provider-add { border-style: dashed; box-shadow: none; background: transparent; }
.provider-add .provider-mark { color: var(--accent); background: var(--accent-soft); }
.provider-mark { flex: none; display: grid; place-items: center; width: 38px; height: 38px; border-radius: 11px; background: var(--qq-surface-2); border: 1px solid var(--line); }
.provider-mark img { width: 21px; height: 21px; object-fit: contain; }
.provider-mark.large { width: 48px; height: 48px; border-radius: 14px; }
.provider-mark.large img { width: 27px; height: 27px; }
html[theme="qqbot-night"] .provider-openai img, html[theme="qqbot-night"] .provider-copilot img, html[theme="qqbot-night"] .provider-xiaomi img { filter: invert(1); }

.drawer { display: grid; gap: 18px; padding: 4px 4px 24px; }
.drawer-head { display: flex; align-items: center; gap: 14px; }
.drawer-title { flex: 1; min-width: 0; }
.drawer-title h3 { margin: 0; font-size: 19px; }
.drawer-title span { display: flex; align-items: center; gap: 7px; margin-top: 4px; color: var(--muted); font-size: 12px; }
.drawer-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.drawer-actions .el-button { display: inline-flex; gap: 6px; }
.drawer-actions :deep(.el-button + .el-button) { margin-left: 0; }
.drawer-actions .spacer { flex: 1; }
.probe-result { margin: -8px 0 0; color: var(--success); font-size: 12px; }
.drawer-section { display: grid; gap: 12px; padding: 16px; border-radius: 14px; border: 1px solid var(--line); background: var(--surface); }
.drawer-section h4 { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 14px; }
.drawer-section h4 .count { padding: 1px 8px; border-radius: 999px; font-size: 12px; color: var(--accent); background: var(--accent-soft); }
.drawer-section h4 .head-action { margin-left: auto; display: inline-flex; gap: 4px; }
.drawer-form { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 14px; }
.drawer-form :deep(.el-form-item) { margin-bottom: 14px; }
.drawer-form .span-2 { grid-column: 1 / -1; }
.secret-input { margin-top: 2px; }
.oauth { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 14px; border-radius: 12px; background: var(--qq-surface-2); }
.oauth-account { display: flex; align-items: center; gap: 9px; min-width: 0; font-size: 13px; overflow: hidden; text-overflow: ellipsis; }
.oauth .el-button { display: inline-flex; gap: 6px; }
.oauth-attempt { display: grid; justify-items: center; gap: 10px; padding: 16px; border-radius: 12px; border: 1px dashed var(--accent); background: var(--accent-soft); color: var(--muted); font-size: 12px; }
.oauth-attempt code { font-size: 24px; font-weight: 700; letter-spacing: 4px; color: var(--ink); }
.oauth-attempt .el-button { display: inline-flex; gap: 6px; }
.catalog { display: flex; flex-wrap: wrap; gap: 8px; margin: 0; padding: 0; list-style: none; }
.catalog li { padding: 6px 12px; border-radius: 999px; font-size: 12px; font-weight: 500; background: var(--qq-surface-2); border: 1px solid var(--line); }
.catalog-loading { display: flex; flex-wrap: wrap; gap: 8px; }
.catalog-loading span { width: 96px; height: 28px; border-radius: 999px; }
.catalog-error { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 12px; border-radius: 10px; color: var(--danger); background: var(--qq-danger-soft); font-size: 12px; overflow-wrap: anywhere; }
.muted-note { margin: 0; color: var(--muted); font-size: 12px; }
.effort-list { display: grid; gap: 6px; }
.effort-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 6px 4px; border-bottom: 1px solid var(--line); font-size: 13px; }
.effort-row:last-child { border-bottom: 0; }
.effort-row .el-select { width: 140px; }
.static-models { border: 0; }
.static-title { display: grid; justify-items: start; text-align: left; line-height: 1.4; }
.static-title small { color: var(--muted); font-size: 12px; }
.remove-model { display: flex; justify-content: flex-end; }
.remove-model .el-button { display: inline-flex; gap: 6px; }
.drawer-hint { margin: 0; text-align: center; color: var(--muted); font-size: 12px; }
.chip-enter-active { transition: opacity var(--qq-medium) var(--qq-ease), transform var(--qq-medium) var(--qq-ease); transition-delay: var(--delay); }
.chip-enter-from { opacity: 0; transform: translateY(4px) scale(.96); }
@keyframes rise { from { opacity: 0; transform: translateY(8px); } }

@media (max-width: 980px) { .workloads { grid-template-columns: 1fr; } }
@media (max-width: 560px) {
  .workload-controls, .drawer-form { grid-template-columns: 1fr; }
  .mode-select { width: 104px; }
}
@media (prefers-reduced-motion: reduce) { .workload, .provider { animation: none; } }
</style>
