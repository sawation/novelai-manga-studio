import { expect, test, type Page } from '@playwright/test'

type Request = { input: string; action: string; parameters: { seed: number; n_samples: number; image?: string } }
type Fixture = { requests: Request[]; concurrency: number; maxConcurrency: number; waiting: boolean; release?: () => void;
  gateAfter: number; waitGenerate?: boolean; rejectStatus?: number; timeout?: boolean; storageFailure?: boolean; quota?: boolean; hang?: boolean }
type PanelRow = { id: string; activeId: string; candidates: { id: string; assetId: string; settings: { seed: number } }[] }
type DBRows = {
  projects: { id: string; pages: { id: string; name: string; panels: PanelRow[] }[] }[]
  batches: { tasks: { state: string; pageId: string; panelId: string; id: string; request: { settings: { seed: number } } }[]; state: string }[]
}
declare global { interface Window { batchTest: Fixture } }

const frames = [[5, 5, 95, 24], [5, 27, 95, 47], [5, 50, 95, 70], [5, 73, 95, 95]]
const script = (label: string, pages = 1, panels = 4) => ({ version: 4, pages: Array.from({ length: pages }, (_, p) => ({
  name: label + ' ' + (p + 1), panels: frames.slice(0, panels).map((frame, n) => ({ frame, shot: {}, prompt: label + '-p' + (p + 1) + '-g' + (n + 1) })),
})) })
const latest = (data: DBRows) => data.batches.at(-1)!
const onlyProject = (data: DBRows) => data.projects[0]!

async function bridge(page: Page) {
  await page.addInitScript(() => {
    const fixture: Fixture = { requests: JSON.parse(localStorage.getItem('fake-novelai-requests') ?? '[]'),
      concurrency: 0, maxConcurrency: Number(localStorage.getItem('fake-novelai-max') ?? 0), waiting: false, gateAfter: -1 }
    window.batchTest = fixture
    window.mangaNative = {
      async tokenStatus() { return { saved: true } },
      async setToken() {},
      async clearToken() {},
      async saveFile() { return { saved: true } },
      async novelRequest({ operation, payload }) {
        const json = (body: object, status = 200) => ({ status, contentType: 'application/json', base64: btoa(JSON.stringify(body)) })
        if (operation !== 'generate') {
          if (fixture.gateAfter === fixture.requests.length) {
            fixture.waiting = true
            await new Promise<void>(resolve => { fixture.release = resolve })
            fixture.waiting = false
          }
          return json({ tier: 3, active: true, trainingStepsLeft: 2000, usage: { percent: fixture.quota ? 0 : 73 } })
        }
        const input = payload as Request
        fixture.concurrency++
        fixture.maxConcurrency = Math.max(fixture.concurrency, fixture.maxConcurrency)
        fixture.requests.push(input)
        localStorage.setItem('fake-novelai-requests', JSON.stringify(fixture.requests))
        localStorage.setItem('fake-novelai-max', String(fixture.maxConcurrency))
        try {
          await new Promise(resolve => setTimeout(resolve, 10))
          if (fixture.hang) await new Promise(() => {})
          if (fixture.waitGenerate) {
            fixture.waiting = true
            await new Promise<void>(resolve => { fixture.release = resolve })
            fixture.waiting = false
          }
          if (fixture.timeout) throw new Error('Simulated transport timeout')
          if (fixture.rejectStatus) return json({}, fixture.rejectStatus)
          if (fixture.storageFailure) {
            const original = IDBObjectStore.prototype.put
            IDBObjectStore.prototype.put = function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
              if (this.name === 'assets') {
                IDBObjectStore.prototype.put = original
                this.transaction.abort()
                return original.call(this, value, key)
              }
              return original.call(this, value, key)
            }
            fixture.storageFailure = false
          }
          const canvas = document.createElement('canvas')
          canvas.width = canvas.height = 16
          const ctx = canvas.getContext('2d')!
          ctx.fillStyle = '#' + String(input.parameters.seed % 1000).padStart(3, '0')
          ctx.fillRect(0, 0, 16, 16)
          return json({ images: [{ image: canvas.toDataURL('image/png').split(',')[1], seed: input.parameters.seed }] })
        } finally { fixture.concurrency-- }
      },
    }
  })
}

async function data(page: Page): Promise<DBRows> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('novelai-manga-studio')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const read = (name: string) => new Promise(resolve => {
      const query = db.transaction(name).objectStore(name).getAll()
      query.onsuccess = () => resolve(query.result)
    })
    const out = { projects: await read('projects'), batches: await read('generationBatches') } as DBRows
    db.close()
    out.batches.sort((a, b) => (a as { startedAt?: number }).startedAt! - (b as { startedAt?: number }).startedAt!)
    return out
  })
}

async function create(page: Page) {
  await bridge(page)
  await page.goto('/')
  await page.getByLabel('项目名称', { exact: true }).fill('队列验收')
  await page.getByRole('button', { name: '创建项目' }).click()
  await expect(page.getByTestId('paper')).toBeVisible()
}

async function addPages(page: Page, value: ReturnType<typeof script>) {
  const toolbar = page.getByRole('button', { name: '脚本', exact: true })
  if (await toolbar.isVisible()) await toolbar.click()
  else await page.getByRole('button', { name: '导入分镜脚本', exact: true }).click()
  await page.getByLabel('分镜脚本 JSON').fill(JSON.stringify(value))
  await page.getByRole('button', { name: '导入并追加分镜' }).click()
  await expect(page.getByText('已追加 ' + value.pages.length + ' 页分镜', { exact: true })).toBeVisible()
}

const inspector = (page: Page) => page.getByRole('complementary', { name: '编辑属性' })
const drawQueue = (page: Page) => page.getByRole('region', { name: '绘制队列', exact: true })
const count = (page: Page) => page.evaluate(() => window.batchTest.requests.length)
const drawing = (page: Page) => inspector(page).getByRole('button', { name: '生图', exact: true })
async function choose(page: Page, name: string) {
  await page.getByRole('button', { name, exact: true }).click()
  await expect(page.getByRole('region', { name: '批量绘制预检' })).toBeVisible()
}
const start = (page: Page) => page.getByRole('button', { name: '开始绘制', exact: true })
async function done(page: Page, amount: number) {
  await expect(drawQueue(page)).toContainText('已结束', { timeout: 20_000 })
  await expect(drawQueue(page).getByRole('status')).toContainText('已保存 ' + amount + '/' + amount)
  expect(await count(page)).toBeGreaterThanOrEqual(amount)
}

test('exact five imported pages: 40 candidates, reads in order, pauses after 17 and resumes only 23', async ({ page }) => {
  await create(page)
  await addPages(page, script('OLD', 11))
  await page.getByRole('button', { name: '脚本', exact: true }).click()
  const newest = script('NEW', 5).pages.map((item, i) => ({
    name: 'Page_' + (i + 1) + '.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ version: 4, ...item })),
  }))
  await page.getByLabel('选择 JSON 文件').setInputFiles(newest.reverse())
  await expect(page.getByLabel('分镜脚本 JSON')).toHaveValue(/NEW 5/)
  await page.getByRole('button', { name: '导入并追加分镜' }).click()
  await expect(page.getByText('已追加 5 页分镜', { exact: true })).toBeVisible()
  await choose(page, '绘制本次导入的 5 页')
  expect(await count(page)).toBe(0)
  await expect(page.getByRole('region', { name: '批量绘制预检' })).toContainText('待绘 5 页 · 20 格 · 40 张')
  await page.evaluate(() => { window.batchTest.gateAfter = 17 })
  await start(page).evaluate((button: HTMLButtonElement) => { button.click(); button.click() })
  await expect.poll(() => page.evaluate(() => window.batchTest.waiting), { timeout: 20_000 }).toBe(true)
  await expect(drawQueue(page).getByRole('status')).toContainText('已保存 17/40')
  await drawQueue(page).getByRole('button', { name: '暂停', exact: true }).click()
  await page.evaluate(() => { window.batchTest.gateAfter = -1; window.batchTest.release?.() })
  await expect(drawQueue(page)).toContainText('已暂停')
  const paused = await data(page)
  expect(latest(paused).tasks.filter(t => t.state === 'saved')).toHaveLength(17)
  expect(await count(page)).toBe(17)
  await page.reload()
  await drawing(page).click()
  await expect(drawQueue(page)).toContainText('已暂停')
  // Moving to another page while generating never decides which target receives the image.
  await drawQueue(page).getByRole('button', { name: '继续', exact: true }).click()
  await page.getByRole('button', { name: /^OLD 2 / }).click()
  await done(page, 40)
  const stored = await data(page)
  const doc = onlyProject(stored)
  expect(doc.pages).toHaveLength(17)
  expect(doc.pages.slice(0, 12).flatMap(p => p.panels).flatMap(p => p.candidates)).toHaveLength(0)
  expect(doc.pages.slice(12).map(p => p.panels.map(p => p.candidates.length))).toEqual(Array.from({ length: 5 }, () => [2, 2, 2, 2]))
  const persisted = latest(stored)
  const expectedTargets = doc.pages.slice(12).flatMap(p => p.panels.flatMap(panel => [1, 2].map(() => [p.id, panel.id])))
  expect(persisted.tasks.map(task => [task.pageId, task.panelId])).toEqual(expectedTargets)
  expect(await page.evaluate(() => window.batchTest.maxConcurrency)).toBe(1)
  const calls = await page.evaluate(() => window.batchTest.requests)
  expect(calls).toHaveLength(40)
  expect(calls.map(call => /NEW-p\d+-g\d+/.exec(call.input)?.[0])).toEqual(
    Array.from({ length: 5 }, (_, p) => Array.from({ length: 4 }, (_, n) => [1, 2].map(() => 'NEW-p' + (p + 1) + '-g' + (n + 1))).flat()).flat())
  expect(calls.every(call => call.parameters.n_samples === 1)).toBe(true)
  await choose(page, '绘制本次导入的 5 页')
  await expect(start(page)).toBeDisabled()
  expect(await count(page)).toBe(40)
})

test('fill skips completed; redraw creates two per panel, rollback keeps them, then lock skips a panel', async ({ page }) => {
  await create(page)
  await addPages(page, script('REDO'))
  await choose(page, '绘制本次导入的 1 页')
  await start(page).click()
  await done(page, 8)
  const snapshot = (await data(page)).projects[0]!.pages[1]!
  await choose(page, '补齐本页')
  await expect(start(page)).toBeDisabled()
  expect(await count(page)).toBe(8)
  await choose(page, '重绘本页')
  await start(page).click()
  await done(page, 8)
  expect(await count(page)).toBe(16)
  const reworked = (await data(page)).projects[0]!.pages[1]!
  expect(reworked.panels.map(p => p.candidates.length)).toEqual([4, 4, 4, 4])
  reworked.panels.forEach((panel, i) => {
    expect(panel.activeId).toBe(panel.candidates[2]!.id)
    expect(panel.candidates.slice(0, 2)).toEqual(snapshot.panels[i]!.candidates)
    expect(new Set(panel.candidates.map(c => c.settings.seed)).size).toBe(4)
  })
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: '恢复上一版（保留新候选）' }).click()
  await expect.poll(async () => (await data(page)).projects[0]!.pages[1]!.panels.map(p => p.activeId))
    .toEqual(snapshot.panels.map(p => p.activeId))
  expect(await count(page)).toBe(16)
  await inspector(page).getByLabel('锁定此格（批量默认跳过）').check()
  await choose(page, '重绘本页')
  await expect(page.getByRole('region', { name: '批量绘制预检' })).toContainText('3 格 · 6 张')
  await start(page).click()
  await done(page, 6)
  expect(await count(page)).toBe(22)
  expect((await data(page)).projects[0]!.pages[1]!.panels.map(p => p.candidates.length)).toEqual([4, 6, 6, 6])
})

test('429 and Opus quota pause; ambiguous responses are never submitted again without explicit authorization', async ({ page }) => {
  await create(page)
  await addPages(page, script('ERROR', 1, 2))
  await page.evaluate(() => { window.batchTest.quota = true })
  await choose(page, '绘制本次导入的 1 页')
  await start(page).click()
  await expect(drawQueue(page)).toContainText('无法确认剩余 Opus 生图额度')
  expect(await count(page)).toBe(0)
  await page.evaluate(() => { window.batchTest.quota = false; window.batchTest.rejectStatus = 429 })
  await drawQueue(page).getByRole('button', { name: '仅重试失败项' }).click()
  await expect(drawQueue(page)).toContainText('请求过于频繁')
  expect(await count(page)).toBe(1)
  await page.evaluate(() => { window.batchTest.rejectStatus = undefined; window.batchTest.timeout = true })
  await drawQueue(page).getByRole('button', { name: '仅重试失败项' }).click()
  await expect(drawQueue(page)).toContainText('可能重复扣费')
  expect(await count(page)).toBe(2)
  await page.reload()
  await drawing(page).click()
  await expect(drawQueue(page)).toContainText('结果未知')
  await drawQueue(page).getByRole('button', { name: '继续', exact: true }).click()
  await expect(drawQueue(page)).toContainText('请先处理失败项或结果未知项')
  expect(await count(page)).toBe(2)
  await drawQueue(page).getByRole('button', { name: '跳过此项' }).click()
  await drawQueue(page).getByRole('button', { name: '继续', exact: true }).click()
  await expect(drawQueue(page)).toContainText('已结束')
  expect(await count(page)).toBe(5)
  expect(latest(await data(page)).tasks.map(job => job.state)).toEqual(['skipped', 'saved', 'saved', 'saved'])
})

test('an interrupted in-flight request is unknown after restart; stopping does not launch a new one', async ({ page }) => {
  await create(page)
  await addPages(page, script('CRASH', 1, 2))
  await page.evaluate(() => { window.batchTest.hang = true })
  await choose(page, '绘制本次导入的 1 页')
  await start(page).click()
  await expect.poll(() => count(page)).toBe(1)
  expect(latest(await data(page)).tasks[0]!.state).toBe('sending')
  await page.reload()
  await drawing(page).click()
  await expect(drawQueue(page)).toContainText('上次应用退出时请求仍在发送')
  expect(await count(page)).toBe(1)
  await drawQueue(page).getByRole('button', { name: '停止', exact: true }).click()
  await expect(drawQueue(page)).toContainText('已停止')
  expect(await count(page)).toBe(1)
})

test('offline never sends; if result storage fails retry persists it without another submission', async ({ page, context }) => {
  await create(page)
  await addPages(page, script('STORAGE', 1, 1))
  await choose(page, '绘制本次导入的 1 页')
  await context.setOffline(true)
  await start(page).click()
  await expect(drawQueue(page)).toContainText('设备离线，尚未发送')
  expect(await count(page)).toBe(0)
  await context.setOffline(false)
  await page.evaluate(() => { window.batchTest.storageFailure = true })
  await drawQueue(page).getByRole('button', { name: '仅重试失败项' }).click()
  await expect(drawQueue(page)).toContainText('已收到图片，但存储失败')
  expect(await count(page)).toBe(1)
  await drawQueue(page).getByRole('button', { name: '继续', exact: true }).click()
  await done(page, 2)
  expect(await count(page)).toBe(2)
})

test('redraw freezes the selected img2img base; loss of an asset stops before dispatch', async ({ page }) => {
  await create(page)
  await addPages(page, script('SOURCE', 1, 1))
  await choose(page, '绘制本次导入的 1 页')
  await start(page).click()
  await done(page, 2)
  const original = onlyProject(await data(page)).pages[1]!.panels[0]!
  await drawing(page).click()
  await inspector(page).getByLabel('仅按 Opus 条件发送').uncheck()
  await drawing(page).click()
  await inspector(page).getByRole('combobox', { name: /生成方式/ }).selectOption('img2img')
  await choose(page, '重绘本页')
  await start(page).click()
  await done(page, 2)
  const inputs = await page.evaluate(() => window.batchTest.requests.map(request => request.parameters.image))
  expect(inputs).toHaveLength(4)
  expect(inputs[0]).toBeUndefined()
  expect(inputs[2]).toBeTruthy()
  expect(inputs[2]).toEqual(inputs[3])
  await page.getByRole('button', { name: '使用候选 1', exact: true }).click()
  await page.evaluate(async id => {
    const database = await new Promise<IDBDatabase>(resolve => {
      const request = indexedDB.open('novelai-manga-studio')
      request.onsuccess = () => resolve(request.result)
    })
    await new Promise<void>(resolve => {
      const tx = database.transaction('assets', 'readwrite')
      tx.objectStore('assets').delete(id)
      tx.oncomplete = () => resolve()
    })
    database.close()
  }, original.candidates[0]!.assetId)
  await choose(page, '重绘本页')
  await start(page).click()
  await expect(drawQueue(page)).toContainText('底图或精准参考文件不存在')
  expect(await count(page)).toBe(4)
})

test('stop during a live request saves exactly the received result without dispatching more', async ({ page }) => {
  await create(page)
  await addPages(page, script('STOP', 1, 2))
  await page.evaluate(() => { window.batchTest.waitGenerate = true })
  await choose(page, '绘制本次导入的 1 页')
  await start(page).click()
  await expect.poll(() => page.evaluate(() => window.batchTest.waiting)).toBe(true)
  await drawQueue(page).getByRole('button', { name: '停止', exact: true }).click()
  await page.evaluate(() => { window.batchTest.waitGenerate = false; window.batchTest.release?.() })
  await expect(drawQueue(page)).toContainText('已停止')
  await expect(drawQueue(page)).toContainText('已保存 1/4')
  expect(await count(page)).toBe(1)
  expect(latest(await data(page)).tasks.map(job => job.state)).toEqual(['saved', 'pending', 'pending', 'pending'])
})

test('editing the target while it generates stages the returned image and never replaces the edited panel', async ({ page }) => {
  await create(page)
  await addPages(page, script('EDIT', 1, 1))
  await page.evaluate(() => { window.batchTest.waitGenerate = true })
  await choose(page, '绘制本次导入的 1 页')
  await start(page).click()
  await expect.poll(() => page.evaluate(() => window.batchTest.waiting)).toBe(true)
  const prompt = inspector(page).getByLabel('正向提示词', { exact: true })
  await prompt.fill('updated drawing kept')
  await prompt.blur()
  await page.evaluate(() => { window.batchTest.waitGenerate = false; window.batchTest.release?.() })
  await expect(drawQueue(page)).toContainText('目标已变化，未覆盖分镜')
  expect(onlyProject(await data(page)).pages[1]!.panels[0]!.candidates).toHaveLength(0)
  expect(latest(await data(page)).tasks[0]!.state).toBe('received')
  await drawQueue(page).getByRole('button', { name: '保留为候选，不切换', exact: true }).click()
  await expect.poll(async () => onlyProject(await data(page)).pages[1]!.panels[0]!.candidates.length).toBe(1)
  expect(onlyProject(await data(page)).pages[1]!.panels[0]!.activeId).toBeNull()
  expect(await count(page)).toBe(1)
  await expect(prompt).toHaveValue('updated drawing kept')
})
