import type { GenerationBatch } from './GenerationBatch'
import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { type Asset, type Project, migrateProject, newId } from './model'
import { applyLibraryChanges, emptyLibrary, mergeProjectLibrary, type LibraryChange, type SharedLibrary } from './SharedLibrary'

interface StudioDB extends DBSchema {
  projects: { key: string; value: Project }
  assets: { key: string; value: Asset }
  library: { key: 'shared'; value: SharedLibrary }
  generationBatches: { key: string; value: GenerationBatch; indexes: { projectId: string } }
}

export class ProjectStorage {
  private db?: Promise<IDBPDatabase<StudioDB>>

  private connection() {
    return this.db ??= openDB<StudioDB>('novelai-manga-studio', 3, {
      upgrade(db, version) {
        if (version === 0) {
          db.createObjectStore('projects', { keyPath: 'id' })
          db.createObjectStore('assets', { keyPath: 'id' })
        }
        if (version < 2) db.createObjectStore('library')
        if (version < 3) db.createObjectStore('generationBatches', { keyPath: 'id' }).createIndex('projectId', 'projectId')
      },
      blocking(_version, _requested, event) { (event.target as IDBDatabase).close() },
    })
  }

  async list() {
    const rows = await (await this.connection()).getAll('projects')
    return rows.map(({ id, name, updatedAt }) => ({ id, name, updatedAt }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  async load(id: string) {
    const result = await (await this.connection()).get('projects', id)
    return result ? migrateProject(result) : undefined
  }

  async sharedLibrary() {
    const db = await this.connection()
    const existing = await db.get('library', 'shared')
    if (existing) return existing
    const tx = db.transaction(['projects', 'library'], 'readwrite')
    const store = tx.objectStore('library')
    const initialized = await store.get('shared')
    if (initialized) { await tx.done; return initialized }
    const library = emptyLibrary()
    const projects = tx.objectStore('projects')
    for (const previous of await projects.getAll()) {
      let doc: Project
      try { doc = migrateProject(previous) }
      catch { continue } // Keep invalid legacy records available for recovery.
      await projects.put(mergeProjectLibrary(library, doc))
    }
    await store.put(library, 'shared')
    await tx.done
    return library
  }

  async save(project: Project, changes: LibraryChange[], batch?: GenerationBatch) {
    const db = await this.connection()
    const tx = db.transaction(['projects', 'library', 'generationBatches'], 'readwrite')
    const store = tx.objectStore('library')
    const current = (await store.get('shared')) ?? emptyLibrary()
    const library = applyLibraryChanges(current, changes)
    await Promise.all([tx.done, tx.objectStore('projects').put({ ...project, ...emptyLibrary() }),
      ...(changes.length ? [store.put(library, 'shared')] : []),
      ...(batch ? [tx.objectStore('generationBatches').put(batch)] : [])])
    return library
  }

  async batches(projectId: string) {
    return (await (await this.connection()).getAllFromIndex('generationBatches', 'projectId', projectId))
      .sort((a, b) => b.startedAt - a.startedAt || b.id.localeCompare(a.id))
  }

  async batch(id: string) {
    return (await this.connection()).get('generationBatches', id)
  }

  async saveBatch(batch: GenerationBatch, asset?: Asset) {
    const db = await this.connection()
    if (!asset) { await db.put('generationBatches', batch); return }
    const tx = db.transaction(['generationBatches', 'assets'], 'readwrite')
    // Both requests and the transaction rejection must be observed even if a put throws synchronously.
    const stage = async () => Promise.all([tx.objectStore('generationBatches').put(batch), tx.objectStore('assets').put(asset)])
    await Promise.all([tx.done, stage()])
  }

  async add(project: Project, assets: Asset[]) {
    const db = await this.connection()
    const tx = db.transaction(['projects', 'assets', 'library'], 'readwrite')
    const store = tx.objectStore('library')
    const library = (await store.get('shared')) ?? emptyLibrary()
    const doc = mergeProjectLibrary(library, project)
    await Promise.all([tx.done, tx.objectStore('projects').put(doc), store.put(library, 'shared'),
      ...assets.map(asset => tx.objectStore('assets').put(asset))])
    return { doc, library }
  }

  async putAsset(asset: Asset) {
    await (await this.connection()).put('assets', asset)
    return asset
  }

  async asset(id: string) {
    return (await this.connection()).get('assets', id)
  }
}

export const projectStorage = new ProjectStorage()

export function blobDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('无法读取图片或文件'))
    reader.readAsDataURL(blob)
  })
}

export function imageFromUrl(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('图片格式不受支持或文件损坏'))
    image.src = url
  })
}

export async function imageMime(blob: Blob) {
  const bytes = new Uint8Array(await blob.slice(0, 32).arrayBuffer())
  const header = String.fromCharCode(...bytes)
  if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg'
  if (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') return 'image/webp'
  if (/^GIF8[79]a/.test(header)) return 'image/gif'
  if (header.slice(4, 8) === 'ftyp' && /avif|avis/.test(header.slice(8))) return 'image/avif'
  throw new Error('请选择 PNG、JPEG、WebP、GIF 或 AVIF 图片')
}

export async function makeAsset(source: Blob, name: string): Promise<Asset> {
  if (source.size > 35 * 1024 * 1024) throw new Error('单张图片不能超过 35 MB')
  const mime = await imageMime(source)
  const blob = source.slice(0, source.size, mime)
  const url = URL.createObjectURL(blob)
  try {
    const image = await imageFromUrl(url)
    if (image.naturalWidth * image.naturalHeight > 42_000_000) throw new Error('图片像素超过 4200 万')
    return { id: newId(), name, mime, width: image.naturalWidth, height: image.naturalHeight, blob }
  } finally {
    URL.revokeObjectURL(url)
  }
}
