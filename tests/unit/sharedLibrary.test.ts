import { describe, expect, it } from 'vitest'
import { clone, newCharacter, newProject, newScene } from '../../src/core/model'
import { applyLibraryChanges, emptyLibrary, libraryDiff, libraryLabel, matchLibraryId, mergeProjectLibrary, projectLibraryBackup } from '../../src/core/SharedLibrary'
import { buildPrompt } from '../../src/core/PromptBuilder'

describe('shared project library', () => {
  it('preserves same-named variants, remaps colliding IDs, and keeps active style text', () => {
    const a = newProject('第一部')
    a.characters = [{ ...newCharacter(), id: 'hero', name: '阿遥', prompt: 'black braid', referenceId: 'portrait-a' }]
    a.scenes = [{ ...newScene(), id: 'room', name: '教室', prompt: 'wooden floor' }]
    a.stylePresets = [{ id: 'style', name: '墨线', positive: 'detailed ink', negative: 'color bleed' }]
    a.stylePresetId = 'style'
    a.style = 'custom ink'
    a.styleNegative = 'custom negative'
    const panel = a.pages[0]!.panels[0]!
    panel.prompt = 'interior'
    panel.sceneId = 'room'
    panel.cast.push({ characterId: 'hero', outfit: '', expression: '', positive: '', negative: '', center: { x: .5, y: .5 } })
    const b = { ...clone(a), id: 'second', name: '第二部' }
    b.characters[0]!.prompt = 'silver hair'
    b.characters[0]!.referenceId = 'portrait-b'
    b.scenes[0]!.prompt = 'tile floor'
    b.stylePresets[0]!.positive = 'light ink'
    b.style = 'another ink'
    b.styleNegative = 'other negative'

    const shared = emptyLibrary()
    const docA = mergeProjectLibrary(shared, a)
    const docB = mergeProjectLibrary(shared, b)
    const hydratedA = { ...docA, ...shared }
    const hydratedB = { ...docB, ...shared }
    const panelA = docA.pages[0]!.panels[0]!
    const panelB = docB.pages[0]!.panels[0]!
    expect(shared.characters).toHaveLength(2)
    expect(shared.scenes).toHaveLength(2)
    expect(shared.stylePresets).toHaveLength(2)
    expect(libraryLabel(shared.characters, shared.characters[1]!)).toBe('阿遥 · 第二部')
    expect(docA.stylePresetId).not.toBe(docB.stylePresetId)
    expect(panelA.cast[0]?.characterId).not.toBe(panelB.cast[0]?.characterId)
    expect(panelA.sceneId).not.toBe(panelB.sceneId)
    expect(matchLibraryId(hydratedB, 'characters', '阿遥')).toBe(panelB.cast[0]?.characterId)
    expect(matchLibraryId({ ...newProject('第三部'), ...shared }, 'characters', '阿遥')).toBeNull()
    expect(buildPrompt(hydratedA, panelA)).toMatchObject({ positive: expect.stringContaining('custom ink, wooden floor'),
      negative: expect.stringContaining('custom negative'), characters: [{ positive: 'black braid' }] })
    expect(buildPrompt(hydratedB, panelB)).toMatchObject({ positive: expect.stringContaining('another ink, tile floor'),
      negative: expect.stringContaining('other negative'), characters: [{ positive: 'silver hair' }] })

    const backup = projectLibraryBackup(hydratedB)
    expect(backup.characters.map(item => item.referenceId)).toEqual(['portrait-b'])
    expect(backup.scenes.map(item => item.id)).toEqual([panelB.sceneId])
    expect(backup.stylePresets.map(item => item.id)).toEqual([docB.stylePresetId])
    const accepted = mergeProjectLibrary(shared, { ...backup, id: 'restored' })
    expect(shared.characters).toHaveLength(2)
    expect(accepted.pages[0]!.panels[0]!.cast[0]?.characterId).toBe(panelB.cast[0]?.characterId)
  })

  it('does not reverse a newer edit to the same shared record, and keeps an undone creation recoverable', () => {
    const old = emptyLibrary()
    const created = { ...old, characters: [{ ...newCharacter(), id: 'hero' }] }
    const edited = { ...old, characters: [{ ...created.characters[0]!, prompt: 'black hair' }] }
    const newer = { ...old, characters: [{ ...edited.characters[0]!, prompt: 'silver hair' }] }
    expect(applyLibraryChanges(newer, libraryDiff(created, edited), true)).toEqual(newer)
    const archived = applyLibraryChanges(created, libraryDiff(old, created), true)
    expect(archived.characters[0]).toMatchObject({ id: 'hero', archived: true })
    expect(applyLibraryChanges(archived, libraryDiff(created, archived), true)).toEqual(created)
  })
})
