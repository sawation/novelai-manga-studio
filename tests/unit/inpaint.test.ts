import { describe, expect, it } from 'vitest'
import { matchInpaintColors, noMatching } from '../../src/core/InpaintColor'
import { compareInpaintCore, edgeMessages, edgeReport } from '../../src/core/InpaintDiagnostics'
import { blendCoverage, expandMask, featherMask, projectMask } from '../../src/core/InpaintMasks'
import { compositePixels, containFrame, contextGeometry, editingSize, inpaintGeometry, inpaintRequest, inpaintSize, pointerPosition } from '../../src/core/Inpaint'
import { assetIds, defaultGeneration, migrateProject, newProject } from '../../src/core/model'
import { novelPayload } from '../../src/core/NovelAIProvider'
import { pageGenerationJobs } from '../../src/core/PageGeneration'

describe('isolated V5 inpainting request', () => {
  const base = { ...defaultGeneration(), useCoordinates: true, fitFrame: true, imageStrength: .2 }
  const size = { width: 500, height: 750 }
  const source = { image: 'base64', mask: 'mask64' }

  it('preserves local prompt text and strength while discarding old coordinates and presets', () => {
    const edit = inpaintRequest(base, 'asset', size, '1girl, back view', 'facing viewer', .71)
    edit.characters.push({ positive: 'old position', negative: 'old character', center: { x: .1, y: .9 } })
    const payload = novelPayload(edit, 25, 1, source)
    expect(payload).toMatchObject({
      action: 'infill', model: 'nai-diffusion-5-full-inpainting', input: '1girl, back view',
      parameters: {
        width: 512, height: 768, negative_prompt: 'facing viewer',
        tag_hint_qt: 0, tag_hint_uc_preset: 0,
        v4_prompt: { use_coords: false, caption: { base_caption: '1girl, back view', char_captions: [] } },
        v4_negative_prompt: { caption: { base_caption: 'facing viewer', char_captions: [] } },
        img2img: { strength: .71, color_correct: true },
      },
    })
    expect(payload.parameters).not.toHaveProperty('inpaintImg2ImgStrength')
    expect(payload.parameters).not.toHaveProperty('strength')
    expect(base.useCoordinates).toBe(true)
    expect(base.fitFrame).toBe(true)
    expect(base.imageStrength).toBe(.2)
  })

  it('requires nonblank input and uses only explicitly supplied new coordinates', () => {
    expect(() => novelPayload(inpaintRequest(base, 'asset', size, '  ', '', 1), 25, 1, source)).toThrow(/正向提示词/)
    const request = inpaintRequest(base, 'asset', { width: 101, height: 150 }, 'person', '', 1,
      { text: 'new subject', center: { x: .2, y: .8 } })
    const payload = novelPayload(request, 25, 1, source)
    expect(payload.parameters.v4_prompt.use_coords).toBe(true)
    const caption = payload.parameters.v4_prompt.caption.char_captions[0]!
    expect(caption.char_caption).toBe('new subject')
    expect(caption.centers[0]!.x).toBeCloseTo(.2)
    expect(caption.centers[0]!.y).toBeCloseTo((1 + .8 * 190) / 192)
    expect(payload.parameters).not.toHaveProperty('img2img')
  })

  it('keeps infill out of the page queue and excludes edit candidates from base generation counts', () => {
    const project = newProject('test')
    const page = project.pages[0]!
    const panel = page.panels[0]!
    panel.candidates.push({ id: 'candidate', assetId: 'output', sourceAssetId: 'original', source: 'novelai',
      date: '', prompt: 'person', negative: '', settings: base, characters: [],
      edit: { kind: 'inpaint', maskAssetId: 'sent', blendMaskAssetId: 'blend' },
    })
    expect(assetIds(migrateProject(project))).toEqual(new Set(['output', 'original', 'sent', 'blend']))
    expect(pageGenerationJobs(project, page).find(job => job.panelId === panel.id)?.count).toBe(2)
    panel.generation.imageMode = 'infill'
    expect(pageGenerationJobs(project, page).some(job => job.panelId === panel.id)).toBe(false)
  })
})

describe('independent context, generation, blend and color', () => {
  it('maps three context sizes without changing the requested strength or shipping unsupported fields', () => {
    const size = { width: 4013, height: 2379 }
    const work = editingSize(size)
    const selection = { x: 540, y: 284, width: 154, height: 101 }
    const geoms = (['small', 'medium', 'large'] as const).map(range => contextGeometry(size, work, selection, 16, range))
    const [small, medium, full] = geoms
    expect(small!.crop.width).toBeLessThan(medium!.crop.width)
    expect(medium!.crop.width).toBeLessThan(full!.crop.width)
    expect(full!.crop).toEqual({ x: 0, y: 0, ...size })
    for (const geometry of geoms) {
      const payload = novelPayload({ ...inpaintRequest(defaultGeneration(), 'img', size, 'redraw', '', .93, undefined, geometry),
        inpaintServerColorCorrection: false }, 19, 1, { image: 'i', mask: 'm' })
      expect(payload.parameters).toMatchObject({ width: geometry.api.width, height: geometry.api.height,
        img2img: { strength: .93, color_correct: false } })
      expect(payload.parameters).not.toHaveProperty('crop')
      expect(payload.parameters).not.toHaveProperty('context_range')
    }
    const low = inpaintRequest(defaultGeneration(), 'img', size, 'redraw', '', .4, undefined, medium)
    const high = inpaintRequest(defaultGeneration(), 'img', size, 'redraw', '', .98, undefined, medium)
    expect([high.settings.width, high.settings.height]).toEqual([low.settings.width, low.settings.height])
    const center = { x: 590 / work.width, y: 328 / work.height }
    const spatial = inpaintRequest(defaultGeneration(), 'img', size, 'redraw', '', .98, { text: 'chair', center }, small)
    expect(spatial.characters[0]?.center.x).toBeCloseTo(
      (small!.frame.x + (center.x * size.width - small!.crop.x) * small!.frame.width / small!.crop.width) / small!.api.width)
    expect(() => inpaintRequest(defaultGeneration(), 'img', size, 'redraw', '', .4, { text: 'chair', center: { x: 1, y: 1 } }, small))
      .toThrow(/坐标超出参考范围/)
  })

  it('preserves a one-pixel core while feather remains outside it and expansion alone does not blend', () => {
    const size = { width: 25, height: 25 }
    const alpha = new Uint8Array(size.width * size.height)
    const center = 12 * size.width + 12
    alpha[center] = 255
    const exact = blendCoverage(alpha, size, { expansion: 8, feather: 0 })
    const narrow = blendCoverage(alpha, size, { expansion: 8, feather: 3 })
    const wide = blendCoverage(alpha, size, { expansion: 8, feather: 8 })
    expect(exact).toBe(alpha)
    expect(narrow[center]).toBe(255)
    expect(wide[center]).toBe(255)
    expect(narrow[center + 1]).toBeGreaterThan(0)
    expect(narrow[center + 4]).toBe(0)
    expect(wide[center + 4]).toBeGreaterThan(0)
    expect(wide[center + 9]).toBe(0)
    expect(blendCoverage(alpha, size, { expansion: 0, feather: 8 })).toBe(alpha)
  })

  it('matches purple background tones without changing a new skin color, ink or alpha, and honors off', () => {
    const width = 12, height = 12
    const original = new Uint8ClampedArray(width * height * 4)
    const generated = new Uint8ClampedArray(original.length)
    const expanded = new Uint8ClampedArray(original.length).fill(255)
    const core = new Uint8ClampedArray(original.length)
    for (let i = 0; i < core.length; i += 4) {
      original.set([74, 41, 107, 255], i)
      generated.set([142, 96, 162, 255], i)
    }
    const center = (6 * width + 5) * 4
    core[center + 3] = core[center + 7] = core[center + 11] = 255
    generated.set([232, 163, 117, 255, 12, 8, 13, 255, 249, 100, 20, 108], center)
    const corrected = new Uint8ClampedArray(generated)
    expect(matchInpaintColors(original, corrected, core, expanded, width, noMatching)).toBe(0)
    expect(corrected).toEqual(generated)
    expect(matchInpaintColors(original, corrected, core, expanded, width, { color: 'high', environment: 'high' })).toBeGreaterThan(0)
    expect(corrected[1]!).toBeLessThan(generated[1]!)
    expect(corrected.slice(center, center + 12)).toEqual(generated.slice(center, center + 12))
    const colorOnly = new Uint8ClampedArray(generated)
    const lightOnly = new Uint8ClampedArray(generated)
    matchInpaintColors(original, colorOnly, core, expanded, width, { color: 'high', environment: 'off' })
    matchInpaintColors(original, lightOnly, core, expanded, width, { color: 'off', environment: 'high' })
    expect(colorOnly.slice(0, 3)).not.toEqual(lightOnly.slice(0, 3))
  })

  it('diagnoses lost edits independently of prompt meaning and blends the boundary in linear light', () => {
    const base = new Uint8ClampedArray([0, 0, 0, 255])
    const raw = new Uint8ClampedArray([255, 255, 255, 255])
    const core = new Uint8ClampedArray([0, 0, 0, 255])
    const dst = new Uint8ClampedArray(base)
    compositePixels(dst, raw, new Uint8ClampedArray([0, 0, 0, 128]), true)
    expect([...dst]).toEqual([188, 188, 188, 255])
    expect(compareInpaintCore(base, raw, raw, core)).toMatchObject({ originalToRaw: 191.25, originalToFinal: 191.25, rawToFinal: 0 })
    expect(compareInpaintCore(base, raw, base, core)).toMatchObject({ originalToRaw: 191.25, originalToFinal: 0, rawToFinal: 191.25 })
  })
})

describe('mask support and boundary diagnostics', () => {
  it('keeps thin, disconnected and edge-touching features in the binary API tiles', () => {
    const size = { width: 128, height: 64 }
    const alpha = new Uint8Array(size.width * size.height)
    for (let y = 0; y < size.height; y++) alpha[y * size.width] = 255
    alpha[39 * size.width + 109] = 255
    const mask = projectMask(alpha, size, inpaintGeometry(size))
    expect(mask.selected).toBe(true)
    expect(mask.pixels[0]).toBe(255)
    expect(mask.pixels[7 * mask.width]).toBe(255)
    expect(mask.pixels[4 * mask.width + 13]).toBe(255)
    expect(mask.pixels[3 * mask.width + 8]).toBe(0)
    expect([...new Set(mask.pixels)].sort()).toEqual([0, 255])
  })

  it('expands only inside the image and feathers independently without introducing new support', () => {
    const size = { width: 11, height: 11 }
    const alpha = new Uint8Array(size.width * size.height)
    for (let y = 3; y <= 7; y++) for (let x = 0; x <= 4; x++) alpha[y * size.width + x] = 255
    const expanded = expandMask(alpha, size, 2)
    const soft = featherMask(expanded, size, 3)
    expect(expanded[1 * size.width + 6]).toBe(255)
    expect(soft[1 * size.width + 6]).toBeGreaterThan(0)
    expect(soft[1 * size.width + 6]).toBeLessThan(255)
    expect(soft[5 * size.width]).toBe(255)
    expect(soft[5 * size.width + 7]).toBe(0)
    expect(alpha[5 * size.width + 6]).toBe(0)
  })

  it('avoids dark RGB from fully transparent pixels and preserves outside bytes', () => {
    const base = new Uint8ClampedArray([201, 92, 47, 0, 200, 60, 100, 172, 13, 55, 99, 2])
    const img = new Uint8ClampedArray([144, 62, 231, 255, 0, 0, 0, 0, 25, 30, 51, 255])
    compositePixels(base, img, new Uint8ClampedArray([0, 0, 0, 128, 0, 0, 0, 128, 0, 0, 0, 0]))
    expect([...base]).toEqual([144, 62, 231, 128, 200, 60, 100, 86, 13, 55, 99, 2])
  })

  it('flags a newly introduced dark rim without flagging unchanged black ink', () => {
    const size = { width: 8, height: 8 }
    const source = Uint8ClampedArray.from({ length: 256 }, (_, i) => i % 4 === 3 ? 255 : 126)
    const mask = new Uint8ClampedArray(256)
    for (let y = 0; y < 8; y++) for (let x = 2; x < 6; x++) mask[(y * 8 + x) * 4 + 3] = 255
    for (let y = 0; y < 8; y++) source.fill(0, (y * 8 + 5) * 4, (y * 8 + 5) * 4 + 3)
    expect(edgeMessages(edgeReport(source, source, mask, size))).toEqual([])
    const edited = new Uint8ClampedArray(source)
    for (let y = 0; y < 8; y++) edited.fill(5, (y * 8 + 2) * 4, (y * 8 + 2) * 4 + 3)
    expect(edgeMessages(edgeReport(source, edited, mask, size))).toContain('疑似新增暗边')
  })
})

describe('inpaint geometry and blending', () => {
  it('uses the original aspect ratio regardless of the display rectangle', () => {
    expect(inpaintSize({ width: 3001, height: 1500 })).toEqual({ width: 1600, height: 832 })
    expect(containFrame({ width: 3001, height: 1500 }, { width: 1600, height: 832 }))
      .toEqual({ x: 0, y: 16, width: 1600, height: 800 })
    expect(pointerPosition({ left: 12, top: 45, width: 240, height: 480 }, 132, 405))
      .toEqual({ x: .5, y: .75 })
  })

  it('keeps pixels exactly outside the mask and applies feathering to partial coverage', () => {
    const input = new Uint8ClampedArray([20, 45, 96, 255, 10, 20, 30, 255, 30, 60, 40, 255])
    const output = new Uint8ClampedArray([70, 66, 71, 255, 210, 220, 230, 255, 1, 2, 3, 0])
    const mask = new Uint8ClampedArray([255, 255, 255, 0, 255, 255, 255, 128, 255, 255, 255, 255])
    compositePixels(input, output, mask)
    expect([...input]).toEqual([20, 45, 96, 255, 110, 120, 130, 255, 1, 2, 3, 0])
  })
})
