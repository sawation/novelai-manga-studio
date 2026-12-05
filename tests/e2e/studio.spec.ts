import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { strFromU8, unzipSync } from 'fflate'
import { clone, newCharacter, newProject, type Project } from '../../src/core/model'

async function create(page: Page) {
  await page.goto('/')
  await page.getByRole('textbox', { name: '项目名称' }).fill('放学后的教室')
  await page.getByRole('button', { name: '创建项目' }).click()
  await expect(page.getByTestId('paper')).toBeVisible()
}
function panels(page: Page) {
  return page.getByTestId('paper').locator('g[data-panel]:not([data-bubble])')
}
async function selectFirst(page: Page) { await panels(page).first().locator('polygon[pointer-events="all"]').click() }
async function exportAs(page: Page, type: 'page' | 'pages' | 'project') {
  await page.getByRole('button', { name: '导出', exact: true }).click()
  await page.getByLabel('导出内容').selectOption(type)
  const downloaded = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出文件' }).click()
  return downloaded
}

test('fills a page with offline Mock candidates without a native bridge', async ({ page }) => {
  await create(page)
  await expect(panels(page)).toHaveCount(6)
  await selectFirst(page)
  const inspector = page.getByRole('complementary', { name: '编辑属性' })
  await inspector.getByRole('button', { name: '生图', exact: true }).click()
  const preview = inspector.getByRole('button', { name: '生成整页离线预览' })
  await preview.click()
  await expect(page.getByText('已保存 12 张离线预览', { exact: true })).toBeVisible()
  await expect(inspector.getByRole('button', { name: '导出整页 PNG' })).toBeEnabled()
  await expect(inspector.getByRole('button', { name: '使用候选 2' })).toBeVisible()
  await expect(preview).toBeDisabled()
})

test('confirms one request at a time, resumes in reading order after failure, and exports the chosen page', async ({ page }) => {
  await page.addInitScript(() => {
    const requests: { input: string; action: string; parameters: {
      n_samples: number; width: number; height: number; steps: number; scale: number; sampler: string;
      negative_prompt: string; image?: string; mask?: string;
    } }[] = []
    const output: { name: string; bytes: number[] }[] = []
    const captured = { requests, output, backup: [] as number[] }
    Object.assign(window, { testGeneration: captured })
    window.mangaNative = {
      async tokenStatus() { return { saved: true } },
      async setToken() {},
      async clearToken() {},
      async saveFile({ name, data }) {
        output.push({ name, bytes: [...data.slice(0, 8)] })
        if (name.endsWith('.manga.zip')) captured.backup = [...data]
        return { saved: true }
      },
      async novelRequest({ operation, payload }) {
        const json = (body: object, status = 200) => ({ status, contentType: 'application/json', base64: btoa(JSON.stringify(body)) })
        if (operation !== 'generate') return json({ tier: 3, active: true,
          trainingStepsLeft: { fixedTrainingStepsLeft: 200, purchasedTrainingSteps: 21 }, usage: { percent: 73 } })
        const input = payload as (typeof requests)[number]
        requests.push(input)
        if (requests.length === 3) return json({}, 503)
        const canvas = document.createElement('canvas')
        canvas.width = input.action === 'infill' ? input.parameters.width : 48
        canvas.height = input.action === 'infill' ? input.parameters.height : 48
        const context = canvas.getContext('2d')!
        const images = Array.from({ length: input.parameters.n_samples }, (_, index) => {
          context.fillStyle = input.action === 'infill' || index ? '#165985' : '#a32749'
          context.fillRect(0, 0, canvas.width, canvas.height)
          return { image: canvas.toDataURL('image/png').split(',')[1], seed: 100 + index }
        })
        return json({ images })
      },
    }
  })
  await create(page)
  await page.getByRole('button', { name: '导入分镜脚本', exact: true }).click()
  const script = { version: 2, name: '桥上', next: '下页读信', panels: [
    { frame: [4, 5, 96, 47], shot: { action: '递出信' }, prompt: 'Wide shot on a bridge.', say: [['千', '给你'], ['遥', '等等']] },
    { frame: [[5, 51], [94, 52], [86, 95], [5, 95]], shot: { action: '盯住信封' }, prompt: 'Close-up of an envelope.' },
  ] }
  await page.getByLabel('分镜脚本 JSON').fill('```json\n' + JSON.stringify(script) + '\n```')
  await page.getByRole('button', { name: '导入并追加分镜' }).click()
  await expect(panels(page)).toHaveCount(2)
  const letters = page.getByTestId('paper').locator('text')
  const fills = await letters.evaluateAll(nodes => nodes.map(node => node.parentElement?.getAttribute('fill')))
  expect(fills).toEqual(expect.arrayContaining(['#a32749', '#165985']))
  const inspector = page.getByRole('complementary', { name: '编辑属性' })
  await inspector.getByRole('button', { name: '生图', exact: true }).click()
  await expect(inspector.getByText('221', { exact: true })).toBeVisible()
  await expect(inspector.getByText('73%', { exact: true })).toBeVisible()
  await inspector.getByLabel('项目画风提示词').fill('detailed ink linework')
  await inspector.getByLabel('项目画风提示词').blur()
  await inspector.getByLabel('项目画风负面提示词').fill('color bleed')
  await inspector.getByLabel('项目画风负面提示词').blur()
  await expect(inspector.getByLabel('仅按 Opus 条件发送')).toBeChecked()
  await expect(inspector.getByLabel('生图服务')).toHaveCount(0)
  await expect(inspector.getByLabel('步数')).toHaveValue('28')
  await inspector.getByLabel('步数').fill('23')
  await inspector.getByLabel('步数').blur()
  await inspector.getByRole('button', { name: '当前格采用推荐设置' }).click()
  await expect(inspector.getByLabel('步数')).toHaveValue('28')
  await inspector.getByLabel('步数').fill('23')
  await inspector.getByLabel('步数').blur()
  await page.getByRole('button', { name: '应用到本页' }).click()
  await page.getByRole('button', { name: '本页采用推荐设置' }).click()
  const nextImage = inspector.getByRole('button', { name: '补本页下一张', exact: true })
  const confirmImage = inspector.getByRole('button', { name: '确认生成', exact: true })
  const requestCount = () => page.evaluate(() => (window as Window & { testGeneration?: { requests: unknown[] } }).testGeneration?.requests.length)
  async function prepareImage(previousRequests: number, panel: number) {
    await nextImage.click()
    await expect(inspector.getByText(new RegExp('生成第 ' + panel + ' 格的 1 张图'))).toBeVisible()
    expect(await requestCount()).toBe(previousRequests)
  }
  for (const [previousRequests, panel] of [[0, 1], [1, 1], [2, 2]] as const) {
    await prepareImage(previousRequests, panel)
    await confirmImage.click()
    await expect.poll(requestCount).toBe(previousRequests + 1)
  }
  await expect(page.getByRole('alert')).toContainText('本轮已保存 0 张')
  await expect(page.getByRole('button', { name: '使用候选 1' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: '使用候选 2' }).click()
  for (const previousRequests of [3, 4]) {
    await prepareImage(previousRequests, 2)
    await confirmImage.click()
    await expect.poll(requestCount).toBe(previousRequests + 1)
  }
  await expect(nextImage).toBeDisabled()
  await expect(page.getByRole('button', { name: '导出整页 PNG' })).toBeEnabled()
  await expect(page.getByRole('button', { name: '使用候选 2' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: '导出整页 PNG' }).click()
  await expect(page.getByText('文件已导出')).toBeVisible()
  const result = await page.evaluate(() => (window as typeof window & {
    testGeneration: { requests: { input: string; parameters: {
      n_samples: number; steps: number; scale: number; sampler: string; negative_prompt: string;
    } }[]; output: unknown[] }
  }).testGeneration)
  const qualitySuffix = ', very aesthetic, masterpiece, no text'
  expect(result.requests.map(item => [item.input, item.parameters.n_samples])).toEqual([
    ...Array.from({ length: 2 }, () => ['detailed ink linework, Wide shot on a bridge.' + qualitySuffix, 1]),
    ...Array.from({ length: 3 }, () => ['detailed ink linework, Close-up of an envelope.' + qualitySuffix, 1]),
  ])
  for (const { parameters } of result.requests) expect(parameters).toMatchObject({
    steps: 28, scale: 5.5, sampler: 'k_euler_ancestral',
    negative_prompt: expect.stringContaining('bad anatomy'),
  })
  expect(result.output).toEqual([{ name: '桥上.png', bytes: [137, 80, 78, 71, 13, 10, 26, 10] }])

  await inspector.getByRole('button', { name: '分镜', exact: true }).click()
  await inspector.getByText('镜头与剧本', { exact: true }).click()
  await inspector.getByLabel('当前格英文生图正文').fill('The student steps back on the bridge.')
  await inspector.getByLabel('当前格英文生图正文').blur()
  await inspector.getByRole('button', { name: '生图', exact: true }).click()
  for (const candidate of [3, 4]) {
    await inspector.getByRole('button', { name: '重新生成当前格' }).click()
    await confirmImage.click()
    await expect(inspector.getByRole('button', { name: '使用候选 ' + candidate })).toBeVisible()
  }
  await expect(inspector.getByRole('button', { name: '使用候选 4' })).toBeVisible()
  const lastInput = () => page.evaluate(() => (window as typeof window & {
    testGeneration: { requests: { input: string }[] }
  }).testGeneration.requests.at(-1)?.input)
  expect(await lastInput()).toBe('detailed ink linework, The student steps back on the bridge.' + qualitySuffix)

  await inspector.getByLabel('生成方式').selectOption('img2img')
  await inspector.getByRole('button', { name: '图生图当前格' }).click()
  await expect(page.getByRole('alert')).toContainText('不符合 Opus 单张条件')
  await inspector.getByLabel('仅按 Opus 条件发送').uncheck()
  for (const candidate of [5, 6]) {
    await inspector.getByRole('button', { name: '图生图当前格' }).click()
    await confirmImage.click()
    await expect(inspector.getByRole('button', { name: '使用候选 ' + candidate })).toBeVisible()
  }
  await expect(inspector.getByRole('button', { name: '使用候选 6' })).toBeVisible()
  const checkLast = () => page.evaluate(() => {
    const job = (window as typeof window & { testGeneration: { requests: {
      action: string; parameters: { image?: string; mask?: string; n_samples: number };
    }[] } }).testGeneration.requests.at(-1)!
    return [job.action, job.parameters.n_samples, Boolean(job.parameters.image?.startsWith('iVBOR')), Boolean(job.parameters.mask?.startsWith('iVBOR'))]
  })
  expect(await checkLast()).toEqual(['img2img', 1, true, false])

  await inspector.getByRole('button', { name: '使用候选 6' }).click()
  const originalInput = await lastInput()
  await inspector.getByLabel('生成方式').selectOption('infill')
  await inspector.getByRole('button', { name: '局部重绘与人物变换' }).click()
  const dialog = page.getByRole('dialog', { name: '局部重绘与人物变换' })
  await expect(dialog.getByLabel('正面提示词')).toHaveValue('')
  await expect(dialog.getByLabel('启用本次角色坐标')).not.toBeChecked()
  await dialog.getByRole('button', { name: '生成候选' }).click()
  await expect(dialog.getByRole('alert')).toContainText('先画出选区')
  await dialog.getByRole('button', { name: '矩形', exact: true }).click()
  await dialog.getByLabel('矩形蒙版旋转 °').fill('45')
  await dialog.getByLabel('矩形蒙版旋转 °').blur()
  const overlay = dialog.getByTestId('inpaint-mask')
  await overlay.scrollIntoViewIfNeeded()
  const frame = (await overlay.boundingBox())!
  await page.mouse.move(frame.x + frame.width * .2, frame.y + frame.height * .2)
  await page.mouse.down()
  await page.mouse.move(frame.x + frame.width * .8, frame.y + frame.height * .8, { steps: 5 })
  await page.mouse.up()
  await dialog.getByRole('button', { name: '生成候选' }).click()
  await expect(dialog.getByRole('alert')).toContainText('请输入正向提示词')
  await dialog.getByLabel('提示词来源').selectOption('copy')
  await expect(dialog.getByLabel('正面提示词')).toHaveValue(originalInput!)
  await dialog.getByLabel('正面提示词').fill('copy changes only')
  await dialog.getByLabel('提示词来源').selectOption('style')
  await expect(dialog.getByLabel('局部画风、光照与画质')).toHaveValue('detailed ink linework')
  await expect(dialog.getByLabel('负面提示词')).toHaveValue('color bleed')
  await dialog.getByRole('textbox', { name: '自定义内容', exact: true }).fill('close-up of a sleeve')
  await expect(dialog.getByLabel('最终发送正面提示词')).toHaveValue('detailed ink linework, close-up of a sleeve')
  await dialog.getByLabel('提示词来源').selectOption('custom')
  await expect(dialog.getByLabel('负面提示词')).toHaveValue('')
  await dialog.getByLabel('正面提示词').fill('back view, facing away')
  await dialog.getByLabel('负面提示词').fill('facing viewer')
  await dialog.getByLabel('重绘模式').selectOption('precise')
  await dialog.getByLabel('重绘强度').fill('0.71')
  await dialog.getByLabel('重绘强度').blur()
  await dialog.getByLabel('上下文范围').selectOption('small')
  await expect(dialog.getByLabel('重绘强度')).toHaveValue('0.71')
  await dialog.getByLabel('上下文范围').selectOption('large')
  await expect(dialog.getByLabel('重绘强度')).toHaveValue('0.71')
  await dialog.getByText('开发者调试', { exact: true }).click()
  await dialog.getByLabel('收集分阶段图像').check()
  await dialog.getByRole('button', { name: '生成候选' }).click()
  await expect(dialog.getByAltText('实际发送的黑白蒙版')).toBeVisible()
  expect(await lastInput()).toBe(originalInput)
  await dialog.getByRole('button', { name: '确认局部重绘' }).click()
  const compare = dialog.getByAltText('编辑候选结果')
  await expect(compare).toBeVisible()
  const pixels = await compare.evaluate(async element => {
    const image = element as HTMLImageElement
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth; canvas.height = image.naturalHeight
    const context = canvas.getContext('2d')!
    context.drawImage(image, 0, 0)
    return [canvas.width, canvas.height, [...context.getImageData(0, 0, 1, 1).data],
      [...context.getImageData(24, 24, 1, 1).data]]
  })
  expect(pixels).toEqual([48, 48, [163, 39, 73, 255], [22, 89, 133, 255]])
  const debug = JSON.parse(await dialog.getByTestId('inpaint-request').textContent() ?? '{}')
  expect(debug).toMatchObject({ input: 'back view, facing away', negative: 'facing viewer', strength: .71,
    useCoordinates: false, model: 'nai-diffusion-5-full-inpainting', mask: { width: 8, height: 8 },
    request: { parameters: { image: '[PNG 已省略]', mask: '[PNG 已省略]', img2img: { strength: .71, color_correct: false },
      v4_prompt: { caption: { char_captions: [] } } } } })
  await dialog.getByLabel('调试预览').selectOption('api-raw')
  await expect(dialog.getByAltText('API 原始返回')).toBeVisible()
  await dialog.getByLabel('调试预览').selectOption('blend-mask')
  await expect(dialog.getByAltText('合成羽化蒙版')).toBeVisible()
  await dialog.getByRole('button', { name: '导出诊断 ZIP' }).click()
  await expect(dialog.getByText('已导出局部重绘诊断')).toBeVisible()
  await dialog.getByRole('button', { name: '应用此候选' }).click()
  await dialog.getByRole('button', { name: '恢复原图' }).click()
  await expect(dialog.getByAltText('对比原图')).toBeVisible()
  expect(debug.comparison.colorSamples).toBe(0)
  expect(debug.comparison.originalToRaw).toBeGreaterThan(0)
  expect(debug.comparison.originalToFinal).toBeGreaterThan(debug.comparison.originalToRaw * .99)
  await dialog.getByRole('button', { name: '背景修补' }).click()
  await expect(dialog.getByLabel('重绘模式')).toHaveValue('remove')
  await expect(dialog.getByLabel('重绘强度')).toHaveValue('1')
  await expect(dialog.getByLabel('正面提示词')).toHaveValue(/continuation of the surrounding background/)
  await expect(dialog.getByLabel('负面提示词')).toHaveValue('')
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(inspector.getByRole('button', { name: '使用候选 6' })).toHaveAttribute('aria-pressed', 'true')
  await expect(inspector.getByRole('button', { name: '使用候选 7' })).toHaveAttribute('aria-pressed', 'false')
  await inspector.getByRole('button', { name: '使用候选 7' }).click()
  await inspector.getByRole('button', { name: '应用此候选' }).click()
  await expect(inspector.getByRole('button', { name: '使用候选 7' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(inspector.getByRole('button', { name: '使用候选 6' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: '重做', exact: true }).click()
  await expect(inspector.getByRole('button', { name: '使用候选 7' })).toHaveAttribute('aria-pressed', 'true')
  expect(await checkLast()).toEqual(['infill', 1, true, true])
  const maskPixels = await page.evaluate(async () => {
    const job = (window as typeof window & { testGeneration: { requests: {
      parameters: { mask: string };
    }[] } }).testGeneration.requests.at(-1)!
    const mask = new Image()
    mask.src = 'data:image/png;base64,' + job.parameters.mask
    await mask.decode()
    const canvas = document.createElement('canvas')
    canvas.width = mask.width
    canvas.height = mask.height
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(mask, 0, 0)
    const at = (x: number, y: number) => ctx.getImageData(Math.floor(x * mask.width), Math.floor(y * mask.height), 1, 1).data[0]
    return [at(.18, .18), at(.18, .43), at(.5, .5)]
  })
  expect(maskPixels).toEqual([0, 255, 255])

  await inspector.getByLabel('生成方式').selectOption('text')
  await page.getByRole('button', { name: '脚本', exact: true }).click()
  await page.getByRole('button', { name: '提取当前页给 AI' }).click()
  const revisionSource = JSON.parse(await page.getByLabel('当前页 JSON（复制给 AI，保留 panelId）').inputValue())
  const cameraPrompt = "worm's-eye view, tight close-up, sharp foreshortening"
  const patch = { version: 4, mode: 'patch', pageId: revisionSource.pageId, panels: [{
    panelId: revisionSource.panels[0].panelId, shot: { cameraPrompt, shotSize: '远景' },
    prompt: 'Fabric folds above the stone bridge.',
  }] }
  await page.getByLabel('分镜脚本 JSON').fill(JSON.stringify(patch))
  await page.getByRole('button', { name: '应用修订到当前页' }).click()
  await expect(page.getByText('已更新第 1 格，补本页候选图时将重做第 1 格', { exact: true })).toBeVisible()
  await expect(panels(page)).toHaveCount(2)
  await expect(inspector.getByRole('button', { name: '使用候选 7' })).toBeVisible()
  await nextImage.click()
  await expect(inspector.getByText(/生成第 1 格的 1 张图/)).toBeVisible()
  await confirmImage.click()
  await expect(inspector.getByRole('button', { name: '使用候选 8', exact: true })).toHaveAttribute('aria-pressed', 'true')
  const sent = await page.evaluate(() => (window as typeof window & {
    testGeneration: { requests: { input: string; parameters: { v4_prompt: { caption: { base_caption: string } } } }[] }
  }).testGeneration.requests.at(-1)!)
  expect(sent.input).toBe('detailed ink linework, ' + cameraPrompt + ', Fabric folds above the stone bridge.' + qualitySuffix)
  expect(sent.parameters.v4_prompt.caption.base_caption).toBe(sent.input)
  await inspector.getByRole('button', { name: '保存图片 · 候选 2', exact: true }).click()
  await expect(page.getByText('图片已保存', { exact: true })).toBeVisible()
  const saved = await page.evaluate(() => (window as typeof window & {
    testGeneration: { output: { name: string; bytes: number[] }[] }
  }).testGeneration.output.at(-1))
  expect(saved?.name).toMatch(/候选2-.*\.png$/)
  expect(saved?.bytes).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
  await page.getByRole('button', { name: '导出', exact: true }).click()
  await page.getByLabel('导出内容').selectOption('project')
  await page.getByRole('button', { name: '导出文件' }).click()
  await expect(page.getByText('文件已导出')).toBeVisible()
  const backup = await page.evaluate(() => (window as typeof window & {
    testGeneration: { backup: number[] }
  }).testGeneration.backup)
  const entries = unzipSync(new Uint8Array(backup))
  const doc = JSON.parse(strFromU8(entries['project.json']!))
  const edited = doc.project.pages[1].panels[0].candidates.find((item: { edit?: object }) => item.edit)
  expect(edited).toMatchObject({ prompt: 'back view, facing away', negative: 'facing viewer',
    settings: { imageStrength: .71 }, edit: { kind: 'inpaint', model: 'nai-diffusion-5-full-inpainting' } })
  for (const id of [edited.assetId, edited.sourceAssetId, edited.edit.maskAssetId, edited.edit.blendMaskAssetId]) {
    expect(entries['assets/' + id]?.slice(0, 4)).toEqual(new Uint8Array([137, 80, 78, 71]))
  }
})

test('desktop edits panels, imports and crops off network, exports real pixels, and restores a backup', async ({ page, context }) => {
  const browserErrors: string[] = []
  page.on('pageerror', error => browserErrors.push(error.message))
  await create(page)
  await expect(panels(page)).toHaveCount(6)
  await selectFirst(page)
  const before = await panels(page).first().locator('polygon').first().getAttribute('points')
  const corner = await page.getByLabel('顶点 1', { exact: true }).boundingBox()
  expect(corner).toBeTruthy()
  await page.mouse.move(corner!.x + corner!.width / 2, corner!.y + corner!.height / 2)
  await page.mouse.down()
  await page.mouse.move(corner!.x + corner!.width / 2 - 12, corner!.y + corner!.height / 2 + 14, { steps: 8 })
  await page.mouse.up()
  await expect(panels(page).first().locator('polygon').first()).not.toHaveAttribute('points', before!)
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(panels(page).first().locator('polygon').first()).toHaveAttribute('points', before!)
  await page.getByRole('button', { name: '重做', exact: true }).click()
  await expect(panels(page).first().locator('polygon').first()).not.toHaveAttribute('points', before!)
  await page.getByRole('button', { name: '气泡', exact: true }).click()
  await page.getByLabel('台词', { exact: true }).fill('明日再见')
  await page.getByLabel('台词', { exact: true }).blur()
  await expect(page.getByTestId('paper').getByText('明日再见')).toBeVisible()

  await context.setOffline(true)
  const inspector = page.getByRole('complementary', { name: '编辑属性' })
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 64
    canvas.height = 64
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#69587f'
    ctx.fillRect(0, 0, 64, 64)
    return canvas.toDataURL('image/png').split(',')[1]!
  })
  await inspector.getByRole('button', { name: '图片', exact: true }).click()
  const file = { name: 'test.png', mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') }
  await inspector.locator('input[type=file]').setInputFiles(file)
  await expect(page.getByText('图片已导入分镜')).toBeVisible()
  await inspector.locator('input[type=file]').setInputFiles({ ...file, name: 'other.png' })
  await inspector.getByRole('button', { name: '生图', exact: true }).click()
  await expect(page.getByRole('button', { name: '使用候选 2' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: '使用候选 1' }).click()
  await inspector.getByRole('button', { name: '图片', exact: true }).click()
  await page.getByLabel('图片倍率').fill('1.4')
  await page.getByLabel('图片倍率').blur()
  await expect(page.getByTestId('paper').locator('image')).toHaveCount(1)
  await expect(page.getByText('已保存到本机')).toBeVisible()

  const png = await exportAs(page, 'page')
  const pngPath = await png.path()
  const pngData = await readFile(pngPath)
  expect(pngData.readUInt32BE(16)).toBe(1600)
  expect(pngData.readUInt32BE(20)).toBe(2264)
  const samples = await page.evaluate(async base64 => {
    const image = new Image()
    image.src = 'data:image/png;base64,' + base64
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(image, 0, 0)
    const pixels = ctx.getImageData(1150, 200, 185, 130).data
    let ink = 0
    let white = 0
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i]! < 60 && pixels[i + 1]! < 60 && pixels[i + 2]! < 70) ink++
      if (pixels[i] === 255 && pixels[i + 1] === 255 && pixels[i + 2] === 255) white++
    }
    return { ink, white, margin: [...ctx.getImageData(15, 15, 1, 1).data],
      art: [...ctx.getImageData(1110, 560, 1, 1).data] }
  }, pngData.toString('base64'))
  expect(samples.margin).toEqual([255, 255, 255, 255])
  expect(samples.art).not.toEqual([255, 255, 255, 255])
  expect(samples.ink).toBeGreaterThan(40)
  expect(samples.white).toBeGreaterThan(300)

  const zip = await exportAs(page, 'project')
  const zipPath = await zip.path()
  const entries = unzipSync(new Uint8Array(await readFile(zipPath)))
  const doc = JSON.parse(strFromU8(entries['project.json']!))
  expect(doc.project.pages[0].panels[0].bubbles[0].text).toBe('明日再见')
  expect(Object.keys(entries).filter(key => key.startsWith('assets/'))).toHaveLength(2)
  expect(doc.project).not.toHaveProperty('token')
  await context.setOffline(false)
  await page.reload()
  await expect(page.getByTestId('paper').getByText('明日再见')).toBeVisible()
  await expect(page.getByTestId('paper').locator('image')).toHaveCount(1)

  const isolated = await context.browser()!.newContext()
  const restored = await isolated.newPage()
  await restored.goto('/')
  await restored.getByLabel('导入项目 ZIP 文件').setInputFiles({ name: 'story.manga.zip', mimeType: 'application/zip', buffer: await readFile(zipPath) })
  await expect(restored.getByTestId('paper').getByText('明日再见')).toBeVisible()
  await expect(restored.getByTestId('paper').locator('image')).toHaveCount(1)
  await selectFirst(restored)
  const restoredInspector = restored.getByRole('complementary', { name: '编辑属性' })
  await restoredInspector.getByRole('button', { name: '图片', exact: true }).click()
  await restoredInspector.locator('input[type=file]').setInputFiles({ name: 'import.png', mimeType: 'image/png', buffer: pngData })
  await expect(restored.getByText('图片已导入分镜')).toBeVisible()
  await restoredInspector.getByRole('button', { name: '生图', exact: true }).click()
  await expect(restored.getByRole('button', { name: '使用候选 3' })).toHaveAttribute('aria-pressed', 'true')
  await isolated.close()
  expect(browserErrors).toEqual([])
})

test('phone layout supports touch selection, dragging, long press, and vertical layout', async ({ browser }) => {
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const page = await mobile.newPage()
  await page.addInitScript(() => {
    const writes: { method: string; data: unknown }[] = []
    Object.assign(window, {
      CapacitorCustomPlatform: { name: 'android' },
      testGalleryWrites: writes,
      Capacitor: {
        PluginHeaders: [{ name: 'MangaNative', methods: ['tokenStatus', 'beginGalleryImage', 'writeFile', 'closeFile']
          .map(name => ({ name, rtype: 'promise' })) }],
        async nativePromise(_plugin: string, method: string, data: unknown) {
          if (method === 'tokenStatus') return { saved: false }
          writes.push({ method, data })
        },
      },
    })
  })
  await create(page)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  const first = panels(page).first().locator('polygon[pointer-events="all"]')
  await first.tap()
  const bubbleArea = await first.boundingBox()
  expect(bubbleArea).toBeTruthy()
  const touch = await mobile.newCDPSession(page)
  const start = { x: bubbleArea!.x + 35, y: bubbleArea!.y + 25 }
  const before = await first.getAttribute('points')
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...start, id: 1 }] })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x - 12, y: start.y + 9, id: 1 }] })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await expect(first).not.toHaveAttribute('points', before!)

  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: start.x - 10, y: start.y + 6, id: 1 }] })
  await expect(page.getByRole('menuitem', { name: '添加气泡' })).toBeVisible({ timeout: 2500 })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await page.getByRole('menuitem', { name: '添加气泡' }).tap()
  await page.getByLabel('台词', { exact: true }).fill('明日')
  await page.getByLabel('书写方向').selectOption('vertical')
  await page.getByLabel('关闭属性面板').tap()
  await expect(page.getByTestId('paper').getByText('明', { exact: true })).toBeVisible()

  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 110, y: 400, id: 1 }, { x: 220, y: 450, id: 2 }] })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 70, y: 382, id: 1 }, { x: 260, y: 470, id: 2 }] })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await expect(page.locator('.canvas-controls output')).not.toHaveText('100%')
  const tools = page.getByRole('navigation', { name: '手机工具栏' })
  await tools.getByRole('button', { name: '图片', exact: true }).tap()
  const inspector = page.getByRole('complementary', { name: '编辑属性' })
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 300
    canvas.height = 150
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#3066b2'
    ctx.fillRect(0, 0, 300, 150)
    ctx.fillStyle = '#bb3955'
    ctx.fillRect(123, 63, 35, 27)
    return canvas.toDataURL('image/png').split(',')[1]!
  })
  await inspector.locator('input[type=file]').setInputFiles({ name: 'base.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  await expect(page.getByText('图片已导入分镜')).toBeVisible()
  await page.getByLabel('关闭属性面板').tap()
  await tools.getByRole('button', { name: '生图', exact: true }).tap()
  await inspector.getByLabel('生成方式').selectOption('infill')
  await inspector.getByRole('button', { name: '局部重绘与人物变换' }).tap()
  const dialog = page.getByRole('dialog', { name: '局部重绘与人物变换' })
  const mask = dialog.getByTestId('inpaint-mask')
  await dialog.getByRole('button', { name: '矩形', exact: true }).tap()
  await mask.scrollIntoViewIfNeeded()
  async function dragMask(dx: number, dy: number) {
    await mask.scrollIntoViewIfNeeded()
    const box = (await mask.boundingBox())!
    const x = Math.round(box.x + box.width * .4), y = Math.round(box.y + box.height * .4)
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] })
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx, y: y + dy, id: 1 }] })
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  await dragMask(65, 45)
  await expect(dialog.getByRole('button', { name: '扩大', exact: true })).toBeEnabled()
  const move = dialog.getByRole('button', { name: '平移人物', exact: true })
  await move.tap()
  await expect(move).toHaveAttribute('aria-pressed', 'true')
  await dragMask(46, 14)
  await expect(dialog.getByLabel('水平平移 %')).not.toHaveValue('0')
  const box = (await mask.boundingBox())!
  const x = Math.round(box.x + box.width * .4)
  const y = Math.round(box.y + box.height * .4)
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }, { x: x + 50, y: y + 12, id: 2 }] })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - 20, y: y - 8, id: 1 }, { x: x + 69, y: y + 27, id: 2 }] })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await expect(dialog.getByLabel('人物旋转 °')).not.toHaveValue('0')
  await expect(dialog.getByLabel('人物缩放倍率')).not.toHaveValue('1')
  await dialog.getByRole('button', { name: '水平翻转' }).tap()
  await dialog.getByRole('button', { name: '保存人物变换候选' }).tap()
  const moved = dialog.getByAltText('编辑候选结果')
  await expect(moved).toBeVisible()
  const result = await moved.evaluate(async element => {
    const image = element as HTMLImageElement
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(image, 0, 0)
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    let transparent = 0, red = 0
    for (let i = 0; i < data.length; i += 4) {
      if (!data[i + 3]) transparent++
      if (data[i]! > 150 && data[i + 3] === 255) red++
    }
    return { width: canvas.width, height: canvas.height, transparent, red }
  })
  expect(result).toMatchObject({ width: 300, height: 150 })
  expect(result.transparent).toBeGreaterThan(0)
  expect(result.red).toBeGreaterThan(0)
  await dialog.getByRole('button', { name: '关闭', exact: true }).tap()
  await expect(inspector.getByRole('button', { name: '使用候选 1' })).toHaveAttribute('aria-pressed', 'true')
  const saved = inspector.getByRole('button', { name: '保存到相册 · 候选 1', exact: true })
  await expect(saved).toHaveCount(0)
  const candidate = inspector.getByRole('button', { name: '使用候选 1', exact: true })
  await candidate.scrollIntoViewIfNeeded()
  const image = (await candidate.boundingBox())!
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart',
    touchPoints: [{ x: Math.round(image.x + image.width / 2), y: Math.round(image.y + image.height / 2), id: 1 }] })
  await expect(saved).toBeVisible()
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await saved.tap()
  await expect(page.getByText('已保存到相册', { exact: true })).toBeVisible()
  const writes = await page.evaluate(() => (window as typeof window & { testGalleryWrites: unknown[] }).testGalleryWrites)
  expect(writes).toEqual([
    { method: 'beginGalleryImage', data: { name: expect.stringMatching(/候选1-.*\.png$/), mime: 'image/png' } },
    { method: 'writeFile', data: { base64: png } },
    { method: 'closeFile', data: { keep: true } },
  ])
  await mobile.close()
})

test('edits imported point maps with touch and saves screen hints without changing the world layout', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const page = await context.newPage()
  await create(page)
  await page.getByLabel('项目管理', { exact: true }).tap()
  await page.getByRole('button', { name: '导入分镜脚本', exact: true }).tap()
  await page.getByLabel('分镜脚本 JSON').fill(JSON.stringify({
    version: 4, name: '会面', panels: [
      { frame: [5, 5, 95, 46], shot: { cameraPrompt: 'low three-quarter view across the bridge' }, prompt: 'two people on a bridge', cast: [{ id: 'A', role: 'Aya' }, { id: 'B', role: 'Ren' }],
        space: { w: [['A', 30, 50, 90], ['B', 70, 50, 270]], s: [['A', 20, 45, 'f'], ['B', 55, 70, 'l']],
          cam: [50, 100, 0], rel: [['A', 'screen-left', 'B'], ['A', 'near', 'lost']] } },
      { frame: [5, 50, 95, 95], shot: {}, prompt: 'a view of the water' },
    ],
  }))
  await page.getByRole('button', { name: '导入并追加分镜' }).tap()
  await page.getByRole('navigation', { name: '手机工具栏' }).getByRole('button', { name: '分镜', exact: true }).tap()
  const inspector = page.getByRole('complementary', { name: '编辑属性' })
  await inspector.getByText('镜头与剧本', { exact: true }).tap()
  const caption = inspector.getByLabel('英文镜头提示词')
  await expect(caption).toHaveValue('low three-quarter view across the bridge')
  await caption.fill('ground-level reverse angle across the bridge')
  await caption.blur()
  await expect(caption).toHaveValue('ground-level reverse angle across the bridge')
  await inspector.getByLabel('关闭属性面板').tap()
  await page.getByRole('button', { name: '人物点位图', exact: true }).tap()
  const dialog = page.getByRole('dialog', { name: '人物点位图' })
  const thumbnails = dialog.getByRole('navigation', { name: '本页分镜点位缩略图' })
  await expect(thumbnails.getByRole('button')).toHaveCount(2)
  expect((await thumbnails.locator('svg').first().boundingBox())?.height).toBeGreaterThan(40)
  const plot = dialog.getByTestId('spatial-plot')
  const actor = plot.locator('[data-actor=A]')
  const hints = dialog.getByRole('region', { name: '实时角色提示词' })
  await expect(hints).toContainText('left side of the frame')
  await expect(dialog.getByLabel('点位警告')).toContainText('互动引用失效 A／lost')
  await actor.tap()
  await expect(hints).toContainText('facing frame right')
  await plot.scrollIntoViewIfNeeded()
  const placement = await actor.evaluate(node => {
    const matrix = (node as unknown as SVGGraphicsElement).getScreenCTM()!
    return [matrix.e, matrix.f, matrix.a]
  })
  const [x, y, scale] = placement as [number, number, number]
  const touch = await context.newCDPSession(page)
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 58 * scale, y, id: 1 }] })
  await expect(hints).toContainText('right side of the frame')
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await expect(dialog.getByLabel('点位警告')).toContainText('互动与点位冲突')
  await dialog.getByRole('button', { name: '撤销点位编辑' }).click()
  await expect(hints).toContainText('left side of the frame')
  await dialog.getByRole('button', { name: '重做点位编辑' }).click()
  await expect(hints).toContainText('right side of the frame')
  await dialog.getByRole('combobox', { name: '姿势', exact: true }).selectOption('sit')
  await dialog.getByRole('combobox', { name: '画面层级', exact: true }).selectOption('1')
  await expect(hints).toContainText('sitting')
  await expect(hints).toContainText('in the foreground')

  await dialog.getByRole('button', { name: '世界平面', exact: true }).click()
  await expect(dialog.getByTestId('spatial-plot').locator('[data-actor=A]')).toHaveAttribute('transform', 'translate(30 50)')
  await dialog.getByRole('button', { name: '镜头反打 180°' }).click()
  await expect(dialog.getByLabel('镜头朝向 °')).toHaveValue('180')
  await expect(dialog.getByTestId('spatial-plot').locator('[data-actor=A]')).toHaveAttribute('transform', 'translate(30 50)')
  await expect(hints).toContainText('facing frame left')
  await dialog.getByRole('button', { name: '屏幕画面', exact: true }).click()
  await dialog.getByLabel('新点位 ID').fill('C')
  await dialog.getByRole('button', { name: '添加画面点位' }).click()
  await expect(plot.locator('[data-actor=C]')).toHaveCount(1)
  await dialog.getByRole('button', { name: '删除选中点位' }).click()
  await expect(plot.locator('[data-actor=C]')).toHaveCount(0)
  await dialog.getByRole('button', { name: '查看第 2 格点位' }).click()
  await expect(plot.locator('[data-actor]')).toHaveCount(0)
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await context.close()
})

test('creates reusable characters, appends a script, and exports every page', async ({ page }) => {
  await create(page)
  await page.getByRole('button', { name: '人物与场景', exact: true }).click()
  await page.getByRole('button', { name: '新建角色' }).click()
  await page.getByLabel('名称', { exact: true }).fill('库里的人')
  await page.getByLabel('名称', { exact: true }).blur()
  await page.getByLabel('默认英文提示词').fill('black hair, short hair')
  await page.getByLabel('默认英文提示词').blur()
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  await page.getByRole('button', { name: '脚本', exact: true }).click()
  await page.getByRole('button', { name: '填入示例脚本' }).click()
  await page.getByRole('button', { name: '导入并追加分镜' }).click()
  await expect(panels(page)).toHaveCount(3)
  await expect(page.getByTestId('paper').locator('g[data-bubble]').first()).toContainText('等一下。')
  const leadInFirst = page.getByRole('group', { name: '小遥' })
  await expect(leadInFirst.getByLabel('人物').locator('option:checked')).toHaveText('未绑定 · 选择库中角色')
  await leadInFirst.getByLabel('人物').selectOption({ label: '库里的人' })
  await expect(leadInFirst.getByLabel('本格角色动作（英文）')).toHaveValue('Stands across the doorway with one hand on the jamb.')
  await page.getByRole('button', { name: '打开角色库' }).click()
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  await panels(page).last().locator('polygon[pointer-events="all"]').click({ position: { x: 12, y: 12 } })
  const classmate = page.getByRole('group', { name: '同桌' })
  await expect(classmate.getByLabel('人物').locator('option:checked')).toHaveText('未绑定 · 选择库中角色')
  const leadInLast = page.getByRole('group', { name: '小遥' })
  await expect(leadInLast.getByLabel('人物').locator('option:checked')).toHaveText('库里的人')
  await expect(leadInLast.getByLabel('本格角色动作（英文）')).toHaveValue('Holds the sealed envelope out at chest height.')
  const zip = await exportAs(page, 'pages')
  const entries = unzipSync(new Uint8Array(await readFile(await zip.path())))
  expect(Object.keys(entries)).toEqual(['page-001.png', 'page-002.png'])
})

test('generates with multiple character references and a named style, then restores both from a project ZIP', async ({ page, context }) => {
  await page.addInitScript(() => {
    const captured = { requests: [] as unknown[], backup: [] as number[] }
    Object.assign(window, { testReferences: captured })
    window.mangaNative = {
      async tokenStatus() { return { saved: true } },
      async setToken() {},
      async clearToken() {},
      async saveFile({ data }) { captured.backup = [...data]; return { saved: true } },
      async novelRequest({ operation, payload }) {
        const json = (body: object) => ({ status: 200, contentType: 'application/json', base64: btoa(JSON.stringify(body)) })
        if (operation !== 'generate') return json({ tier: 3, active: true, trainingStepsLeft: 200, usage: { percent: 100 } })
        captured.requests.push(payload)
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 32
        return json({ images: [{ image: canvas.toDataURL('image/png').split(',')[1], seed: 22 }] })
      },
    }
  })
  const imageFile = async (width: number, height: number, color: string) => Buffer.from(await page.evaluate(({ width, height, color }) => {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = color
    ctx.fillRect(0, 0, width, height)
    return canvas.toDataURL('image/png').split(',')[1]!
  }, { width, height, color }), 'base64')
  await create(page)
  await page.getByRole('button', { name: '人物与场景', exact: true }).click()
  await page.getByRole('button', { name: '新建角色' }).click()
  await page.getByLabel('名称', { exact: true }).fill('小遥')
  await page.getByLabel('名称', { exact: true }).blur()
  const people = page.getByLabel('选择人物精准参考图片')
  await people.setInputFiles([
    { name: 'portrait.png', mimeType: 'image/png', buffer: await imageFile(30, 70, '#003399') },
    { name: 'profile.png', mimeType: 'image/png', buffer: await imageFile(35, 35, '#299221') },
  ])
  await expect(page.getByAltText('人物精准参考第 2 张预览')).toBeVisible()
  await people.setInputFiles({ name: 'spare.png', mimeType: 'image/png', buffer: await imageFile(32, 32, '#774488') })
  await expect(page.getByAltText('人物精准参考第 3 张预览')).toBeVisible()
  await page.getByRole('button', { name: '移除人物精准参考第 3 张' }).click()
  await expect(page.getByAltText('人物精准参考第 3 张预览')).toHaveCount(0)
  await page.getByLabel('选择服装精准参考图片').setInputFiles({
    name: 'outfit.png', mimeType: 'image/png', buffer: await imageFile(66, 42, '#992211'),
  })
  await expect(page.getByAltText('人物精准参考第 1 张预览')).toBeVisible()
  await expect(page.getByAltText('服装精准参考第 1 张预览')).toBeVisible()
  await page.getByLabel('人物精准参考第 1 张强度').fill('1.6')
  await page.getByLabel('人物精准参考第 2 张强度').fill('0.75')
  await page.getByLabel('人物精准参考第 2 张强度').blur()
  await page.getByRole('button', { name: '关闭', exact: true }).click()

  await page.getByRole('button', { name: '脚本', exact: true }).click()
  await page.getByRole('button', { name: '填入示例脚本' }).click()
  await page.getByRole('button', { name: '导入并追加分镜' }).click()
  await expect(page.getByRole('group', { name: '小遥' }).getByLabel('人物').locator('option:checked')).toHaveText('小遥')
  const inspector = page.getByRole('complementary', { name: '编辑属性' })
  await inspector.getByRole('button', { name: '生图', exact: true }).click()
  await expect(inspector.getByLabel('使用本格角色的精准参考')).toBeChecked()
  const style = inspector.getByLabel('项目画风提示词', { exact: true })
  const negative = inspector.getByLabel('项目画风负面提示词')
  const presetName = inspector.getByLabel('画风预设名称')
  await presetName.fill('黑白墨线')
  await style.fill('monochrome, detailed ink linework')
  await negative.fill('color bleed')
  await inspector.getByRole('button', { name: '另存为画风预设' }).click()
  await expect(inspector.getByRole('combobox', { name: '画风预设', exact: true }).locator('option:checked')).toHaveText('黑白墨线')
  await style.fill('soft watercolor')
  await negative.fill('hard outlines')
  await presetName.fill('水彩')
  await inspector.getByRole('button', { name: '另存为画风预设' }).click()
  await presetName.fill('柔和水彩')
  await inspector.getByRole('button', { name: '更新当前画风预设' }).click()
  await inspector.getByRole('combobox', { name: '画风预设', exact: true }).selectOption({ label: '黑白墨线' })
  await expect(style).toHaveValue('monochrome, detailed ink linework')
  await expect(negative).toHaveValue('color bleed')
  await inspector.getByLabel('每格候选张数').fill('1')
  await inspector.getByLabel('每格候选张数').blur()
  const generation = inspector.getByRole('button', { name: '生成当前格', exact: false })
  await generation.click()
  await expect(page.getByText(/使用精准参考，会消耗 Anlas/)).toBeVisible()
  await inspector.getByLabel('仅按 Opus 条件发送').uncheck()
  await generation.click()
  await expect(inspector.getByText('精准参考附加费 15 Anlas，已计入上述预估。')).toBeVisible()
  expect(await page.evaluate(() => (window as Window & { testReferences?: { requests: unknown[] } }).testReferences?.requests.length)).toBe(0)
  await inspector.getByRole('button', { name: '确认生成', exact: true }).click()
  await expect(inspector.getByRole('button', { name: '使用候选 1' })).toBeVisible()
  const sent = await page.evaluate(() => (window as Window & {
    testReferences?: { requests: Array<{ input: string; parameters: { negative_prompt: string; director_reference_images: string[];
      director_reference_strength_values: number[]; director_reference_descriptions: { caption: { base_caption: string } }[] } }> }
  }).testReferences?.requests[0])
  expect(sent?.input).toContain('monochrome, detailed ink linework')
  expect(sent?.parameters.negative_prompt).toContain('color bleed')
  expect(sent?.parameters.negative_prompt).not.toContain('hard outlines')
  expect(sent?.parameters.director_reference_descriptions.map(item => item.caption.base_caption)).toEqual(['character', 'character', 'costume'])
  expect(sent?.parameters.director_reference_strength_values).toEqual([1.6, 0.75, 1])
  expect(sent!.parameters.director_reference_images.map(image => {
    const png = Buffer.from(image, 'base64')
    expect(png.toString('hex', 0, 8)).toBe('89504e470d0a1a0a')
    return [png.readUInt32BE(16), png.readUInt32BE(20)]
  })).toEqual([[640, 1536], [1024, 1024], [1280, 768]])

  await page.getByRole('button', { name: '导出', exact: true }).click()
  await page.getByLabel('导出内容').selectOption('project')
  await page.getByRole('button', { name: '导出文件' }).click()
  const backup = async () => page.evaluate(() => (window as Window & { testReferences?: { backup: number[] } }).testReferences?.backup ?? [])
  await expect.poll(async () => (await backup()).length).toBeGreaterThan(0)
  const restored = await context.newPage()
  await restored.goto('/')
  await restored.getByLabel('导入项目 ZIP 文件').setInputFiles({
    name: 'reference-project.manga.zip', mimeType: 'application/zip', buffer: Buffer.from(await backup()),
  })
  await expect(restored.getByTestId('paper')).toBeVisible()
  await restored.getByRole('button', { name: '人物与场景', exact: true }).click()
  await expect(restored.getByAltText('人物精准参考第 1 张预览')).toBeVisible()
  await expect(restored.getByAltText('人物精准参考第 2 张预览')).toBeVisible()
  await expect(restored.getByAltText('服装精准参考第 1 张预览')).toBeVisible()
  await expect(restored.getByLabel('人物精准参考第 1 张强度')).toHaveValue('1.6')
  await expect(restored.getByLabel('人物精准参考第 2 张强度')).toHaveValue('0.75')
  await restored.getByRole('button', { name: '关闭', exact: true }).click()
  await restored.setViewportSize({ width: 390, height: 844 })
  await restored.getByRole('button', { name: '项目管理', exact: true }).click()
  const settings = restored.getByRole('dialog', { name: '项目管理' })
  const styles = settings.getByRole('combobox', { name: '画风预设', exact: true })
  await expect(styles.locator('option:checked')).toHaveText('黑白墨线')
  await styles.selectOption({ label: '柔和水彩' })
  await expect(settings.getByLabel('项目画风提示词', { exact: true })).toHaveValue('soft watercolor')
  await expect(settings.getByLabel('项目画风负面提示词')).toHaveValue('hard outlines')
  await expect(restored.evaluate(() => document.documentElement.scrollWidth)).resolves.toBe(390)
  await restored.close()
})

test('keeps unknown camera text editable and exports an exact camera override', async ({ page }) => {
  await create(page)
  await page.getByRole('button', { name: '导入分镜脚本', exact: true }).click()
  await page.getByText('给分镜 AI 的格式提示词', { exact: true }).click()
  await expect(page.getByLabel('复制给 DeepSeek 或其他分镜 AI')).toHaveValue(/cameraPrompt/)
  await page.getByLabel('分镜脚本 JSON').fill(JSON.stringify({ version: 4, name: '门外', panels: [
    { frame: [5, 5, 95, 95], shot: { cameraYaw: 'prismatic reflection behind the jamb' }, prompt: 'A brass lock and a dark hallway.' },
  ] }))
  await page.getByRole('button', { name: '导入并追加分镜' }).click()
  await page.getByText('镜头与剧本', { exact: true }).click()
  const yaw = page.getByLabel('水平观察方向', { exact: true })
  await expect(yaw).toHaveValue('prismatic reflection behind the jamb')
  await page.getByLabel('镜头快捷选项').selectOption('贴地')
  await expect(page.getByLabel('相机高度')).toHaveValue('贴地')
  await expect(yaw).toHaveValue('prismatic reflection behind the jamb')
  const camera = page.getByLabel('英文镜头提示词')
  await camera.fill('rear view through a low sliver of glass')
  await camera.blur()
  await expect(page.getByText('已保存到本机')).toBeVisible()
  await page.getByRole('button', { name: '脚本', exact: true }).click()
  await page.getByRole('button', { name: '提取当前页给 AI' }).click()
  const extracted = await page.getByLabel('当前页 JSON（复制给 AI，保留 panelId）').inputValue()
  expect(JSON.parse(extracted)).toMatchObject({ version: 4, panels: [{ shot: {
    cameraPrompt: 'rear view through a low sliver of glass', cameraYaw: 'prismatic reflection behind the jamb', cameraHeight: '贴地',
  } }] })
  await page.getByLabel('分镜脚本 JSON').fill(extracted)
  await page.getByRole('button', { name: '导入并追加分镜' }).click()
  if (!await camera.isVisible()) await page.getByText('镜头与剧本', { exact: true }).click()
  await expect(camera).toHaveValue('rear view through a low sliver of glass')
})

test('switches and closes project tabs on a phone while keeping each workspace independent', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const page = await context.newPage()
  await create(page)
  const projectA = '放学后的教室'
  const projectB = '另一个漫画项目'
  const tabs = page.getByRole('navigation', { name: '已打开项目' })
  const management = page.getByRole('button', { name: '项目管理', exact: true })
  const dialog = page.getByRole('dialog', { name: '项目管理' })
  const undo = page.getByRole('button', { name: '撤销', exact: true })
  const style = dialog.getByLabel('项目画风提示词')

  await management.tap()
  await dialog.getByRole('button', { name: '导入分镜脚本' }).tap()
  await page.getByLabel('分镜脚本 JSON').fill(JSON.stringify({ version: 4, name: '新章节第一页', panels: [
    { frame: [5, 5, 95, 95], shot: {}, prompt: 'A classroom at sunset.' },
  ] }))
  await page.getByRole('button', { name: '导入并追加分镜' }).tap()
  await expect(panels(page)).toHaveCount(1)
  await management.tap()
  await style.fill('ink lines')
  await style.blur()
  await dialog.getByRole('button', { name: '关闭', exact: true }).tap()

  await tabs.getByRole('button', { name: '新建项目' }).tap()
  await dialog.getByLabel('新项目名称').fill(projectB)
  await dialog.getByRole('button', { name: '创建项目' }).tap()
  await expect(tabs.getByRole('button', { name: projectB, exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(panels(page)).toHaveCount(6)
  await expect(undo).toBeDisabled()
  await management.tap()
  await expect(style).toHaveValue('')
  await style.fill('pencil shading')
  await style.blur()
  await dialog.getByRole('button', { name: '关闭', exact: true }).tap()

  await tabs.getByRole('button', { name: projectA, exact: true }).tap()
  await expect(panels(page)).toHaveCount(1)
  await expect(undo).toBeEnabled()
  await undo.tap()
  await management.tap()
  await expect(style).toHaveValue('')
  await dialog.getByRole('button', { name: '关闭', exact: true }).tap()
  await page.getByRole('button', { name: '重做', exact: true }).tap()

  await tabs.getByRole('button', { name: projectB, exact: true }).tap()
  await management.tap()
  await expect(style).toHaveValue('pencil shading')
  await dialog.getByRole('button', { name: '关闭', exact: true }).tap()
  await tabs.getByRole('button', { name: '关闭项目 · ' + projectB }).tap()
  await expect(tabs.getByRole('button', { name: projectB, exact: true })).toHaveCount(0)
  await expect(panels(page)).toHaveCount(1)
  await management.tap()
  await expect(style).toHaveValue('ink lines')
  await dialog.getByRole('button', { name: projectB, exact: true }).tap()
  await expect(tabs.getByRole('button', { name: projectB, exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.evaluate(() => document.documentElement.scrollWidth)).resolves.toBe(390)
  await page.reload()
  await expect(tabs.getByRole('button', { name: projectB, exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(tabs.getByRole('button', { name: projectA, exact: true })).toHaveCount(0)
  await management.tap()
  await expect(style).toHaveValue('pencil shading')
  await dialog.getByRole('button', { name: new RegExp('^' + projectA) }).tap()
  await expect(tabs.getByRole('button', { name: projectA, exact: true })).toHaveAttribute('aria-pressed', 'true')
  await context.close()
})

test('migrates legacy projects into one shared library without changing existing role or style bindings', async ({ page }) => {
  const a = newProject('共享旧项目甲')
  a.characters = [{ ...newCharacter(), id: 'old-hero', name: '阿遥', prompt: 'black braid' }]
  a.stylePresets = [{ id: 'old-style', name: '墨线', positive: 'dark ink', negative: 'haze' }]
  a.stylePresetId = 'old-style'
  a.style = '甲项目自定义墨线'
  const panel = a.pages[0]!.panels[0]!
  panel.cast = [{ characterId: 'old-hero', role: '阿遥', outfit: '', expression: '', positive: '',
    negative: '', center: { x: .5, y: .5 } }]
  const b: Project = { ...clone(a), id: 'old-project-b', name: '共享旧项目乙' }
  b.characters[0]!.prompt = 'silver hair'
  b.stylePresets[0]!.positive = 'light ink'
  b.style = '乙项目自定义墨线'

  await page.route('**/seed-legacy-manga', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Seed</title>' }))
  await page.goto('/seed-legacy-manga')
  await page.evaluate(async ({ first, second }) => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('novelai-manga-studio', 1)
      request.onupgradeneeded = () => {
        request.result.createObjectStore('projects', { keyPath: 'id' })
        request.result.createObjectStore('assets', { keyPath: 'id' })
      }
      request.onsuccess = () => {
        const db = request.result
        const tx = db.transaction('projects', 'readwrite')
        const store = tx.objectStore('projects')
        store.put(first)
        store.put(second)
        tx.oncomplete = () => { db.close(); resolve() }
        tx.onerror = () => { db.close(); reject(tx.error) }
      }
      request.onerror = () => reject(request.error)
    })
    localStorage.setItem('manga.last', first.id)
  }, { first: a, second: b })

  await page.goto('/')
  await expect(page.getByTestId('paper')).toBeVisible()
  await selectFirst(page)
  const bound = page.getByRole('group', { name: '阿遥' }).getByLabel('人物').locator('option:checked')
  await expect(bound).toHaveText('阿遥 · 共享旧项目甲')
  const library = page.getByRole('button', { name: '人物与场景', exact: true })
  const libDialog = page.getByRole('dialog', { name: '人物与场景' })
  const libraryPrompt = libDialog.getByLabel('默认英文提示词')
  await library.click()
  await libDialog.getByRole('button', { name: '阿遥 · 共享旧项目甲', exact: true }).click()
  await expect(libraryPrompt).toHaveValue('black braid')
  await libraryPrompt.fill('black braid, red ribbon')
  await libraryPrompt.blur()
  await libDialog.getByRole('button', { name: '关闭', exact: true }).click()

  const openManagement = page.locator('button.brand')
  await openManagement.click()
  const management = page.getByRole('dialog', { name: '项目管理' })
  await expect(management.getByLabel('项目画风提示词', { exact: true })).toHaveValue('甲项目自定义墨线')
  await management.getByRole('button', { name: '共享旧项目乙', exact: true }).click()
  await selectFirst(page)
  await expect(bound).toHaveText('阿遥 · 共享旧项目乙')
  await library.click()
  await expect(libraryPrompt).toHaveValue('silver hair')
  await libDialog.getByRole('button', { name: '阿遥 · 共享旧项目甲', exact: true }).click()
  await expect(libraryPrompt).toHaveValue('black braid, red ribbon')
  await libDialog.getByRole('button', { name: '关闭', exact: true }).click()

  await page.reload()
  await selectFirst(page)
  await expect(bound).toHaveText('阿遥 · 共享旧项目乙')
  await openManagement.click()
  const presets = management.getByRole('combobox', { name: '画风预设', exact: true })
  const style = management.getByLabel('项目画风提示词', { exact: true })
  await expect(style).toHaveValue('乙项目自定义墨线')
  await expect(presets.locator('option:checked')).toHaveText('墨线 · 共享旧项目乙')
  await presets.selectOption({ label: '墨线 · 共享旧项目甲' })
  await expect(style).toHaveValue('dark ink')
})

test('applies one generation setting project-wide, supports undo, and carries defaults into new panels and pages', async ({ page }) => {
  await create(page)
  await selectFirst(page)
  const generation = page.getByRole('button', { name: '生图', exact: true })
  const inspector = page.getByRole('complementary', { name: '编辑属性' })
  const localSamples = inspector.getByLabel('每格候选张数')
  const localSteps = inspector.getByLabel('步数', { exact: true })
  const openScript = page.getByRole('button', { name: '脚本', exact: true })
  async function append(name: string) {
    await openScript.click()
    await page.getByLabel('分镜脚本 JSON').fill(JSON.stringify({ version: 4, name, panels: [
      { frame: [5, 5, 95, 95], shot: {}, prompt: 'A classroom at sunset.' },
    ] }))
    await page.getByRole('button', { name: '导入并追加分镜' }).click()
  }
  await generation.click()
  await localSamples.fill('4')
  await localSteps.fill('21')
  await localSteps.blur()
  await append('批量设置前导入')
  await generation.click()
  await expect(localSamples).toHaveValue('2')

  await inspector.getByText('项目批量生图设置', { exact: true }).click()
  const batch = inspector.locator('details[aria-label="项目批量生图设置"]')
  const samples = batch.getByRole('combobox', { name: '每格生成张数' })
  await samples.selectOption('3')
  await batch.getByRole('button', { name: '应用到全项目' }).click()
  await expect(localSamples).toHaveValue('3')
  await expect(inspector.getByText(/1 格待补图 · 3 张/)).toBeVisible()
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(localSamples).toHaveValue('2')
  await expect(samples).toHaveValue('2')
  await page.getByRole('button', { name: '重做', exact: true }).click()
  await expect(localSamples).toHaveValue('3')

  await page.getByRole('button', { name: /^第 1 页/ }).click()
  await selectFirst(page)
  await expect(localSamples).toHaveValue('3')
  await expect(localSteps).toHaveValue('21')
  await expect(inspector.getByText(/6 格待补图 · 18 张/)).toBeVisible()

  const field = batch.getByRole('combobox', { name: '批量设置项' })
  await field.selectOption('guidance')
  await batch.getByLabel('项目 Guidance').fill('6')
  await batch.getByLabel('项目 Guidance').blur()
  await batch.getByRole('button', { name: '应用到全项目' }).click()
  await expect(inspector.getByLabel('Guidance', { exact: true })).toHaveValue('6')

  await page.getByRole('button', { name: '添加分镜', exact: true }).click()
  await expect(localSamples).toHaveValue('3')
  await page.getByRole('button', { name: '新建页面', exact: true }).click()
  await page.getByRole('dialog', { name: '新建页面' }).getByLabel('页面名称').fill('批量设置后新建')
  await page.getByRole('button', { name: '添加页面', exact: true }).click()
  await selectFirst(page)
  await expect(localSamples).toHaveValue('3')
  await append('批量设置后导入')
  await generation.click()
  await expect(localSamples).toHaveValue('3')

  const backup = await exportAs(page, 'project')
  const { project } = JSON.parse(strFromU8(unzipSync(new Uint8Array(await readFile(await backup.path())))['project.json']!))
  expect(project.generationDefaults).toMatchObject({ samples: 3, guidance: 6 })
  expect(project.pages.map((item: { panels: unknown[] }) => item.panels.length)).toEqual([7, 1, 6, 1])
  expect(project.pages.map((item: { panels: Array<{ generation: { samples: number; guidance: number } }> }) =>
    item.panels.every(({ generation }) => generation.samples === 3 && generation.guidance === 6))).toEqual([true, true, true, true])
  expect(project.pages[0].panels[0].generation.steps).toBe(21)
})

test('imports and backs up incomplete sound effects with normalized defaults', async ({ page }) => {
  await create(page)
  await page.getByRole('button', { name: '导入分镜脚本', exact: true }).click()
  const script = { version: 3, name: '门外', panels: [
    { frame: [10, 5, 90, 47], shot: {}, prompt: 'Close-up of a door.', sfx: [{ text: '咔' }] },
    { frame: [10, 53, 90, 95], shot: {}, prompt: 'Silent hall.' },
  ] }
  await page.getByLabel('分镜脚本 JSON').fill(JSON.stringify(script))
  await page.getByRole('button', { name: '导入并追加分镜' }).click()
  await expect(page.getByTestId('paper').locator('g[data-bubble]')).toHaveText('咔')
  await expect(page.getByText('已保存到本机')).toBeVisible()

  const backup = await exportAs(page, 'project')
  const entries = unzipSync(new Uint8Array(await readFile(await backup.path())))
  const { project } = JSON.parse(strFromU8(entries['project.json']!))
  const [first, second] = project.pages.find((item: { name: string }) => item.name === '门外').panels
  expect(JSON.parse(first.scriptSnapshot).sfx).toEqual([{ text: '咔', at: [50, 50], scale: 1, direction: 'horizontal' }])
  expect(JSON.parse(second.scriptSnapshot).sfx).toEqual([])
})
