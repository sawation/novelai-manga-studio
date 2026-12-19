import { afterEach, describe, expect, it, vi } from 'vitest'
import { projectZip, importProjectZip } from '../../src/core/ExportEngine'
import { newCharacter, newProject, migrateProject, type Project } from '../../src/core/model'
import { panelPreciseReferences } from '../../src/core/PreciseReferences'
import { buildPrompt } from '../../src/core/PromptBuilder'
import { projectStorage } from '../../src/core/ProjectStorage'
import { bindRoleOnPage, fillRememberedRoles, setRememberedRole } from '../../src/core/RoleBindings'
import { revisePageScript, scriptDirector, scriptForRevision } from '../../src/core/ScriptDirector'
import { emptyLibrary, emptyPreferences, mergeProjectLibrary } from '../../src/core/SharedLibrary'

vi.mock('../../src/components/PageArtwork.vue', () => ({ default: {} }))

const panel = {
  frame: [5, 5, 95, 95], shot: {}, prompt: 'Classroom',
  cast: [{ role: ' Sam ', id: 'fixed_actor', at: [15, 43], outfit: 'hoodie',
    expression: 'smile', action: 'sitting', useAppearance: false },
  { role: 'SAM', kind: 'object', detail: 'notebook' }, { role: 'same' }],
  say: [['saM', '原始 台词']],
}
const spec = { version: 4, name: '原稿', panels: [panel] }
function fixture() {
  const project = newProject('A')
  project.characters = [
    { ...newCharacter(), id: 'chosen', name: '西片', prompt: 'dark hair', clothing: 'blue uniform', referenceId: 'portrait',
      preciseReferences: { character: [{ assetId: 'precise', strength: 1 }] } },
    { ...newCharacter(), id: 'same-name', name: 'sam' },
    { ...newCharacter(), id: 'exception', name: '另一角色' },
  ]
  project.libraryPreferences = emptyPreferences()
  return project
}

afterEach(() => vi.restoreAllMocks())
describe('project script role binding', () => {
  it('round trips 5 v3/v4 pages with exact normalized roles, original fields and project-local defaults', () => {
    const a = fixture()
    const first = scriptDirector.prepare(spec, a)[0]!
    a.pages.push(first)
    setRememberedRole(a, 'SAM', 'chosen')
    bindRoleOnPage(first, 'sam', 'chosen')
    const persisted = migrateProject(JSON.parse(JSON.stringify(a)))
    for (const version of [3, 4]) {
      const pages = scriptDirector.prepare({ version, pages: Array.from({ length: 5 }, (_, i) => ({
        name: '第' + i + '页', panels: [{ ...panel, cast: [i === 1 ? 'SAM' : panel.cast[0], ...panel.cast.slice(1)] }],
      })) }, persisted)
      expect(pages).toHaveLength(5)
      for (const page of pages) {
        const p = page.panels[0]!
        expect(p.cast.map(item => item.characterId)).toEqual(['chosen', null, null])
        expect(p.bubbles[0]).toMatchObject({ speaker: 'saM', speakerId: 'chosen', text: '原始 台词' })
      }
      const p = pages[0]!.panels[0]!
      expect(p.cast[0]).toMatchObject({ role: ' Sam ', spatialId: 'fixed_actor', center: { x: .15, y: .43 },
        outfit: 'hoodie', expression: 'smile', action: 'sitting', useAppearance: false })
      expect(buildPrompt(persisted, p).characters[0]?.positive).toBe('hoodie, sitting, smile')
      expect(panelPreciseReferences(persisted, p)).toEqual([])
    }
    const b: Project = { ...newProject('B'), characters: persisted.characters }
    expect(scriptDirector.prepare({ ...spec, panels: [{ ...panel, cast: ['sam'] }] }, b)[0]?.panels[0]?.cast[0]?.characterId).toBe('same-name')
    setRememberedRole(b, 'sam', 'exception')
    expect(scriptDirector.prepare(spec, b)[0]?.panels[0]?.cast[0]?.characterId).toBe('exception')
    expect(persisted.scriptRoleBindings).toEqual([{ role: 'SAM', characterId: 'chosen' }])
  })

  it('keeps page exceptions and stable IDs after library rename, prioritizes them over project defaults, and does not erase drawn pages', () => {
    const a = fixture()
    const page = scriptDirector.prepare(spec, a)[0]!
    a.pages.push(page)
    bindRoleOnPage(page, 'sam', 'exception')
    setRememberedRole(a, 'SAM', 'chosen')
    a.characters[0]!.name = '新名字'
    const newer = scriptDirector.prepare(spec, a)[0]!
    expect(newer.panels[0]?.cast[0]?.characterId).toBe('chosen')
    const patch = { version: 4, mode: 'patch', panels: [{ index: 1,
      cast: [{ ...panel.cast[0], role: 'SAM', expression: 'angry' }, panel.cast[1]],
      say: [['sAM', '新台词']],
    }] }
    const changed = revisePageScript(patch, a, page).page.panels[0]!
    expect(changed.cast[0]).toMatchObject({ characterId: 'exception', spatialId: 'fixed_actor', expression: 'angry' })
    expect(changed.bubbles[0]).toMatchObject({ speakerId: 'exception', speaker: 'sAM', text: '新台词' })
    const unchanged = revisePageScript(JSON.parse(scriptForRevision(page)), a, page)
    expect(unchanged.changed).toEqual([])
    setRememberedRole(a, 'sam', null)
    expect(scriptDirector.prepare({ ...spec, panels: [{ ...panel, cast: ['sam'] }] }, a)[0]?.panels[0]?.cast[0]?.characterId).toBe('same-name')
    expect(newer.panels[0]?.cast[0]?.characterId).toBe('chosen')
    expect(page.panels[0]?.cast[0]?.characterId).toBe('exception')
  })

  it('never falls through on stale IDs, only backfills genuinely unbound targets, and preserves explicit unbound patches', () => {
    const a = fixture()
    const old = scriptDirector.prepare(spec, a)[0]!
    const skip = scriptDirector.prepare(spec, a)[0]!
    a.pages.push(old, skip)
    bindRoleOnPage(skip, 'SAM', null)
    setRememberedRole(a, 'sam', 'chosen')
    expect(fillRememberedRoles(a)).toBe(2)
    expect(old.panels[0]?.cast[0]?.characterId).toBe('chosen')
    expect(old.panels[0]?.bubbles[0]?.speakerId).toBe('chosen')
    expect(skip.panels[0]?.cast[0]?.characterId).toBeNull()
    expect(skip.panels[0]?.bubbles[0]?.speakerId).toBeNull()
    const edit = revisePageScript({ version: 3, mode: 'patch', panels: [{ index: 1, cast: ['sam'], say: [['sam', '新文本']] }] }, a, skip)
    expect(edit.page.panels[0]?.cast[0]?.characterId).toBeNull()
    expect(edit.page.panels[0]?.bubbles[0]?.speakerId).toBeNull()
    a.characters = a.characters.filter(item => item.id !== 'chosen')
    const stale = scriptDirector.prepare({ ...spec, panels: [{ ...panel, cast: ['sam'] }] }, a)[0]!.panels[0]!
    expect(stale.cast[0]).toMatchObject({ characterId: 'chosen', roleBindingSource: 'project' })
    expect(stale.bubbles[0]?.speakerId).toBe('chosen')
  })

  it('does not resolve a missing ZIP role to a different local character with a colliding ID', async () => {
    const a = fixture()
    setRememberedRole(a, 'sam', 'chosen')
    a.pages.push(scriptDirector.prepare(spec, a)[0]!)
    a.characters = []
    const { doc } = await importProjectZip(await projectZip(a))
    const shared = emptyLibrary()
    shared.characters = [{ ...newCharacter(), id: 'chosen', name: 'sam' }]
    const merged = mergeProjectLibrary(shared, doc)
    const unresolved = merged.scriptRoleBindings![0]!.characterId
    expect(unresolved).not.toBe('chosen')
    expect(merged.pages.at(-1)!.panels[0]!.cast[0]!.characterId).toBe(unresolved)
    expect(merged.pages.at(-1)!.panels[0]!.bubbles[0]!.speakerId).toBe(unresolved)
    expect(scriptDirector.prepare(spec, { ...merged, ...shared })[0]!.panels[0]!.cast[0]!.characterId).toBe(unresolved)
  })

  it('matches legacy v1 names and excludes object-only labels', () => {
    const a = fixture()
    setRememberedRole(a, 'sam', 'chosen')
    const legacy = { version: 1, chapters: [{ title: 'Test', pages: [{ name: 'Legacy', panels: [{
      prompt: 'Classroom', characters: ['Sam'], dialogues: [{ speaker: 'SAM', text: '旧版' }],
    }] }] }] }
    const p = scriptDirector.prepare(legacy, a)[0]!.panels[0]!
    expect(p.cast[0]).toMatchObject({ role: 'Sam', characterId: 'chosen' })
    expect(p.bubbles[0]).toMatchObject({ speaker: 'SAM', speakerId: 'chosen', text: '旧版' })
    const prop = scriptDirector.prepare({ ...spec, panels: [{ ...panel, cast: [{ role: 'Sam', kind: 'object' }] }] }, a)[0]!.panels[0]!
    expect(prop.cast[0]?.characterId).toBeNull()
    expect(prop.bubbles[0]?.speakerId).toBeNull()
  })

  it('backs up resources referenced only by the mapping and remaps colliding IDs across devices', async () => {
    const a = fixture()
    setRememberedRole(a, 'sam', 'chosen')
    const bytes = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mP8/x8AAwMCAO7ZB1wAAAAASUVORK5CYII=', 'base64'))
    const image = new Blob([bytes], { type: 'image/png' })
    const getAsset = vi.spyOn(projectStorage, 'asset').mockImplementation(async id => ({
      id, name: id, mime: 'image/png', width: 1, height: 1, blob: image,
    }))
    const restored = await importProjectZip(await projectZip(a))
    expect(getAsset.mock.calls.map(([id]) => id).sort()).toEqual(['portrait', 'precise'])
    expect(restored.doc.characters.map(item => item.name)).toEqual(['西片'])
    const shared = emptyLibrary()
    shared.characters.push({ ...newCharacter(), id: 'chosen', name: '另一个设备原有的角色' })
    const doc = mergeProjectLibrary(shared, restored.doc)
    const mappedId = doc.scriptRoleBindings?.[0]?.characterId
    expect(mappedId).not.toBe('chosen')
    const character = shared.characters.find(item => item.id === mappedId)!
    expect(character.name).toBe('西片')
    expect(restored.assets.map(item => item.id)).toContain(character.referenceId)
    expect(restored.assets.map(item => item.id)).toContain(character.preciseReferences?.character?.[0]?.assetId)
    expect(scriptDirector.prepare(spec, { ...doc, ...shared })[0]?.panels[0]?.cast[0]?.characterId).toBe(mappedId)
  })
})
