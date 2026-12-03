import assert from 'node:assert/strict'
import { readFile, mkdir } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { _electron as electron, expect } from '@playwright/test'
import { unzipSync } from 'fflate'

const root = process.argv[2]
assert(root, 'Provide a scratch directory for the isolated Windows test profile')
const profile = resolve(root, 'profile')
await mkdir(profile, { recursive: true })
const executablePath = resolve(process.argv[3] ?? 'release/windows/win-unpacked/NovelAI Manga Studio.exe')
const backup = join(root, 'windows-smoke.manga.zip')
const errors = []
let app

async function launch() {
  app = await electron.launch({ executablePath, args: ['--user-data-dir=' + profile], timeout: 30_000 })
  const actualProfile = await app.evaluate(({ app }) => app.getPath('userData'))
  assert.equal(resolve(actualProfile).toLowerCase(), profile.toLowerCase())
  const window = await app.firstWindow()
  window.on('pageerror', error => errors.push(error.message))
  await window.waitForLoadState('domcontentloaded')
  return window
}

try {
  let window = await launch()
  await window.getByLabel('项目名称', { exact: true }).fill('放学后的教室')
  await window.getByRole('button', { name: '创建项目' }).click()
  await expect(window.getByTestId('paper').locator('g[data-panel]')).toHaveCount(6)
  await window.getByTestId('paper').locator('polygon[pointer-events=all]').first().click()
  await window.getByRole('button', { name: '气泡', exact: true }).click()
  await window.getByLabel('台词', { exact: true }).fill('また明日')
  await window.getByLabel('台词', { exact: true }).blur()
  await expect(window.getByTestId('paper').getByText('また明日')).toBeVisible()
  await window.getByRole('complementary', { name: '编辑属性' }).getByRole('button', { name: '图片', exact: true }).click()
  const png = await window.evaluate(() => document.createElement('canvas').toDataURL('image/png').split(',')[1])
  await window.locator('.inspector-body input[type=file]').setInputFiles({ name: 'test.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  await expect(window.getByTestId('paper').locator('image')).toHaveCount(1)
  await window.screenshot({ path: join(root, 'windows-workbench.png') })

  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, backup)
  await window.getByRole('button', { name: '导出', exact: true }).click()
  await window.getByLabel('导出内容').selectOption('project')
  await window.getByRole('button', { name: '导出文件' }).click()
  await expect(window.getByText('文件已导出')).toBeVisible()
  const entries = unzipSync(new Uint8Array(await readFile(backup)))
  assert(entries['project.json'])
  assert.equal(Object.keys(entries).filter(key => key.startsWith('assets/')).length, 1)

  await window.getByRole('button', { name: '设置', exact: true }).click()
  const invalid = 'studio-invalid-test-token'
  await window.getByLabel('Persistent API Token').fill(invalid)
  await window.getByRole('button', { name: '保存 Token' }).click()
  await expect(window.getByText('Token 已加密保存到本机')).toBeVisible()
  const cipher = await readFile(join(profile, 'novelai-token.dpapi'))
  assert(!cipher.includes(invalid))
  if (process.env.MANGA_TEST_AUTH === '1') {
    await window.getByRole('button', { name: '测试连接' }).click()
    await expect(window.getByRole('alert')).toContainText('NovelAI 拒绝认证', { timeout: 30_000 })
  }
  await window.getByRole('button', { name: '清除 Token' }).click()
  await expect(window.getByText('已清除本机 Token')).toBeVisible()
  await app.close()
  app = undefined
  window = await launch()
  await expect(window.getByTestId('paper').getByText('また明日')).toBeVisible()
  await expect(window.getByTestId('paper').locator('image')).toHaveCount(1)
  assert.deepEqual(errors, [])
  console.log('Windows package opened, edited an offline project, wrote a backup, protected and cleared a token, and reopened persisted artwork.')
} finally {
  if (app) await app.close()
}
