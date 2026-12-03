import { z } from 'zod'

const text = z.string().max(12000)

export const cameraFields = {
  shotSize: { label: '景别', presets: {
    极远景: 'extreme long shot', 远景: 'wide shot', 全景: 'full body', 全身: 'full body',
    中景: 'medium shot', 中近景: 'medium close-up', 近景: 'tight medium shot', 特写: 'close-up', 大特写: 'extreme close-up',
  } },
  cameraHeight: { label: '相机高度', presets: {
    贴地: 'ground-level camera', 脚踝高度: 'ankle-height camera', 膝盖高度: 'knee-height camera',
    腰部高度: 'waist-height camera', 眼平: 'eye-level camera', 高位: 'elevated camera',
  } },
  cameraPitch: { label: '俯仰角度', presets: {
    极端仰视: 'from below, looking sharply upward', 仰视: 'from below', 水平: 'level camera angle',
    俯视: 'from above', 极端俯视: 'directly from above',
  } },
  cameraYaw: { label: '水平观察方向', presets: {
    正面: 'front view', 侧面: 'side view', 背面: 'rear view', 斜侧面: 'three-quarter view',
  } },
  cameraDistance: { label: '相机距离', presets: {
    近距离: 'camera close to the subject', 中距离: 'camera at middle distance', 远距离: 'distant subject',
  } },
  perspective: { label: '透视', presets: {
    普通透视: 'natural perspective', 广角: 'wide-angle perspective', 长焦压缩: 'telephoto compression',
    强烈透视缩短: 'strong foreshortening', 鱼眼: 'fisheye perspective',
  } },
  subjectScale: { label: '主体占幅与裁切', presets: {
    全身可见: 'full body', 人物占幅小: 'small figure in the frame', 腰部以上: 'cropped at the waist',
  } },
  viewRelation: { label: '取景关系', presets: {
    过肩: 'over the shoulder', 主观: 'point of view', 反打: 'reverse angle',
  } },
} as const
export const cameraDimensions = Object.keys(cameraFields) as (keyof typeof cameraFields)[]
export const cameraPresets = cameraDimensions.map(key => ({
  key, label: cameraFields[key].label, options: Object.keys(cameraFields[key].presets),
}))

export const scriptShotSchema = z.looseObject({
  shotSize: text.optional(), cameraHeight: text.optional(), cameraPitch: text.optional(), cameraYaw: text.optional(),
  cameraDistance: text.optional(), perspective: text.optional(), subjectScale: text.optional(), viewRelation: text.optional(),
  customCamera: text.optional(), cameraPrompt: text.optional(),
  distance: text.optional(), angle: text.optional(),
  composition: text.optional(), action: text.optional(), expression: text.optional(),
  background: text.optional(), purpose: text.optional(), extra: text.optional(),
}).transform(({ distance, angle, ...shot }) => {
  if (distance?.trim()) shot.shotSize ??= distance
  const legacyAngle = angle?.trim()
  if (legacyAngle === '过肩' || legacyAngle === '主观') shot.viewRelation ??= angle
  else if (legacyAngle === '平视') shot.cameraPitch ??= '水平'
  else if (legacyAngle === '俯视' || legacyAngle === '仰视') shot.cameraPitch ??= angle
  else if (legacyAngle) shot.customCamera ??= angle
  return shot
})

export const defaultShot = () => ({ composition: '', action: '', expression: '', background: '', purpose: '', extra: '' })
export const storedShotSchema = scriptShotSchema.transform(shot => ({ ...defaultShot(), ...shot }))
export type Shot = z.output<typeof storedShotSchema>

export function cameraCaption(shot: Shot) {
  if (shot.cameraPrompt?.trim()) return shot.cameraPrompt.trim()
  const phrases = cameraDimensions.map(key => {
    const value = shot[key]?.trim()
    if (!value) return ''
    const presets: Readonly<Record<string, string>> = cameraFields[key].presets
    return Object.hasOwn(presets, value) ? presets[value] : value
  })
  return [...new Set([...phrases, shot.customCamera?.trim()].filter(Boolean))].join(', ')
}
