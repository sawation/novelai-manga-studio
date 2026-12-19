import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { strFromU8, unzipSync } from 'fflate'
import type { Project } from '../../src/core/model'

const newScript = (name: string, role = 'sam') => ({ name, panels: [{
  frame: [5, 5, 95, 95], shot: {}, prompt: 'Classroom', cast: [role],
  say: [[role, '原文台词']],
}] })
async function append(page: Page, script: unknown) {
  await page.getByRole('button', { name: '脚本', exact: true }).click()
  await page.getByLabel('分镜脚本 JSON').fill(JSON.stringify(script))
  await page.getByRole('button', { name: '导入并追加分镜' }).click()
  await expect(page.getByRole('dialog', { name: '导入分镜脚本' })).toHaveCount(0)
}
async function exportedProject(page: Page): Promise<Project> {
  await page.getByRole('button', { name: '导出', exact: true }).click()
  await page.getByLabel('导出内容').selectOption('project')
  const pending = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出文件' }).click()
  const download = await pending
  const path = await download.path()
  const entries = unzipSync(await readFile(path!))
  return JSON.parse(strFromU8(entries['project.json']!)).project as Project
}

test('remembers a role through restart and five-page import without changing dialogue text or another project', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('textbox', { name: '项目名称' }).fill('A 项目')
  await page.getByRole('button', { name: '创建项目' }).click()
  const lib = page.getByRole('dialog', { name: '人物与场景' })
  await page.getByRole('button', { name: '人物与场景', exact: true }).click()
  for (const name of ['sam', '西片', '本页特例']) {
    await lib.getByRole('button', { name: '新建角色' }).click()
    const field = lib.getByRole('textbox', { name: '名称', exact: true })
    await field.fill(name)
    await field.blur()
  }
  await lib.getByRole('button', { name: '关闭', exact: true }).click()
  await append(page, { version: 4, ...newScript('首次导入') })
  const person = page.getByRole('group', { name: /^sam$/i }).getByLabel('人物')
  await expect(page.getByLabel('本项目记住此绑定')).toBeChecked()
  await person.selectOption({ label: '西片' })
  await expect(person.locator('option:checked')).toHaveText('西片')
  await expect(page.getByText('已保存到本机', { exact: true }).first()).toBeVisible()
  await page.reload()
  await append(page, { version: 4, pages: Array.from({ length: 5 }, (_, i) => newScript('追加' + i, i % 2 ? 'Sam' : 'SAM')) })
  await expect(person.locator('option:checked')).toHaveText('西片')
  await page.getByLabel('本项目记住此绑定').uncheck()
  await person.selectOption({ label: '本页特例' })
  await expect(person.locator('option:checked')).toHaveText('本页特例')
  const project = await exportedProject(page)
  const ids = Object.fromEntries(project.characters.map(c => [c.name, c.id]))
  expect(project.scriptRoleBindings).toEqual([{ role: 'sam', characterId: ids['西片'] }])
  const additions = project.pages.filter(p => p.name.startsWith('追加'))
  expect(additions).toHaveLength(5)
  additions.forEach((p, i) => {
    const target = i === 0 ? ids['本页特例'] : ids['西片']
    expect(p.panels[0]?.cast[0]?.characterId).toBe(target)
    expect(p.panels[0]?.bubbles[0]).toMatchObject({ speakerId: target, text: '原文台词' })
  })
  await page.locator('button.brand').click()
  const management = page.getByRole('dialog', { name: '项目管理' })
  await management.getByRole('textbox', { name: '新项目名称' }).fill('B 项目')
  await management.getByRole('button', { name: '创建项目' }).click()
  await append(page, { version: 3, ...newScript('项目 B') })
  await expect(person.locator('option:checked')).toHaveText('sam')
})
