<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onBeforeUnmount,
  onMounted,
  provide,
  ref,
  shallowRef,
  watch,
} from "vue";
import { useCodex } from "./lib/useCodex";
import { isAbsoluteHostPath } from '../shared/host-path';
import { browserStorage } from "./lib/browser-storage";
import { useSubagentPrefetch } from "./lib/subagent-prefetch";
import { useSideChat } from "./lib/side-chat";
import { useMobilePanelBack } from "./lib/mobile-panel-back";
import { ReadingPositions, isReadingPosition, type ReadingPosition } from "./lib/reading-positions";
import { privateState } from "./lib/private-state";
import { captureConversationReading, nearConversationBottom, restoreConversationReading } from './lib/conversation-reading';
import { normalizeConversationSelection, type ConversationSelectionSource } from "./lib/conversation-selection";
import { bookmarkTextRange, matchesBookmark, threadBookmarkActionsKey, useConversationBookmarks, type ThreadBookmarkTarget } from './lib/conversation-bookmarks';
import { bookmarkProjectDetails } from './lib/bookmark-project';
import type { ConversationBookmark, ConversationBookmarkInput } from '../shared/bookmarks';
import Icon from "./components/Icon.vue";
import CommandLogo from "./components/CommandLogo.vue";
import ConversationOutput from "./components/ConversationOutput.vue";
import ConversationSelectionToolbar from "./components/ConversationSelectionToolbar.vue";
import SideChatPanel from "./components/SideChatPanel.vue";
import ConversationImageViewer from "./components/ConversationImageViewer.vue";
import { provideConversationImageViewer } from "./lib/conversation-image-viewer";
import ApprovalCard from "./components/ApprovalCard.vue";
import Composer from "./components/Composer.vue";
const ConversationStatus = defineAsyncComponent(() => import("./components/ConversationStatus.vue"));
type WorkspaceComponent = typeof import('./components/WorkspacePanel.vue')['default'];
const WorkspacePanel = shallowRef<WorkspaceComponent>();
async function loadWorkspacePanel() {
  try { if (!WorkspacePanel.value) WorkspacePanel.value = (await import('./components/WorkspacePanel.vue')).default; }
  catch { showError('工作区加载失败，请重试'); }
  await nextTick();
}
import ReviewPanel from "./components/ReviewPanel.vue";
import ResizableWorkspace from "./components/ResizableWorkspace.vue";
import ResizableSidebar from "./components/ResizableSidebar.vue";
const SettingsPanel = defineAsyncComponent(() => import('./components/SettingsPanel.vue'));
const AutomationsPanel = defineAsyncComponent(() => import('./components/AutomationsPanel.vue'));
const ResourcePanel = defineAsyncComponent(() => import('./components/ResourcePanel.vue'));
import ConversationNav from "./components/ConversationNav.vue";
import ChatTabs from './components/ChatTabs.vue';
import { createChatTabs, sameChatTab, type ChatTabTarget } from './lib/chat-tabs';
import ThreadCopyMenu from './components/ThreadCopyMenu.vue';
import ThreadProjectMoveDialog from './components/ThreadProjectMoveDialog.vue';
import AttachedThreadsPanel from './components/AttachedThreadsPanel.vue';
import ProjectDialog from "./components/ProjectDialog.vue";
import BookmarksPanel from './components/BookmarksPanel.vue';
import BookmarkNameDialog from './components/BookmarkNameDialog.vue';
import { isPinned, threadLabel } from "./lib/navigation";
import { matchesThreadTitle, searchableThreadTitle } from './lib/thread-title-search';
import { initializeDevicePush, onPushNavigate, pwaState, updatePwa, setPwaUpdateGuard, resumeDeferredPwaUpdate, cancelDeferredPwaUpdate } from "./lib/pwa";
import { pushTarget, pushTargetFromUrl, type PushTarget } from "./lib/push-navigation";

const api = useCodex();
const state = api.state;
const chatTabs = createChatTabs({ ready: () => api.privateSessionReady(), authentication: () => api.runtimeIdentity().authenticationGeneration });
const chatTabsView = ref<InstanceType<typeof ChatTabs>>();
const chatTabSaving = ref(false);
let chatTabPinOperation = 0;
const selectedChatTab = computed(() => state.activeThread ? { hostId: state.hostId, threadId: state.activeThread.id } : null);
const activeChatTabKey = computed(() => selectedChatTab.value ? JSON.stringify([selectedChatTab.value.hostId, selectedChatTab.value.threadId]) : null);
const chatTabPinned = computed(() => chatTabs.state.entries.find(tab => sameChatTab(tab, selectedChatTab.value))?.pinned === true);
const chatTabPreview = computed(() => sameChatTab(chatTabs.state.preview, selectedChatTab.value));
const chatTabsDisabled = computed(() => state.editingMessage || state.loading || chatTabSaving.value);
watch(() => [state.authenticated, state.authenticationGeneration], () => {
  ++chatTabPinOperation; chatTabSaving.value = false;
  if (state.authenticated) void chatTabs.load();
  else chatTabs.clear();
}, { immediate: true });
watch([() => state.authenticated, () => state.hostId, () => state.activeThread?.id, () => state.switchingHost], (_, previous) => {
  if (state.authenticated && state.activeThread) {
    const target = { hostId: state.hostId, threadId: state.activeThread.id,
      title: state.activeThread.name?.trim() || state.activeThread.preview?.trim() || undefined };
    // Sending a new draft creates a kept tab directly. Passing through the
    // preview slot first would discard the unrelated chat being previewed.
    if (!previous?.[2] && !state.loading && !state.selectingThread && !state.switchingHost) chatTabs.open(target);
    else chatTabs.preview(target);
  }
});
// Catalog pages are partial. Update known titles without treating missing rows
// as deletion or opening every background chat as a tab.
watch(() => api.navigationThreads().map(thread => ({ hostId: thread.hostId, threadId: thread.id,
  title: thread.name?.trim() || thread.preview?.trim() })), entries => {
  if (state.authenticated) for (const entry of entries) if (entry.title) chatTabs.rename(entry, entry.title);
});
watch(() => state.activeThread?.name?.trim() || state.activeThread?.preview?.trim(), title => {
  if (title && selectedChatTab.value && !state.switchingHost) chatTabs.rename(selectedChatTab.value, title);
});
watch(() => state.hosts.map(host => host.id), (hosts, previous) => {
  if (state.authenticated) for (const hostId of previous || []) if (!hosts.includes(hostId)) chatTabs.removeHost(hostId);
});
watch(() => [chatTabs.state.hydrated, state.authenticated, state.loading, state.connected,
  state.error, ...state.hosts.map(host => host.id)], () => {
  // Reconcile persisted host IDs only after bootstrap; an offline or failed
  // bootstrap must not erase fixed tabs from the previous app window.
  if (!chatTabs.state.hydrated || !state.authenticated || state.loading ||
      !state.connected && (state.hosts.length > 0 || !!state.error)) return;
  const hosts = new Set(state.hosts.map(host => host.id));
  for (const hostId of new Set(chatTabs.state.entries.map(tab => tab.hostId)))
    if (!hosts.has(hostId)) chatTabs.removeHost(hostId);
});
const stopChatTabEvents = api.subscribeProtocol((hostId, message) => {
  if (!state.authenticated) return;
  const params = message.params || {};
  if (typeof params.threadId !== 'string') return;
  if (message.method === 'bridge/thread/removed' || message.method === 'thread/deleted' ||
      message.method === 'bridge/thread/changed' && ['thread/archive', 'thread/delete'].includes(params.method))
    chatTabs.remove({ hostId, threadId: params.threadId });
  const title = message.method === 'thread/name/updated' ? params.threadName ?? params.name
    : message.method === 'bridge/thread/changed' && params.method === 'thread/name/set' ? params.request?.name : undefined;
  if (typeof title === 'string') chatTabs.rename({ hostId, threadId: params.threadId }, title);
});
const conversationImages = provideConversationImageViewer();
watch(() => [state.authenticated, state.hostId, state.activeThread?.id], () => conversationImages.close());
const bookmarks = useConversationBookmarks(api);
const bookmarkNaming = ref<{ mode: 'add' | 'rename'; input: ConversationBookmarkInput | ConversationBookmark; authentication: number; initialName: string } | null>(null);
const bookmarkSaving = ref(false), bookmarkError = ref('');
const threadBookmarkPending = ref(false);
provide(threadBookmarkActionsKey, {
  saved: isChatBookmarked,
  busy: () => threadBookmarkPending.value || bookmarkSaving.value || bookmarks.state.indexLoading || !!bookmarks.state.busyId,
  refresh: () => bookmarks.ensureIndex({ force: true }),
  toggle: toggleChatBookmark,
});
const conversationOutput = ref<InstanceType<typeof ConversationOutput>>();
let bookmarkNavigation = 0;
let bookmarkHighlightTimer: ReturnType<typeof setTimeout> | undefined;
const readingPositions = new ReadingPositions(() => api.privateSessionReady(), () => api.runtimeIdentity().authenticationGeneration);
let restoredScrollKey = '';
const initialConversationReading = ref<{ hostId: string; threadId: string; position: ReadingPosition } | null>(null);
function rememberedReading(hostId: string, id: string) {
  const key = `codex.scroll.${hostId}.${id}`;
  try {
    const value = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (isReadingPosition(value)) return value as ReadingPosition;
  } catch { /* Durable and in-memory positions remain available. */ }
  return readingPositions.peek(hostId, id);
}
function primeConversationReading(hostId: string, id: string) {
  const position = rememberedReading(hostId, id);
  initialConversationReading.value = position ? { hostId, threadId: id, position } : null;
}
function clearWindowReadingPositions() {
  restoredScrollKey = '';
  initialConversationReading.value = null;
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key?.startsWith('codex.scroll.')) sessionStorage.removeItem(key);
    }
  } catch { /* Window storage may be disabled. */ }
}
watch(() => state.authenticated, authenticated => { if (!authenticated) {
  clearWindowReadingPositions(); bookmarks.clear(); bookmarkNaming.value = null; bookmarkSaving.value = false;
  clearTimeout(bookmarkHighlightTimer); (globalThis.CSS as any)?.highlights?.delete('conversation-bookmark');
  ++bookmarkNavigation;
} });
watch(() => [state.authenticated, JSON.stringify(state.hosts.map(host => host.id))], () => {
  const changed = bookmarks.setHosts(state.authenticated ? state.hosts.map(host => host.id) : []);
  if (changed && state.authenticated && bookmarks.state.open) void bookmarks.refresh();
}, { immediate: true });
const sideChat = useSideChat(api, state);
const sideChatPanel = ref<InstanceType<typeof SideChatPanel>>();
useSubagentPrefetch(api, state);
const workspaceTmuxTarget = ref<{ hostId: string; sessionId: string; paneId?: string }>();
let pendingPushTarget: PushTarget | null = pushTargetFromUrl(new URL(location.href));
let openingPushTarget = false;
let stopPushNavigation: (() => void) | undefined;
let foregroundTimer: ReturnType<typeof setTimeout> | undefined;
const sidebarOpen = ref(false);
const sidebarCollapsed = ref(false);
const workspaceOpen = ref(false);
const workspaceMounted = ref(false);
type CenterFileTab = { path: string; title: string; dirty: boolean; saving: boolean };
type CenterFileTabTarget = CenterFileTab & { scope: string; hostId: string; projectPath: string; threadId?: string };
type FileWorkspaceState = { scope: string; hostId: string; projectPath: string; threadId?: string; ready: boolean; files: CenterFileTab[]; activePath: string };
const fileWorkspace = ref<FileWorkspaceState | null>(null);
const fileWorkspaceCatalog = ref(new Map<string, FileWorkspaceState>());
const selectedFilePath = ref<string | null>(null);
const centerFileVisible = computed(() => !!selectedFilePath.value && fileWorkspace.value?.scope === workspaceScope() &&
  fileWorkspace.value.files.some(file => file.path === selectedFilePath.value));
const centerFileTabs = computed(() => [...fileWorkspaceCatalog.value.values()].flatMap(workspace => workspace.files.map(file => ({
  ...file, scope: workspace.scope, hostId: workspace.hostId, projectPath: workspace.projectPath, threadId: workspace.threadId,
}))));
watch(workspaceOpen, open => { if (open) { workspaceMounted.value = true; void loadWorkspacePanel(); } }, { flush: 'sync' });
watch(() => [state.hostId, state.projectPath, state.authenticationGeneration], () => {
  selectedFilePath.value = null;
  fileWorkspace.value = fileWorkspaceCatalog.value.get(workspaceScope()) || null;
  clearWorkspaceReveal();
});
let fileCatalogGeneration = 0;
watch(() => [state.authenticated, state.authenticationGeneration], () => {
  const generation = ++fileCatalogGeneration;
  if (!state.authenticated) {
    workspaceOpen.value = false; workspaceMounted.value = false; selectedFilePath.value = null; fileWorkspace.value = null; fileWorkspaceCatalog.value = new Map();
    return;
  }
  fileWorkspaceCatalog.value = new Map();
  void (async () => {
    await api.privateSessionReady();
    const saved = await privateState.read<FileWorkspaceState[]>("file-workspace-tabs", "catalog");
    if (generation !== fileCatalogGeneration || !state.authenticated || !Array.isArray(saved)) return;
    const catalog = new Map(fileWorkspaceCatalog.value);
    for (const entry of saved) {
      if (!entry || entry.scope !== `${entry.hostId}\0${entry.projectPath}` || !Array.isArray(entry.files)) continue;
      if (!catalog.has(entry.scope)) catalog.set(entry.scope, { ...entry, ready: true,
        files: entry.files.filter(file => typeof file?.path === 'string' && typeof file.title === 'string')
          .map(file => ({ ...file, saving: false })),
      });
    }
    fileWorkspaceCatalog.value = catalog;
  })().catch(() => { /* Current workspace tabs remain usable without the catalog. */ });
});
const composer = ref<InstanceType<typeof Composer>>();
const statusOpen = ref(false);
watch(() => [state.authenticationGeneration, state.hostId, state.activeThread?.id], () => { statusOpen.value = false; });
const movingProject = ref<{ thread: any; hostId: string } | null>(null);
const attachedThreads = ref<{ thread: any; hostId: string } | null>(null);
watch(() => [state.authenticationGeneration, state.hostId, state.activeThread?.id], () => { attachedThreads.value = null; });
watch(() => state.authenticated, authenticated => { if (!authenticated) movingProject.value = null; });
const settingsOpen = ref(false);
const settingsPanel = ref<InstanceType<typeof SettingsPanel>>();
useMobilePanelBack(() => state.authenticated, [
  { id: 'sidebar', visible: () => sidebarOpen.value, close: () => { sidebarOpen.value = false; } },
  { id: 'center-file', visible: () => centerFileVisible.value, close: () => { void showCenterChat(); } },
  { id: 'workspace', visible: () => workspaceOpen.value && !sideChat.state.open, close: () => { workspaceOpen.value = false; } },
  // Back hides the side chat so its question and running answer remain intact.
  { id: 'side-chat', visible: () => sideChat.state.open, close: () => sideChat.hide() },
  { id: 'side-chat-close', visible: () => !!sideChatPanel.value?.confirmingClose, close: () => sideChatPanel.value?.closeConfirmation() },
  { id: 'bookmarks', visible: () => bookmarks.state.open, close: () => bookmarks.close() },
  { id: 'bookmark-name', visible: () => !!bookmarkNaming.value, close: () => { bookmarkNaming.value = null; } },
  { id: 'image-preview', visible: () => !!conversationImages.image.value, close: () => conversationImages.close() },
  { id: 'settings', visible: () => settingsOpen.value, close: closeSettings },
  { id: 'conversation-status', visible: () => statusOpen.value, close: () => { statusOpen.value = false; } },
  { id: 'context-usage', visible: () => !!composer.value?.contextMenuOpen, close: () => composer.value?.closeContextMenu(true) },
]);
const workspaceTab = ref("files");
const workspacePath = ref("");
const workspaceLine = ref<number>();
const workspaceEndLine = ref<number>();
const workspacePathScope = ref("");
const workspaceScope = () => `${state.hostId}\0${state.projectPath}`;
const scopedWorkspacePath = computed(() => workspacePathScope.value === workspaceScope() ? workspacePath.value : "");
const workspace = ref<InstanceType<WorkspaceComponent>>();
function clearWorkspaceReveal() {
  workspacePath.value = "";
  workspaceLine.value = undefined;
  workspaceEndLine.value = undefined;
  workspacePathScope.value = "";
}
const scroll = ref<HTMLElement>();
const showScrollBottom = ref(false);
const followLatest = ref(true);
let lastScrollHeight = 0;
let programmaticScrollTop: number | undefined;
let scrollLayoutFrame = 0;
let readingTouchStart: { x: number; y: number } | undefined;
const resourcesOpen = ref(false);
const automationsOpen = ref(false);
const reviewOpen = ref(false);
const settingsTab = ref("general");
const paletteOpen = ref(false);
const paletteQuery = ref("");
const paletteThreads = ref<any[]>([]);
const paletteSearching = ref(false);
let paletteSearchTimer: ReturnType<typeof setTimeout> | undefined;
let paletteSearchGeneration = 0;
const paletteInput = ref<HTMLInputElement>();
const paletteSelected = ref(0);
const searchOpen = ref(false);
const threadSearch = ref("");
const threadMenu = ref(false);
const threadMenuButton = ref<HTMLButtonElement>();
const threadMenuPanel = ref<HTMLElement>();
const threadMenuPosition = ref({ left: '8px', top: '42px', right: 'auto' });
function placeThreadMenu() {
  const anchor = threadMenuButton.value?.getBoundingClientRect();
  if (!anchor) return;
  const width = Math.min(228, window.innerWidth - 16);
  threadMenuPosition.value = { left: `${Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8))}px`,
    top: `${anchor.bottom + 6}px`, right: 'auto' };
}
function toggleThreadMenu() {
  placeThreadMenu();
  threadMenu.value = !threadMenu.value;
}
function threadMenuKeys(event: KeyboardEvent) {
  const buttons = [...threadMenuPanel.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') || []];
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || !buttons.length) return;
  event.preventDefault();
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
    : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
  buttons[next]?.focus({ preventScroll: true });
}
function dismissThreadMenu(event: Event) {
  if (!threadMenu.value || chatTabSaving.value) return;
  const target = event.target as Node | null;
  if (!target || threadMenuButton.value?.contains(target) || threadMenuPanel.value?.contains(target)) return;
  threadMenu.value = false;
}
function closeThreadMenuOnLayout(event: Event) {
  if (chatTabSaving.value && event.type === 'scroll') return;
  if (event.type === 'scroll' && !(event.target instanceof HTMLElement && event.target.classList.contains('chat-tabs-scroll'))) return;
  threadMenu.value = false;
}
// Compare scalar identities: replacing a thread snapshot with the same ID
// (for example on completion) must not dismiss its menu or reopen its tab.
watch([() => state.hostId, () => state.activeThread?.id], () => { threadMenu.value = false; });
watch([() => state.selectingThread, () => state.switchingHost], ([selecting, switching]) => {
  if (selecting || switching) threadMenu.value = false;
});
watch(threadMenu, open => {
  if (open && state.authenticated) {
    void bookmarks.ensureIndex({ force: true });
    void nextTick(() => {
      if (threadMenu.value) threadMenuPanel.value?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
    });
  }
});
const renameOpen = ref(false);
const renameValue = ref("");
const editingProject = ref<any>(null);
const renameInput = ref<HTMLInputElement>();
const loginPassword = ref("");
const loginBusy = ref(false);
const actionPending = ref(false);
const actionBusy = computed(() => actionPending.value || state.editingMessage);
const messageEditOpen = ref(false);
const updateCanReload = computed(() => !(
  state.busy || state.compacting || state.fileOperationsPending || actionBusy.value || state.loading ||
  state.selectingThread || state.switchingHost || state.changingContext ||
  state.modeBusy || state.modelSettingsBusy || chatTabSaving.value || bookmarkSaving.value || !!bookmarkNaming.value || !!bookmarks.state.busyId ||
  messageEditOpen.value || composer.value?.working || workspace.value?.working || settingsPanel.value?.working ||
  sideChat.state.busy || sideChat.state.loading || sideChat.state.saving
));
setPwaUpdateGuard(() => updateCanReload.value);
watch(updateCanReload, ready => { if (ready) void resumeDeferredPwaUpdate(); });
let navigationSelection = 0;
let activeActionCount = 0;
const theme = ref(browserStorage.local.getItem("codex.theme") || "system");
const prefersDark = window.matchMedia("(prefers-color-scheme: dark)");
function updateViewport() {
  const viewport = window.visualViewport;
  if (viewport && viewport.width <= 760 && viewport.scale === 1)
    document.documentElement.style.setProperty(
      "--app-height",
      `${viewport.height}px`,
    );
  else document.documentElement.style.removeProperty("--app-height");
}
const currentHost = computed(() =>
  state.hosts.find((host: any) => host.id === state.hostId),
);
const currentProject = computed(() =>
  state.noProject ? undefined : state.projects.find(
    (project: any) =>
      (!project.hostId || project.hostId === state.hostId) &&
      (state.activeThread?.projectId
        ? api.threadMatchesProject(state.activeThread, project)
        : [project.path, ...(project.rootPaths || [])].includes(state.projectPath)),
  ),
);
const projectName = computed(
  () =>
    state.noProject ? "聊天" : currentProject.value?.name ||
    state.projectPath.split("/").filter(Boolean).pop() ||
    "选择项目",
);
const threadTitle = computed(() => threadLabel(state.activeThread,
  chatTabs.state.entries.find(tab => sameChatTab(tab, selectedChatTab.value))?.title ||
  (chatTabPreview.value ? chatTabs.state.preview?.title : '') || '新对话', 70));
const visibleThreads = computed(() =>
  state.threads.filter(
    (thread: any) =>
      !threadSearch.value ||
      `${thread.name || ""} ${thread.preview || ""} ${thread.cwd || ""}`
        .toLowerCase()
        .includes(threadSearch.value.toLowerCase()),
  ),
);
const hostProjects = computed(() =>
  state.projects.filter(
    (project: any) => !project.hostId || project.hostId === state.hostId,
  ),
);
// Legacy native questions keep their form and request; only the banner is hidden.
const dismissedLegacyChoices = ref(new Set<string>());
function legacyChoiceKey(request: any) {
  return JSON.stringify([state.hostId, api.runtimeIdentity().engineId, request.id, request.method, request.params]);
}
function visibleRequestNotice(request: any) {
  return !request.method?.includes('requestUserInput') || !dismissedLegacyChoices.value.has(legacyChoiceKey(request));
}
watch(() => state.authenticated, () => { dismissedLegacyChoices.value = new Set(); });
const activeRequests = computed(() =>
  state.pendingRequests.filter(
    (request: any) =>
      !(request.params?.threadId || request.params?.conversationId) ||
      (request.params.threadId || request.params.conversationId) === state.activeThread?.id,
  ),
);
const otherRequests = computed(() =>
  state.pendingRequests.filter(
    (request: any) =>
      visibleRequestNotice(request) && (request.params?.threadId || request.params?.conversationId) &&
      (request.params.threadId || request.params.conversationId) !== state.activeThread?.id &&
      (request.params.threadId || request.params.conversationId) !== sideChat.state.threadId,
  ),
);
const choiceRequests = computed(() => state.pendingRequests.filter((request: any) => request.method?.includes('requestUserInput') && visibleRequestNotice(request)));
const activeChoices = computed(() => activeRequests.value.filter((request: any) => request.method?.includes('requestUserInput') && visibleRequestNotice(request)));
const asyncChoices = computed(() => api.pendingAsyncQuestionNotices());
const activeAsyncChoices = computed(() => asyncChoices.value.filter(question =>
  question.hostId === state.hostId && question.threadId === state.activeThread?.id));
const otherAsyncChoices = computed(() => asyncChoices.value.filter(question =>
  question.hostId === state.hostId && question.threadId !== state.activeThread?.id && question.threadId !== sideChat.state.threadId));
const activeChoiceCount = computed(() => activeChoices.value.length + activeAsyncChoices.value.length);
const otherRequestCount = computed(() => otherRequests.value.length + otherAsyncChoices.value.length);
const nextOtherRequestThread = computed(() => otherRequests.value[0]?.params?.threadId || otherRequests.value[0]?.params?.conversationId || otherAsyncChoices.value[0]?.threadId);
const asyncQuestionsDisabled = computed(() => actionBusy.value || state.loading || state.compacting || state.modeBusy || !state.online || !state.connected ||
  state.selectingThread || state.switchingHost || state.changingContext || state.runtimePaused || state.threadReleased ||
  !!state.threadConflict || !state.activeThread || !state.threadReady);
async function dismissChoiceReminder() {
  const authentication = api.runtimeIdentity().authenticationGeneration;
  const legacyKeys = activeChoices.value.map(legacyChoiceKey);
  const questions = [...activeAsyncChoices.value];
  try {
    await api.dismissAsyncQuestionNotices(questions);
    if (authentication !== api.runtimeIdentity().authenticationGeneration) return;
    dismissedLegacyChoices.value = new Set([...dismissedLegacyChoices.value, ...legacyKeys]);
  } catch (cause: any) { if (authentication === api.runtimeIdentity().authenticationGeneration) showError(cause.message || '关闭提醒失败，请重试'); }
}
async function showChoices() {
  const question = scroll.value?.querySelector<HTMLElement>('.question-card, .async-question-card[data-question-pending="true"]');
  const itemId = question?.dataset.asyncQuestionId;
  const item = itemId && state.items.find(item => item.id === itemId);
  followLatest.value = false;
  if (conversationOutput.value?.isVirtual && item && item.turnId) {
    // Native smooth scrolling has a stale target while newly visible virtual
    // rows are being measured. Let the virtualizer resolve its stable key.
    await conversationOutput.value.revealItem(item.id, item.turnId);
  } else question?.scrollIntoView({ block: 'start', behavior: 'smooth' });
}
watch(() => [state.authenticated, choiceRequests.value.length, asyncChoices.value.length, threadTitle.value], () => {
  const count = choiceRequests.value.length + asyncChoices.value.length;
  const reminder = count ? `（${count} 待选择）` : '';
  document.title = state.authenticated ? `${reminder}${threadTitle.value} · Codex Web` : 'Codex Web';
}, { immediate: true });
const welcome = computed(() => !state.activeThread && !state.items.length && !state.selectingThread && !state.switchingHost);
const connectionBannerVisible = ref(false);
let connectionBannerTimer: ReturnType<typeof setTimeout> | undefined;
watch(() => [state.hostId, state.hosts.length, state.connected, state.online, state.error, state.runtimePaused, state.switchingHost], () => {
  clearTimeout(connectionBannerTimer);
  connectionBannerVisible.value = false;
  if (!state.hosts.length || state.connected || !state.online || state.error || state.runtimePaused) return;
  if (!state.switchingHost) { connectionBannerVisible.value = true; return; }
  // A quick first handshake need not insert and remove an extra row. Real
  // outages remain visible, while sending still waits for writer readiness.
  connectionBannerTimer = setTimeout(() => { connectionBannerVisible.value = true; }, 250);
}, { immediate: true, flush: 'sync' });
const editDisabled = computed(() =>
  actionBusy.value || state.busy || state.compacting || state.loading || !state.online ||
  state.selectingThread || state.switchingHost || state.changingContext ||
  state.runtimePaused || state.threadReleased || (state.activeThread && !state.threadReady && !api.canRetryMessageEdit()),
);
const forkActionsDisabled = computed(() =>
  !state.activeThread || actionBusy.value || !state.connected || !state.online ||
  !state.threadReady || state.runtimePaused || state.threadReleased || state.selectingThread || state.switchingHost,
);
const threadActionsDisabled = computed(() => forkActionsDisabled.value || state.busy || state.compacting);
const editableItemId = computed(() => {
  if (editDisabled.value) return undefined;
  const item = state.items.filter((item) => item.type === 'userMessage').at(-1);
  return item && api.canEditMessage(item.id) ? item.id : undefined;
});
const paletteActions = [
  { id: "bookmarks", name: "收藏对话", detail: "按项目查看收藏", icon: "Bookmark" },
  { id: "presets", name: "提示词预设", detail: "/presets · 10 个编号槽位", icon: "ListChecks" },
  {
    id: "new",
    name: "新建对话",
    detail: "⌘ / Ctrl + Shift + O",
    icon: "SquarePen",
  },
  { id: "compact", name: "压缩上下文", detail: "/compact", icon: "RefreshCw" },
  { id: "status", name: "会话状态", detail: "/status", icon: "ListChecks" },
  { id: "fork", name: "创建对话分支", detail: "/fork", icon: "GitBranch" },
  {
    id: "terminal",
    name: "打开终端",
    detail: "⌘ / Ctrl + J",
    icon: "Terminal",
  },
  {
    id: "git",
    name: "Git 与工作树",
    detail: "分支 · 提交 · Worktree",
    icon: "GitBranch",
  },
  { id: "files", name: "浏览项目文件", detail: "工作区", icon: "Folder" },
  { id: "side-chat", name: "新建侧边聊天", detail: "当前对话上下文", icon: "MessagesSquare" },
  { id: "agents", name: "查看子智能体", detail: "状态与对话", icon: "Bot" },
  { id: "preview", name: "打开预览", detail: "工作区", icon: "Eye" },
  {
    id: "review",
    name: "审查代码变更",
    detail: "/review",
    icon: "GitCompareArrows",
  },
  {
    id: "settings",
    name: "设置",
    detail: "配置 · SSH · 账户",
    icon: "Settings2",
  },
];
const paletteResults = computed(() => {
  const q = paletteQuery.value.trim().toLowerCase();
  const actions: any[] = paletteActions
    .filter(
      (action) => !q || `${action.name} ${action.id}`.toLowerCase().includes(q),
    )
    .map((action) => ({ ...action, kind: "action" }));
  const known = new Map<string, any>();
  for (const thread of [...paletteThreads.value, ...api.navigationThreads()])
    known.set(`${thread.hostId}:${thread.id}`, thread);
  const threads = [...known.values()]
    .filter((thread: any) => !q || matchesThreadTitle(thread, q))
    .slice(0, q ? 12 : 5)
    .map((thread: any) => ({
      id: thread.id,
      hostId: thread.hostId,
      name: searchableThreadTitle(thread),
      detail:
        state.hosts.find((host) => host.id === thread.hostId)?.name || "对话",
      icon: "Command",
      kind: "thread",
    }));
  const saved = q ? bookmarks.state.allEntries.filter(entry => matchesBookmark(entry, q)).slice(0, 12)
    .map(entry => {
      const project = bookmarkProjectDetails(entry, state.projects, state.hosts);
      return { id: entry.id, hostId: entry.hostId, name: entry.name,
        detail: `${entry.kind === 'thread' ? '收藏聊天' : '收藏内容'} · ${project.projectName} · ${project.hostName}`,
        icon: entry.kind === 'thread' ? 'MessagesSquare' : 'Quote', kind: 'bookmark', bookmark: entry };
    }) : [];
  return [...actions, ...saved, ...threads];
});
watch(() => [paletteOpen.value, paletteQuery.value, state.authenticated, state.hosts.map(host => host.id).join(','), api.titleSearchVersion()], () => {
  const generation = ++paletteSearchGeneration;
  clearTimeout(paletteSearchTimer);
  paletteThreads.value = []; paletteSearching.value = false;
  const query = paletteQuery.value.trim();
  if (!paletteOpen.value || !state.authenticated || !query) return;
  void bookmarks.ensureIndex();
  paletteSearching.value = true;
  paletteSearchTimer = setTimeout(async () => {
    try {
      const result = await api.queryNavigationThreads(query);
      if (generation === paletteSearchGeneration) paletteThreads.value = result.data;
    } catch { /* Loaded titles remain usable while a host is unavailable. */ }
    finally { if (generation === paletteSearchGeneration) paletteSearching.value = false; }
  }, 220);
});
function displayTime(value: number | string) {
  if (!value) return "";
  const date = new Date(
    typeof value === "number" ? (value < 1e12 ? value * 1000 : value) : value,
  );
  const age = Date.now() - date.getTime();
  if (age < 60000) return "刚刚";
  if (age < 3600000) return `${Math.floor(age / 60000)}分`;
  if (age < 86400000) return `${Math.floor(age / 3600000)}时`;
  if (age < 604800000) return `${Math.floor(age / 86400000)}天`;
  return date.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}
function showError(message: string) {
  state.error = message;
}
async function action(fn: () => any) {
  if (state.editingMessage) return;
  ++activeActionCount;
  actionPending.value = true;
  try {
    return await fn();
  } catch (cause: any) {
    showError(cause.message || "操作失败");
  } finally {
    actionPending.value = --activeActionCount > 0;
  }
}
function saveScroll() {
  // Cached history paints before native hydration finishes. Its initial layout
  // must not replace the reading position saved by the previous app window.
  if (centerFileVisible.value || state.loading || state.selectingThread || (state.activeThread && !state.threadReady)) return;
  if (!state.authenticated || !scroll.value || !state.activeThread?.id) return;
  const key = `codex.scroll.${state.hostId}.${state.activeThread.id}`;
  if (key !== restoredScrollKey) return;
  const position = captureConversationReading(scroll.value, followLatest.value || nearConversationBottom(scroll.value));
  try { sessionStorage.setItem(key, JSON.stringify(position)); } catch { /* Durable storage can still retain the position. */ }
  readingPositions.remember(state.hostId, state.activeThread.id, position);
}
async function restoreScroll(id: string, generation = navigationSelection) {
  const hostId = state.hostId, authentication = api.runtimeIdentity().authenticationGeneration;
  const key = `codex.scroll.${hostId}.${id}`;
  const current = () => !centerFileVisible.value && generation === navigationSelection && hostId === state.hostId &&
    id === state.activeThread?.id && authentication === api.runtimeIdentity().authenticationGeneration;
  let position = rememberedReading(hostId, id);
  position ??= await readingPositions.read(hostId, id);
  if (!current()) return;
  if (position) initialConversationReading.value = { hostId, threadId: id, position };
  restoredScrollKey = key;
  followLatest.value = !position || position.bottom;
  lastScrollHeight = scroll.value?.scrollHeight || 0;
  if (position && !position.bottom && scroll.value) {
    if (conversationOutput.value?.isVirtual) await conversationOutput.value.restoreReading(position);
    else restoreConversationReading(scroll.value, position);
    if (!current() || !scroll.value) return;
    programmaticScrollTop = scroll.value.scrollTop;
    showScrollBottom.value = !nearConversationBottom(scroll.value);
  } else scrollBottom();
  queueReadingLayout();
}
async function selectThread(
  selection: string | { id: string; hostId: string },
) {
  if (state.editingMessage) return false;
  await showCenterChat();
  threadMenu.value = false;
  const id = typeof selection === "string" ? selection : selection.id;
  const hostId =
    typeof selection === "string" ? state.hostId : selection.hostId;
  sidebarOpen.value = false;
  if (hostId === state.hostId && id === state.activeThread?.id && state.threadReady && !state.threadConflict) return true;
  primeConversationReading(hostId, id);
  const generation = ++navigationSelection;
  saveScroll();
  showScrollBottom.value = true;
  await action(async () => {
    try {
      if (hostId !== state.hostId || state.switchingHost || !state.connected)
        await api.setHost(hostId, { threadId: id });
      else await api.selectThread(id);
    } catch (error) {
      if (generation === navigationSelection) throw error;
    }
  });
  if (generation !== navigationSelection) return false;
  await nextTick();
  await restoreScroll(id, generation);
  return generation === navigationSelection && hostId === state.hostId &&
    id === state.activeThread?.id && state.threadReady && !state.threadConflict;
}
async function showCenterChat(cancelPending = true) {
  if (cancelPending) {
    clearWorkspaceReveal();
    workspace.value?.cancelFileOpen();
  }
  const wasFile = selectedFilePath.value !== null;
  selectedFilePath.value = null;
  await nextTick();
  if (wasFile && state.activeThread?.id) await restoreScroll(state.activeThread.id);
}
function updateFileWorkspace(value: FileWorkspaceState) {
  if (value.scope !== `${value.hostId}\0${value.projectPath}` || !state.authenticated) return;
  // WorkspacePanel emits a not-ready snapshot while restoring the scoped
  // editor state. Keep the last known tab list until that read completes.
  if (!value.ready) return;
  const catalog = new Map(fileWorkspaceCatalog.value);
  const threadId = value.hostId === state.hostId && state.activeThread?.cwd === value.projectPath ? state.activeThread.id : catalog.get(value.scope)?.threadId;
  catalog.set(value.scope, { ...value, threadId, files: value.files.map(file => ({ ...file })) });
  fileWorkspaceCatalog.value = catalog;
  void privateState.write("file-workspace-tabs", "catalog", [...catalog.values()].map(({ ready: _ready, ...entry }) => entry)).catch(() => {});
  if (value.scope !== workspaceScope() || value.hostId !== state.hostId) return;
  fileWorkspace.value = value;
  if (selectedFilePath.value && !value.files.some(file => file.path === selectedFilePath.value)) {
    if (value.activePath && value.files.some(file => file.path === value.activePath)) selectedFilePath.value = value.activePath;
    else void showCenterChat(false);
  }
  else if (selectedFilePath.value && !value.activePath) void showCenterChat(false);
}
function previewCenterFile(value: { path: string; hostId: string; projectPath: string }) {
  if (!state.authenticated || value.hostId !== state.hostId || value.projectPath !== state.projectPath) return;
  // A clicked file link is a one-time navigation request. Restoring this host's
  // file tabs later must not replay it and replace the selected conversation.
  clearWorkspaceReveal();
  if (!centerFileVisible.value) saveScroll();
  selectedFilePath.value = value.path;
  threadMenu.value = false;
  sidebarOpen.value = false;
  if (window.matchMedia('(max-width: 760px)').matches) workspaceOpen.value = false;
}
let fileTabNavigation = 0;
async function selectFileTab(tab: CenterFileTabTarget) {
  if (chatTabsDisabled.value) return;
  const generation = ++fileTabNavigation;
  await showCenterChat();
  if (generation !== fileTabNavigation) return;
  if (tab.scope !== workspaceScope()) {
    if (!state.hosts.some(host => host.id === tab.hostId)) { showError('此文件所属的主机已移除'); return; }
    try {
      if (tab.threadId && !await selectThread({ hostId: tab.hostId, id: tab.threadId })) return;
      if (generation !== fileTabNavigation) return;
      if (state.hostId !== tab.hostId) await api.setHost(tab.hostId);
      if (generation !== fileTabNavigation || state.hostId !== tab.hostId) return;
      if (state.projectPath !== tab.projectPath)
        await api.setProject(tab.projectPath, !tab.projectPath);
    } catch (cause: any) {
      if (generation === fileTabNavigation) showError(cause.message || '切换文件工作区失败');
      return;
    }
    if (generation !== fileTabNavigation || workspaceScope() !== tab.scope) return;
  }
  sideChat.hide();
  workspaceMounted.value = true;
  workspaceTab.value = 'files';
  await loadWorkspacePanel();
  if (generation !== fileTabNavigation || !await workspace.value?.waitForScope(tab.scope)) return;
  if (generation !== fileTabNavigation || workspaceScope() !== tab.scope) return;
  await workspace.value?.activateFile(tab.path);
}
async function closeFileTab(tab: CenterFileTabTarget) {
  if (chatTabsDisabled.value) return;
  const authentication = api.runtimeIdentity().authenticationGeneration;
  // Reload restores the tab catalog before the workspace is first needed.
  // Mount it invisibly so closing still edits the actual scoped draft owner.
  workspaceMounted.value = true;
  await loadWorkspacePanel();
  const current = tab.scope === workspaceScope();
  if (current && !await workspace.value?.waitForScope(tab.scope)) return;
  if (!state.authenticated || authentication !== api.runtimeIdentity().authenticationGeneration || current && tab.scope !== workspaceScope()) return;
  let closed: boolean | undefined;
  try {
    closed = current ? await workspace.value?.closeEditor(tab.path) : await workspace.value?.closeEditorFromScope(tab.scope, tab.path);
  } catch (cause: any) {
    if (state.authenticated && authentication === api.runtimeIdentity().authenticationGeneration) showError(cause.message || '关闭文件标签失败');
    return;
  }
  if (closed !== true || !state.authenticated || authentication !== api.runtimeIdentity().authenticationGeneration) return;
  if (!current) {
    const catalog = new Map(fileWorkspaceCatalog.value), workspace = catalog.get(tab.scope);
    if (workspace) {
      const files = workspace.files.filter(file => file.path !== tab.path);
      catalog.set(tab.scope, { ...workspace, files, activePath: workspace.activePath === tab.path ? files.at(-1)?.path || '' : workspace.activePath });
      fileWorkspaceCatalog.value = catalog;
      void privateState.write("file-workspace-tabs", "catalog", [...catalog.values()].map(({ ready: _ready, ...entry }) => entry)).catch(() => {});
    }
  }
  await nextTick();
  chatTabsView.value?.focusSelected();
}
function filePreviewFailed(value: { hostId: string; projectPath: string }) {
  if (value.hostId !== state.hostId || value.projectPath !== state.projectPath) return;
  void showCenterChat();
  workspaceOpen.value = true;
  workspaceTab.value = 'files';
}
async function selectChatTab(tab: ChatTabTarget) {
  if (chatTabsDisabled.value) return;
  await showCenterChat();
  if (sameChatTab(tab, selectedChatTab.value)) return;
  await selectThread({ hostId: tab.hostId, id: tab.threadId });
}
async function keepChatTab(target: ChatTabTarget & { title?: string } | { hostId: string; id: string; title?: string }) {
  if (chatTabsDisabled.value || !state.authenticated) return;
  const threadId = 'threadId' in target ? target.threadId : target.id;
  const thread = api.navigationThreads().find(thread => thread.hostId === target.hostId && thread.id === threadId);
  const active = state.hostId === target.hostId && state.activeThread?.id === threadId ? state.activeThread : null;
  const preview = sameChatTab(chatTabs.state.preview, { hostId: target.hostId, threadId }) ? chatTabs.state.preview : null;
  chatTabs.open({ hostId: target.hostId, threadId,
    title: active?.name?.trim() || thread?.name?.trim() || target.title?.trim() || preview?.title || active?.preview?.trim() || thread?.preview?.trim() || undefined });
  threadMenu.value = false;
  await chatTabs.flush();
}
async function closeChatTab(tab: ChatTabTarget) {
  if (chatTabsDisabled.value) return;
  threadMenu.value = false;
  const authentication = api.runtimeIdentity().authenticationGeneration;
  if (sameChatTab(tab, selectedChatTab.value)) {
    const entries = [...chatTabs.state.entries, ...(chatTabs.state.preview ? [chatTabs.state.preview] : [])],
      index = entries.findIndex(entry => sameChatTab(entry, tab));
    const next = entries[index + 1] || entries[index - 1];
    if (next) {
      if (!await selectThread({ hostId: next.hostId, id: next.threadId })) return;
    }
    else await newThread();
    // A failed navigation must leave the current tab available for retry.
    if (authentication !== api.runtimeIdentity().authenticationGeneration || sameChatTab(tab, selectedChatTab.value)) return;
  }
  chatTabs.remove(tab);
  await nextTick();
  chatTabsView.value?.focusSelected();
}
async function toggleChatTabPin() {
  if (chatTabsDisabled.value || !selectedChatTab.value) return;
  if (!chatTabs.togglePinned(selectedChatTab.value)) {
    showError('最多固定 23 个聊天标签，请先取消固定部分标签。'); return;
  }
  const operation = ++chatTabPinOperation;
  chatTabSaving.value = true;
  try {
    // A closed menu acknowledges the operation. Start the durable write now
    // rather than relying on the debounce timer or pagehide after a reload.
    await chatTabs.flush();
    if (operation !== chatTabPinOperation) return;
    threadMenu.value = false;
    chatTabSaving.value = false;
    await nextTick();
    chatTabsView.value?.focusSelected();
  } finally { if (operation === chatTabPinOperation) chatTabSaving.value = false; }
}
async function newThread() {
  if (state.editingMessage) return;
  await showCenterChat();
  ++navigationSelection;
  saveScroll();
  sidebarOpen.value = false;
  threadMenu.value = false;
  await action(() => api.newThread());
  await nextTick();
  if (!sideChat.state.open) composer.value?.focus();
}
async function forceEnterThread() {
  await api.takeoverThread(owner => window.confirm(
    `强制进入会终止当前占用此对话的 Codex 进程（PID ${owner.pid}），该进程占用的 ${owner.affectedThreadCount} 个会话都会结束，正在运行的任务将被中断。\n\n确认终止并进入此对话？`,
  ));
}
async function selectProject(project: any) {
  if (state.editingMessage) return;
  await showCenterChat();
  const generation = ++navigationSelection;
  const hostId = project.hostId || "local";
  saveScroll();
  sidebarOpen.value = false;
  await action(async () => {
    try {
      if (hostId !== state.hostId) {
        await api.setHost(hostId, { projectPath: project.path, noProject: false });
        return;
      }
      if (generation !== navigationSelection || hostId !== state.hostId) return;
      await api.setProject(project.path);
    } catch (error) {
      if (generation === navigationSelection) throw error;
    }
  });
}
async function chooseNewContext(hostId: string, path?: string | null) {
  if (state.activeThread || state.changingContext || state.switchingHost ||
      state.selectingThread || state.busy) return;
  const generation = ++navigationSelection;
  const draft = composer.value?.getDraft() || "";
  saveScroll();
  sidebarOpen.value = false;
  await action(async () => {
    try {
      const switching = api.chooseNewContext(hostId, path);
      // The API selects its destination synchronously, before loading the host.
      // Carry the unsent new-chat text now so later keystrokes stay on that
      // destination; an awaited restore would overwrite typing during loading.
      if (generation === navigationSelection && !state.activeThread && draft)
        composer.value?.setDraft(draft);
      await switching;
    } catch (error) {
      if (generation === navigationSelection) throw error;
    }
  });
  if (generation === navigationSelection && !state.activeThread && !sideChat.state.open) {
    await nextTick();
    composer.value?.focus();
  }
}
function closeSettings() {
  if (settingsPanel.value) settingsPanel.value.close();
  else settingsOpen.value = false;
}
function openWorkspace(tab = "files", path = "", { line, endLine, revealPanel = true }: {
  line?: number; endLine?: number; revealPanel?: boolean;
} = {}) {
  sideChat.hide();
  const targetScope = workspaceScope();
  const sameReveal = workspaceMounted.value && workspacePathScope.value === targetScope &&
    workspacePath.value === path && workspaceLine.value === line && workspaceEndLine.value === endLine;
  workspaceTab.value = tab;
  workspaceMounted.value = true;
  if (revealPanel && !workspaceOpen.value) workspaceOpen.value = true;
  else void loadWorkspacePanel();
  workspacePath.value = path;
  workspaceLine.value = line;
  workspaceEndLine.value = endLine;
  workspacePathScope.value = targetScope;
  if (path && sameReveal) void nextTick(() => {
    if (workspaceScope() === targetScope && workspacePath.value === path && workspaceLine.value === line &&
        workspaceEndLine.value === endLine) void workspace.value?.revealPath(path, line, endLine);
  });
  else if (!path) void nextTick(() => workspace.value?.setTab(tab));
}
async function openTmuxTarget(target: { hostId: string; sessionId: string; paneId?: string; threadId?: string }) {
  if (!state.authenticated || !state.hosts.some(host => host.id === target.hostId)) return;
  if (target.threadId) await selectThread({ id: target.threadId, hostId: target.hostId });
  else if (target.hostId !== state.hostId) await api.setHost(target.hostId);
  if (state.hostId !== target.hostId) return;
  resourcesOpen.value = false;
  workspaceTmuxTarget.value = { hostId: target.hostId, sessionId: target.sessionId, paneId: target.paneId };
  openWorkspace("tmux");
}
function toggleWorkspace() {
  if (sideChat.state.open) {
    sideChat.hide();
    workspaceOpen.value = true;
  } else workspaceOpen.value = !workspaceOpen.value;
}
function selectedSource(value: ConversationSelectionSource) {
  const source = normalizeConversationSelection(value);
  return state.authenticated && source?.hostId === state.hostId && source.threadId === state.activeThread?.id ? source : null;
}
function addToConversation(value: ConversationSelectionSource) {
  const source = selectedSource(value);
  if (!source) return;
  void showCenterChat().then(() => {
    if (selectedSource(source) && composer.value?.addContext(source)) api.toast('已添加到对话');
  });
}
function openSideChat() {
  try {
    sideChat.prepareConversation();
    void nextTick(() => sideChatPanel.value?.focusQuestion());
  } catch (cause: any) { showError(cause.message || '无法打开侧边聊天'); }
}
function askInSideChat(value: ConversationSelectionSource) {
  const source = selectedSource(value);
  if (!source) return;
  try {
    sideChat.prepare(source);
    void nextTick(() => sideChatPanel.value?.focusQuestion());
  } catch (error: any) { showError(error.message || '无法打开侧边聊天'); }
}
async function returnSideChatParent(hostId: string, id: string) {
  const source = sideChat.state.source;
  if (!source || source.hostId !== hostId || source.threadId !== id) return;
  const generation = navigationSelection + 1;
  await selectThread({ hostId, id });
  if (generation !== navigationSelection || sideChat.state.source !== source ||
      !state.authenticated || state.hostId !== hostId || state.activeThread?.id !== id) return;
  openSideChat();
}
async function openSideChatFile(path: string, line?: number, endLine?: number) {
  const source = sideChat.state.source;
  if (!source) return;
  if (source.hostId !== state.hostId) {
    await selectThread({ hostId: source.hostId, id: source.threadId });
    if (state.hostId !== source.hostId || state.activeThread?.id !== source.threadId) return;
  }
  openWorkspace('files', path, { line, endLine, revealPanel: false });
}
function bookmarkSelection(value: ConversationSelectionSource) {
  const source = selectedSource(value);
  if (!source?.itemId || !source.turnId || source.path) return;
  const projectPath = currentProject.value?.path || state.activeThread?.cwd || state.projectPath;
  if (!isAbsoluteHostPath(projectPath)) { showError('请先选择此会话所属的项目'); return; }
  bookmarkError.value = '';
  bookmarkNaming.value = { mode: 'add', authentication: api.runtimeIdentity().authenticationGeneration,
    initialName: source.text.split('\n').find(line => line.trim())?.trim().replace(/\s+/g, ' ').slice(0, 80) || '新收藏',
    input: { hostId: source.hostId, projectPath, name: '', source: {
      threadId: source.threadId, turnId: source.turnId, itemId: source.itemId, text: source.text, threadName: source.threadName || threadTitle.value,
    } } };
}
function isChatBookmarked(hostId: string, threadId: string) {
  return bookmarks.state.allEntries.some(entry => entry.kind === 'thread' && entry.hostId === hostId && entry.source.threadId === threadId);
}
async function toggleChatBookmark(thread: ThreadBookmarkTarget, hostId = state.hostId) {
  if (threadBookmarkPending.value || bookmarkSaving.value || bookmarks.state.busyId || !state.authenticated) return;
  threadMenu.value = false;
  const authentication = api.runtimeIdentity().authenticationGeneration;
  const target = { ...thread };
  threadBookmarkPending.value = true;
  try {
    await bookmarks.ensureIndex({ force: true });
    if (authentication !== api.runtimeIdentity().authenticationGeneration || !state.authenticated || !state.hosts.some(host => host.id === hostId)) return;
    if (bookmarks.state.indexError) throw new Error(bookmarks.state.indexError);
    const existing = bookmarks.state.allEntries.find(entry => entry.kind === 'thread' && entry.hostId === hostId && entry.source.threadId === target.id);
    if (existing) {
      await bookmarks.remove(existing, { throwOnError: true });
      if (authentication === api.runtimeIdentity().authenticationGeneration) api.toast('已取消收藏聊天');
      return;
    }
    const project = state.projects.find(project => (project.hostId || 'local') === hostId && api.threadMatchesProject(target, project));
    const projectPath = project?.path || target.cwd;
    if (!isAbsoluteHostPath(projectPath)) throw new Error('无法确定聊天所属目录，请同步对话后重试');
    const threadName = searchableThreadTitle(target).replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 1000) || '未命名对话';
    bookmarkError.value = '';
    bookmarkNaming.value = { mode: 'add', authentication, initialName: threadName.slice(0, 160),
      input: { kind: 'thread', hostId, projectPath, name: '', source: { threadId: target.id, threadName } } };
  } catch (error: any) {
    if (authentication === api.runtimeIdentity().authenticationGeneration) showError(error?.message || '无法收藏聊天，请重试');
  } finally { threadBookmarkPending.value = false; }
}
function renameBookmark(entry: ConversationBookmark) {
  bookmarkError.value = '';
  bookmarkNaming.value = { mode: 'rename', input: entry, initialName: entry.name, authentication: api.runtimeIdentity().authenticationGeneration };
}
async function saveBookmark(name: string) {
  const dialog = bookmarkNaming.value;
  if (!dialog || bookmarkSaving.value || dialog.authentication !== api.runtimeIdentity().authenticationGeneration) return;
  bookmarkSaving.value = true; bookmarkError.value = '';
  try {
    await bookmarks.save(dialog.input, name);
    if (bookmarkNaming.value === dialog && dialog.authentication === api.runtimeIdentity().authenticationGeneration) {
      bookmarkNaming.value = null; api.toast(dialog.mode === 'add' ? dialog.input.kind === 'thread' ? '已收藏聊天' : '已收藏此段对话' : '收藏名称已更新');
    }
  } catch (error: any) { if (bookmarkNaming.value === dialog) bookmarkError.value = error?.message || '保存收藏失败，请重试'; }
  finally { if (dialog.authentication === api.runtimeIdentity().authenticationGeneration) bookmarkSaving.value = false; }
}
async function openBookmark(entry: ConversationBookmark) {
  if (actionBusy.value || bookmarks.state.busyId) return;
  const operation = ++bookmarkNavigation, authentication = api.runtimeIdentity().authenticationGeneration;
  bookmarks.state.busyId = entry.id; bookmarks.state.error = '';
  const same = state.hostId === entry.hostId && state.activeThread?.id === entry.source.threadId && state.threadReady && state.connected;
  const generation = navigationSelection + (same ? 0 : 1);
  try {
    if (!same) await selectThread({ id: entry.source.threadId, hostId: entry.hostId });
    const current = () => operation === bookmarkNavigation && authentication === api.runtimeIdentity().authenticationGeneration &&
      generation === navigationSelection && state.hostId === entry.hostId && state.activeThread?.id === entry.source.threadId;
    if (!current()) return;
    if (entry.kind === 'thread') { bookmarks.close(); sidebarOpen.value = false; return; }
    pauseFollowing();
    showScrollBottom.value = true;
    await api.revealBookmarkSource(entry.source);
    if (!current()) return;
    await conversationOutput.value?.revealItem(entry.source.itemId, entry.source.turnId);
    await nextTick();
    if (!current()) return;
    const body = [...(scroll.value?.querySelectorAll<HTMLElement>('[data-selection-item-id]') || [])]
      .find(element => element.dataset.selectionItemId === entry.source.itemId && element.dataset.selectionTurnId === entry.source.turnId);
    if (!body) throw new Error('已打开会话，但未能显示收藏的原消息，请同步后重试');
    bookmarks.close(); sidebarOpen.value = false;
    const range = bookmarkTextRange(body, entry.source.text);
    const highlightApi = (CSS as any).highlights, HighlightType = (window as any).Highlight;
    clearTimeout(bookmarkHighlightTimer);
    highlightApi?.delete('conversation-bookmark');
    if (range && highlightApi && HighlightType) {
      highlightApi.set('conversation-bookmark', new HighlightType(range));
      bookmarkHighlightTimer = setTimeout(() => highlightApi.delete('conversation-bookmark'), 8000);
    }
    body.classList.add('bookmark-location');
    setTimeout(() => body.classList.remove('bookmark-location'), 8000);
    body.scrollIntoView({ block: 'center', behavior: 'instant' });
    onScroll();
    if (!range) api.toast('已定位原消息；原文已变化，收藏内容仍保留');
  } catch (error: any) { if (operation === bookmarkNavigation && authentication === api.runtimeIdentity().authenticationGeneration) bookmarks.state.error = error?.message || '无法定位收藏，请重试'; }
  finally { if (operation === bookmarkNavigation && authentication === api.runtimeIdentity().authenticationGeneration) bookmarks.state.busyId = ''; }
}
async function projectAction({
  action: command,
  project,
}: {
  action: string;
  project: any;
}) {
  if (command === 'bookmarks') {
    sidebarOpen.value = false;
    void bookmarks.open({ hostId: project.hostId || 'local', projectPath: project.path }, project.name || project.path);
  } else if (command === "edit") {
    sidebarOpen.value = false;
    editingProject.value = project;
  } else if (command === "files") {
    await selectProject(project);
    if (
      state.hostId === (project.hostId || "local") &&
      state.projectPath === project.path &&
      !state.switchingHost
    )
      openWorkspace("files", project.path);
  } else if (command === "remove") {
    if (
      window.confirm(
        `从侧栏移除“${project.name}”？项目文件和对话会保留，可重新添加目录。`,
      )
    )
      await action(() => api.removeProject(project));
  } else if (command === "archive") {
    if (
      window.confirm(
        `归档“${project.name}”的所有对话？包括其他工作目录中的对话，可在已归档对话中恢复。`,
      )
    )
      await action(() => api.archiveProject(project));
  }
}
function openSettings(tab = "general") {
  automationsOpen.value = false;
  resourcesOpen.value = false;
  settingsTab.value = tab;
  settingsOpen.value = true;
  threadMenu.value = false;
  sidebarOpen.value = false;
}
function openResources() {
  automationsOpen.value = false;
  resourcesOpen.value = true;
  settingsOpen.value = false;
  sidebarOpen.value = false;
  threadMenu.value = false;
}
function openPalette() {
  paletteQuery.value = "";
  paletteSelected.value = 0;
  paletteOpen.value = true;
  void nextTick(() => paletteInput.value?.focus());
}
function openAllBookmarks() {
  paletteOpen.value = false;
  threadMenu.value = false;
  void bookmarks.openAll();
}
async function openSavedBookmark(entry: ConversationBookmark) {
  // Keep the saved excerpt and a retry surface if its native source moved.
  openAllBookmarks();
  await openBookmark(entry);
}
async function execute(command: string) {
  threadMenu.value = false;
  paletteOpen.value = false;
  if (command === "new") await newThread();
  else if (command === "presets") openSettings("presets");
  else if (command === "bookmarks") openAllBookmarks();
  else if (command === "side-chat") openSideChat();
  else if (command === "status") statusOpen.value = true;
  else if (command === "compact") {
    if (state.activeThread && !state.busy) await action(() => api.compact());
    else
      showError(
        state.busy
          ? "请等待当前任务完成后压缩上下文。"
          : "先开始一个对话，再压缩上下文。",
      );
  } else if (command === "fork") {
    if (!forkActionsDisabled.value) await fork();
    else
      showError(
        state.activeThread ? "请先恢复当前会话连接，再创建分支。" : "先选择一个对话，再创建分支。",
      );
  } else if (
    ["terminal", "files", "preview", "changes", "git", "agents"].includes(command)
  )
    openWorkspace(command);
  else if (command === "settings") openSettings();
  else if (command === "settings-projects") openSettings("projects");
  else if (command === "review") {
    reviewOpen.value = true;
  }
}
async function fork(turnId?: string) {
  if (forkActionsDisabled.value) return;
  await action(async () => {
    const result = await api.forkThread(state.activeThread!.id, state.hostId, turnId);
    // A pending fork must not navigate or scroll a conversation selected later.
    // Reuse normal navigation so the source reading position is saved as well.
    if (result.canSelect) await selectThread(result);
  });
}
function openRename() {
  renameValue.value = state.activeThread?.name || "";
  renameOpen.value = true;
  threadMenu.value = false;
  void nextTick(() => renameInput.value?.focus());
}
async function rename() {
  if (!renameValue.value.trim()) return;
  await action(() => api.renameThread(renameValue.value.trim()));
  renameOpen.value = false;
}
async function archive() {
  threadMenu.value = false;
  if (state.activeThread)
    await action(() => api.archiveThread(state.activeThread.id));
}
async function login() {
  loginBusy.value = true;
  try {
    await api.login(loginPassword.value);
    loginPassword.value = "";
  } catch (cause: any) {
    showError(cause.message);
  } finally {
    loginBusy.value = false;
  }
}
async function openPendingPushTarget() {
  if (openingPushTarget || !pendingPushTarget || !state.authenticated ||
      !state.online || state.loading || state.switchingHost ||
      state.selectingThread || settingsPanel.value?.working) return;
  openingPushTarget = true;
  try {
    while (pendingPushTarget && state.authenticated && state.online) {
      const target = pendingPushTarget;
      pendingPushTarget = null;
      if (!state.hosts.some((host: any) => host.id === target.hostId)) {
        showError("通知对应的主机已被移除。");
        continue;
      }
      if (target.tmuxSession) {
        await openTmuxTarget({ hostId: target.hostId, sessionId: target.tmuxSession, paneId: target.tmuxPane, threadId: target.threadId });
        const url = new URL(location.href);
        for (const key of ["host", "thread", "tmuxSession", "tmuxPane"]) url.searchParams.delete(key);
        history.replaceState(history.state, "", url);
        continue;
      }
      if (!target.threadId) continue;
      await selectThread({ id: target.threadId, hostId: target.hostId });
      if (state.hostId === target.hostId && state.activeThread?.id === target.threadId) {
        settingsOpen.value = false;
        workspaceOpen.value = false;
        paletteOpen.value = false;
        const url = new URL(location.href);
        const link = pushTargetFromUrl(url);
        if (link?.hostId === target.hostId && link.threadId === target.threadId) {
          url.searchParams.delete("host");
          url.searchParams.delete("thread");
          history.replaceState(history.state, "", url);
        }
      }
    }
  } finally {
    openingPushTarget = false;
  }
}
watch(() => settingsPanel.value?.working, working => { if (!working) void openPendingPushTarget(); });
function onNetworkChange() {
  api.setOnline(navigator.onLine);
  if (state.online && !state.loading) {
    if (!state.authenticated) void action(() => api.initialize());
    else onForeground();
  }
}
function onForeground() {
  if (document.visibilityState !== "visible" || !navigator.onLine) return;
  clearTimeout(foregroundTimer);
  foregroundTimer = setTimeout(async () => {
    if (state.loading) return;
    if (state.authenticated) await api.resumeConnection();
    else await api.initialize();
    if (state.authenticated && state.online && !state.loading)
      await initializeDevicePush(api);
  }, 250);
}
function onBackground() {
  clearTimeout(foregroundTimer);
  saveScroll();
  void readingPositions.flush();
  void chatTabs.flush();
}
function onVisibilityChange() {
  if (document.visibilityState === 'hidden') onBackground();
  else onForeground();
}
function onPageShow(event: PageTransitionEvent) {
  if (event.persisted) onForeground();
}
function onScroll() {
  if (centerFileVisible.value) return;
  if (scroll.value) {
    const element = scroll.value;
    const changedLayout = element.scrollHeight !== lastScrollHeight;
    lastScrollHeight = element.scrollHeight;
    // The keyed output may already contain the target thread's cached history
    // while native resume/read is still pending. Do not interpret its initial
    // layout correction as a user scroll or persist the outgoing thread's
    // viewport under the target key.
    if (!readingLayoutReady()) return;
    if (conversationOutput.value?.isVirtual) {
      // The virtualizer owns prepend/streaming compensation. This handler only
      // records reading intent; a second scroll writer would fight its anchor.
      followLatest.value = nearConversationBottom(element);
    } else if (programmaticScrollTop !== undefined && Math.abs(element.scrollTop - programmaticScrollTop) <= 1) {
      programmaticScrollTop = undefined;
    } else if (followLatest.value && changedLayout && readingLayoutReady()) {
      // Appended output and delayed process/image layout are not a request to
      // stop following the answer. User scroll gestures explicitly pause it.
      scrollBottom();
    } else if (readingLayoutReady()) {
      programmaticScrollTop = undefined;
      followLatest.value = nearConversationBottom(element);
    }
    showScrollBottom.value = !nearConversationBottom(element);
    saveScroll();
  }
}
function pauseFollowing() {
  followLatest.value = false;
  programmaticScrollTop = undefined;
}
function onReadingWheel(event: WheelEvent) {
  if (event.deltaY < 0 && Math.abs(event.deltaY) >= Math.abs(event.deltaX)) pauseFollowing();
}
function onReadingTouchStart(event: TouchEvent) {
  const touch = event.touches[0];
  readingTouchStart = touch ? { x: touch.clientX, y: touch.clientY } : undefined;
}
function onReadingTouchMove(event: TouchEvent) {
  const touch = event.touches[0];
  if (touch && readingTouchStart && touch.clientY - readingTouchStart.y > Math.abs(touch.clientX - readingTouchStart.x))
    pauseFollowing();
}
function readingLayoutReady() {
  return !centerFileVisible.value && !!state.activeThread && restoredScrollKey === `codex.scroll.${state.hostId}.${state.activeThread.id}` &&
    !state.loading && !state.selectingThread && state.threadReady;
}
function queueReadingLayout() {
  cancelAnimationFrame(scrollLayoutFrame);
  const generation = navigationSelection;
  scrollLayoutFrame = requestAnimationFrame(() => {
    scrollLayoutFrame = 0;
    if (generation !== navigationSelection || !scroll.value || !readingLayoutReady()) return;
    if (conversationOutput.value?.isVirtual) {
      conversationOutput.value.refreshVirtual();
      lastScrollHeight = scroll.value.scrollHeight;
      showScrollBottom.value = !nearConversationBottom(scroll.value);
      return;
    }
    if (followLatest.value) scrollBottom();
    else {
      lastScrollHeight = scroll.value.scrollHeight;
      showScrollBottom.value = !nearConversationBottom(scroll.value);
    }
  });
}
function scrollBottom() {
  if (centerFileVisible.value) return;
  if (scroll.value) {
    if (state.activeThread && !state.loading && !state.selectingThread && state.threadReady)
      restoredScrollKey = `codex.scroll.${state.hostId}.${state.activeThread.id}`;
    followLatest.value = true;
    if (conversationOutput.value?.isVirtual) conversationOutput.value.scrollToLatest();
    else scroll.value.scrollTop = scroll.value.scrollHeight;
    lastScrollHeight = scroll.value.scrollHeight;
    programmaticScrollTop = scroll.value.scrollTop;
    showScrollBottom.value = false;
    saveScroll();
  }
}
async function loadOlder() {
  const element = scroll.value, generation = navigationSelection;
  const position = element && captureConversationReading(element, false);
  pauseFollowing();
  await action(() => api.loadOlderTurns());
  await nextTick();
  if (generation !== navigationSelection || !position || !scroll.value) return;
  if (conversationOutput.value?.isVirtual) await conversationOutput.value.restoreReading(position);
  else restoreConversationReading(scroll.value, position);
  if (generation !== navigationSelection || !scroll.value) return;
  lastScrollHeight = scroll.value.scrollHeight;
  programmaticScrollTop = scroll.value.scrollTop;
  showScrollBottom.value = !nearConversationBottom(scroll.value);
  saveScroll();
}
async function pickPalette(result: any) {
  if (!result) return;
  paletteOpen.value = false;
  if (result.kind === "bookmark") await openSavedBookmark(result.bookmark);
  else if (result.kind === "thread")
    await selectThread({ id: result.id, hostId: result.hostId });
  else await execute(result.id);
}
function paletteKey(event: KeyboardEvent) {
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const length = paletteResults.value.length;
    if (length)
      paletteSelected.value =
        (paletteSelected.value +
          (event.key === "ArrowDown" ? 1 : -1) +
          length) %
        length;
  } else if (event.key === "Enter") {
    event.preventDefault();
    void pickPalette(paletteResults.value[paletteSelected.value]);
  }
}
function onKeydown(event: KeyboardEvent) {
  // Native dialogs own their focus and Escape handling, including unsaved edits.
  if (event.defaultPrevented || document.querySelector('dialog[open]')) return;
  if (conversationImages.image.value) return;
  if (settingsOpen.value) {
    if (event.key === "Escape") { event.preventDefault(); closeSettings(); }
    return;
  }
  const modifier = event.metaKey || event.ctrlKey;
  const editable = (event.target as HTMLElement)?.closest(
    'input, textarea, [contenteditable="true"]',
  );
  if (modifier && event.key.toLowerCase() === "k") {
    event.preventDefault();
    paletteOpen.value ? (paletteOpen.value = false) : openPalette();
  } else if (modifier && event.shiftKey && event.key.toLowerCase() === "o") {
    event.preventDefault();
    void newThread();
  } else if (modifier && event.key.toLowerCase() === "j") {
    event.preventDefault();
    openWorkspace("terminal");
  } else if (event.key === "?" && !editable) {
    event.preventDefault();
    openSettings("shortcuts");
  } else if (event.key === "Escape") {
    const restoreComposerFocus = paletteOpen.value;
    const restoreThreadMenuFocus = threadMenu.value;
    paletteOpen.value = false;
    settingsOpen.value = false;
    resourcesOpen.value = false;
    reviewOpen.value = false;
    renameOpen.value = false;
    sidebarOpen.value = false;
    threadMenu.value = false;
    if (restoreComposerFocus) void nextTick(() => composer.value?.focus());
    else if (restoreThreadMenuFocus) void nextTick(() => threadMenuButton.value?.focus({ preventScroll: true }));
  }
}
function applyTheme() {
  document.documentElement.dataset.theme =
    theme.value === "system"
      ? prefersDark.matches
        ? "dark"
        : "light"
      : theme.value;
  document.documentElement.style.colorScheme =
    document.documentElement.dataset.theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content',
    getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
}
watch(theme, () => {
  browserStorage.local.setItem("codex.theme", theme.value);
  applyTheme();
});
watch(paletteQuery, () => {
  paletteSelected.value = 0;
});
watch(
  () => [
    state.items.length,
    state.items[state.items.length - 1]?.text,
    state.items[state.items.length - 1]?.aggregatedOutput,
    state.pendingRequests.length,
    state.busy,
  ],
  async () => {
    if (followLatest.value && readingLayoutReady()) {
      await nextTick();
      queueReadingLayout();
    }
  },
);
watch(() => [scroll.value, state.hostId, state.activeThread?.id, welcome.value], async (_, __, onCleanup) => {
  let disposed = false;
  const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(queueReadingLayout);
  onCleanup(() => { disposed = true; observer?.disconnect(); });
  await nextTick();
  if (disposed || !scroll.value) return;
  observer?.observe(scroll.value);
  if (scroll.value.firstElementChild) observer?.observe(scroll.value.firstElementChild);
  queueReadingLayout();
}, { flush: 'post' });
watch(() => state.activeThread?.id, (id, previous) => {
  // A brand-new thread is created by the first send rather than selectThread.
  if (!id || previous || state.loading || state.selectingThread || state.switchingHost) return;
  restoredScrollKey = `codex.scroll.${state.hostId}.${id}`;
  followLatest.value = true;
  queueReadingLayout();
});
onMounted(() => {
  applyTheme();
  updateViewport();
  window.visualViewport?.addEventListener("resize", updateViewport);
  window.addEventListener("resize", updateViewport);
  document.addEventListener("keydown", onKeydown);
  document.addEventListener('pointerdown', dismissThreadMenu);
  document.addEventListener('focusin', dismissThreadMenu);
  window.addEventListener('resize', closeThreadMenuOnLayout);
  document.addEventListener('scroll', closeThreadMenuOnLayout, true);
  prefersDark.addEventListener("change", applyTheme);
  window.addEventListener("online", onNetworkChange);
  window.addEventListener("offline", onNetworkChange);
  document.addEventListener("visibilitychange", onVisibilityChange);
  document.addEventListener("freeze", onBackground);
  document.addEventListener("resume", onForeground);
  window.addEventListener("pagehide", onBackground);
  window.addEventListener("codex:app-resume", onForeground);
  window.addEventListener("pageshow", onPageShow);
  window.addEventListener("focus", onForeground);
  stopPushNavigation = onPushNavigate((value) => {
    const target = pushTarget(value);
    if (!target) return;
    pendingPushTarget = target;
    void openPendingPushTarget();
  });
  const initialNavigation = navigationSelection;
  void action(() => api.initialize()).then(async () => {
    await nextTick();
    if (!state.authenticated) clearWindowReadingPositions();
    if (state.activeThread) await restoreScroll(state.activeThread.id, initialNavigation);
  });
});
onBeforeUnmount(() => {
  clearTimeout(connectionBannerTimer);
  cancelAnimationFrame(scrollLayoutFrame);
  ++paletteSearchGeneration; clearTimeout(paletteSearchTimer);
  cancelDeferredPwaUpdate();
  setPwaUpdateGuard(() => true);
  conversationImages.close();
  clearTimeout(bookmarkHighlightTimer); (globalThis.CSS as any)?.highlights?.delete('conversation-bookmark');
  onBackground();
  stopChatTabEvents();
  document.removeEventListener("keydown", onKeydown);
  document.removeEventListener('pointerdown', dismissThreadMenu);
  document.removeEventListener('focusin', dismissThreadMenu);
  window.removeEventListener('resize', closeThreadMenuOnLayout);
  document.removeEventListener('scroll', closeThreadMenuOnLayout, true);
  prefersDark.removeEventListener("change", applyTheme);
  window.visualViewport?.removeEventListener("resize", updateViewport);
  window.removeEventListener("resize", updateViewport);
  window.removeEventListener("online", onNetworkChange);
  window.removeEventListener("offline", onNetworkChange);
  document.removeEventListener("visibilitychange", onVisibilityChange);
  document.removeEventListener("freeze", onBackground);
  document.removeEventListener("resume", onForeground);
  window.removeEventListener("pagehide", onBackground);
  window.removeEventListener("codex:app-resume", onForeground);
  window.removeEventListener("pageshow", onPageShow);
  window.removeEventListener("focus", onForeground);
  clearTimeout(foregroundTimer);
  stopPushNavigation?.();
});
watch(() => [state.authenticated, state.online, state.connected, state.loading, state.switchingHost, state.selectingThread], () => {
  void openPendingPushTarget();
});
watch(() => [state.authenticated, state.loading], () => {
  if (state.authenticated && !state.loading)
    void initializeDevicePush(api);
});
</script>

<template>
  <main v-if="!state.authenticated" class="login-screen">
    <div class="login-card">
      <div class="codex-mark large">
        <CommandLogo :size="36" />
      </div>
      <h1>Codex</h1>
      <p>
        {{ state.loading ? "正在连接你的工作区…" : "你的开发伙伴，随处可用。" }}
      </p>
      <div v-if="state.loading" class="login-loading">
        <Icon name="LoaderCircle" :size="22" class="spin" />
      </div>
      <form v-else @submit.prevent="login">
        <label class="form-label"
          >访问密码
          <div class="login-password">
            <Icon name="Lock" :size="17" /><input
              v-model="loginPassword"
              type="password"
              placeholder="输入服务器访问密码"
              required
              autofocus
              autocomplete="current-password"
              aria-label="访问密码"
            /></div
        ></label>
        <div v-if="state.error" class="inline-error">{{ state.error }}</div>
        <button
          class="button button-primary login-submit"
          type="submit"
          :disabled="loginBusy || !loginPassword || !state.online"
        >
          <Icon
            v-if="loginBusy"
            name="LoaderCircle"
            :size="17"
            class="spin"
          />进入工作区<Icon v-if="!loginBusy" name="ArrowRight" :size="17" />
        </button>
      </form>
      <p v-if="!state.online" class="inline-error" role="status">目前离线，联网后即可登录工作区。</p>
      <span class="login-caption">连接你的项目，把想法变成现实。</span>
    </div>
  </main>
  <div
    v-else
    class="app-shell"
    :class="{
      'sidebar-collapsed': sidebarCollapsed,
      'workspace-visible': workspaceOpen || sideChat.state.open,
    }"
  >
    <div
      v-if="sidebarOpen"
      class="sidebar-backdrop"
      @click="sidebarOpen = false"
    ></div>
    <ResizableSidebar :collapsed="sidebarCollapsed" :workspace-visible="workspaceOpen || sideChat.state.open" :class="{ 'mobile-open': sidebarOpen }">
      <header class="sidebar-header">
        <a class="brand" href="#" @click.prevent="newThread"
          ><span class="codex-mark"><Icon name="Command" :size="16" /></span
          ><strong>Codex</strong></a
        ><button
          class="icon-button desktop-only"
          @click="sidebarCollapsed = true"
          title="收起侧边栏"
          aria-label="收起侧边栏"
        >
          <Icon name="PanelLeft" :size="17" /></button
        ><button
          class="icon-button mobile-only"
          @click="sidebarOpen = false"
          aria-label="关闭侧边栏"
        >
          <Icon name="X" :size="18" />
        </button>
      </header>
      <div class="sidebar-top">
        <button class="sidebar-action new-thread-button" :disabled="state.editingMessage" @click="newThread">
          <Icon name="SquarePen" :size="17" /><span>新建对话</span
          ><kbd>⌘ ⇧ O</kbd></button
        ><button class="sidebar-action" @click="openAllBookmarks">
          <Icon name="Bookmark" :size="17" /><span>收藏对话</span>
        </button>
      </div>
      <div class="sidebar-scroll">
        <ConversationNav
          :api="api"
          :state="state"
          :bookmarks="bookmarks"
          @select="selectThread"
          @keep="keepChatTab"
          @bookmark="openSavedBookmark"
          @project="selectProject"
          @project-action="projectAction"
          @settings="openSettings"
          @error="showError"
        />
      </div>
      <footer class="sidebar-footer">
        <button class="sidebar-action automations-button" @click="automationsOpen = true; settingsOpen = resourcesOpen = sidebarOpen = false"><Icon name="Clock" :size="17" /><span>自动化</span><Icon name="ChevronRight" :size="14" /></button>
        <button class="sidebar-action resources-button" @click="openResources">
          <Icon name="Server" :size="17" /><span>资源管理</span><Icon name="ChevronRight" :size="14" />
        </button>
        <button class="sidebar-action settings-button" @click="openSettings()">
          <Icon name="Settings2" :size="17" /><span>设置</span
          ><span class="sidebar-account">{{
            state.account?.account?.email?.split("@")[0] ||
            state.account?.email?.split("@")[0] ||
            "工作区"
          }}</span>
        </button>
      </footer>
    </ResizableSidebar>
    <section class="main-column">
      <header class="main-header chat-tabs-header" :data-host-id="state.hostId" :data-project-name="projectName">
        <h1 class="chat-active-heading">{{ threadTitle }}</h1>
        <div class="header-left">
          <button
            class="icon-button mobile-only"
            @click="sidebarOpen = true"
            aria-label="打开侧边栏"
          >
            <Icon name="PanelLeft" /></button
          ><button
            v-if="sidebarCollapsed"
            class="icon-button desktop-only"
            @click="sidebarCollapsed = false"
            aria-label="展开侧边栏"
          >
            <Icon name="PanelLeft" />
          </button>
          <ChatTabs ref="chatTabsView" :tabs="chatTabs.state.entries" :active-key="activeChatTabKey"
            :preview="chatTabs.state.preview"
            :draft="!state.activeThread" :disabled="chatTabsDisabled" :file-tabs="centerFileTabs" :active-file-path="centerFileVisible ? selectedFilePath : null"
            :active-file-scope="centerFileVisible ? workspaceScope() : null" :current-workspace-scope="workspaceScope()"
            @select="selectChatTab" @keep="keepChatTab" @close="closeChatTab" @new="newThread" @select-draft="showCenterChat" @select-file="selectFileTab" @close-file="closeFileTab">
            <template #menu>
          <div class="thread-menu-wrapper">
            <button
              ref="threadMenuButton"
              class="icon-button"
              @click="toggleThreadMenu"
              title="对话操作"
              aria-label="对话操作"
              :aria-expanded="threadMenu"
              aria-controls="active-chat-menu"
            >
              <Icon name="MoreHorizontal" :size="19" />
            </button>
            <Teleport to="body">
            <div v-if="threadMenu" ref="threadMenuPanel" id="active-chat-menu" class="thread-menu chat-tabs-menu" :style="threadMenuPosition" role="group" aria-label="当前聊天操作" @keydown="threadMenuKeys">
              <button v-if="chatTabPreview" :disabled="!selectedChatTab || chatTabsDisabled" @click="selectedChatTab && keepChatTab(selectedChatTab)">
                <Icon name="MessagesSquare" :size="16" />保留在标签栏
              </button>
              <button :disabled="!selectedChatTab || chatTabsDisabled" @click="toggleChatTabPin">
                <Icon :name="chatTabPinned ? 'PinOff' : 'Pin'" :size="16" />{{ chatTabPinned ? '取消固定标签页' : '固定标签页' }}
              </button>
              <button :disabled="!selectedChatTab || chatTabsDisabled" @click="selectedChatTab && closeChatTab(selectedChatTab)">
                <Icon name="X" :size="16" />关闭标签页
              </button>
              <hr />
              <button
                :disabled="forkActionsDisabled"
                @click="execute('fork')"
              >
                <Icon name="GitBranch" :size="16" />创建分支</button
              ><button :disabled="forkActionsDisabled" @click="threadMenu = false; attachedThreads = { thread: { ...state.activeThread }, hostId: state.hostId }">
                <Icon name="GitBranch" :size="16" />附属分支…</button
              ><button
                :disabled="threadActionsDisabled"
                @click="execute('compact')"
              >
                <Icon name="RefreshCw" :size="16" />压缩上下文</button
              ><button :disabled="!state.activeThread" @click="openRename">
                <Icon name="Pencil" :size="16" />重命名对话</button
              ><button :disabled="!state.activeThread || threadBookmarkPending || bookmarkSaving || bookmarks.state.indexLoading || !!bookmarks.state.busyId"
                @click="toggleChatBookmark(state.activeThread, state.hostId)">
                <Icon name="Bookmark" :size="16" />{{ isChatBookmarked(state.hostId, state.activeThread?.id) ? '取消收藏聊天' : '收藏聊天' }}</button
              ><button :disabled="!state.activeThread || state.busy || actionPending"
                @click="threadMenu = false; movingProject = { thread: { ...state.activeThread, hostId: state.hostId }, hostId: state.hostId }">
                <Icon name="FolderInput" :size="16" />移动到项目</button
              ><button
                :disabled="!state.activeThread"
                @click="
                  threadMenu = false;
                  action(() =>
                    api.pin('thread', state.activeThread.id, threadTitle),
                  );
                "
              >
                <Icon name="Pin" :size="16" />{{
                  isPinned(
                    state.preferences.pins,
                    state.hostId,
                    "thread",
                    state.activeThread?.id,
                  )
                    ? "取消置顶"
                    : "置顶对话"
                }}</button
              ><ThreadCopyMenu :disabled="!state.activeThread || actionPending" @copy="format => { threadMenu = false; action(() => api.copyThread(state.activeThread.id, format)); }" /><button
                :disabled="!state.activeThread"
                @click="
                  threadMenu = false;
                  action(() =>
                    api.exportThread(state.activeThread.id, 'markdown'),
                  );
                "
              >
                <Icon name="Download" :size="16" />导出 Markdown</button
              ><button
                :disabled="!state.activeThread || state.busy"
                @click="archive"
              >
                <Icon name="Archive" :size="16" />归档对话
              </button>
              <hr />
              <button @click="openSettings('shortcuts')">
                <Icon name="Keyboard" :size="16" />快捷键
              </button>
            </div>
            </Teleport>
          </div>
            </template>
          </ChatTabs>
        </div>
        <div class="header-actions">
          <button
            class="icon-button"
            :disabled="!state.activeThread || state.selectingThread || state.switchingHost || state.changingContext"
            :class="{ selected: sideChat.state.open }"
            :aria-pressed="sideChat.state.open"
            @click="openSideChat"
            title="新建侧边聊天"
            aria-label="新建侧边聊天"
          >
            <Icon name="MessagesSquare" :size="18" />
          </button><button
            class="icon-button"
            :disabled="!currentHost"
            :class="{ selected: workspaceOpen && !sideChat.state.open }"
            @click="toggleWorkspace"
            title="工作区：文件、预览、终端"
            aria-label="切换工作区"
          >
            <Icon name="PanelRight" :size="18" />
          </button>
        </div>
      </header>
      <div v-if="state.runtimePaused" class="connection-banner" role="status">
        <Icon name="Server" :size="15" />Web Codex 已释放，可切换桌面端。
        <button class="button button-small button-secondary" @click="openResources">资源管理中恢复连接</button>
      </div>
      <div v-else-if="state.threadReleased" class="connection-banner" role="status"><Icon name="Server" :size="15" />此会话的 Web 连接已关闭，可切换桌面端。<button class="button button-small button-secondary" :disabled="!state.connected || !state.online" @click="api.resumeThreadConnection(state.hostId, state.activeThread.id)">重新连接会话</button></div>
      <div v-else-if="state.connected && state.activeThread?.status?.type === 'notLoaded' && !state.threadReady && !state.selectingThread && !state.error" class="connection-banner" role="status">
        <Icon name="RefreshCw" :size="15" />会话已断开，历史和草稿已保留。
        <button class="button button-small button-secondary" :disabled="!state.online" @click="action(() => api.selectThread(state.activeThread.id))">重新连接会话</button>
      </div>
      <div v-else-if="state.error || state.threadConflict" class="global-error" :class="{ 'thread-conflict': state.threadConflict }" role="alert">
        <Icon name="AlertCircle" :size="16" /><span>{{ state.error || state.threadConflict?.message }}</span
        ><button
          v-if="state.threadConflict"
          :disabled="state.takingOverThread || state.selectingThread || !state.online"
          @click="api.selectThread(state.threadConflict.threadId)"
        >重试进入</button
        ><button
          v-if="state.threadConflict"
          :disabled="state.takingOverThread || state.selectingThread || !state.online"
          @click="forceEnterThread"
        >{{ state.takingOverThread ? '正在确认占用…' : '强制进入' }}</button
        ><button
          v-if="!state.connected"
          @click="action(() => api.initialize())"
        >
          重新连接</button
        ><button
          v-if="!state.threadConflict"
          class="icon-button"
          @click="state.error = ''"
          aria-label="关闭错误"
        >
          <Icon name="X" :size="14" />
        </button>
      </div>
      <div v-if="!state.online" class="connection-banner" role="status">
        <Icon name="WifiOff" :size="15" />目前离线，联网后将重新连接。操作不会自动提交。
      </div>
      <div v-else-if="connectionBannerVisible" class="connection-banner" role="status">
        <Icon
          :name="state.loading || state.switchingHost ? 'LoaderCircle' : 'WifiOff'"
          :size="15"
          :class="{ spin: state.loading || state.switchingHost }"
        />{{
          state.switchingHost
            ? "正在连接目标主机…"
            : state.loading
            ? "正在连接 App Server…"
            : "App Server 已断开，正在尝试重连…"
        }}
      </div>
      <div v-if="pwaState.updateAvailable || pwaState.updateError || pwaState.updateDeferred" class="connection-banner" role="status">
        <Icon :name="pwaState.updateBusy ? 'LoaderCircle' : 'Download'" :size="15" :class="{ spin: pwaState.updateBusy }" />{{ pwaState.updateError || (pwaState.updateDeferred ? '已安排更新，等待当前操作完成' : pwaState.updateBusy ? '正在更新应用…' : '应用有新版本') }}
        <button class="button button-small button-secondary" :disabled="pwaState.updateBusy || pwaState.updateDeferred" @click="updatePwa()">{{ pwaState.updateDeferred ? '等待更新' : pwaState.updateBusy ? '正在更新…' : !updateCanReload ? '完成后更新' : '更新应用' }}</button>
        <button v-if="pwaState.updateDeferred" class="button button-small button-secondary" @click="cancelDeferredPwaUpdate()">取消更新</button>
      </div>
      <button
        v-if="otherRequestCount"
        class="other-requests-banner"
        @click="selectThread(nextOtherRequestThread)"
      >
        <Icon name="Shield" :size="15" />{{
          otherRequestCount
        }}
        个其他对话等待选择或确认<Icon name="ArrowRight" :size="14" />
      </button>
      <div v-if="activeChoiceCount" class="connection-banner choice-reminder" role="status">
        <Icon name="Bell" :size="15" /><span>{{ activeChoiceCount }} 个问题等待你的选择</span>
        <button class="button button-small button-secondary" @click="showChoices">查看问题</button>
        <button class="icon-button dismiss-choice-reminder" aria-label="关闭问题提醒" title="关闭问题提醒" :disabled="api.asyncQuestionNoticesState.busy" @click="dismissChoiceReminder"><Icon :name="api.asyncQuestionNoticesState.busy ? 'LoaderCircle' : 'X'" :size="16" :class="{ spin: api.asyncQuestionNoticesState.busy }" /></button>
      </div>
      <div id="center-file-preview-target" v-show="centerFileVisible" class="center-file-preview-target"></div>
      <div v-show="!centerFileVisible" class="conversation-shell" :class="{ 'welcome-state': welcome }">
        <div ref="scroll" class="conversation-scroll" @scroll="onScroll" @wheel.passive="onReadingWheel" @touchstart.passive="onReadingTouchStart" @touchmove.passive="onReadingTouchMove">
          <div v-if="!state.hosts.length" class="welcome no-host-welcome">
            <div class="welcome-mark"><Icon name="Network" :size="27" /></div>
            <h2>连接你的工作站</h2>
            <p>Web 服务已就绪。添加远程主机，或启用本机 Codex，开始你的工作。</p>
            <button class="button button-primary" @click="openSettings('hosts')"><Icon name="Plus" :size="15" />管理连接</button>
          </div>
          <div v-else-if="welcome" class="welcome">
            <div class="welcome-mark">
              <CommandLogo />
            </div>
            <h2>今天，想构建什么？</h2>
            <p v-if="state.noProject">与 Codex 一起探索想法，不关联项目。</p>
            <p v-else>
              在
              {{ projectName === "选择项目" ? "你的项目" : projectName }} 中，与
              Codex 一起把想法变成现实。
            </p>
            <div class="welcome-suggestions">
              <button
                :disabled="!state.connected || state.changingContext"
                @click="
                  composer?.setDraft(
                    state.noProject ? '请和我一起梳理一个问题，先了解我的目标，再帮我理清思路。' : '请阅读当前项目，介绍它的结构、主要功能和如何运行。',
                  )
                "
              >
                <Icon :name="state.noProject ? 'MessagesSquare' : 'FolderOpen'" :size="17" /><span>{{ state.noProject ? '梳理一个问题' : '了解这个项目' }}</span
                ><Icon name="ArrowUpRight" :size="13" /></button
              ><button
                :disabled="!state.connected || state.changingContext"
                @click="
                  composer?.setDraft(
                    state.noProject ? '请帮我分析一个问题，比较可选方案并给出建议。' : '请审查当前项目的代码，找出最值得优先解决的问题，并说明原因。',
                  )
                "
              >
                <Icon name="Eye" :size="17" /><span>{{ state.noProject ? '一起分析' : '一起审查代码' }}</span
                ><Icon name="ArrowUpRight" :size="13" /></button
              ><button
                :disabled="!state.connected || state.changingContext"
                @click="
                  composer?.setDraft(
                    state.noProject ? '我有一个新想法。请和我一起明确目标与实现方案。' : '我想在这个项目中添加一个新功能。请先阅读项目，然后和我一起明确实现方案。',
                  )
                "
              >
                <Icon name="Code2" :size="17" /><span>实现一个想法</span
                ><Icon name="ArrowUpRight" :size="13" />
              </button>
            </div>
          </div>
          <div v-else class="message-list">
            <div
              v-if="!state.items.length && !state.turns.length && (state.selectingThread || state.switchingHost)"
              class="conversation-loading"
              role="status"
              aria-live="polite"
            >
              <Icon name="LoaderCircle" :size="16" class="spin" />正在加载会话…
            </div>
            <button
              v-if="state.moreTurns"
              class="load-older"
              :disabled="actionBusy"
              @click="loadOlder"
            >
              <Icon
                :name="actionBusy ? 'LoaderCircle' : 'ArrowUp'"
                :size="14"
                :class="{ spin: actionBusy }"
              />加载更早的消息
            </button>
            <div v-if="state.activeThread?.forkedFromId" class="fork-indicator">
              <Icon name="GitBranch" :size="14" />此对话由另一段对话分支而来
            </div>
            <ConversationOutput
              ref="conversationOutput"
              :key="`${state.hostId}:${state.activeThread?.id || 'new'}`"
              :host-id="state.hostId"
              :thread-id="state.activeThread?.id"
              :cwd="state.activeThread?.cwd || state.projectPath"
              :items="state.items"
              :turns="state.turns"
              :initial-reading="state.activeThread && initialConversationReading?.hostId === state.hostId && initialConversationReading?.threadId === state.activeThread.id ? initialConversationReading.position : undefined"
              :busy="state.busy"
              :fork-disabled="forkActionsDisabled"
              :editable-item-id="editableItemId"
              :editing="state.editingMessage"
              :edit-disabled="editDisabled"
              :edit-message="api.resendEditedMessage"
              :upload-edit-files="api.uploadEditFiles"
              :cancel-message-edit="api.cancelMessageEdit"
              :load-turn-details="api.loadTurnDetails"
              :load-tool-output="api.loadToolOutput"
              :async-question-status="api.asyncQuestionStatus"
              :answer-async-question="api.answerAsyncQuestion"
              :async-questions-disabled="asyncQuestionsDisabled"
              @fork="fork"
              @open-file="(path, line, endLine) => openWorkspace('files', path, { line, endLine, revealPanel: false })"
              @error="showError"
              @edit-session-active="messageEditOpen = $event"
              @retain-turns="api.retainHistoryTurns($event.threadId, $event.turnIds, $event.hostId)"
            />
            <ApprovalCard
              v-for="request in activeRequests"
              :key="String(request.id)"
              :request="request"
              :items="state.items"
              :api="api"
            />
            <div
              v-if="
                !state.items.length &&
                !state.turns.length &&
                !state.selectingThread &&
                !state.switchingHost &&
                !state.busy &&
                !activeRequests.length
              "
              class="empty-conversation"
            >
              <Icon name="Command" :size="27" />
              <p>从一条消息开始</p>
            </div>
          </div>
        </div>
        <button
          v-if="showScrollBottom"
          class="scroll-bottom"
          @click="scrollBottom"
          title="跳到最新消息"
          aria-label="跳到最新消息"
        >
          <Icon name="ArrowDown" :size="18" />
        </button>
        <div v-if="currentHost" class="composer-container">
          <div v-if="state.compacting" class="compaction-progress compaction-status" role="status" aria-live="polite">
            <Icon name="LoaderCircle" :size="14" class="spin" />正在压缩上下文…
          </div>
          <div v-if="state.plan?.length" class="turn-plan">
            <details>
              <summary>
                <Icon name="ListTodo" :size="14" /><span>执行计划</span
                ><span
                  >{{
                    state.plan.filter(
                      (step: any) => step.status === "completed",
                    ).length
                  }}/{{ state.plan.length }}</span
                ><Icon name="ChevronDown" :size="12" />
              </summary>
              <div v-for="(step, index) in state.plan" :key="index">
                <Icon
                  :name="
                    step.status === 'completed'
                      ? 'CheckCircle2'
                      : step.status === 'inProgress'
                        ? 'LoaderCircle'
                        : 'Circle'
                  "
                  :size="14"
                  :class="{ spin: step.status === 'inProgress' }"
                />{{ step.step }}
              </div>
            </details>
          </div>
          <Composer
            ref="composer"
            :api="api"
            :state="state"
            :welcome="welcome"
            :context-busy="state.changingContext"
            @project="chooseNewContext($event.hostId || 'local', $event.path)"
            @no-project="chooseNewContext(state.hostId, null)"
            @host="chooseNewContext($event)"
            @command="execute"
            @search="openPalette"
            @error="showError"
          />
        </div>
      </div>
    </section>
    <ConversationImageViewer v-if="conversationImages.image.value" :image="conversationImages.image.value" @close="conversationImages.close" />
    <ConversationSelectionToolbar :container="scroll" :host-id="state.hostId" :thread-id="state.activeThread?.id" :thread-name="threadTitle" :disabled="centerFileVisible || !state.authenticated || state.selectingThread || state.switchingHost || state.changingContext || state.editingMessage" @add="addToConversation" @ask="askInSideChat" @bookmark="bookmarkSelection" />
    <BookmarksPanel v-if="bookmarks.state.open && state.authenticated" :entries="bookmarks.state.entries" :project-name="bookmarks.state.projectName" :all-projects="bookmarks.state.allProjects" :projects="state.projects" :hosts="state.hosts" :loading="bookmarks.state.loading" :error="bookmarks.state.error" :busy-id="bookmarks.state.busyId" @close="bookmarks.close" @open="openBookmark" @rename="renameBookmark" @remove="bookmarks.remove" @refresh="bookmarks.refresh" />
    <BookmarkNameDialog v-if="bookmarkNaming && state.authenticated" :mode="bookmarkNaming.mode" :kind="bookmarkNaming.input.kind === 'thread' ? 'thread' : 'message'" :initial-name="bookmarkNaming.initialName" :excerpt="bookmarkNaming.input.kind === 'thread' ? undefined : bookmarkNaming.input.source.text" :busy="bookmarkSaving" :error="bookmarkError" @close="bookmarkNaming = null" @save="saveBookmark" />
    <ThreadProjectMoveDialog v-if="movingProject && state.authenticated" :key="`${movingProject.hostId}:${movingProject.thread.id}`" :thread="movingProject.thread" :host-id="movingProject.hostId" :state="state" :api="api" @close="movingProject = null" />
    <AttachedThreadsPanel v-if="attachedThreads && state.authenticated" :key="`${attachedThreads.hostId}:${attachedThreads.thread.id}`" :thread="attachedThreads.thread" :host-id="attachedThreads.hostId" :state="state" :api="api" @close="attachedThreads = null" @open="selection => { attachedThreads = null; selectThread(selection); }" />
    <ResizableWorkspace v-if="workspaceMounted && currentHost" v-show="workspaceOpen && !sideChat.state.open" :active="workspaceOpen && !sideChat.state.open">
      <WorkspacePanel
        v-if="WorkspacePanel"
        id="workspace-panel"
        ref="workspace"
        :api="api"
        :state="state"
        file-preview-target="#center-file-preview-target"
        :file-preview-visible="centerFileVisible"
        :initial-tab="workspaceTab"
        :open-path="scopedWorkspacePath"
        :open-line="scopedWorkspacePath ? workspaceLine : undefined"
        :open-end-line="scopedWorkspacePath ? workspaceEndLine : undefined"
        :tmux-target="workspaceTmuxTarget?.hostId === state.hostId ? workspaceTmuxTarget : undefined"
        @close="workspaceOpen = false"
        @file-tabs-change="updateFileWorkspace"
        @preview-file="previewCenterFile"
        @file-open-failed="filePreviewFailed"
        @reveal-directory="filePreviewFailed"
        @error="showError"
        @add="addToConversation"
        @ask="askInSideChat"
      />
    </ResizableWorkspace>
    <ResizableWorkspace v-if="sideChat.state.source" v-show="sideChat.state.open" :active="sideChat.state.open" panel-id="side-chat-panel">
      <SideChatPanel id="side-chat-panel" ref="sideChatPanel" :controller="sideChat" :api="api" :main-state="state" @quote="addToConversation" @open-parent="returnSideChatParent" @open-file="openSideChatFile" />
    </ResizableWorkspace>
    <ProjectDialog
      v-if="editingProject"
      :key="`${editingProject.hostId}:${editingProject.path}`"
      :project="editingProject"
      :api="api"
      :state="state"
      @close="editingProject = null"
    />
    <AutomationsPanel v-if="automationsOpen && state.authenticated" :api="api" :state="state" @close="automationsOpen = false" @open="(hostId, threadId) => { automationsOpen = false; selectThread({ hostId, id: threadId }); }" />
    <ResourcePanel
      v-if="resourcesOpen"
      :api="api"
      :state="state"
      @close="resourcesOpen = false" @open-tmux="openTmuxTarget"
    />
    <ReviewPanel
      v-if="reviewOpen"
      :api="api"
      :state="state"
      @close="reviewOpen = false"
      @file="reviewOpen = false; openWorkspace('files', $event.path, { line: $event.line })"
    />
    <ConversationStatus v-if="statusOpen && state.authenticated" :state="state" :permissions="api.currentThreadPermissions()" @close="statusOpen = false" />
    <SettingsPanel
      v-if="settingsOpen" ref="settingsPanel"
      :api="api"
      :state="state"
      :theme="theme"
      :initial-tab="settingsTab"
      :current-draft="composer?.getDraft() || ''"
      @close="settingsOpen = false"
      @theme="theme = $event"
    />
    <div
      v-if="paletteOpen"
      class="modal-backdrop palette-backdrop"
      @click.self="paletteOpen = false"
    >
      <section
        class="command-palette"
        role="dialog"
        aria-modal="true"
        aria-label="命令面板"
      >
        <div class="palette-search">
          <Icon name="Search" :size="20" /><input
            ref="paletteInput"
            v-model="paletteQuery"
            placeholder="搜索标题、收藏或输入指令…"
            aria-label="搜索对话或指令"
            @keydown="paletteKey"
          /><kbd @click="paletteOpen = false">Esc</kbd>
        </div>
        <div class="palette-results">
          <button
            v-for="(result, index) in paletteResults"
            :key="JSON.stringify([result.kind, result.hostId, result.id])"
            :class="{ selected: index === paletteSelected }"
            @click="pickPalette(result)"
          >
            <Icon :name="result.icon" :size="18" /><span>{{ result.name }}</span
            ><small>{{ result.detail }}</small
            ><Icon
              v-if="index === paletteSelected"
              name="CornerDownLeft"
              :size="14"
            />
          </button>
          <div v-if="!paletteResults.length" class="palette-empty">
            {{ paletteSearching || bookmarks.state.indexLoading ? '正在搜索标题与收藏…' : '没有找到匹配的对话、收藏或指令' }}
          </div>
          <div v-if="paletteQuery.trim() && bookmarks.state.indexError" class="palette-empty" role="alert">
            {{ bookmarks.state.indexError }}
            <button type="button" @click="bookmarks.ensureIndex({ force: true })">重试收藏搜索</button>
          </div>
        </div>
        <footer>↑ ↓ 选择<span>↵ 打开</span></footer>
      </section>
    </div>
    <div
      v-if="renameOpen"
      class="modal-backdrop"
      @click.self="renameOpen = false"
    >
      <form class="small-modal" @submit.prevent="rename">
        <header class="modal-header">
          <h2>重命名对话</h2>
          <button
            type="button"
            class="icon-button"
            @click="renameOpen = false"
            aria-label="关闭重命名"
          >
            <Icon name="X" :size="17" />
          </button>
        </header>
        <input
          ref="renameInput"
          v-model="renameValue"
          class="text-input"
          placeholder="对话名称"
          aria-label="对话名称"
          required
        />
        <div class="form-actions">
          <button
            type="button"
            class="button button-secondary"
            @click="renameOpen = false"
          >
            取消</button
          ><button
            type="submit"
            class="button button-primary"
            :disabled="!renameValue.trim() || actionBusy"
          >
            保存
          </button>
        </div>
      </form>
    </div>
    <Transition name="toast"
      ><div v-if="state.toast" class="toast-message" role="status">
        <Icon name="CheckCircle2" :size="17" />{{ state.toast }}
      </div></Transition
    >
  </div>
</template>

<style scoped>
.choice-reminder { gap: 8px; }
.choice-reminder > span { min-width: 0; }
.dismiss-choice-reminder { margin-left: auto; flex: 0 0 auto; }
@media (max-width: 400px) { .choice-reminder { gap: 6px; font-size: 12px; } .choice-reminder > .button { padding-inline: 8px; } }
.global-error.thread-conflict { flex-wrap: wrap; }
.global-error.thread-conflict > span { flex: 1 1 240px; }
.global-error.thread-conflict > button { white-space: nowrap; }
.compaction-progress { display: flex; align-items: center; gap: 7px; padding: 6px 4px; color: var(--muted); font-size: 12px; }
:global(::highlight(conversation-bookmark)) { background: #dba62966; color: inherit; }
:global(.bookmark-location) { outline: 2px solid #dba62988; outline-offset: 6px; border-radius: 4px; }
.center-file-preview-target { flex: 1; min-height: 0; min-width: 0; display: flex; flex-direction: column; overflow: hidden; background: var(--bg); }
</style>
