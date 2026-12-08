<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import Icon from './Icon.vue';
import { contextUsage } from '../lib/context-usage';
import { rateLimitWindows } from '../lib/service-tiers';
import type { RuntimePermissionResponse } from '../lib/resume-permissions';
import type { useCodex } from '../lib/useCodex';

const props = defineProps<{
  state: ReturnType<typeof useCodex>['state'];
  permissions: RuntimePermissionResponse | null;
}>();
const emit = defineEmits<{ close: [] }>();
const dialog = ref<HTMLDialogElement>();
onMounted(() => dialog.value?.showModal());

const host = computed(() => props.state.hosts.find(host => host.id === props.state.hostId)?.name || '当前主机');
const model = computed(() => props.state.models.find(model => model.model === props.state.model)?.displayName || props.state.model);
const context = computed(() => contextUsage(props.state.tokenUsage));
const windows = computed(() => rateLimitWindows(props.state.rateLimits));
const tokenRows = computed(() => {
  const usage = props.state.tokenUsage?.total;
  return [
    { label: '会话累计', count: usage?.totalTokens },
    { label: '输入', count: usage?.inputTokens },
    { label: '输出', count: usage?.outputTokens },
    { label: '推理输出', count: usage?.reasoningOutputTokens },
  ].filter(row => Number.isSafeInteger(row.count) && row.count >= 0);
});
const sandboxLabels: Record<string, string> = {
  readOnly: '只读', workspaceWrite: '工作区可写', dangerFullAccess: '完全访问', externalSandbox: '外部沙箱',
};
const approvalLabels: Record<string, string> = {
  untrusted: '不受信任的操作需审批', 'on-request': '按需审批', 'on-failure': '失败后审批', never: '无需审批',
};
const reviewerLabels: Record<string, string> = {
  user: '用户', auto_review: '自动审查', guardian_subagent: 'Guardian',
};
const sandbox = computed(() => props.permissions?.sandbox);
const approval = computed(() => {
  const value = props.permissions?.approvalPolicy;
  return value && typeof value === 'object' ? '细粒度审批' : value && (approvalLabels[value] || value);
});
const network = computed(() => {
  const policy = sandbox.value;
  if (!policy || !('networkAccess' in policy)) return undefined;
  if (policy.networkAccess === true || policy.networkAccess === 'enabled') return '允许';
  if (policy.networkAccess === false || policy.networkAccess === 'restricted') return '受限';
  return undefined;
});
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="conversation-status" aria-label="会话状态" @cancel.prevent="emit('close')">
      <header class="status-header">
        <h2>会话状态</h2>
        <button type="button" class="icon-button" aria-label="关闭会话状态" autofocus @click="emit('close')"><Icon name="X" :size="18" /></button>
      </header>
      <div class="status-body">
        <dl class="status-rows">
          <div><dt>主机</dt><dd>{{ host }} <span v-if="!state.connected" class="status-muted">· 未连接</span></dd></div>
          <div v-if="model"><dt>模型</dt><dd>{{ model }}</dd></div>
        </dl>
        <section class="status-section" aria-label="上下文与用量">
          <h3>上下文与用量</h3>
          <template v-if="context">
            <div class="status-meter">
              <span>{{ context.used.toLocaleString() }} / {{ context.limit.toLocaleString() }} tokens</span>
              <strong>{{ context.percent }}%</strong>
            </div>
            <progress :value="context.percent" max="100" aria-label="上下文使用比例"></progress>
          </template>
          <p v-else class="status-muted">{{ state.activeThread ? 'Codex 尚未报告上下文用量' : '新会话尚未使用上下文' }}</p>
          <dl v-if="tokenRows.length" class="status-rows status-tokens">
            <div v-for="row in tokenRows" :key="row.label"><dt>{{ row.label }}</dt><dd>{{ row.count.toLocaleString() }} tokens</dd></div>
          </dl>
        </section>
        <section class="status-section" aria-label="账户额度">
          <h3>账户额度</h3>
          <div v-for="window in windows" :key="window.key" class="status-quota">
            <div class="status-meter"><span>{{ window.name }} · {{ window.label }}</span><strong>{{ Math.round(window.used) }}%</strong></div>
            <progress :value="window.used" max="100" :aria-label="`${window.name} ${window.label}额度使用比例`"></progress>
            <p v-if="window.resetsAt" class="status-muted">{{ new Date(window.resetsAt).toLocaleString() }} 重置</p>
          </div>
          <p v-if="!windows.length" class="status-muted">当前主机未报告账户额度</p>
          <p v-if="state.rateLimits?.ordinaryUsageAllowed === false" class="status-muted">常规额度已受限</p>
        </section>
        <section class="status-section" aria-label="会话实际权限">
          <h3>会话实际权限</h3>
          <dl v-if="permissions" class="status-rows">
            <div v-if="sandbox"><dt>沙箱</dt><dd>{{ sandboxLabels[sandbox.type] || sandbox.type }}</dd></div>
            <div v-if="network"><dt>网络</dt><dd>{{ network }}</dd></div>
            <div v-if="approval"><dt>审批策略</dt><dd>{{ approval }}</dd></div>
            <div v-if="permissions.approvalsReviewer"><dt>审批者</dt><dd>{{ reviewerLabels[permissions.approvalsReviewer] || permissions.approvalsReviewer }}</dd></div>
            <div v-if="permissions.activePermissionProfile?.id"><dt>原生权限配置</dt><dd>{{ permissions.activePermissionProfile.id }}</dd></div>
            <div v-if="sandbox?.type === 'workspaceWrite' && sandbox.writableRoots?.length">
              <dt>可写目录</dt><dd><ul><li v-for="root in sandbox.writableRoots" :key="root">{{ root }}</li></ul></dd>
            </div>
          </dl>
          <p v-else class="status-muted">{{ state.activeThread ? '当前连接尚未确认会话权限' : '开始会话后查看实际权限' }}</p>
        </section>
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.conversation-status {
  width: min(480px, calc(100vw - 28px));
  max-height: min(680px, calc(100dvh - 32px));
  margin: auto;
  padding: 0;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: 15px;
  background: var(--surface);
  color: var(--text);
  box-shadow: 0 20px 70px #0003;
}
.conversation-status::backdrop { background: var(--scrim); backdrop-filter: blur(3px); }
.status-header {
  position: sticky;
  top: 0;
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 20px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
}
.status-header h2 { margin: 0; font-size: 17px; font-weight: 600; }
.status-body { display: grid; gap: 14px; padding: 15px 20px 20px; font-size: 13px; line-height: 1.5; }
.status-section { border-top: 1px solid var(--border); padding-top: 13px; display: grid; gap: 7px; }
.status-section h3 { margin: 0; font-size: 14px; font-weight: 600; }
.status-rows { display: grid; gap: 4px; margin: 0; }
.status-rows > div { display: grid; grid-template-columns: minmax(75px, 29%) minmax(0, 1fr); gap: 8px; }
.status-rows dt, .status-muted { color: var(--muted); }
.status-rows dd, .status-muted { margin: 0; overflow-wrap: anywhere; }
.status-rows ul { margin: 0; padding: 0; list-style: none; }
.status-meter { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-variant-numeric: tabular-nums; }
.status-tokens { margin-top: 2px; }
.status-quota { display: grid; gap: 4px; }
progress { width: 100%; height: 7px; accent-color: var(--accent-text); }
@media (max-width: 760px) {
  .status-header { padding: 8px 14px; }
  .status-header .icon-button { min-width: 44px; min-height: 44px; }
  .status-body { padding: 12px 16px 16px; }
}
</style>
