import { test, expect, login, slash, MockCodex } from './fixtures';

test('reasoning summaries are read and saved using the selected host settings', async ({ page, mock }) => {
  const remote = new MockCodex();
  mock.hosts.push({ id: 'remote-summary', name: '远端', kind: 'ssh', hostname: 'remote.example.test' });
  mock.hostMocks.set('remote-summary', remote);
  mock.config.model_reasoning_summary = null;
  remote.config.model_reasoning_summary = 'concise';
  const receive = (remote as any).receive.bind(remote);
  (remote as any).receive = (socket: any, request: any) => {
    if (request.method !== 'config/batchWrite') return receive(socket, request);
    remote.requests.push(request);
    remote.config.model_reasoning_summary = request.params.edits[0].value;
    socket.send(JSON.stringify({ id: request.id, result: { status: 'ok' } }));
  };
  await login(page);
  await page.locator('.settings-button').click();
  await page.locator('.settings-nav').getByRole('button', { name: 'Codex', exact: true }).click();
  const summary = page.getByRole('combobox', { name: '新会话的推理摘要', exact: true });
  await expect(summary).toHaveValue('');
  await page.getByLabel('设置主机', { exact: true }).selectOption('remote-summary');
  await expect(summary).toHaveValue('concise');
  await expect(summary.locator('option:not([disabled])')).toHaveText(['自动', '简洁', '详细', '关闭']);
  await summary.selectOption('none');
  await page.getByRole('button', { name: '保存摘要设置', exact: true }).click();
  await expect(page.getByText('已保存为这台主机的新会话摘要默认值。', { exact: true })).toBeVisible();
  expect(remote.request('config/batchWrite')?.params).toEqual({
    edits: [{ keyPath: 'model_reasoning_summary', value: 'none', mergeStrategy: 'replace' }],
    reloadUserConfig: true,
  });
  expect(mock.request('config/batchWrite')).toBeUndefined();
  await page.getByRole('button', { name: '刷新 Codex 设置', exact: true }).click();
  await expect(summary).toHaveValue('none');
  await page.getByLabel('设置主机', { exact: true }).selectOption('local');
  await expect(summary).toHaveValue('');
});

test('status displays native usage and confirmed permissions, including on a phone', async ({ page, mock }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let usedPercent = 45;
  const receive = (mock as any).receive.bind(mock);
  (mock as any).receive = (socket: any, request: any) => {
    if (request.method !== 'thread/resume' && request.method !== 'account/rateLimits/read') return receive(socket, request);
    mock.requests.push(request);
    const result = request.method === 'thread/resume' ? {
      thread: mock.threads.find(thread => thread.id === request.params.threadId),
      sandbox: { type: 'workspaceWrite', networkAccess: true, writableRoots: ['/approved/data'] },
      approvalPolicy: 'untrusted', approvalsReviewer: 'guardian_subagent',
      activePermissionProfile: { id: 'research', extends: ':workspace' },
    } : { rateLimits: { limitId: 'codex', primary: { usedPercent, windowDurationMins: 300 } } };
    socket.send(JSON.stringify({ id: request.id, result }));
  };
  await login(page);
  await page.getByRole('button', { name: '打开侧边栏', exact: true }).click();
  await page.locator('[data-section="recent"] .thread-row').first().click();
  await expect(page.getByText('历史保持可读', { exact: true })).toBeVisible();
  await expect.poll(() => mock.request('thread/resume')?.params.threadId).toBe('thread-existing');
  mock.emit('thread/tokenUsage/updated', {
    threadId: 'thread-existing', turnId: 'turn-history',
    tokenUsage: { last: { totalTokens: 120 }, total: { totalTokens: 340, inputTokens: 200 }, modelContextWindow: 600 },
  });
  await slash(page, 'status');
  const status = page.getByRole('dialog', { name: '会话状态', exact: true });
  await expect(status.getByRole('progressbar', { name: '上下文使用比例', exact: true })).toHaveAttribute('value', '20');
  await expect(status.getByText('340 tokens', { exact: true })).toBeVisible();
  await expect(status.getByRole('progressbar', { name: 'Codex 5 小时额度使用比例', exact: true })).toHaveAttribute('value', '45');
  await expect(status.getByText('工作区可写', { exact: true })).toBeVisible();
  await expect(status.getByText('research', { exact: true })).toBeVisible();
  await expect(status.getByText('Guardian', { exact: true })).toBeVisible();
  await expect(status.getByText('/approved/data', { exact: true })).toBeVisible();
  expect(await status.evaluate(element => element.scrollWidth)).toBeLessThanOrEqual(390);
  expect(mock.request('turn/start')).toBeUndefined();
  usedPercent = 64;
  mock.emit('account/rateLimits/updated', {});
  await expect(status.getByRole('progressbar', { name: 'Codex 5 小时额度使用比例', exact: true })).toHaveAttribute('value', '64');
  await page.keyboard.press('Escape');
  await expect(status).toHaveCount(0);
  await page.getByRole('combobox', { name: '选择权限' }).selectOption('read-only');
  await page.getByRole('button', { name: '上下文 20%', exact: true }).click();
  await page.getByRole('button', { name: '会话状态', exact: true }).click();
  await expect(status.getByText('工作区可写', { exact: true })).toBeVisible();
  await expect(status.getByText('只读', { exact: true })).toHaveCount(0);
});
