import { test, expect, login } from './fixtures';

const pluginIcon = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="6"/></svg>').toString('base64')}`;

function integrations(mock:any) {
  mock.plugins=[
    {id:'documents@openai-primary-runtime',name:'documents',displayName:'Documents',description:'Create and edit documents',enabled:true,icon:pluginIcon},
    {id:'pdf@openai-primary-runtime',name:'pdf',displayName:'PDF',description:'Read and create PDFs',enabled:false,icon:'data:image/png;base64,invalid'},
  ];
  const receive=mock.receive.bind(mock);
  mock.receive=(socket:any,request:any)=>{
    if(request.method==='app/list') {
      mock.requests.push(request);
      return socket.send(JSON.stringify({id:request.id,result:{data:[
        {id:'drive_123',name:'Google Drive',description:'Search files',isAccessible:true,isEnabled:true},
        {id:'slack_123',name:'Slack',description:'Messages',isAccessible:false,isEnabled:true},
      ],nextCursor:null}}));
    }
    return receive(socket,request);
  };
}

test('at menu exposes installed bundles and connected apps, preserving official structured input',async({page,mock})=>{
  integrations(mock);await login(page);
  const input=page.getByRole('textbox',{name:'消息输入框'});
  await input.fill('@');
  const menu=page.getByRole('listbox',{name:'插件、应用、模式与文件'});
  const documents = menu.getByRole('option').filter({hasText:'Documents'});
  await expect(documents.locator('img')).toHaveJSProperty('naturalWidth', 16);
  await expect(documents.locator('.picker-plugin-icon svg')).toBeHidden();
  const pdf = menu.getByRole('option').filter({hasText:'PDF'});
  await expect(pdf).toBeDisabled();
  await expect(pdf.locator('img')).toBeHidden();
  await expect(pdf.locator('.picker-plugin-icon svg')).toBeVisible();
  await expect(menu.getByRole('option').filter({hasText:'Slack'})).toBeDisabled();
  await menu.getByRole('option').filter({hasText:'Documents'}).click();
  await expect(input).toHaveValue('[@Documents](plugin://documents@openai-primary-runtime) ');
  expect(mock.request('turn/start')).toBeUndefined();
  await input.fill('[@Documents](plugin://documents@openai-primary-runtime) 整理文档');
  await page.getByRole('button',{name:'发送消息',exact:true}).click();
  await expect.poll(()=>mock.request('turn/start')?.params.input).toContainEqual({type:'mention',name:'Documents',path:'plugin://documents@openai-primary-runtime'});
  await expect(page.locator('.user-integration-mention')).toHaveText('@Documents');
  await expect(page.locator('.user-bubble')).not.toContainText('plugin://');
});

test('phone history displays integration labels and preserves math, code examples, and editable source', async ({ page, mock }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const mention = '[@PlotLab](plugin://plotlab@plotlab-local)';
  const example = '[@Example](plugin://example@local)';
  const source = `在 ${mention} 用 $x^2$ 绘图。\n\n\`${example}\`\n\n~~~md\n${example}\n~~~`;
  mock.turns.get('thread-existing')![0].items[0].content = [{ type: 'text', text: source, text_elements: [] }];
  await login(page);
  await page.getByRole('button', { name: '打开侧边栏', exact: true }).click();
  await page.locator('[data-section="recent"] .thread-row').first().click();

  const user = page.locator('[data-selection-item-id="history-user"]');
  await expect(user.locator('.user-integration-mention')).toHaveText('@PlotLab');
  await expect(user).not.toContainText('plugin://plotlab@plotlab-local');
  await expect(user).toContainText(example);
  await expect(user.locator('.katex')).toHaveCount(1);
  await user.locator('..').getByRole('button', { name: '编辑消息', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '编辑消息内容' })).toHaveValue(source);
});

test('app selection works by keyboard and references survive draft restoration',async({page,mock})=>{
  integrations(mock);await login(page);
  const input=page.getByRole('textbox',{name:'消息输入框'});
  await input.fill('@Google');
  await expect(page.getByRole('option').filter({hasText:'Google Drive'})).toBeVisible();
  await input.press('Enter');
  await expect(input).toHaveValue('[@Google Drive](app://drive_123) ');
  await input.fill('[@Google Drive](app://drive_123) 查找文档');
  await page.reload();await expect(input).toHaveValue('[@Google Drive](app://drive_123) 查找文档');
  await page.getByRole('button',{name:'发送消息',exact:true}).click();
  await expect.poll(()=>mock.request('turn/start')?.params.input).toContainEqual({type:'mention',name:'Google Drive',path:'app://drive_123'});
});

test('phone at choices respond to touch while a slow plugin inventory leaves typing available',async({page,mock})=>{
  await page.setViewportSize({width:390,height:844});integrations(mock);await login(page);
  const input=page.getByRole('textbox',{name:'消息输入框'});
  await input.fill('@Doc');
  const option=page.getByRole('option').filter({hasText:'Documents'});
  await expect(option).toBeVisible();await option.click();
  await expect(input).toHaveValue('[@Documents](plugin://documents@openai-primary-runtime) ');
  await expect(input).toBeEditable();
  expect(mock.request('turn/start')).toBeUndefined();
});
