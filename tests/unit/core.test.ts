import { describe, expect, it } from 'vitest'
import { zipSync } from 'fflate'
import { bounds, dragCorner, layoutRows, layouts, mangaOrder, moveQuad, validQuad } from '../../src/core/PanelLayoutEngine'
import { defaultGeneration, migrateProject, models, newCharacter, newPanel, newProject, projectSchema } from '../../src/core/model'
import { buildPrompt } from '../../src/core/PromptBuilder'
import { NovelAIProvider, compatibleSettings, decodeGeneration, decodeGenerationBatch, novelPayload } from '../../src/core/NovelAIProvider'
import { parseScript, revisePageScript, scriptDirector, scriptForRevision } from '../../src/core/ScriptDirector'
import { dialogueLayout, newBubble } from '../../src/core/DialogueEngine'
import { estimateJobs, pageGenerationJobs, validateGenerationJobs } from '../../src/core/PageGeneration'
import { parseNovelAIAccount } from '../../src/core/NovelAICost'

const pngHeader = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
const b64Text = (body: object) => Buffer.from(JSON.stringify(body)).toString('base64')

describe('NovelAI V5 precise references', () => {
  it('keeps independent library assets for visible actors, prices them, and serializes ordered reference channels', () => {
    const project = newProject('References')
    const page = project.pages[0]!
    const panel = page.panels[0]!
    const portrait = { assetId: 'portrait', strength: 1.75, preferSameOutfit: true }
    const profile = { assetId: 'profile', strength: 0.8 }
    const disabled = { assetId: 'disabled', strength: 0 }
    const clothes = { assetId: 'clothes', strength: 2 }
    const hero = { ...newCharacter(), name: 'Hero', referenceId: 'library-only',
      preciseReferences: { character: [portrait, profile, disabled], outfit: clothes } }
    const offscreen = { ...newCharacter(), preciseReferences: { character: [{ assetId: 'offscreen', strength: 1 }] } }
    project.characters = [hero, offscreen]
    const cast = { characterId: hero.id, outfit: '', expression: '', positive: '', negative: '', center: { x: 0.5, y: 0.5 } }
    panel.cast = [{ ...cast, spatialId: 'A' }, { ...cast, spatialId: 'A' },
      { ...cast, spatialId: 'B', characterId: offscreen.id },
      { ...cast, kind: 'object', characterId: offscreen.id },
      { ...cast, useAppearance: false, characterId: offscreen.id }]
    panel.space = { cam: [0, 0, 0], rel: [], w: [], s: [['A', 50, 50, 'f', 'stand', 0]] }
    panel.prompt = 'street'
    panel.generation.model = models[1]
    const saved = migrateProject(JSON.parse(JSON.stringify(project)))
    expect(saved.characters[0]?.preciseReferences).toEqual(hero.preciseReferences)
    expect(migrateProject({ ...project, characters: [{ ...hero, preciseReferences: { character: portrait, outfit: clothes } }] })
      .characters[0]?.preciseReferences).toEqual({ character: [portrait], outfit: clothes })
    const jobs = pageGenerationJobs(saved, saved.pages[0]!, panel.id)
    const request = jobs[0]!.request
    expect(request.preciseReferences).toEqual([{ kind: 'character', ...portrait }, { kind: 'character', ...profile }, { kind: 'outfit', ...clothes }])
    expect(estimateJobs(jobs, { tier: 3, active: true, usagePercent: 100 }).referenceFee).toBe(30)
    expect(() => novelPayload(request, 42)).toThrow(/精准参考/)
    const preciseReferences = request.preciseReferences!.map(reference => ({ ...reference, image: reference.assetId + '-png' }))
    const sent = novelPayload(request, 42, 1, { preciseReferences }).parameters
    expect(sent.director_reference_images).toEqual(['portrait-png', 'profile-png', 'clothes-png'])
    expect(sent.director_reference_descriptions?.map(item => item.caption.base_caption)).toEqual(['character_mainoutfit', 'character', 'costume'])
    expect(sent.director_reference_strength_values).toEqual([1.75, 0.8, 2])
    expect(sent.director_reference_information_extracted).toEqual([1, 1, 1])
    expect(() => novelPayload(request, 42, 1, { preciseReferences: [...preciseReferences].reverse() })).toThrow(/精准参考/)
    expect(() => novelPayload({ ...request, settings: { ...request.settings, model: models[2] } }, 42, 1, { preciseReferences })).toThrow(/V5 Full/)
    expect(() => novelPayload({ ...request, sourceAssetId: 'base', settings: { ...request.settings, imageMode: 'infill' } }, 42)).toThrow(/精准参考/)
    const imageEdit = novelPayload({ ...request, sourceAssetId: 'base', settings: { ...request.settings, imageMode: 'img2img' } },
      42, 1, { image: 'base-png', preciseReferences })
    expect(imageEdit.action).toBe('img2img')
    expect(imageEdit.parameters.image).toBe('base-png')
    expect(imageEdit.parameters.director_reference_images).toEqual(sent.director_reference_images)
    panel.generation.usePreciseReferences = false
    const plain = pageGenerationJobs(project, page, panel.id)[0]!.request
    expect(plain.preciseReferences).toBeUndefined()
    expect(novelPayload(plain, 42).parameters).not.toHaveProperty('director_reference_images')
  })
})

describe('project generation defaults', () => {
  it('supplies defaults for older projects without changing existing panel overrides', () => {
    const { generationDefaults, ...old } = newProject('Old project')
    old.pages[0]!.panels[0]!.generation.samples = 4
    const project = migrateProject(old)
    expect(project.generationDefaults).toEqual(generationDefaults)
    expect(project.pages[0]!.panels[0]!.generation.samples).toBe(4)
    expect(() => migrateProject({ ...old, generationDefaults: { ...generationDefaults, samples: 0 } })).toThrow(/samples/)
  })
})

describe('project style prompts', () => {
  it('migrates older projects and sends the active project negative with the panel negative and preset', () => {
    const { styleNegative, stylePresets, stylePresetId, ...old } = newProject('Style')
    const project = migrateProject({ ...old, style: 'ink wash' })
    expect(project).toMatchObject({ style: 'ink wash', styleNegative: '', stylePresets: [], stylePresetId: null })
    project.styleNegative = 'watercolor, bad hands'
    const page = project.pages[0]!
    const panel = page.panels[0]!
    panel.prompt = 'doorway'
    panel.negative = 'watercolor, heavy fog'
    panel.override = true
    panel.generation.negativePreset = 'light'
    for (const model of models.slice(0, 2)) {
      panel.generation.model = model
      const { request } = pageGenerationJobs(project, page, panel.id)[0]!
      const sent = novelPayload(request, 42)
      expect(sent.input).toContain('ink wash, doorway')
      const negative = sent.parameters.negative_prompt.split(', ')
      expect(negative).toContain('heavy fog')
      expect(negative.filter(tag => tag === 'watercolor')).toHaveLength(1)
      expect(negative.filter(tag => tag === 'bad hands')).toHaveLength(1)
      expect(sent.parameters.v4_negative_prompt.caption.base_caption).toBe(sent.parameters.negative_prompt)
    }
    panel.generation.model = models[2]
    const medium = pageGenerationJobs(project, page, panel.id)[0]!.request
    expect(novelPayload(medium, 42).parameters.negative_prompt).toContain('watercolor')
    expect(novelPayload(medium, 42).parameters.negative_prompt).not.toContain('heavy fog')
  })
})

describe('panel geometry', () => {
  it('creates six bounded convex panels, ordered right to left by row', () => {
    const panels = layoutRows(layouts.six.rows)
    expect(panels).toHaveLength(6)
    expect(panels.every(validQuad)).toBe(true)
    expect(panels[0]![0].x).toBeGreaterThan(panels[1]![0].x)
    expect(mangaOrder([...panels].reverse(), panel => panel[0])).toEqual(panels)
  })

  it('preserves convexity when crossing a diagonal and clamps movement to the page', () => {
    const frame = layoutRows(layouts.six.rows)[0]!
    expect(dragCorner(frame, 0, { x: 1, y: 1 })).toBe(frame)
    expect(dragCorner(frame, 0, { x: frame[0].x - 0.04, y: frame[0].y + 0.04 })).not.toBe(frame)
    expect(bounds(moveQuad(frame, { x: -10, y: 8 })).x).toBeCloseTo(0)
    expect(validQuad(moveQuad(frame, { x: -10, y: 8 }))).toBe(true)
  })
})

describe('script and prompts', () => {
  it('applies sparse and whole-page revisions without replacing other panels, bindings or existing images', () => {
    const project = newProject('试作')
    const role = { ...newCharacter(), name: '库女主', prompt: 'girl, blue eyes, full face', clothing: 'white blouse' }
    project.characters.push(role)
    const original = { version: 3, name: '纸条', panels: [
      { frame: [10, 5, 90, 46], shot: { action: '伸手', purpose: '等待' }, prompt: 'Medium view.',
        cast: [{ role: '女主', at: [50, 50], action: 'reaches forward' }], say: [['女主', '等一下。']] },
      { frame: [10, 49, 90, 95], shot: {}, prompt: 'Quiet corridor.', say: [['女主', '再见。']] },
    ] }
    const [page] = scriptDirector.prepare(original, project)
    project.pages.push(page!)
    const [first, second] = page!.panels
    first!.cast[0]!.characterId = role.id
    for (const panel of page!.panels) {
      panel.candidates.push({ id: 'history', assetId: 'image', source: 'novelai', date: '', prompt: '',
        negative: '', settings: null, characters: [] })
      panel.generation.samples = 1
      panel.activeId = 'history'
    }
    second!.bubbles[0]!.text = '手改台词。'
    expect(revisePageScript(JSON.parse(scriptForRevision(page!)), project, page!).changed).toEqual([])
    const whole = { ...original, panels: [{ ...original.panels[0], prompt: 'Tight view.' }, original.panels[1]] }
    expect(revisePageScript(whole, project, page!).page.panels[1]).toEqual(second)
    const update = { version: 3, mode: 'patch', pageId: page!.id, panels: [{
      panelId: first!.id, shot: { action: '抓袖口' }, prompt: 'Close-up of one hand and a cuff.',
      cast: [{ role: '女主', at: [50, 50], useAppearance: false, outfit: 'navy cuff', action: 'clutches the cuff' }],
    }] }
    const result = revisePageScript(update, project, page!)
    expect(result.changed).toEqual([1])
    expect(result.redraw).toEqual([1])
    expect(result.page.panels[1]).toEqual(second)
    const edited = result.page.panels[0]!
    expect(edited.id).toBe(first!.id)
    expect(edited.activeId).toBe(first!.activeId)
    expect(edited.candidates).toEqual(first!.candidates)
    expect(edited.bubbles).toEqual(first!.bubbles)
    expect(edited.cast[0]!.characterId).toBe(role.id)
    expect(edited.shot).toMatchObject({ action: '抓袖口', purpose: '等待' })
    const jobs = pageGenerationJobs(project, result.page)
    expect(jobs.map(item => [item.panelId, item.count])).toEqual([[edited.id, 1]])
    expect(jobs[0]!.request.characters[0]!.positive).toBe('navy cuff, clutches the cuff')
    expect(revisePageScript(update, project, result.page).changed).toEqual([])
  })
  it('imports ordered v3 pages and keeps sound effects separate from speech', () => {
    const project = newProject('试作')
    const panel = { frame: [5, 5, 95, 95], shot: {}, prompt: 'Doorway', say: [['女主', '慢点。']],
      sfx: [{ text: '咔', at: [25, 80], scale: .65, direction: 'vertical' }] }
    const pages = scriptDirector.prepare({ version: 3, pages: [
      { name: '门外', next: '开门', panels: [panel] }, { name: '门内', panels: [panel] },
    ] }, project)
    expect(pages.map(page => page.name)).toEqual(['门外', '门内'])
    expect(pages[0]!.continuation).toBe('开门')
    const [say, effect] = pages[0]!.panels[0]!.bubbles
    expect(say).toMatchObject({ speaker: '女主', text: '慢点。', kind: 'plain' })
    expect(effect).toMatchObject({ text: '咔', kind: 'sfx', tailOn: false, speakerId: null, direction: 'vertical' })
    expect(effect!.area.x).toBeLessThan(say!.area.x)
    expect(effect!.area.y).toBeGreaterThan(say!.area.y)
    expect(projectSchema.safeParse({ ...project, pages }).success).toBe(true)
  })
  it('normalizes partial sound effects before import, snapshot and export', () => {
    const project = newProject('试作')
    const panel = { frame: [10, 20, 90, 80], shot: {}, prompt: 'Doorway.' }
    const [page] = scriptDirector.prepare({ version: 3, name: '门外', panels: [
      { ...panel, sfx: [null, { text: '咔' }, { at: [25, 70], scale: null, direction: 'vertical' },
        { text: '嗒', at: [120, 20], scale: 0.65, direction: 'unknown' }] },
      panel,
    ] }, project)
    const [first, second] = page!.panels
    const box = bounds(first!.points)
    const expected = [
      { text: '咔', at: [50, 50], scale: 1, direction: 'horizontal' },
      { text: '…', at: [25, 70], scale: 1, direction: 'vertical' },
      { text: '嗒', at: [50, 50], scale: 0.65, direction: 'horizontal' },
    ]
    expect(JSON.parse(first!.scriptSnapshot!).sfx).toEqual(expected)
    expect(JSON.parse(second!.scriptSnapshot!).sfx).toEqual([])
    expect(second!.bubbles).toEqual([])
    const centerEffect = first!.bubbles[0]!
    expect((centerEffect.area.x + centerEffect.area.width / 2 - box.x) / box.width).toBeCloseTo(.5)
    expect((centerEffect.area.y + centerEffect.area.height / 2 - box.y) / box.height).toBeCloseTo(.5)
    const stored = migrateProject({ ...project, pages: [page] })
    const extracted = parseScript(scriptForRevision(stored.pages[0]!)) as { panels: { sfx: typeof expected }[] }
    expect(extracted.panels[0]!.sfx[0]).toEqual(expected[0])
    expect(extracted.panels[1]!.sfx).toEqual([])
    expect(revisePageScript(extracted, project, page!).changed).toEqual([])
  })
  it('keeps sound effects on omitted patch fields and normalizes revised snapshots', () => {
    const project = newProject('试作')
    const input = { version: 3, name: '门外', panels: [
      { frame: [10, 10, 90, 90], shot: {}, prompt: 'Doorway.', sfx: [{ text: '咔' }] },
    ] }
    const [page] = scriptDirector.prepare(input, project)
    const first = page!.panels[0]!
    const legacy = JSON.parse(first.scriptSnapshot!)
    first.scriptSnapshot = JSON.stringify({ ...legacy, sfx: input.panels[0]!.sfx })
    first.bubbles[0]!.area.x += .1
    const whole = revisePageScript({ ...input, panels: [{ ...input.panels[0], prompt: 'Open door.' }] }, project, page!)
    expect(whole.page.panels[0]!.bubbles).toEqual(first.bubbles)
    expect(JSON.parse(whole.page.panels[0]!.scriptSnapshot!).sfx).toEqual([
      { text: '咔', at: [50, 50], scale: 1, direction: 'horizontal' },
    ])
    const patch = (fields: object) => ({ version: 3, mode: 'patch', panels: [{ index: 1, ...fields }] })
    const omitted = revisePageScript(patch({ prompt: 'Closed door.' }), project, whole.page)
    expect(omitted.page.panels[0]!.bubbles).toEqual(first.bubbles)
    const updated = revisePageScript(patch({ sfx: [{ text: '砰', direction: 'vertical' }] }), project, omitted.page)
    expect(updated.page.panels[0]!.bubbles).toMatchObject([{ kind: 'sfx', text: '砰', direction: 'vertical' }])
    expect(updated.redraw).toEqual([])
    const cleared = revisePageScript(patch({ sfx: [] }), project, updated.page)
    expect(cleared.page.panels[0]!.bubbles).toEqual([])
    expect(JSON.parse(cleared.page.panels[0]!.scriptSnapshot!).sfx).toEqual([])
  })
  it('prepares an ordered chapter with independent vertical dialogue and leaves source pages intact', () => {
    const project = newProject('试作')
    const character = { ...newCharacter(), name: '小遥' }
    project.characters.push(character)
    const pages = scriptDirector.prepare({ version: 1, chapters: [{ title: '第一章', pages: [{
      name: '放学', panels: [{ characters: ['小遥'], shot: { angle: '俯视' },
        dialogues: [{ text: 'また明日', speaker: '小遥', direction: 'vertical' }] },
      { prompt: 'sunset' }],
    }] }] }, project)
    expect(project.pages).toHaveLength(1)
    expect(pages[0]!.panels).toHaveLength(2)
    expect(pages[0]?.panels[0]?.bubbles[0]).toMatchObject({ text: 'また明日', speakerId: character.id, direction: 'vertical' })
    expect(projectSchema.safeParse({ ...project, pages }).success).toBe(true)
  })

  it('deduplicates tags, keeps character prompts separate and surfaces polar or composition conflicts', () => {
    const project = newProject('试作')
    project.style = 'manga, monochrome, night'
    const panel = newPanel()
    panel.prompt = 'MANGA, day, windows'
    panel.negative = 'windows'
    panel.cast.push({ characterId: null, positive: 'short hair, short hair', negative: '', outfit: '', expression: '', center: { x: 0.2, y: 0.5 } })
    const prompt = buildPrompt(project, panel)
    expect(prompt.positive).toBe('manga, monochrome, night, day, windows, very aesthetic, masterpiece, no text')
    expect(prompt.warnings).toHaveLength(2)
    expect(prompt.characters[0]?.positive).toBe('short hair')
  })

  it('imports an asymmetric page, preserving the script order, deferred events and named dialogue and cast', () => {
    const project = newProject('试作')
    const character = { ...newCharacter(), name: '南', prompt: '1girl, black braid' }
    project.characters.push(character)
    const input = { version: 2, name: '桥上', next: '下一页拆信', panels: [
      { frame: [4, 5, 95, 34], shot: { action: '接过信' }, prompt: 'Wide shot on a bridge.',
        cast: [{ role: '南', at: [80, 45] }, '同桌'], say: [['南', '给你。'], ['同桌', '嗯。']] },
      { frame: [[8, 39], [94, 38], [88, 94], [4, 95]], shot: { purpose: '保持悬念' },
        prompt: 'An unopened letter.', say: [['南', '等等。']] },
    ] }
    const [page] = scriptDirector.prepare(parseScript('```json\n' + JSON.stringify(input) + '\n```'), project)
    expect(page).toMatchObject({ name: '桥上', manualOrder: true, continuation: '下一页拆信' })
    expect(page!.panels[1]!.points[0]).toEqual({ x: .08, y: .39 })
    const first = page!.panels[0]!
    expect(first.cast[0]).toMatchObject({ characterId: character.id, center: { x: .8, y: .45 } })
    expect(first.cast[1]).toMatchObject({ characterId: null, role: '同桌', positive: '' })
    expect(first.bubbles[0]).toMatchObject({ speaker: '南', text: '给你。', kind: 'plain', direction: 'vertical', tailOn: false })
    expect(first.bubbles[0]!.color).not.toBe(first.bubbles[1]!.color)
    expect(first.bubbles[0]!.color).toBe(page!.panels[1]!.bubbles[0]!.color)
    expect(buildPrompt(project, first)).toMatchObject({
      positive: 'Wide shot on a bridge., very aesthetic, masterpiece, no text',
      characters: [{ positive: '1girl, black braid' }],
    })
    project.style = 'monochrome, ink linework'
    expect(buildPrompt(project, first).positive).toBe('monochrome, ink linework, Wide shot on a bridge., very aesthetic, masterpiece, no text')
    expect(first.prompt).toBe('Wide shot on a bridge.')
    expect(projectSchema.safeParse({ ...project, pages: [page] }).success).toBe(true)
    expect(() => scriptDirector.prepare({ ...input, panels: [{ ...input.panels[0], frame: [90, 90, 5, 5] }] }, project)).toThrow()
  })

  it('reports overflow and puts vertical columns in right-to-left order', () => {
    const page = newProject('试作').pages[0]!
    const bubble = newBubble(page.panels[0]!, page)
    bubble.direction = 'vertical'
    bubble.text = '今日は\nまた明日'
    const layout = dialogueLayout(bubble, page)
    expect(layout.overflow).toBe(false)
    expect(layout.parts[0]?.x).toBeGreaterThan(layout.parts.at(-1)!.x)
    bubble.text = 'あ'.repeat(900)
    expect(dialogueLayout(bubble, page).overflow).toBe(true)
  })

  it('builds independent NovelAI character captions from imported v3 performances', () => {
    const project = newProject('试作')
    project.characters.push({ ...newCharacter(), name: '女主', prompt: 'girl, black hair', clothing: 'white dress' },
      { ...newCharacter(), name: '男主', prompt: 'boy, brown hair', clothing: 'charcoal blazer' },
      { ...newCharacter(), name: '屏幕', prompt: 'must not bind' })
    const [page] = scriptDirector.prepare({ version: 3, name: '放学路上', panels: [{
      frame: [5, 5, 95, 45], shot: { expression: '女主抿嘴，男主回头' },
      prompt: 'A downhill residential street at sunset.',
      cast: [
        { role: '女主', at: [32, 54], outfit: 'navy blazer', action: 'grips his left sleeve', expression: 'pressed lips' },
        { role: '男主', at: [69, 51], action: 'looks back over his left shoulder', detail: 'taut left sleeve' },
        { role: '屏幕', kind: 'object', at: [80, 20], detail: '1.2::green ring, black screen::, wall monitor', negative: 'portrait' },
      ],
    }] }, project)
    const panel = page!.panels[0]!
    const saved = projectSchema.parse({ ...project, pages: [page] })
    const prompt = buildPrompt(saved, saved.pages[0]!.panels[0]!)
    const payload = novelPayload({ ...prompt, settings: panel.generation }, 44)
    expect(payload.parameters.v4_prompt).toEqual({
      use_coords: true, use_order: true, caption: {
        base_caption: 'A downhill residential street at sunset., very aesthetic, masterpiece, no text',
        char_captions: [
          { char_caption: 'girl, black hair, navy blazer, grips his left sleeve, pressed lips', centers: [{ x: .32, y: .54 }] },
          { char_caption: 'boy, brown hair, charcoal blazer, looks back over his left shoulder, taut left sleeve', centers: [{ x: .69, y: .51 }] },
          { char_caption: '1.2::green ring, black screen::, wall monitor', centers: [{ x: .8, y: .2 }] },
        ],
      },
    })
  })

  it('fills old defaults and strips fields outside the project schema', () => {
    const doc = newProject('试作')
    const { characters, templates, scenes, style, ...older } = doc
    const restored = migrateProject({ ...older, version: 0, token: 'not part of the project' })
    expect(restored.version).toBe(1)
    expect(restored.characters).toEqual([])
    expect(restored).not.toHaveProperty('token')
  })
})

describe('NovelAI V5 contract', () => {
  const request = {
    positive: 'classroom, manga', negative: 'watermark',
    characters: [{ positive: 'short hair', negative: 'hat', center: { x: 0.3, y: 0.7 } }],
    settings: { ...defaultGeneration(), provider: 'novelai' as const, useCoordinates: true },
  }

  it('sends Full and Curated V5 captions, dimensions and seed with one sample', () => {
    for (const model of [models[0], models[1]]) {
      const payload = novelPayload({ ...request, settings: { ...request.settings, model } }, 41)
      expect(payload).toMatchObject({
        input: request.positive, model, action: 'generate',
        parameters: { seed: 41, n_samples: 1, v4_prompt: { use_coords: true, caption: {
          char_captions: [{ char_caption: 'short hair', centers: [{ x: 0.3, y: 0.7 }] }],
        } }, v4_negative_prompt: { caption: { base_caption: 'watermark' } } },
      })
    }
  })

  it('keeps Medium settings compatible and rejects dimension, prompt and blank-input errors', () => {
    const settings = { ...request.settings, model: models[2], steps: 35, cfgRescale: 0.3, sampler: 'k_dpmpp_2m' as const }
    expect(compatibleSettings(settings)).toMatchObject({ steps: 14, cfgRescale: 0, sampler: 'k_euler_ancestral' })
    expect(novelPayload({ ...request, settings }, 42).parameters).not.toHaveProperty('cfg_rescale')
    expect(() => novelPayload({ ...request, settings: { ...settings, width: 123 } }, 42)).toThrow(/64/)
    expect(() => novelPayload({ ...request, positive: 'x'.repeat(3100), settings: { ...settings, model: models[1] } }, 42)).toThrow(/过长/)
    expect(() => novelPayload({ ...request, positive: '' }, 42)).toThrow(/正向/)
  })

  it('decodes ZIP, JSON and binary image responses and separates status errors', async () => {
    const zip = b64(zipSync({ 'image_0.png': pngHeader }))
    const json = b64Text({ images: [{ image: b64(pngHeader), seed: 99 }] })
    const binary = b64(pngHeader)
    const result = await decodeGeneration({ contentType: 'application/zip', status: 200, base64: zip }, 43)
    expect(result.image.type).toBe('image/png')
    expect(result.seed).toBe(43)
    expect((await decodeGeneration({ contentType: 'application/json', status: 201, base64: json }, 43)).seed).toBe(99)
    expect((await decodeGeneration({ contentType: 'image/png', status: 200, base64: binary }, 43)).image.type).toBe('image/png')
    await expect(decodeGeneration({ contentType: 'application/json', status: 401, base64: '' }, 43)).rejects.toThrow(/认证/)
    await expect(decodeGeneration({ contentType: 'application/json', status: 402, base64: '' }, 43)).rejects.toThrow(/额度/)
  })

  it('distinguishes account and generation 400s and surfaces the server explanation', async () => {
    const badRequest = { contentType: 'application/json', status: 400,
      base64: b64Text({ message: 'Please refresh NovelAI.net.' }) }
    const provider = new NovelAIProvider({
      novelRequest: async ({ operation }) => operation === 'test' ? badRequest : { ...badRequest, base64: '' },
      tokenStatus: async () => ({ saved: true }), setToken: async () => {},
      clearToken: async () => {}, saveFile: async () => ({ saved: false }),
    })
    await expect(provider.test()).rejects.toThrow('账户连接测试失败（HTTP 400）。Please refresh NovelAI.net.')
    await expect(provider.account()).rejects.toThrow('订阅与额度查询失败（HTTP 400）。请核对')
    await expect(decodeGeneration({ ...badRequest,
      base64: b64Text({ message: 'Unsupported sampler' }) }, 43)).rejects.toThrow('生图失败（HTTP 400）。Unsupported sampler')
  })

  it('plans resumable two-image jobs in the imported order and estimates paid and Opus single requests', async () => {
    const project = newProject('试作')
    const page = project.pages[0]!
    page.manualOrder = true
    page.panels = [newPanel(), newPanel()]
    for (const panel of page.panels) {
      panel.generation = { ...request.settings, seed: 41 }
      panel.prompt = 'On a bridge.'
    }
    const first = page.panels[0]!
    first.candidates.push({ id: 'history', assetId: 'image', source: 'novelai', date: '', prompt: '', negative: '', settings: null, characters: [] })
    const jobs = pageGenerationJobs(project, page)
    expect(jobs.map(job => [job.panelId, job.count, job.request.settings.seed])).toEqual([
      [first.id, 1, 42], [page.panels[1]!.id, 2, 41],
    ])
    validateGenerationJobs(jobs)
    const account = parseNovelAIAccount({ tier: 3, active: true, usage: { percent: 75 }, trainingStepsLeft: { fixedTrainingStepsLeft: 70, purchasedTrainingSteps: 100 } })
    expect(account).toMatchObject({ anlas: 170, usagePercent: 75 })
    const estimate = estimateJobs(jobs, account)
    expect(estimate.minimum).toBe(0)
    expect(estimate.maximum).toBeGreaterThan(estimate.minimum)
    expect(estimate.count).toBe(3)
    expect(estimateJobs(jobs, { ...account, usagePercent: 0 }).minimum).toBe(estimate.maximum)
    expect(novelPayload(request, 42, 2).parameters.n_samples).toBe(2)
    const zip = b64(zipSync({ 'image_0.png': pngHeader, 'image_1.png': pngHeader }))
    const images = await decodeGenerationBatch({ contentType: 'application/zip', status: 200, base64: zip }, 43, 2)
    expect(images.map(item => item.seed)).toEqual([43, 44])
  })

  it('requires a base image for edits and sends V5 infill with a mask and locked base controls', () => {
    const edit = { ...request, sourceAssetId: 'base', settings: { ...request.settings,
      imageMode: 'infill' as const, imageStrength: 0.55 } }
    expect(() => novelPayload({ ...edit, sourceAssetId: undefined }, 42, 2)).toThrow(/底图/)
    expect(() => novelPayload(edit, 42, 2, { image: 'image' })).toThrow(/蒙版/)
    const payload = novelPayload(edit, 42, 2, { image: 'image', mask: 'mask' })
    expect(payload).toMatchObject({ model: 'nai-diffusion-5-full-inpainting', action: 'infill', parameters: {
      n_samples: 2, image: 'image', mask: 'mask', noise: 0,
      img2img: { strength: 0.55, color_correct: true },
    } })
  })
})
