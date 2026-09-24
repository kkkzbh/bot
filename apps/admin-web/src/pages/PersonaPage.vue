<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { onBeforeRouteLeave } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { MessageSquareQuote, Plus, RotateCcw, Star, Trash2, X } from '@lucide/vue';
import {
  createContextPreset,
  createRolePreset,
  deleteContextPreset,
  deleteContextPresetOverride,
  deleteRolePreset,
  deleteRolePresetOverride,
  getContextPreset,
  getRolePreset,
  listContextPresets,
  setDefaultContextPreset,
  updateContextPreset,
  updateRolePreset,
  type ContextPresetCatalogResponse,
  type ContextPresetDetailResponse,
  type RolePresetDetailResponse,
  type RolePresetMessage,
} from '@/api/context-presets';
import PendingChangesBar from '@/components/PendingChangesBar.vue';

type Summary = ContextPresetCatalogResponse['contextPresets'][number];
type Example = { key: number; role: 'user' | 'assistant' | 'system'; content: string };
let exampleKey = 0;
type Draft = { displayName: string; aliases: string[]; prompt: string; examples: Example[] };

const catalog = ref<ContextPresetCatalogResponse | null>(null);
const selectedId = ref('');
const context = ref<ContextPresetDetailResponse | null>(null);
const role = ref<RolePresetDetailResponse | null>(null);
const draft = reactive<Draft>({ displayName: '', aliases: [], prompt: '', examples: [] });
const original = ref('');
const loading = ref(false);
const saving = ref(false);
const busy = ref('');
const loadError = ref('');
const aliasInput = ref('');
const createOpen = ref(false);
const creation = reactive({ displayName: '', id: '', copy: true });

const personas = computed(() => [...catalog.value?.contextPresets ?? []]
  .sort((a, b) => Number(b.isGlobalDefault) - Number(a.isGlobalDefault)));
const selected = computed(() => personas.value.find(item => item.id === selectedId.value) ?? null);
const roleBlockId = computed(() => context.value?.contextPreset.blocks.find(block => block.type === 'role')?.rolePresetId ?? null);
/** Messages whose content is structured (images, files) are preserved untouched. */
const structuredMessages = computed(() => role.value?.rolePreset.messages.filter(message => typeof message.content !== 'string') ?? []);
const dirty = computed(() => Boolean(context.value) && snapshot() !== original.value);
const promptLength = computed(() => draft.prompt.trim().length);
const modified = (item: Summary) => item.hasOverride;
// A runtime copy with hasOverride shadows a built-in preset of the same id.
const canRevert = computed(() => Boolean(context.value?.hasOverride || role.value?.hasOverride));
const builtIn = computed(() => canRevert.value || context.value?.source === 'bundled' || role.value?.source === 'bundled');
const canDelete = computed(() => context.value?.source === 'runtime' && !context.value.hasOverride && !selected.value?.isGlobalDefault);

function snapshot(): string {
  return JSON.stringify({ ...draft, prompt: draft.prompt.trim(), examples: draft.examples.map(item => ({ role: item.role, content: item.content.trim() })) });
}
function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function initial(name: string): string {
  return [...name.trim()][0]?.toUpperCase() ?? '?';
}
function hue(id: string): number {
  let value = 0;
  for (const char of id) value = (value * 31 + char.charCodeAt(0)) % 360;
  return value;
}

function hydrate(contextDetail: ContextPresetDetailResponse, roleDetail: RolePresetDetailResponse | null): void {
  context.value = contextDetail;
  role.value = roleDetail;
  const messages = roleDetail?.rolePreset.messages ?? [];
  const main = messages.findIndex(message => message.role === 'system' && typeof message.content === 'string');
  Object.assign(draft, {
    displayName: contextDetail.contextPreset.displayName,
    aliases: [...contextDetail.contextPreset.aliases],
    prompt: main >= 0 ? messages[main].content as string : '',
    examples: messages.flatMap((message, index) => index !== main && typeof message.content === 'string'
      ? [{ key: exampleKey++, role: message.role, content: message.content }] : []),
  });
  original.value = snapshot();
}

async function loadCatalog(): Promise<void> {
  catalog.value = await listContextPresets();
}
async function select(id: string, force = false): Promise<void> {
  if (!force && id === selectedId.value) return;
  if (!force && !await confirmDiscard()) return;
  selectedId.value = id;
  loading.value = true;
  try {
    const contextDetail = await getContextPreset(id);
    const roleId = contextDetail.contextPreset.blocks.find(block => block.type === 'role')?.rolePresetId;
    hydrate(contextDetail, roleId ? await getRolePreset(roleId) : null);
    loadError.value = '';
  } catch (error) {
    loadError.value = errorText(error);
  } finally {
    loading.value = false;
  }
}
async function reload(id = selectedId.value): Promise<void> {
  await loadCatalog();
  const next = personas.value.some(item => item.id === id) ? id : personas.value[0]?.id;
  if (next) await select(next, true);
}

async function confirmDiscard(): Promise<boolean> {
  if (!dirty.value) return true;
  try {
    await ElMessageBox.confirm('当前人设有未保存的修改，切换后会丢失。', '放弃修改？', {
      type: 'warning', confirmButtonText: '放弃修改', cancelButtonText: '继续编辑',
    });
    return true;
  } catch {
    return false;
  }
}

function addAlias(): void {
  const value = aliasInput.value.trim();
  aliasInput.value = '';
  if (!value) return;
  const key = value.toLowerCase();
  if (key === selectedId.value || draft.aliases.some(alias => alias.toLowerCase() === key)) {
    ElMessage.warning('这个名称已经存在');
    return;
  }
  draft.aliases.push(value);
}
function addExample(): void {
  const last = draft.examples.at(-1)?.role;
  draft.examples.push({ key: exampleKey++, role: last === 'user' ? 'assistant' : 'user', content: '' });
  void nextTick(() => document.querySelector<HTMLTextAreaElement>('.example:last-child textarea')?.focus());
}

async function save(): Promise<void> {
  if (!context.value || !dirty.value || saving.value) return;
  const displayName = draft.displayName.trim();
  if (!displayName) { ElMessage.error('人设名称不能为空'); return; }
  if (!draft.prompt.trim()) { ElMessage.error('人设内容不能为空'); return; }
  if (draft.examples.some(item => !item.content.trim())) { ElMessage.error('示例对话不能留空，请填写或删除'); return; }
  saving.value = true;
  try {
    const contextPreset = context.value.contextPreset;
    let contextDetail = context.value;
    if (displayName !== contextPreset.displayName || JSON.stringify(draft.aliases) !== JSON.stringify(contextPreset.aliases)) {
      contextDetail = await updateContextPreset(contextPreset.id, { ...contextPreset, displayName, aliases: [...draft.aliases] }, context.value.revision);
    }
    let roleDetail = role.value;
    if (role.value) {
      const messages: RolePresetMessage[] = [
        { role: 'system', content: draft.prompt.trim() },
        ...draft.examples.map(item => ({ role: item.role, content: item.content.trim() })),
        ...structuredMessages.value,
      ];
      const rolePreset = role.value.rolePreset;
      if (JSON.stringify(messages) !== JSON.stringify(rolePreset.messages) || rolePreset.displayName !== displayName) {
        roleDetail = await updateRolePreset(rolePreset.id, { ...rolePreset, displayName, messages }, role.value.revision);
      }
    }
    hydrate(contextDetail, roleDetail);
    await loadCatalog();
    ElMessage.success('人设已保存，新对话立即生效');
  } catch (error) {
    ElMessage.error(`保存失败：${errorText(error)}`);
  } finally {
    saving.value = false;
  }
}

async function discard(): Promise<void> {
  if (context.value) hydrate(context.value, role.value);
}

async function makeDefault(): Promise<void> {
  if (!selected.value || selected.value.isGlobalDefault) return;
  busy.value = 'default';
  try {
    await setDefaultContextPreset(selected.value.id);
    await loadCatalog();
    ElMessage.success(`已将「${selected.value.displayName}」设为默认人设`);
  } catch (error) {
    ElMessage.error(`设置失败：${errorText(error)}`);
  } finally {
    busy.value = '';
  }
}

async function revert(): Promise<void> {
  if (!context.value || !canRevert.value) return;
  try {
    await ElMessageBox.confirm('丢弃对这个人设的全部修改，恢复为内置版本？', '恢复内置人设', {
      type: 'warning', confirmButtonText: '恢复', cancelButtonText: '取消',
    });
  } catch { return; }
  busy.value = 'revert';
  try {
    if (context.value.hasOverride) await deleteContextPresetOverride(context.value.contextPreset.id, context.value.revision);
    if (role.value?.hasOverride) await deleteRolePresetOverride(role.value.rolePreset.id, role.value.revision);
    await reload();
    ElMessage.success('已恢复内置人设');
  } catch (error) {
    ElMessage.error(`恢复失败：${errorText(error)}`);
  } finally {
    busy.value = '';
  }
}

async function remove(): Promise<void> {
  if (!context.value || !canDelete.value) return;
  try {
    await ElMessageBox.confirm(`永久删除人设「${context.value.contextPreset.displayName}」？`, '删除人设', {
      type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消',
    });
  } catch { return; }
  busy.value = 'delete';
  try {
    await deleteContextPreset(context.value.contextPreset.id, context.value.revision);
    if (role.value && role.value.source === 'runtime' && !role.value.hasOverride && role.value.referenceCount <= 1) {
      await deleteRolePreset(role.value.rolePreset.id, role.value.revision);
    }
    context.value = null;
    await reload(personas.value.find(item => item.isGlobalDefault)?.id);
    ElMessage.success('人设已删除');
  } catch (error) {
    ElMessage.error(`删除失败：${errorText(error)}`);
  } finally {
    busy.value = '';
  }
}

function slug(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
function openCreate(): void {
  Object.assign(creation, { displayName: '', id: '', copy: Boolean(context.value) });
  createOpen.value = true;
}
async function create(): Promise<void> {
  const displayName = creation.displayName.trim();
  const id = creation.id.trim() || slug(displayName);
  if (!displayName) { ElMessage.error('请填写人设名称'); return; }
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) { ElMessage.error('标识只能使用小写字母、数字和短横线'); return; }
  if (personas.value.some(item => item.id === id)) { ElMessage.error('这个标识已被占用'); return; }
  const template = personas.value.find(item => item.isGlobalDefault)?.id ?? personas.value[0]?.id;
  if (!template) { ElMessage.error('没有可参照的人设'); return; }
  busy.value = 'create';
  let createdRole = false;
  try {
    const base = await getContextPreset(context.value && creation.copy ? context.value.contextPreset.id : template);
    await createRolePreset({
      schemaVersion: 1, id, displayName,
      messages: creation.copy && draft.prompt.trim()
        ? [{ role: 'system', content: draft.prompt.trim() }, ...draft.examples.filter(item => item.content.trim()).map(item => ({ role: item.role, content: item.content.trim() }))]
        : [{ role: 'system', content: `你是${displayName}。在这里描写人设的身份、性格和说话方式。` }],
    });
    createdRole = true;
    await createContextPreset({
      ...base.contextPreset, id, displayName, aliases: [],
      blocks: base.contextPreset.blocks.map(block => block.type === 'role' ? { ...block, rolePresetId: id } : block),
    });
    createOpen.value = false;
    context.value = null;
    await reload(id);
    ElMessage.success('人设已创建');
  } catch (error) {
    if (createdRole) {
      const orphan = await getRolePreset(id).catch(() => null);
      if (orphan) await deleteRolePreset(id, orphan.revision).catch(() => {});
    }
    ElMessage.error(`创建失败：${errorText(error)}`);
  } finally {
    busy.value = '';
  }
}

function beforeUnload(event: BeforeUnloadEvent): void {
  if (!dirty.value) return;
  event.preventDefault();
  event.returnValue = '';
}
onBeforeRouteLeave(confirmDiscard);
onMounted(async () => {
  window.addEventListener('beforeunload', beforeUnload);
  try {
    await loadCatalog();
    const first = personas.value[0]?.id;
    if (first) await select(first, true);
  } catch (error) {
    loadError.value = errorText(error);
  }
});
onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload));
</script>

<template>
  <div class="persona-page">
    <aside class="persona-list" aria-label="人设列表">
      <TransitionGroup name="persona" tag="div" class="persona-items" appear>
        <button
          v-for="(item, index) in personas"
          :key="item.id"
          type="button"
          class="persona-item"
          :class="{ active: item.id === selectedId }"
          :style="{ '--hue': hue(item.id), '--delay': `${index * 40}ms` }"
          :aria-current="item.id === selectedId ? 'true' : undefined"
          @click="select(item.id)"
        >
          <span class="avatar">{{ initial(item.displayName) }}</span>
          <span class="persona-text">
            <strong>{{ item.displayName }}</strong>
            <small>{{ item.aliases.length ? item.aliases.slice(0, 3).join(' · ') : item.id }}</small>
          </span>
          <Star v-if="item.isGlobalDefault" :size="15" class="default-star" aria-label="默认人设" />
          <span v-else-if="modified(item)" class="modified-dot" title="已修改" />
        </button>
      </TransitionGroup>
      <button type="button" class="persona-add" @click="openCreate"><Plus :size="16" />新建人设</button>
    </aside>

    <section class="persona-editor" :class="{ loading }">
      <div v-if="loadError" class="load-error" role="alert">
        <span>{{ loadError }}</span>
        <el-button size="small" @click="reload()">重试</el-button>
      </div>
      <template v-else-if="context">
        <header class="editor-head" :style="{ '--hue': hue(context.contextPreset.id) }">
          <span class="avatar large">{{ initial(draft.displayName || context.contextPreset.displayName) }}</span>
          <div class="editor-title">
            <input v-model="draft.displayName" class="name-input" aria-label="人设名称" maxlength="40" />
            <span class="badges">
              <span v-if="selected?.isGlobalDefault" class="badge default"><Star :size="12" />默认人设</span>
              <span v-if="builtIn" class="badge">{{ canRevert ? '内置 · 已修改' : '内置' }}</span>
              <span v-else class="badge">自定义</span>
              <span v-if="(role?.referenceCount ?? 0) > 1" class="badge warn">人设内容被 {{ role?.referenceCount }} 处共用</span>
            </span>
          </div>
          <div class="editor-actions">
            <el-button v-if="!selected?.isGlobalDefault" :loading="busy === 'default'" @click="makeDefault"><Star :size="15" />设为默认</el-button>
            <el-button v-if="canRevert" :loading="busy === 'revert'" @click="revert"><RotateCcw :size="15" />恢复内置</el-button>
            <el-button v-if="canDelete" type="danger" text :loading="busy === 'delete'" @click="remove"><Trash2 :size="15" /></el-button>
          </div>
        </header>

        <div class="field">
          <label for="persona-alias">切换名称</label>
          <div class="aliases">
            <TransitionGroup name="tag">
              <span v-for="(alias, index) in draft.aliases" :key="alias" class="alias">
                {{ alias }}<button type="button" :aria-label="`删除 ${alias}`" @click="draft.aliases.splice(index, 1)"><X :size="12" /></button>
              </span>
            </TransitionGroup>
            <input id="persona-alias" v-model="aliasInput" placeholder="输入名称后回车" @keydown.enter.prevent="addAlias" @blur="addAlias" />
          </div>
        </div>

        <div v-if="!role" class="load-error">这个人设没有关联角色内容。</div>
        <template v-else>
          <div class="field grow">
            <label for="persona-prompt">人设<span class="counter">{{ promptLength }} 字</span></label>
            <textarea id="persona-prompt" v-model="draft.prompt" class="prompt" spellcheck="false"
              placeholder="描写这个角色是谁、性格如何、怎样说话，以及不该做的事。" />
          </div>

          <div class="field">
            <label>示例对话<span class="hint">可选，用几句示范帮模型把握语气</span></label>
            <TransitionGroup name="example" tag="div" class="examples">
              <div v-for="(example, index) in draft.examples" :key="example.key" class="example" :class="example.role">
                <el-select v-model="example.role" size="small" class="example-role" aria-label="发言者">
                  <el-option value="user" label="群友" />
                  <el-option value="assistant" :label="draft.displayName || '角色'" />
                  <el-option value="system" label="旁白" />
                </el-select>
                <el-input v-model="example.content" type="textarea" :autosize="{ minRows: 1, maxRows: 6 }" placeholder="说点什么…" />
                <button type="button" class="example-remove" aria-label="删除这句" @click="draft.examples.splice(index, 1)"><X :size="14" /></button>
              </div>
            </TransitionGroup>
            <button type="button" class="example-add" @click="addExample"><MessageSquareQuote :size="15" />添加一句</button>
          </div>
          <p v-if="structuredMessages.length" class="hint-line">另有 {{ structuredMessages.length }} 条包含图片或文件的示例，保存时原样保留。</p>
        </template>

        <PendingChangesBar v-if="dirty" :saving="saving" save-label="保存人设" @discard="discard" @save="save" />
      </template>
      <div v-else class="editor-skeleton">
        <div class="qqbot-skeleton" style="height:56px;width:40%" />
        <div class="qqbot-skeleton" style="height:36px" />
        <div class="qqbot-skeleton" style="height:360px" />
      </div>
    </section>

    <el-dialog v-model="createOpen" title="新建人设" width="min(460px, 92vw)">
      <el-form label-position="top" @submit.prevent="create">
        <el-form-item label="名称"><el-input v-model="creation.displayName" placeholder="例如 冷淡的祥子" /></el-form-item>
        <el-form-item label="标识">
          <el-input v-model="creation.id" :placeholder="slug(creation.displayName) || '小写字母、数字和短横线，例如 sakiko-cold'" />
        </el-form-item>
        <el-form-item v-if="context">
          <el-checkbox v-model="creation.copy">以「{{ context.contextPreset.displayName }}」的人设内容为起点</el-checkbox>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="createOpen = false">取消</el-button>
        <el-button type="primary" :loading="busy === 'create'" @click="create">创建</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.persona-page { display: grid; grid-template-columns: 260px minmax(0, 1fr); gap: 20px; align-items: start; max-width: 1280px; }
.persona-list { position: sticky; top: 0; display: grid; gap: 10px; }
.persona-items { display: grid; gap: 6px; }
.persona-item { display: flex; align-items: center; gap: 12px; padding: 10px 12px; border: 1px solid transparent; border-radius: 14px; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; transition: background-color var(--qq-fast), border-color var(--qq-fast), box-shadow var(--qq-medium) var(--qq-ease); }
.persona-item:hover { background: var(--surface); border-color: var(--line); }
.persona-item.active { background: var(--surface); border-color: color-mix(in srgb, var(--accent) 40%, var(--line)); box-shadow: var(--qq-shadow-md); }
.persona-text { flex: 1; min-width: 0; display: grid; gap: 2px; }
.persona-text strong { font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.persona-text small { color: var(--muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.default-star { flex: none; color: #e0a526; fill: #e0a526; }
.modified-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--accent); }
.avatar { flex: none; display: grid; place-content: center; width: 38px; height: 38px; border-radius: 12px; color: #fff; font-weight: 700; font-size: 16px; background: linear-gradient(135deg, hsl(var(--hue) 62% 66%), hsl(calc(var(--hue) + 40) 58% 56%)); box-shadow: 0 6px 14px -8px hsl(var(--hue) 60% 40%); transition: transform var(--qq-medium) var(--qq-spring); }
.persona-item:hover .avatar { transform: scale(1.06) rotate(-4deg); }
.avatar.large { width: 60px; height: 60px; border-radius: 18px; font-size: 26px; }
.persona-add { display: flex; align-items: center; justify-content: center; gap: 6px; padding: 11px; border: 1px dashed var(--k-color-border); border-radius: 14px; background: transparent; color: var(--accent); font: inherit; font-size: 13px; cursor: pointer; transition: background-color var(--qq-fast); }
.persona-add:hover { background: var(--accent-soft); }

.persona-editor { display: grid; gap: 20px; padding: 24px 26px; border-radius: 20px; background: var(--surface); border: 1px solid var(--line); box-shadow: var(--qq-shadow-sm); transition: opacity var(--qq-fast); }
.persona-editor.loading { opacity: .6; pointer-events: none; }
.editor-head { display: flex; align-items: center; gap: 16px; }
.editor-title { flex: 1; min-width: 0; display: grid; gap: 6px; }
.name-input { width: 100%; padding: 2px 6px; margin-left: -6px; border: 1px solid transparent; border-radius: 8px; background: transparent; color: var(--ink); font: inherit; font-size: 22px; font-weight: 750; transition: border-color var(--qq-fast), background-color var(--qq-fast); }
.name-input:hover { border-color: var(--line); }
.name-input:focus { outline: none; border-color: var(--accent); background: var(--qq-surface-2); }
.badges { display: flex; flex-wrap: wrap; gap: 6px; }
.badge { display: inline-flex; align-items: center; gap: 4px; padding: 2px 9px; border-radius: 999px; font-size: 12px; color: var(--muted); background: var(--qq-surface-2); border: 1px solid var(--line); }
.badge.default { color: #b7791f; background: var(--qq-warn-soft); border-color: transparent; }
.badge.warn { color: var(--warning); }
.editor-actions { display: flex; align-items: center; gap: 6px; }
.editor-actions .el-button { display: inline-flex; gap: 6px; }
.editor-actions :deep(.el-button + .el-button) { margin-left: 0; }

.field { display: grid; gap: 8px; }
.field > label { display: flex; align-items: baseline; gap: 10px; font-size: 13px; font-weight: 650; color: var(--ink); }
.counter, .hint { color: var(--muted); font-size: 12px; font-weight: 400; }
.counter { margin-left: auto; }
.aliases { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-height: 40px; padding: 5px 8px; box-sizing: border-box; border: 1px solid var(--k-color-border); border-radius: 10px; background: var(--surface); transition: border-color var(--qq-fast); }
.aliases:focus-within { border-color: var(--accent); }
.alias { display: inline-flex; align-items: center; gap: 4px; padding: 3px 6px 3px 10px; border-radius: 999px; font-size: 13px; color: var(--accent); background: var(--accent-soft); }
.alias button { display: grid; place-content: center; width: 18px; height: 18px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: inherit; cursor: pointer; }
.alias button:hover { background: color-mix(in srgb, var(--accent) 18%, transparent); }
.aliases input { flex: 1; min-width: 120px; border: 0; outline: 0; background: transparent; color: var(--ink); font: inherit; font-size: 13px; }
.prompt { width: 100%; min-height: 420px; max-height: 70vh; box-sizing: border-box; resize: vertical; padding: 16px 18px; border: 1px solid var(--k-color-border); border-radius: 14px; background: var(--qq-surface-2); color: var(--ink); font: inherit; font-size: 14px; line-height: 1.85; transition: border-color var(--qq-fast), box-shadow var(--qq-fast), background-color var(--qq-fast); }
.prompt:focus { outline: none; border-color: var(--accent); background: var(--surface); box-shadow: 0 0 0 3px var(--accent-soft); }
.examples { display: grid; gap: 8px; }
.example { display: grid; grid-template-columns: 96px minmax(0, 1fr) 28px; gap: 8px; align-items: start; }
.example.assistant :deep(.el-textarea__inner) { background: var(--accent-soft); }
.example-remove { display: grid; place-content: center; width: 28px; height: 30px; padding: 0; border: 0; border-radius: 8px; background: transparent; color: var(--muted); cursor: pointer; }
.example-remove:hover { color: var(--danger); background: var(--qq-danger-soft); }
.example-add { justify-self: start; display: inline-flex; align-items: center; gap: 6px; padding: 6px 10px; border: 0; border-radius: 8px; background: transparent; color: var(--accent); font: inherit; font-size: 13px; cursor: pointer; }
.example-add:hover { background: var(--accent-soft); }
.hint-line { margin: 0; color: var(--muted); font-size: 12px; }
.load-error { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 14px; border-radius: 12px; color: var(--danger); background: var(--qq-danger-soft); font-size: 13px; }
.editor-skeleton { display: grid; gap: 16px; }

.persona-enter-active { transition: opacity var(--qq-medium) var(--qq-ease), transform var(--qq-medium) var(--qq-ease); transition-delay: var(--delay); }
.persona-enter-from { opacity: 0; transform: translateX(-6px); }
.tag-enter-active, .tag-leave-active, .example-enter-active, .example-leave-active { transition: opacity var(--qq-fast), transform var(--qq-fast) var(--qq-ease); }
.tag-enter-from, .tag-leave-to { opacity: 0; transform: scale(.8); }
.example-enter-from, .example-leave-to { opacity: 0; transform: translateY(-4px); }

@media (max-width: 900px) {
  .persona-page { grid-template-columns: 1fr; }
  .persona-list { position: static; }
  .persona-items { display: flex; overflow-x: auto; padding-bottom: 4px; }
  .persona-item { flex: none; }
  .persona-item .persona-text small { display: none; }
  .persona-editor { padding: 18px; }
  .editor-head { flex-wrap: wrap; }
  .prompt { min-height: 320px; }
  .example { grid-template-columns: 1fr 28px; }
  .example-role { grid-column: 1 / -1; width: 120px; }
}
</style>
