import { describe, expect, it } from 'vitest'
import { buildPrompt } from '../../src/core/PromptBuilder'
import { newProject } from '../../src/core/model'
import { scriptDirector, revisePageScript, scriptForRevision } from '../../src/core/ScriptDirector'
import { manageSpace, reverseShot, spaceSchema, spatialWarnings, syncScreenFacing, takeSpace } from '../../src/core/SpatialLayout'
import { novelPayload } from '../../src/core/NovelAIProvider'
import { pageGenerationJobs } from '../../src/core/PageGeneration'

const layout = spaceSchema.parse({
  w: [['A', 30, 50, 90], ['B', 70, 50, 270]],
  s: [['A', 20, 40, 'r', 'stand', 1], ['B', 80, 65, 'l', 'sit', -1]],
  cam: [50, 100, 0],
  rel: [['A', 'screen-left', 'B'], ['A', 'faces', 'B']],
})
const payload = (space?: unknown) => ({
  version: 3, name: '桥上', panels: [{ frame: [5, 5, 95, 95], shot: {}, prompt: 'an empty bridge at dusk',
    cast: [{ id: 'A', role: 'Aya', at: [90, 20], detail: 'facing left, sitting, holding her left hand up' },
      { id: 'B', role: 'Ren' }], space }],
})

describe('panel spatial layout', () => {
  it('uses screen coordinates and structured facing, preserving physical actions and legacy input', () => {
    const project = newProject('分镜')
    const [page] = scriptDirector.prepare(payload(layout), project)
    const panel = page!.panels[0]!
    const built = buildPrompt(project, panel)
    expect(built.characters[0]).toMatchObject({ spatialId: 'A', center: { x: .2, y: .4 } })
    expect(built.characters[0]?.positive).toContain('facing frame right')
    expect(built.characters[0]?.positive).toContain('standing')
    expect(built.characters[0]?.positive).toContain('holding her left hand up')
    expect(built.characters[0]?.positive).not.toMatch(/sitting|facing left/)
    expect(built.characters[0]?.positive).toContain('facing Ren')
    const request = pageGenerationJobs(project, page!, panel.id)[0]!.request
    expect(novelPayload(request, 123).parameters.v4_prompt).toMatchObject({ use_coords: true, caption: {
      char_captions: [{ centers: [{ x: .2, y: .4 }] }, { centers: [{ x: .8, y: .65 }] }],
    } })
    const legacy = scriptDirector.prepare(payload(), project)[0]!.panels[0]!
    expect(buildPrompt(project, legacy).characters[0]?.center).toEqual({ x: .9, y: .2 })
    expect(takeSpace(legacy).s[0]).toEqual(['A', 90, 20])
  })

  it('reverses camera-relative positions and depth while preserving world relationships', () => {
    const next = reverseShot(layout)
    expect(next.w).toEqual(layout.w)
    expect(next.cam).toEqual([50, 0, 180])
    expect(next.s).toEqual([['A', 80, 40, 'l', 'stand', -1], ['B', 20, 65, 'r', 'sit', 1]])
    expect(next.rel).toEqual([['B', 'screen-left', 'A'], ['A', 'faces', 'B']])
    expect(syncScreenFacing({ ...layout, cam: [0, 50, 90] }).s[0]?.[3]).toBe('b')
  })

  it('warns about duplicates, positions, and invalid references in their respective spaces', () => {
    const example = spaceSchema.parse({
      w: [['A', 10, 30, 0], ['B', 50, 30, 0], ['A', 18, 18]],
      s: [['A', 75, 40], ['B', 73, 41], ['C', 102, 50]],
      rel: [['A', 'actor-left', 'B'], ['A', 'screen-left', 'B'], ['A', 'faces', 'lost']],
    })
    expect(spatialWarnings(example)).toEqual([
      '世界重复 ID A（第 3 个点）', '画面点位过近 A／B', '画面点位 C 超出 0～100',
      '互动与点位冲突 A · 位于对方画面左侧 · B', '互动引用失效 A／lost',
    ])
    expect(spatialWarnings(spaceSchema.parse({ s: [['A', 12, 5]] }), undefined,
      [{ x: .4, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }])).toContain('画面点位 A 在镜头边框外')
  })

  it('round-trips the compact data and marks changed shots for generation', () => {
    const project = newProject('分镜')
    const page = scriptDirector.prepare(payload(layout), project)[0]!
    const revised = revisePageScript({ version: 3, mode: 'patch', panels: [{ index: 1, space: reverseShot(layout) }] }, project, page)
    expect(revised.redraw).toEqual([1])
    expect(JSON.parse(scriptForRevision(revised.page)).panels[0].space).toEqual(reverseShot(layout))
    const actor = revised.page.panels[0]!
    manageSpace(actor, { ...actor.space!, s: [['A', 70, 40]] })
    expect(buildPrompt(project, actor).characters.map(member => member.spatialId)).toEqual(['A'])
  })
})
