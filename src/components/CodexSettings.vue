<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import Icon from "./Icon.vue";
import CodexMemorySettings from "./CodexMemorySettings.vue";
import { copyText } from "../lib/copy-text";
import type { ReasoningSummary } from "../../shared/protocol/ReasoningSummary";

const props = defineProps<{ api: any; state: any; hostId: string; maintenanceBusy?: boolean }>();
const emit = defineEmits<{ busy: [value: boolean] }>();
const information = ref<any>(null);
const provider = ref<"official" | "gateway" | "gcp" | "custom">("custom");
const baseUrl = ref("");
const apiKey = ref("");
const model = ref("");
const reasoningSummary = ref<ReasoningSummary | "">("");
const summaryOptions: Record<ReasoningSummary, string> = { auto: "自动", concise: "简洁", detailed: "详细", none: "关闭" };
const loading = ref(false);
const operation = ref("");
const error = ref("");
const notice = ref("");
const deviceLogin = ref<any>(null);
let generation = 0;
let pollTimer: ReturnType<typeof setTimeout> | undefined;
let loginChecks = 0;
let disposed = false;
const account = computed(() => information.value?.account?.account || information.value?.account || null);
function providerChoice(value: any): 'official' | 'gateway' | 'gcp' | 'custom' {
  if (value?.provider === 'gateway' || value?.provider === 'gcp') return value.provider;
  if (value?.provider === 'custom') return /^https?:\/\//i.test(value?.baseUrl || '') ? 'gateway' : 'custom';
  return value?.provider === 'official' ? 'official' : 'custom';
}
const currentProvider = computed(() => providerChoice(information.value));
const providerName = computed(() => information.value?.providerName || information.value?.providerId || '未报告');
const currentProviderLabel = computed(() => information.value?.provider === 'unknown' ? '未读取' :
  ({ official: '官方账户', gateway: '中转站', gcp: 'Vertex AI', custom: '自定义提供方' })[currentProvider.value]);
const customProvider = computed(() => information.value?.provider === 'custom');
const reusableGatewayKey = computed(() => information.value?.provider === 'gateway' &&
  (information.value?.canReuseGatewayKey ?? information.value?.hasApiKey) && baseUrl.value.replace(/\/+$/, '') === information.value?.baseUrl?.replace(/\/+$/, ''));
const runtimeReconnecting = computed(() => props.state.runtimeReconnectingHostId === props.hostId);
const blocked = computed(() => {
  if (props.maintenanceBusy) return "此主机正在更新 Codex，请等待更新并重启完成。";
  if (runtimeReconnecting.value) return "正在重新连接 Codex，请稍候。";
  if (!information.value) return "请先读取主机的 Codex 设置";
  if (information.value.canChange === false) return information.value.disabledReason || "当前主机无法更改 Codex 设置";
  if (props.hostId === props.state.hostId && props.state.busy) return "任务运行中，完成或停止后可切换模型账户。";
  return "";
});
const pending = computed(() => loading.value || !!operation.value || props.maintenanceBusy || runtimeReconnecting.value);
const loginUrl = computed(() => {
  const value = deviceLogin.value?.verificationUrl;
  if (typeof value !== "string") return "";
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : "";
  } catch { return ""; }
});
function stopPolling() { clearTimeout(pollTimer); pollTimer = undefined; }
function applyInformation(value: any, initializeForm = false) {
  information.value = value;
  reasoningSummary.value = value?.reasoningSummary ?? "";
  if (initializeForm) {
    provider.value = providerChoice(value);
    baseUrl.value = value?.baseUrl || "";
    model.value = value?.model || "";
    apiKey.value = "";
  }
}
async function refresh(initializeForm = true) {
  if (pending.value || !props.state.authenticated) return;
  const token = ++generation;
  const hostId = props.hostId;
  loading.value = true;
  error.value = "";
  try {
    const result = await props.api.readHostCodexSettings(hostId);
    if (!disposed && token === generation && hostId === props.hostId) {
      applyInformation(result, initializeForm);
      if (deviceLogin.value) {
        if (account.value?.type === "chatgpt") {
          stopPolling();
          deviceLogin.value = null;
          notice.value = "ChatGPT 账户已登录。";
        } else scheduleLoginCheck(hostId, deviceLogin.value.loginId, token);
      }
    }
  } catch (cause: any) {
    if (!disposed && token === generation && hostId === props.hostId) error.value = cause.message || "无法读取 Codex 设置";
  } finally { if (token === generation) loading.value = false; }
}
async function run(name: string, fn: (hostId: string) => Promise<any>, message?: string, allowBlocked = false) {
  if (pending.value || (!allowBlocked && blocked.value) || !props.state.authenticated) return;
  const token = ++generation;
  const hostId = props.hostId;
  operation.value = name;
  emit("busy", true);
  error.value = "";
  notice.value = "";
  try {
    const result = await fn(hostId);
    if (disposed || token !== generation || hostId !== props.hostId) return;
    if (message) notice.value = message;
    return result;
  } catch (cause: any) {
    if (!disposed && token === generation && hostId === props.hostId) error.value = cause.message || "Codex 设置操作失败";
  } finally {
    if (token === generation) { operation.value = ""; emit("busy", false); }
  }
}
function gatewayAddress(value: string) {
  const input = value.trim();
  const url = new URL(input);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.hash || url.search)
    throw new Error("请输入有效的 HTTP / HTTPS 中转地址，不包含账号、密码、查询参数或片段。");
  return input.replace(/\/+$/, "");
}
async function save() {
  if (provider.value === 'custom') return;
  const result = await run("save", async hostId => {
    const update: Record<string, string> = { provider: provider.value };
    if (provider.value === "gateway") {
      try { update.baseUrl = gatewayAddress(baseUrl.value); }
      catch (cause: any) { throw new Error(cause.message?.startsWith("请输入") ? cause.message : "请输入有效的中转地址，例如 https://api.example.com/v1"); }
      if (!apiKey.value.trim() && !reusableGatewayKey.value) throw new Error("请输入中转站 API 密钥");
      if (apiKey.value.trim()) update.apiKey = apiKey.value.trim();
      if (model.value.trim()) update.model = model.value.trim();
    }
    if (provider.value === "gcp" && model.value.trim()) update.model = model.value.trim();
    try { return await props.api.updateHostCodexProvider(hostId, update); }
    finally { apiKey.value = ""; }
  }, "模型提供方已更新，后续任务使用新配置。");
  if (result) {
    stopPolling();
    deviceLogin.value = null;
    applyInformation(result, true);
    if (result.warning) { notice.value = ""; error.value = result.warning; }
  }
}
async function saveReasoningSummary() {
  const value = reasoningSummary.value;
  if (!value || information.value?.reasoningSummary === undefined || information.value.reasoningSummary === value) return;
  const result = await run("reasoning-summary", async hostId => {
    await props.api.hostSettings(hostId).api.rpc("config/batchWrite", {
      edits: [{ keyPath: "model_reasoning_summary", value, mergeStrategy: "replace" }],
      filePath: information.value?.configPath || undefined,
      reloadUserConfig: true,
    });
    return props.api.readHostCodexSettings(hostId);
  });
  if (result) {
    applyInformation(result);
    if (result.reasoningSummary === value) notice.value = "已保存为这台主机的新会话摘要默认值。";
    else error.value = "已写入用户设置。主机报告的摘要选项不同，请检查配置层是否有覆盖。";
  }
}
function scheduleLoginCheck(hostId: string, loginId: string, token: number) {
  stopPolling();
  if (loginChecks >= 200) {
    notice.value = "登录状态自动检查已暂停，完成授权后可点击“检查登录状态”。";
    return;
  }
  pollTimer = setTimeout(async () => {
    if (disposed || hostId !== props.hostId || deviceLogin.value?.loginId !== loginId || token !== generation) return;
    try {
      loginChecks++;
      const value = await props.api.readHostCodexSettings(hostId);
      if (disposed || token !== generation || hostId !== props.hostId || deviceLogin.value?.loginId !== loginId) return;
      applyInformation(value);
      if (account.value?.type === "chatgpt") {
        deviceLogin.value = null;
        notice.value = "ChatGPT 账户已登录。";
        return;
      }
    } catch (cause: any) {
      if (disposed || token !== generation || hostId !== props.hostId) return;
      error.value = cause.message || "无法确认登录状态，可手动刷新重试。";
    }
    scheduleLoginCheck(hostId, loginId, token);
  }, 3000);
}
async function login() {
  const result = await run("login", hostId => props.api.loginHostCodexAccount(hostId, { type: "deviceAuth" }));
  if (!result) return;
  deviceLogin.value = result;
  loginChecks = 0;
  if (!loginUrl.value || !result.loginId || !result.userCode) {
    error.value = "主机没有返回有效的设备登录地址和验证码，请更新 Codex 后重试。";
    deviceLogin.value = null;
    return;
  }
  notice.value = "在浏览器打开登录页面，输入验证码完成授权。";
  scheduleLoginCheck(props.hostId, result.loginId, generation);
}
async function cancelLogin() {
  if (!deviceLogin.value?.loginId || pending.value || !props.state.authenticated) return;
  const hostId = props.hostId;
  const loginId = deviceLogin.value.loginId;
  await run("cancel", selectedHost => props.api.cancelHostCodexLogin(selectedHost, loginId), "已取消设备登录。", true);
  if (disposed || hostId !== props.hostId || loginId !== deviceLogin.value?.loginId) return;
  if (!error.value) { stopPolling(); deviceLogin.value = null; }
}
async function copyLoginCode() {
  if (!deviceLogin.value?.userCode) return;
  const hostId = props.hostId;
  const loginId = deviceLogin.value.loginId;
  try {
    await copyText(deviceLogin.value.userCode, () => {
      if (disposed || hostId !== props.hostId || loginId !== deviceLogin.value?.loginId) throw new Error("设备登录已变化，请重新复制验证码");
    });
    notice.value = "验证码已复制。";
  } catch (cause: any) { if (!disposed && hostId === props.hostId) error.value = cause.message || "无法复制验证码"; }
}
async function logout() {
  const result = await run("logout", async hostId => {
    await props.api.logoutHostCodexAccount(hostId);
    return props.api.readHostCodexSettings(hostId);
  }, "已退出此主机的 Codex 账户。");
  if (result) applyInformation(result, true);
}
watch(() => [props.hostId, props.state.authenticated, props.state.authenticationGeneration], () => {
  stopPolling();
  ++generation;
  information.value = null;
  provider.value = 'custom';
  deviceLogin.value = null;
  apiKey.value = "";
  baseUrl.value = "";
  model.value = "";
  reasoningSummary.value = "";
  error.value = "";
  notice.value = "";
  operation.value = "";
  loading.value = false;
  emit("busy", false);
  void refresh();
}, { immediate: true });
watch(() => !!props.maintenanceBusy || runtimeReconnecting.value, (busy, wasBusy) => {
  if (busy) {
    stopPolling();
    // A read started before maintenance may report the old CLI's capabilities.
    if (loading.value) { ++generation; loading.value = false; }
  }
  else if (wasBusy) void refresh(!information.value);
});
onBeforeUnmount(() => { disposed = true; ++generation; stopPolling(); apiKey.value = ""; emit("busy", false); });
</script>

<template>
  <section class="codex-settings" aria-label="Codex 设置">
    <div class="settings-title-row"><h3>Codex</h3><button class="icon-button" :disabled="pending" aria-label="刷新 Codex 设置" title="刷新 Codex 设置" @click="refresh()"><Icon :name="loading ? 'LoaderCircle' : 'RefreshCw'" :class="{ spin: loading }" :size="16" /></button></div>
    <p class="settings-description">切换所选主机的模型提供方和账户。更改会影响这台主机的 Codex，网页访问密码保持独立。</p>
    <section v-if="information" class="codex-current-provider" aria-label="当前生效提供方">
      <div><span>当前使用</span><strong>{{ currentProviderLabel }}<template v-if="information.providerId"> · {{ providerName }}</template></strong></div>
      <div v-if="information.providerId && providerName !== information.providerId"><span>提供方 ID</span><code>{{ information.providerId }}</code></div>
      <div v-if="information.baseUrl"><span>API 地址</span><code>{{ information.baseUrl }}</code></div>
      <div v-if="information.configPath"><span>用户配置</span><code>{{ information.configPath }}</code></div>
      <p>读取所选主机当前生效的配置；配置档和启动参数也可能影响结果。</p>
    </section>
    <div class="codex-provider-options" role="group" aria-label="模型提供方">
      <button :class="{ active: provider === 'official' }" :aria-pressed="provider === 'official'" :disabled="pending || !!deviceLogin" @click="provider = 'official'; apiKey = ''"><Icon name="Bot" :size="17" />官方账户</button>
      <button :class="{ active: provider === 'gateway' }" :aria-pressed="provider === 'gateway'" :disabled="pending || !!deviceLogin" @click="provider = 'gateway'"><Icon name="Globe" :size="17" />中转站</button>
      <button :class="{ active: provider === 'gcp' }" :aria-pressed="provider === 'gcp'" :disabled="pending || !!deviceLogin || !information?.supportsGcp" :title="information?.supportsGcp ? '使用所选主机的 Google Cloud 认证' : '需要 Codex 0.165.0 或更新版本'" @click="provider = 'gcp'; apiKey = ''"><Icon name="Cloud" :size="17" />Vertex AI</button>
      <button v-if="customProvider && currentProvider === 'custom'" :class="{ active: provider === 'custom' }" :aria-pressed="provider === 'custom'" :disabled="pending || !!deviceLogin" @click="provider = 'custom'; apiKey = ''"><Icon name="Settings2" :size="17" />自定义提供方</button>
    </div>
    <form class="codex-provider-form" @submit.prevent="save">
      <template v-if="provider === 'gateway'">
        <label class="form-label">中转站 URL<input v-model="baseUrl" class="text-input" type="url" aria-label="中转站 URL" placeholder="https://api.example.com/v1" autocomplete="off" :disabled="pending || !!blocked" required /></label>
        <p v-if="customProvider" class="codex-note">当前中转配置 {{ information.providerId }} 由主机管理。保存到网页中转设置时需要输入密钥，原有配置会保留。</p>
        <label class="form-label">API 密钥<input v-model="apiKey" class="text-input" type="password" aria-label="中转站 API 密钥" :placeholder="reusableGatewayKey ? '已配置，留空保留现有密钥' : '输入中转站 API 密钥'" autocomplete="new-password" spellcheck="false" :disabled="pending || !!blocked" /></label>
        <label class="form-label">模型<span class="optional">可选</span><input v-model="model" class="text-input" aria-label="中转站默认模型" placeholder="保留主机当前默认模型" autocomplete="off" :disabled="pending || !!blocked" /></label>
      </template>
      <template v-else-if="provider === 'gcp'">
        <p class="codex-note">使用 Google Cloud Vertex AI。请先在所选主机配置 <code>GOOGLE_CLOUD_PROJECT</code> 和 gcloud Application Default Credentials。区域可通过 <code>GOOGLE_CLOUD_LOCATION</code> 设置，留空使用原生默认值。网页沿用该主机的认证，保存后使用原生 <code>gcp</code> 提供方。</p>
        <label class="form-label">模型<span class="optional">可选</span><input v-model="model" class="text-input" aria-label="Vertex AI 默认模型" placeholder="保留主机当前默认模型" autocomplete="off" :disabled="pending || !!blocked" /></label>
      </template>
      <p v-else-if="provider === 'custom' && customProvider" class="codex-note">当前使用主机上的自定义提供方 {{ providerName }}。可在配置文件中调整，或选择上方提供方后保存切换。</p>
      <p v-else-if="provider === 'custom'" class="codex-note">连接主机后读取当前提供方。</p>
      <p v-else class="codex-note">使用 OpenAI 官方服务。先保存提供方，再登录 ChatGPT 账户。</p>
      <p v-if="blocked && !loading" class="codex-note">{{ blocked }}</p>
      <button class="button button-primary" type="submit" :disabled="pending || !!blocked || !!deviceLogin || provider === 'custom'"><Icon :name="operation === 'save' ? 'LoaderCircle' : 'Save'" :class="{ spin: operation === 'save' }" :size="15" />{{ operation === 'save' ? '保存中…' : '保存提供方' }}</button>
    </form>
    <div v-if="information?.provider === 'official' && provider === 'official'" class="codex-official-account">
      <h4>ChatGPT 账户</h4>
      <div v-if="account" class="codex-account-row"><Icon name="Bot" :size="22" /><div><strong>{{ account.email || (account.type === 'chatgpt' ? '已登录 ChatGPT' : account.type || '已登录') }}</strong><span>{{ account.planType || account.plan || '当前主机账户' }}</span></div><button class="button button-small button-secondary" :disabled="pending || !!blocked || !!deviceLogin" @click="logout">退出 Codex 账户</button></div>
      <button v-else-if="!deviceLogin" class="button button-secondary" :disabled="pending || !!blocked" @click="login"><Icon :name="operation === 'login' ? 'LoaderCircle' : 'ExternalLink'" :class="{ spin: operation === 'login' }" :size="15" />登录 ChatGPT</button>
      <div v-if="deviceLogin" class="codex-device-login">
        <p>在登录页面输入验证码</p>
        <div class="codex-device-code"><code>{{ deviceLogin.userCode }}</code><button class="icon-button" aria-label="复制登录验证码" title="复制登录验证码" @click="copyLoginCode"><Icon name="Copy" :size="16" /></button></div>
        <a v-if="loginUrl" :href="loginUrl" target="_blank" rel="noopener noreferrer" class="button button-secondary">打开登录页面<Icon name="ExternalLink" :size="14" /></a>
        <div class="codex-login-actions"><button class="button button-small button-secondary" :disabled="pending" @click="cancelLogin">取消登录</button><button class="button button-small button-secondary" :disabled="pending" @click="refresh(false)">检查登录状态</button></div>
      </div>
    </div>
    <form v-if="information?.reasoningSummary !== undefined" class="reasoning-summary-form" @submit.prevent="saveReasoningSummary">
      <label class="form-label">
        <span>新会话的推理摘要</span>
        <select v-model="reasoningSummary" class="text-input" :disabled="pending || !!blocked || !!deviceLogin">
          <option value="" disabled>主机默认</option>
          <option v-for="(label, value) in summaryOptions" :key="value" :value="value">{{ label }}</option>
        </select>
      </label>
      <button type="submit" class="button button-secondary" :disabled="pending || !!blocked || !!deviceLogin || !reasoningSummary || reasoningSummary === information.reasoningSummary">
        {{ operation === 'reasoning-summary' ? '保存中…' : '保存摘要设置' }}
      </button>
    </form>
    <p v-if="error" class="panel-error" role="alert"><Icon name="AlertCircle" :size="16" />{{ error }}</p>
    <p v-if="notice" class="settings-success" role="status"><Icon name="CheckCircle2" :size="16" />{{ notice }}</p>
    <CodexMemorySettings :api="api" :state="state" :host-id="hostId" :connected="!!information?.connected" :disabled="pending" />
  </section>
</template>

<style scoped>
.codex-current-provider { margin-top: 18px; padding: 14px 16px; border: 1px solid var(--border); border-radius: 10px; background: var(--soft); }
.codex-current-provider > div { display: grid; grid-template-columns: 70px minmax(0, 1fr); gap: 8px; margin-bottom: 8px; font-size: 11px; line-height: 1.6; }
.codex-current-provider span, .codex-current-provider p { color: var(--muted); }
.codex-current-provider strong { font-weight: 550; }
.codex-current-provider code { overflow-wrap: anywhere; white-space: pre-wrap; }
.codex-current-provider p { margin: 8px 0 0; font-size: 10px; line-height: 1.7; }
@media (max-width: 760px) { .codex-current-provider > div { font-size: 13px; } .codex-current-provider p { font-size: 12px; } }
.codex-provider-options { display:flex; flex-wrap:wrap; gap:8px; margin:20px 0; }
.codex-provider-options button { display:flex; align-items:center; justify-content:center; gap:8px; flex:1; min-width:110px; border:1px solid var(--border); border-radius:9px; padding:12px; font-size:12px; color:var(--muted); }
.codex-provider-options button.active { color:var(--text); background:var(--selected); border-color:var(--text); }
.codex-provider-form { display:flex; flex-direction:column; gap:17px; }
.codex-provider-form > .button { align-self:flex-end; }
.codex-note { color:var(--muted); font-size:11px; line-height:1.8; }
.reasoning-summary-form { display: flex; align-items: end; flex-wrap: wrap; gap: 10px; margin-top: 24px; padding-top: 18px; border-top: 1px solid var(--border); }
.reasoning-summary-form .form-label { flex: 1 1 150px; margin: 0; }
.reasoning-summary-form .button { min-height: 38px; }
.codex-official-account { margin-top:26px; border-top:1px solid var(--border); padding-top:22px; }
.codex-official-account h4 { margin-bottom:16px; font-size:13px; font-weight:500; }
.codex-account-row { display:flex; align-items:center; gap:12px; }
.codex-account-row > div { display:flex; flex-direction:column; gap:5px; flex:1; min-width:0; }
.codex-account-row strong { font-size:12px; font-weight:500; overflow-wrap:anywhere; }
.codex-account-row span { font-size:11px; color:var(--muted); }
.codex-device-login { display:flex; flex-direction:column; align-items:flex-start; gap:14px; }
.codex-device-login p { color:var(--muted); font-size:12px; }
.codex-device-login code { font-size:20px; letter-spacing:3px; font-weight:500; }
.codex-device-code { display:flex; align-items:center; gap:14px; }
.codex-login-actions { display:flex; gap:9px; }
.codex-settings > .panel-error, .codex-settings > .settings-success { margin-top:16px; }
@media(max-width:760px) { .codex-provider-options button { font-size:13px; min-height:44px; } .codex-note { font-size:13px; } .codex-provider-form > .button { min-height:42px; width:100%; } .codex-account-row { flex-wrap:wrap; } .codex-account-row > .button { margin-left:auto; min-height:38px; } .codex-account-row strong { font-size:14px; } .codex-account-row span, .codex-device-login p { font-size:12px; } }
</style>
