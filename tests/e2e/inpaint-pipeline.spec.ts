import { readFile, writeFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { decode, encode } from 'fast-png'
import type * as inpaint from '../../src/core/Inpaint'
import type * as sourcePipeline from '../../src/core/ImageGenerationSource'

test('keeps a cropped high-resolution edit at its source coordinates and corrects only matching purple tones', async ({ page }) => {
  await page.goto('/')
  const result = await page.evaluate(async () => {
    async function load<T>(path: string): Promise<T> { return import(path) }
    const { contextGeometry, editingSize, pngBlob, surface, selectionBounds, usingImage } = await load<typeof inpaint>('/src/core/Inpaint.ts')
    const { prepareInpaintSource, compositeInpaint } = await load<typeof sourcePipeline>('/src/core/ImageGenerationSource.ts')
    const size = { width: 1703, height: 1021 }
    const purple = '#4a296b', pinkPurple = '#8e60a2'
    const painted = surface(size.width, size.height)
    painted.context.fillStyle = purple
    painted.context.fillRect(0, 0, size.width, size.height)
    painted.context.fillStyle = '#19141f'
    painted.context.fillRect(422, 364, 35, 64)
    const original = await pngBlob(painted.canvas)
    const asset = { id: 'mock', name: 'night.png', mime: 'image/png', blob: original, ...size }
    const work = editingSize(size)
    const mask = surface(work.width, work.height)
    mask.context.fillStyle = '#fff'
    mask.context.fillRect(400, 318, 160, 104)
    const selection = selectionBounds(mask.context)!
    const options = { expansion: 16, feather: 12 }
    const geometry = contextGeometry(size, work, selection, options.expansion, 'small')
    const { crop, frame, api } = geometry
    const source = await prepareInpaintSource(asset, mask.canvas, api.width, api.height, options, geometry)
    const generated = surface(api.width, api.height)
    generated.context.fillStyle = pinkPurple
    generated.context.fillRect(0, 0, api.width, api.height)
    function paint(x: number, y: number, width: number, height: number, color: string) {
      generated.context.fillStyle = color
      generated.context.fillRect(frame.x + (x - crop.x) * frame.width / crop.width,
        frame.y + (y - crop.y) * frame.height / crop.height, width * frame.width / crop.width, height * frame.height / crop.height)
    }
    paint(531, 367, 35, 52, '#eca76c')
    paint(544, 367, 4, 42, '#100a09')
    const raw = await pngBlob(generated.canvas)
    const uncorrected = await compositeInpaint(raw, source, api.width, api.height)
    const metrics: unknown[] = []
    const matched = await compositeInpaint(raw, source, api.width, api.height, {
      raw() {}, aligned() {}, metrics: report => metrics.push(report),
    }, { color: 'high', environment: 'high' })
    async function samples(blob: Blob) {
      return usingImage(blob, image => {
        const one = surface(1, 1)
        return [[48, 48], [435, 392], [521, 430], [546, 391], [553, 399]].map(([x, y]) => {
          one.context.clearRect(0, 0, 1, 1)
          one.context.drawImage(image, x!, y!, 1, 1, 0, 0, 1, 1)
          return [...one.context.getImageData(0, 0, 1, 1).data]
        })
      })
    }
    const chart = surface(855, 260)
    chart.context.fillStyle = '#f6f2fa'
    chart.context.fillRect(0, 0, 855, 260)
    chart.context.fillStyle = '#2b1a38'
    chart.context.font = 'bold 17px Microsoft YaHei UI'
    chart.context.fillText('紫色夜景 · 同一模拟返回图', 16, 29)
    chart.context.font = '14px Microsoft YaHei UI'
    async function show(blob: Blob, title: string, x: number) {
      chart.context.fillText(title, x, 57)
      await usingImage(blob, image => chart.context.drawImage(image, 365, 290, 280, 192, x, 69, 264, 181))
    }
    await show(original, '原图', 16)
    await show(uncorrected, '保留核心 · 校色关闭', 296)
    await show(matched, '保留核心 · 颜色与环境光匹配', 576)
    return { crop, metrics, before: await samples(uncorrected), after: await samples(matched),
      diagram: chart.canvas.toDataURL('image/png').split(',')[1]! }
  })
  expect(result.crop.x).toBeGreaterThan(0)
  expect(result.crop.width).toBeLessThan(1703)
  expect(result.before[0]).toEqual([74, 41, 107, 255])
  expect(result.after[0]).toEqual(result.before[0])
  expect(result.before[1]).toEqual([142, 96, 162, 255])
  expect(result.after[2]![1]).toBeLessThan(result.before[2]![1]!)
  expect(result.after[3]).toEqual(result.before[3])
  expect(result.after[4]).toEqual(result.before[4])
  expect(result.after[4]).toEqual([236, 167, 108, 255])
  expect(result.metrics).toEqual([expect.objectContaining({ colorSamples: expect.any(Number), originalToRaw: expect.any(Number) })])
  expect((result.metrics[0] as { colorSamples: number }).colorSamples).toBeGreaterThan(0)
  const preview = process.env.MANGA_INPAINT_COLOR_COMPARE
  if (preview) await writeFile(preview, Buffer.from(result.diagram, 'base64'))
})

test('runs lossless masking and compositing with an odd-sized transparent PNG and a mock API response', async ({ page }) => {
  await page.goto('/')
  const width = 141, height = 79
  const original = new Uint8Array(width * height * 4)
  for (let i = 0; i < original.length; i += 4) original.set([161, 107, 197, 255], i)
  for (let y = 12; y < 66; y++) for (const x of [0, 22, 29]) original.set([28, 20, 42, 255], (y * width + x) * 4)
  const clear = (77 * width + 139) * 4
  original.set([3, 181, 71, 0], clear)
  original.set([21, 88, 163, 3], clear + 4)
  const png = encode({ width, height, data: original, channels: 4 })

  const artifacts = await page.evaluate(async ({ png, width, height }) => {
    async function load<T>(path: string): Promise<T> { return import(path) }
    const { surface, inpaintSize, pngBlob, usingImage } = await load<typeof inpaint>('/src/core/Inpaint.ts')
    const { prepareInpaintSource, compositeInpaint } = await load<typeof sourcePipeline>('/src/core/ImageGenerationSource.ts')
    const input = new Blob([new Uint8Array(png)], { type: 'image/png' })
    const size = { width, height }
    const asset = { id: 'mock', name: '紫色测试图.png', mime: 'image/png', blob: input, ...size }
    const selection = surface(width, height)
    selection.context.fillStyle = '#fff'
    for (const x of [0, 22, 29]) selection.context.fillRect(x, 12, 1, 54)
    selection.context.beginPath()
    selection.context.moveTo(62, 14)
    selection.context.lineTo(130, 28)
    selection.context.lineTo(95, 69)
    selection.context.closePath()
    selection.context.fill()
    const target = inpaintSize(size)
    const precise = { expansion: 0, feather: 0 }
    const source = await prepareInpaintSource(asset, selection.canvas, target.width, target.height, precise)
    const frame = source.local!.geometry.frame
    const raw = surface(target.width, target.height)
    await usingImage(source.local!.apiImage, original => raw.context.drawImage(original, 0, 0))
    const padded = [...raw.context.getImageData(0, 0, 1, 1).data]
    raw.context.fillStyle = '#a16bc5'
    raw.context.fillRect(0, 0, raw.canvas.width, raw.canvas.height)
    let picked = 0
    await usingImage(source.local!.apiMask, apiMask => {
      const bits = surface(apiMask.naturalWidth, apiMask.naturalHeight)
      bits.context.drawImage(apiMask, 0, 0)
      const mappedX = Math.floor((frame.x + 22.5 * frame.width / width) / 8)
      const mappedY = Math.floor((frame.y + 35.5 * frame.height / height) / 8)
      picked = bits.context.getImageData(mappedX, mappedY, 1, 1).data[0]!
    })
    const raster = await pngBlob(raw.canvas)
    let mismatch = ''
    try { await compositeInpaint(input, source, target.width, target.height) }
    catch (error) { mismatch = (error as Error).message }
    const trace: string[] = []
    const output = await compositeInpaint(raster, source, target.width, target.height, {
      raw: () => trace.push('raw'), aligned: () => trace.push('aligned'),
    })
    const nextSource = await prepareInpaintSource({ ...asset, blob: output }, selection.canvas, target.width, target.height, precise)
    const second = await compositeInpaint(raster, nextSource, target.width, target.height)

    // Reconstruct the previous downsample/threshold and hard-clipped compositing for this fixture.
    const oldMask = surface(target.width / 8, target.height / 8)
    const ctx = oldMask.context
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, oldMask.canvas.width, oldMask.canvas.height)
    ctx.drawImage(selection.canvas, frame.x / 8, frame.y / 8, frame.width / 8, frame.height / 8)
    const bitmap = ctx.getImageData(0, 0, oldMask.canvas.width, oldMask.canvas.height)
    for (let i = 0; i < bitmap.data.length; i += 4) {
      bitmap.data[i] = bitmap.data[i + 1] = bitmap.data[i + 2] = bitmap.data[i]! >= 155 ? 255 : 0
    }
    ctx.putImageData(bitmap, 0, 0)
    const prior = surface(width, height)
    prior.context.imageSmoothingEnabled = false
    prior.context.drawImage(oldMask.canvas, frame.x / 8, frame.y / 8, frame.width / 8, frame.height / 8, 0, 0, width, height)
    const previous = prior.context.getImageData(0, 0, width, height)
    prior.context.clearRect(0, 0, width, height)
    await usingImage(input, image => prior.context.drawImage(image, 0, 0))
    const pixels = prior.context.getImageData(0, 0, width, height)
    const mask = selection.context.getImageData(0, 0, width, height).data
    for (let i = 0; i < pixels.data.length; i += 4) {
      const a = mask[i + 3]! / 255
      if (!a || !previous.data[i]) continue
      pixels.data[i] = 161 * a + pixels.data[i]! * (1 - a)
      pixels.data[i + 1] = 107 * a + pixels.data[i + 1]! * (1 - a)
      pixels.data[i + 2] = 197 * a + pixels.data[i + 2]! * (1 - a)
    }
    prior.context.putImageData(pixels, 0, 0)
    const oldAtThinStroke = [...prior.context.getImageData(22, 35, 1, 1).data]
    const chart = surface(920, 250)
    chart.context.fillStyle = '#f8f5fb'
    chart.context.fillRect(0, 0, 920, 250)
    chart.context.fillStyle = '#251b30'
    chart.context.font = 'bold 16px Microsoft YaHei UI'
    chart.context.fillText('本地合成对照 · 固定模拟返回图', 16, 25)
    chart.context.font = '14px Microsoft YaHei UI'
    chart.context.imageSmoothingEnabled = false
    const draw = (label: string, x: number, image: CanvasImageSource) => {
      chart.context.fillText(label, x, 54)
      chart.context.drawImage(image, x, 66, width * 2, height * 2)
    }
    await usingImage(input, image => draw('原图', 16, image))
    draw('旧蒙版 · 细线漏选', 319, prior.canvas)
    await usingImage(output, image => draw('新蒙版 · 细线被覆盖', 622, image))
    return { padded, picked, mismatch, trace, oldAtThinStroke, mask: [...mask], output: [...new Uint8Array(await output.arrayBuffer())],
      repeat: [...new Uint8Array(await second.arrayBuffer())], diagram: chart.canvas.toDataURL('image/png').split(',')[1]! }
  }, { png: [...png], width, height })
  expect(artifacts.padded).toEqual([161, 107, 197, 255])
  expect(artifacts.picked).toBe(255)
  expect(artifacts.mismatch).toContain('尺寸')
  expect(artifacts.trace).toEqual(['raw', 'aligned'])
  expect(artifacts.oldAtThinStroke).toEqual([28, 20, 42, 255])
  const result = decode(new Uint8Array(artifacts.output))
  expect(result).toMatchObject({ width, height, channels: 4 })
  expect([...result.data.slice(clear, clear + 8)]).toEqual([3, 181, 71, 0, 21, 88, 163, 3])
  expect(result.data.findIndex((value, i) => !artifacts.mask[(i & ~3) + 3] && value !== original[i])).toBe(-1)
  const at = (x: number, y: number) => [...result.data.slice((y * width + x) * 4, (y * width + x) * 4 + 4)]
  for (const x of [0, 22, 29]) expect(at(x, 35)).toEqual([161, 107, 197, 255])
  expect(result.data).toEqual(decode(new Uint8Array(artifacts.repeat)).data)

  const preview = process.env.MANGA_INPAINT_COMPARE
  if (preview) {
    await writeFile(preview, Buffer.from(artifacts.diagram, 'base64'))
    expect(decode(await readFile(preview)).width).toBe(920)
  }
})
