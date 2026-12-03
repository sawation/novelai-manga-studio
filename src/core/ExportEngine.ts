import { h, render } from 'vue'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { z } from 'zod'
import PageArtwork from '../components/PageArtwork.vue'
import { assetIds, assetMetaSchema, characterPreciseReferences, migrateProject, newId, preciseReferenceKinds, projectSchema, type Asset, type Page, type Project } from './model'
import { blobDataUrl, imageFromUrl, imageMime, projectStorage } from './ProjectStorage'
import type { PreviewAssets } from './previews'
import { projectLibraryBackup } from './SharedLibrary'

const zipLimit = 192 * 1024 * 1024
const part = (bytes: Uint8Array) => bytes.slice().buffer
const assetPath = (id: string) => 'assets/' + id
export const seriesName = (index: number) => 'page-' + String(index + 1).padStart(3, '0') + '.png'

export async function pagePng(page: Page, ratio = 1): Promise<Blob> {
  const width = Math.round(page.width * ratio)
  const height = Math.round(page.height * ratio)
  if (width < 1 || height < 1 || width > 8192 || height > 8192 || width * height > 16_000_000) {
    throw new Error('导出尺寸过大，请降低倍率。单页上限为 1600 万像素，单边上限为 8192 像素')
  }
  const assets: PreviewAssets = {}
  const ids = new Set(page.panels.flatMap(panel => panel.candidates.filter(item => item.id === panel.activeId).map(item => item.assetId)))
  for (const id of ids) {
    const asset = await projectStorage.asset(id)
    if (!asset) throw new Error('当前页面有缺失的图片资源')
    assets[id] = { ...asset, src: await blobDataUrl(asset.blob) }
  }
  await document.fonts.ready
  const container = document.createElement('div')
  let serialized: string
  try {
    render(h('svg', {
      xmlns: 'http://www.w3.org/2000/svg',
      viewBox: '0 0 ' + page.width + ' ' + page.height, width, height,
    }, [h(PageArtwork, { page, assets, prefix: 'print' })]), container)
    serialized = new XMLSerializer().serializeToString(container.firstElementChild!)
  } finally {
    render(null, container)
  }
  const svgUrl = URL.createObjectURL(new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' }))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  try {
    const context = canvas.getContext('2d')
    if (!context) throw new Error('设备内存不足，无法建立导出画布')
    context.drawImage(await imageFromUrl(svgUrl), 0, 0, width, height)
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(
      blob => blob ? resolve(blob) : reject(new Error('PNG 编码失败')), 'image/png'))
  } finally {
    URL.revokeObjectURL(svgUrl)
    canvas.width = canvas.height = 1
  }
}

export async function pagesZip(project: Project, ratio: number, progress: (page: number) => void) {
  const entries: Record<string, Uint8Array> = {}
  let total = 0
  for (let i = 0; i < project.pages.length; i++) {
    progress(i + 1)
    const blob = await pagePng(project.pages[i]!, ratio)
    total += blob.size
    if (total > zipLimit) throw new Error('多页导出超过 192 MB，请降低倍率或逐页输出')
    entries[seriesName(i)] = new Uint8Array(await blob.arrayBuffer())
  }
  return new Blob([part(zipSync(entries, { level: 0 }))], { type: 'application/zip' })
}

const backupMeta = z.object({
  format: z.literal('manga-studio-project'), project: z.unknown(), assets: z.array(assetMetaSchema),
})

export async function projectZip(project: Project) {
  const doc = projectSchema.parse(projectLibraryBackup(project))
  const entries: Record<string, Uint8Array> = {}
  const metadata: z.infer<typeof assetMetaSchema>[] = []
  let total = 0
  for (const id of assetIds(doc)) {
    const asset = await projectStorage.asset(id)
    if (!asset) throw new Error('项目有缺失图片，无法生成完整备份')
    total += asset.blob.size
    if (total > zipLimit) throw new Error('图片体积超过 192 MB')
    metadata.push(assetMetaSchema.parse(asset))
    entries[assetPath(id)] = new Uint8Array(await asset.blob.arrayBuffer())
  }
  entries['project.json'] = strToU8(JSON.stringify({ format: 'manga-studio-project', project: doc, assets: metadata }))
  return new Blob([part(zipSync(entries, { level: 0 }))], { type: 'application/zip' })
}

export async function importProjectZip(file: Blob): Promise<{ doc: Project; assets: Asset[] }> {
  if (file.size > zipLimit + 15 * 1024 * 1024) throw new Error('备份文件体积超限')
  let total = 0
  let count = 0
  const entries = unzipSync(new Uint8Array(await file.arrayBuffer()), {
    filter(entry) {
      if (entry.name !== 'project.json' && !/^assets\/[A-Za-z0-9_-]{1,64}$/.test(entry.name)) return false
      total += entry.originalSize
      if (++count > 5000 || total > zipLimit + 15 * 1024 * 1024
        || entry.originalSize > 35 * 1024 * 1024) throw new Error('备份解压后超出大小限制')
      return true
    },
  })
  if (!entries['project.json']) throw new Error('ZIP 内找不到 project.json')
  const metadata = backupMeta.parse(JSON.parse(strFromU8(entries['project.json'])))
  const doc = migrateProject(metadata.project)
  const used = assetIds(doc)
  const assets: Asset[] = []
  const mapping = new Map<string, string>()
  for (const meta of metadata.assets) {
    if (!used.has(meta.id) || mapping.has(meta.id)) continue
    const entry = entries[assetPath(meta.id)]
    if (!entry) throw new Error('备份缺少图片 ' + meta.id)
    const blob = new Blob([part(entry)], { type: meta.mime })
    if (await imageMime(blob) !== meta.mime) throw new Error('备份图片格式和索引不一致')
    const id = newId()
    mapping.set(meta.id, id)
    assets.push({ ...meta, id, blob })
  }
  if (mapping.size !== used.size) throw new Error('备份未包含所有引用的图片')
  for (const page of doc.pages) for (const panel of page.panels) {
    for (const candidate of panel.candidates) {
      candidate.assetId = mapping.get(candidate.assetId)!
      for (const reference of candidate.preciseReferences ?? []) reference.assetId = mapping.get(reference.assetId)!
      if (candidate.sourceAssetId) candidate.sourceAssetId = mapping.get(candidate.sourceAssetId)
      if (candidate.edit) {
        candidate.edit.maskAssetId = mapping.get(candidate.edit.maskAssetId)!
        if (candidate.edit.blendMaskAssetId) candidate.edit.blendMaskAssetId = mapping.get(candidate.edit.blendMaskAssetId)
        if (candidate.edit.originalMaskAssetId) candidate.edit.originalMaskAssetId = mapping.get(candidate.edit.originalMaskAssetId)
      }
    }
  }
  for (const item of [...doc.characters, ...doc.scenes]) if (item.referenceId) item.referenceId = mapping.get(item.referenceId)!
  for (const character of doc.characters) for (const kind of preciseReferenceKinds) {
    for (const reference of characterPreciseReferences(character, kind)) reference.assetId = mapping.get(reference.assetId)!
  }
  doc.id = newId()
  doc.updatedAt = new Date().toISOString()
  return { doc, assets }
}
