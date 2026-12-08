<script setup lang="ts">
import { historyDisclosures } from "../lib/history-disclosures";
import { computed, ref, watch } from 'vue';
import ChatItem from './ChatItem.vue';
import Icon from './Icon.vue';
import { activityBatchSummary } from '../lib/activity-presentation';
import type { DisplayItem } from '../lib/events';

const props = defineProps<{ items: DisplayItem[]; hostId?: string; threadId?: string; cwd?: string; busy?: boolean; loadToolOutput?: (item: any) => Promise<string> }>();
const emit = defineEmits<{ openFile: [path: string, line?: number, endLine?: number]; error: [message: string] }>();
const disclosures = historyDisclosures();
const identity = props.items[0]?.id || '';
const expanded = ref(disclosures?.batches.has(identity) || false);
watch(() => props.busy, (busy, wasBusy) => {
  if (busy || wasBusy) {
    expanded.value = !!busy;
    // Live expansion ends with the turn. Do not restore it as a manually
    // expanded historical batch when its parent is opened again afterward.
    disclosures?.batches.delete(identity);
  }
}, { immediate: true, flush: 'sync' });
function toggle(event: Event) {
  const open = (event.currentTarget as HTMLDetailsElement).open;
  if (expanded.value === open) return;
  expanded.value = open;
  if (!props.busy) {
    if (open) disclosures?.batches.add(identity);
    else disclosures?.batches.delete(identity);
  }
}
const summary = computed(() => activityBatchSummary(props.items));
</script>

<template>
  <details class="activity-batch" :open="expanded" @toggle="toggle" :class="{ 'activity-batch-failed': summary.failed }">
    <summary class="activity-summary">
      <Icon :name="summary.running ? 'LoaderCircle' : 'ListChecks'" :size="16" :class="{ spin: summary.running }" />
      <span class="activity-batch-label">{{ summary.label }}</span>
      <span v-if="summary.status" class="activity-batch-status" aria-live="polite">{{ summary.status }}</span>
      <Icon name="ChevronDown" :size="13" />
    </summary>
    <div v-if="expanded" class="activity-batch-items">
      <ChatItem v-for="item in items" :key="item.id" :item="item" :host-id="hostId" :thread-id="threadId" :cwd="cwd" :busy="busy" :load-tool-output="loadToolOutput" collapse-tools @open-file="(path, line, endLine) => emit('openFile', path, line, endLine)" @error="emit('error', $event)" />
    </div>
  </details>
</template>

<style scoped>
.activity-batch { min-width: 0; color: var(--muted); }
.activity-batch > summary { display: flex; align-items: center; gap: 8px; list-style: none; cursor: pointer; font-size: 12px; line-height: 1.6; }
.activity-batch > summary::-webkit-details-marker { display: none; }
.activity-batch > summary > svg { flex-shrink: 0; }
.activity-batch > summary:hover { color: var(--text); }
.activity-batch-label { min-width: 0; overflow-wrap: anywhere; }
.activity-batch-status { margin-left: auto; font-size: 10px; white-space: nowrap; }
.activity-batch-failed .activity-batch-status { color: var(--red); }
.activity-batch > summary > svg:last-child { transition: transform .15s; }
.activity-batch[open] > summary > svg:last-child { transform: rotate(180deg); }
.activity-batch-items { min-width: 0; margin-inline-start: 24px; }
@media (max-width: 760px) {
  .activity-batch > summary { flex-wrap: wrap; row-gap: 0; }
  .activity-batch-label { flex: 1; }
  .activity-batch-status { order: 1; flex-basis: calc(100% - 24px); margin-left: 24px; }
  .activity-batch-items { margin-inline-start: 12px; }
}
</style>
