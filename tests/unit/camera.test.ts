import { describe, expect, it } from 'vitest'
import { novelPayload } from '../../src/core/NovelAIProvider'
import { pageGenerationJobs } from '../../src/core/PageGeneration'
import { buildPrompt } from '../../src/core/PromptBuilder'
import { parseScript, revisePageScript, scriptDirector, scriptForRevision, storyboardVersion } from '../../src/core/ScriptDirector'
import { manageSpace, reverseShot, spatialWarnings } from '../../src/core/SpatialLayout'
import { migrateProject, newProject } from '../../src/core/model'

const project = newProject('开放式镜头')
const entry = { frame: [5, 5, 95, 95], prompt: 'Stone pillars rise into an open sky.' }
const storyboard = <T>(shot: T) => ({ version: storyboardVersion, name: '站台', panels: [{ ...entry, shot }] })
const importShot = (shot: unknown) => scriptDirector.prepare(storyboard(shot), project)[0]!
const requestFor = (page: ReturnType<typeof importShot>) => novelPayload(pageGenerationJobs(project, page)[0]!.request, 123)

describe('open storyboard cameras', () => {
  it('uses the explicit caption in the actual request, including an extremely low wide full-body shot', () => {
    const caption = "worm's-eye view, ground-level camera, wide shot, looking sharply upward, full body, distant figure fills about 20 percent of the frame"
    const shot = { shotSize: '远景', cameraHeight: '贴地', cameraPitch: '极端仰视', cameraDistance: '远距离',
      subjectScale: '全身可见，约占画面 20%', perspective: '广角', cameraPrompt: caption, customCamera: 'aerial view' }
    const page = importShot(shot)
    const result = requestFor(page)
    expect(page.panels[0]!.shot).toMatchObject(shot)
    expect(result.input).toContain(caption)
    expect(result.input).toContain(entry.prompt)
    expect(result.input).not.toContain('aerial view')
    expect(result.parameters.v4_prompt.caption.base_caption).toBe(result.input)
  })

  it('combines low-angle close-ups, foreshortening and new terminology when the explicit caption is empty', () => {
    const shot = { shotSize: '近景', cameraHeight: '膝盖高度', cameraPitch: '极端仰视', cameraYaw: 'side view behind a rain gutter',
      perspective: '强烈透视缩短', customCamera: 'reflected through the ripple edge', cameraPrompt: '' }
    const page = importShot(shot)
    expect(page.panels[0]!.shot).toMatchObject(shot)
    const result = requestFor(page).input
    for (const cue of ['tight medium shot', 'knee-height camera', 'looking sharply upward',
      'side view behind a rain gutter', 'strong foreshortening', 'reflected through the ripple edge']) {
      expect(result).toContain(cue)
    }
  })

  it('keeps a low three-quarter over-the-shoulder camera while moving three layered people and planning a reverse', () => {
    const shot = { shotSize: '中景', cameraHeight: '腰部高度', cameraYaw: 'rear three-quarter view', viewRelation: '过肩', perspective: '广角' }
    const [page] = scriptDirector.prepare({ ...storyboard(shot), panels: [{ ...entry, shot,
      cast: [{ id: 'A', role: 'Aya', action: 'Holds the umbrella in her left hand.' }, { id: 'B', role: 'Ren' }, { id: 'C', role: 'Mio' }],
      space: {
        w: [['A', 25, 65, 90], ['B', 65, 65, 270], ['C', 75, 30, 180]], cam: [50, 100, 0],
        s: [['A', 23, 64, 'b', 'stand', 1], ['B', 68, 52, 'l', 'stand', 0], ['C', 79, 30, 'f', 'sit', -1]],
        rel: [['A', 'faces', 'B'], ['A', 'in-front', 'B'], ['B', 'in-front', 'C'], ['A', 'screen-left', 'B']],
      },
    }] }, project)
    const panel = page!.panels[0]!
    const from = panel.space!
    expect(spatialWarnings(from, panel.cast, panel.points)).toEqual([])
    expect(requestFor(page!).input).toContain('waist-height camera, rear three-quarter view, wide-angle perspective, over the shoulder')
    const opposite = reverseShot(from)
    expect(opposite.w).toEqual(from.w)
    expect(opposite.cam).toEqual([50, 0, 180])
    expect(spatialWarnings(opposite, panel.cast, panel.points)).toEqual([])
    const before = requestFor(page!)
    manageSpace(panel, { ...from, s: [['A', 44, 64, 'r', 'stand', 1], ...from.s.slice(1)] })
    const after = requestFor(page!)
    expect(after.input).toBe(before.input)
    const [a, b, c] = after.parameters.v4_prompt.caption.char_captions
    expect(a?.centers).toEqual([{ x: .44, y: .64 }])
    expect(a?.char_caption).toContain('facing frame right')
    expect(a?.char_caption).toContain('in the foreground')
    expect(a?.char_caption).toContain('left hand')
    expect(a?.char_caption).not.toContain('back view')
    expect(b?.char_caption).toContain('standing')
    expect(c?.char_caption).toContain('in the background')
  })

  it('merges camera revisions by field and round-trips future metadata, custom prompts and page notes', () => {
    const base = { ...storyboard({ shotSize: '极远景', cameraYaw: 'under a floating beam', proof: { marker: 'X' } }),
      chapter: '第 1 章', next: '转入站台' }
    const [source] = scriptDirector.prepare(base, project)
    source!.panels[0]!.shot.cameraYaw = 'reflected ninety degrees off the prism'
    const whole = revisePageScript({ ...base, panels: [{ ...entry, shot: { ...base.panels[0]!.shot, cameraHeight: 'ankle level' } }] },
      project, source!)
    expect(whole.page.panels[0]!.shot.cameraYaw).toBe('reflected ninety degrees off the prism')
    const patch = { version: 4, mode: 'patch', panels: [{ index: 1, shot: { cameraPrompt: 'low rear over-the-shoulder prism shot' } }] }
    const updated = revisePageScript(patch, project, whole.page)
    expect(updated.redraw).toEqual([1])
    const exported = parseScript(scriptForRevision(updated.page))
    const [restored] = scriptDirector.prepare(exported, project)
    expect(restored!.panels[0]!.shot).toEqual(updated.page.panels[0]!.shot)
    expect(restored).toMatchObject({ chapter: '第 1 章', continuation: '转入站台' })
    expect(requestFor(restored!).input).toContain('low rear over-the-shoulder prism shot')
    const disabled = revisePageScript({ ...patch, panels: [{ index: 1, shot: { cameraPrompt: '' } }] }, project, restored!)
    expect(requestFor(disabled.page).input).toContain('reflected ninety degrees off the prism')
  })

  it('migrates chapter, legacy single page, page bundles and stored projects without losing novel angle strings', () => {
    const angle = "worm's-eye view through a keyhole"
    const shot = { angle, distance: '全景' }
    const [v1] = scriptDirector.prepare({ version: 1, chapters: [{ title: '第一章', pages: [
      { name: '旧稿', panels: [{ shot, prompt: entry.prompt }] },
    ] }] }, project)
    const [v2] = scriptDirector.prepare({ version: 2, name: '旧稿', panels: [{ ...entry, shot }] }, project)
    const [v3] = scriptDirector.prepare({ version: 3, pages: [{ name: '旧稿', panels: [
      { ...entry, shot: { distance: '全景', angle: '过肩', customCamera: angle } },
    ] }] }, project)
    const backup = JSON.parse(JSON.stringify(project))
    backup.pages[0].panels[0].shot = shot
    for (const page of [v1!, v2!, v3!, migrateProject(backup).pages[0]!]) {
      expect(page.panels[0]!.shot).toMatchObject({ shotSize: '全景', customCamera: angle })
      expect(buildPrompt(project, page.panels[0]!).positive).toContain(angle)
      const { version, panels } = JSON.parse(scriptForRevision(page))
      expect(version).toBe(4)
      expect(panels[0].shot).not.toHaveProperty('angle')
      expect(panels[0].shot).not.toHaveProperty('distance')
    }
    expect(v3!.panels[0]!.shot.viewRelation).toBe('过肩')
  })

  it('reports precise fields for invalid text, missing shot and invalid geometry or depths', () => {
    expect(() => importShot({ cameraPrompt: 99 })).toThrow(/cameraPrompt/)
    expect(() => importShot({ cameraPitch: ['up'] })).toThrow(/cameraPitch/)
    expect(() => importShot(undefined)).toThrow(/shot/)
    const source = storyboard({})
    expect(() => scriptDirector.prepare({ ...source, panels: [{ ...source.panels[0], frame: [5, 5, 120, 95] }] }, project)).toThrow(/frame/)
    expect(() => scriptDirector.prepare({ ...source, panels: [{ ...source.panels[0], space: { s: [['A', 50, 50, 'f', 'stand', 3]] } }] }, project)).toThrow(/space/)
  })
})
