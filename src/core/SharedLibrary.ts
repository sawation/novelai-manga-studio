import { clone, newId, type Project } from './model'

export const libraryKinds = ['characters', 'scenes', 'stylePresets'] as const
type LibraryKind = typeof libraryKinds[number]
export type SharedLibrary = Pick<Project, LibraryKind>
type RecordFor<K extends LibraryKind> = SharedLibrary[K][number]
type LibraryRecord = RecordFor<LibraryKind>

export const emptyLibrary = (): SharedLibrary => ({ characters: [], scenes: [], stylePresets: [] })
export const emptyPreferences = (): NonNullable<Project['libraryPreferences']> => ({ characters: [], scenes: [], stylePresets: [] })

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right)
const content = <T extends LibraryRecord>(entry: T) => {
  const { id, librarySource, ...values } = entry
  return JSON.stringify(values)
}

function mergeEntries<T extends LibraryRecord>(target: T[], entries: T[], projectName: string) {
  const byContent = new Map(target.map(entry => [content(entry), entry]))
  const ids = new Set(target.map(entry => entry.id))
  const mapping = new Map<string, string>()
  for (const entry of entries) {
    const key = content(entry)
    const existing = byContent.get(key)
    if (existing) {
      mapping.set(entry.id, existing.id)
      continue
    }
    const id = ids.has(entry.id) ? newId() : entry.id
    const saved = { ...entry, id, librarySource: entry.librarySource || projectName }
    target.push(saved)
    ids.add(id)
    byContent.set(key, saved)
    mapping.set(entry.id, id)
  }
  return mapping
}

export function mergeProjectLibrary(library: SharedLibrary, project: Project): Project {
  const doc = clone(project)
  const maps = {
    characters: mergeEntries(library.characters, doc.characters, doc.name),
    scenes: mergeEntries(library.scenes, doc.scenes, doc.name),
    stylePresets: mergeEntries(library.stylePresets, doc.stylePresets, doc.name),
  }
  // A missing character in a backup must not bind to an unrelated local record
  // just because the two devices happen to have used the same ID.
  const localIds = new Set(library.characters.map(item => item.id))
  const reserveMissing = (id: string | null) => {
    if (id && !maps.characters.has(id) && localIds.has(id)) maps.characters.set(id, newId())
  }
  for (const binding of doc.scriptRoleBindings ?? []) reserveMissing(binding.characterId)
  for (const page of doc.pages) for (const panel of page.panels) {
    for (const role of panel.cast) reserveMissing(role.characterId)
    for (const bubble of panel.bubbles) reserveMissing(bubble.speakerId)
  }
  const preferences = emptyPreferences()
  for (const kind of libraryKinds) {
    const previous = doc.libraryPreferences?.[kind] ?? [...maps[kind].keys()]
    preferences[kind] = [...new Set(previous.map(id => maps[kind].get(id) ?? id))]
  }
  const remap = (id: string | null, kind: LibraryKind) => id === null ? null : maps[kind].get(id) ?? id
  doc.stylePresetId = remap(doc.stylePresetId, 'stylePresets')
  for (const binding of doc.scriptRoleBindings ?? []) binding.characterId = remap(binding.characterId, 'characters')!
  for (const page of doc.pages) for (const panel of page.panels) {
    panel.sceneId = remap(panel.sceneId, 'scenes')
    for (const role of panel.cast) role.characterId = remap(role.characterId, 'characters')
    for (const bubble of panel.bubbles) bubble.speakerId = remap(bubble.speakerId, 'characters')
  }
  return { ...doc, ...emptyLibrary(), libraryPreferences: preferences }
}

export function libraryLabel(entries: readonly LibraryRecord[], entry: LibraryRecord) {
  const name = entry.name || '未命名'
  const versions = entries.filter(record => record.name === entry.name && (!record.archived || record.id === entry.id))
  if (versions.length < 2) return name
  const source = entry.librarySource || '共享库'
  const sameSource = versions.filter(record => (record.librarySource || '共享库') === source)
  return name + ' · ' + source + (sameSource.length > 1 ? ' #' + (sameSource.findIndex(record => record.id === entry.id) + 1) : '')
}

export function matchLibraryId(project: Project, kind: 'characters' | 'scenes', name: string | undefined) {
  if (!name) return null
  const matches = project[kind].filter(item => !item.archived && item.name === name)
  if (matches.length === 1) return matches[0]!.id
  const preferred = matches.filter(item => project.libraryPreferences?.[kind].includes(item.id))
  return preferred.length === 1 ? preferred[0]!.id : null
}

export function projectLibraryBackup(project: Project): Project {
  if (!project.libraryPreferences) return project
  const characters = new Set(project.libraryPreferences.characters)
  for (const binding of project.scriptRoleBindings ?? []) characters.add(binding.characterId)
  const scenes = new Set(project.libraryPreferences.scenes)
  const presets = new Set(project.libraryPreferences.stylePresets)
  if (project.stylePresetId) presets.add(project.stylePresetId)
  for (const page of project.pages) for (const panel of page.panels) {
    if (panel.sceneId) scenes.add(panel.sceneId)
    for (const role of panel.cast) if (role.characterId) characters.add(role.characterId)
    for (const bubble of panel.bubbles) if (bubble.speakerId) characters.add(bubble.speakerId)
  }
  return { ...project, characters: project.characters.filter(item => characters.has(item.id)),
    scenes: project.scenes.filter(item => scenes.has(item.id)), stylePresets: project.stylePresets.filter(item => presets.has(item.id)) }
}

type ChangeFor<K extends LibraryKind> = { kind: K; id: string; before: RecordFor<K> | undefined; after: RecordFor<K> | undefined }
export type LibraryChange = { [K in LibraryKind]: ChangeFor<K> }[LibraryKind]

function differences<K extends LibraryKind>(kind: K, before: readonly RecordFor<K>[], after: readonly RecordFor<K>[]): ChangeFor<K>[] {
  const old = new Map(before.map(entry => [entry.id, entry]))
  const next = new Map(after.map(entry => [entry.id, entry]))
  const changes: ChangeFor<K>[] = []
  for (const id of new Set([...old.keys(), ...next.keys()])) {
    if (!same(old.get(id), next.get(id))) changes.push({ kind, id, before: old.get(id), after: next.get(id) })
  }
  return changes
}

export function libraryDiff(before: SharedLibrary, after: SharedLibrary): LibraryChange[] {
  return [...differences('characters', before.characters, after.characters),
    ...differences('scenes', before.scenes, after.scenes), ...differences('stylePresets', before.stylePresets, after.stylePresets)]
}

function changeEntry<K extends LibraryKind>(entries: RecordFor<K>[], change: ChangeFor<K>, undo: boolean) {
  const index = entries.findIndex(item => item.id === change.id)
  const current = entries[index]
  const expected = undo ? change.after : change.before
  const next = undo ? change.before : change.after
  if (!same(current, expected)) {
    if (undo || same(current, next)) return
    throw new Error('共享库已在另一个窗口更新。请先导出当前项目备份，再重新打开软件。')
  }
  if (next) {
    if (index === -1) entries.push(next)
    else entries[index] = next
  } else if (current) {
    if (undo) entries[index] = { ...current, archived: true }
    else entries.splice(index, 1)
  }
}

export function applyLibraryChanges(library: SharedLibrary, changes: LibraryChange[], undo = false): SharedLibrary {
  if (!changes.length) return library
  const next = { characters: [...library.characters], scenes: [...library.scenes], stylePresets: [...library.stylePresets] }
  for (const change of changes) {
    if (change.kind === 'characters') changeEntry(next.characters, change, undo)
    else if (change.kind === 'scenes') changeEntry(next.scenes, change, undo)
    else changeEntry(next.stylePresets, change, undo)
  }
  return next
}
