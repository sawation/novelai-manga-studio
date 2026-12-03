import { Capacitor, registerPlugin } from '@capacitor/core'

export interface NativeResponse { status: number; contentType: string; base64: string }
export interface NativeBridge {
  tokenStatus(): Promise<{ saved: boolean }>
  setToken(options: { token: string }): Promise<void>
  clearToken(): Promise<void>
  novelRequest(options: { operation: 'test' | 'account' | 'generate'; payload?: object }): Promise<NativeResponse>
  saveFile(options: { name: string; mime: string; data: Uint8Array }): Promise<{ saved: boolean }>
}
interface AndroidBridge extends Omit<NativeBridge, 'saveFile'> {
  beginFile(options: { name: string; mime: string }): Promise<{ saved: boolean }>
  beginGalleryImage(options: { name: string; mime: string }): Promise<void>
  writeFile(options: { base64: string }): Promise<void>
  closeFile(options?: { keep: boolean }): Promise<void>
}
declare global { interface Window { mangaNative?: NativeBridge } }

const android = registerPlugin<AndroidBridge>('MangaNative')
export const hasGallery = () => Capacitor.getPlatform() === 'android'
export function bytesFromBase64(input: string) {
  const binary = atob(input)
  return Uint8Array.from(binary, byte => byte.charCodeAt(0))
}
function toBase64(bytes: Uint8Array) {
  let text = ''
  for (let index = 0; index < bytes.length; index += 8192) {
    text += String.fromCharCode(...bytes.subarray(index, index + 8192))
  }
  return btoa(text)
}
async function writeAndroidFile(data: Uint8Array) {
  let keep = false
  try {
    for (let index = 0; index < data.length; index += 256 * 1024) {
      await android.writeFile({ base64: toBase64(data.subarray(index, index + 256 * 1024)) })
    }
    keep = true
  } finally {
    await android.closeFile({ keep })
  }
}
export function nativeBridge(): NativeBridge | undefined {
  if (window.mangaNative) return window.mangaNative
  if (Capacitor.getPlatform() !== 'android') return
  return {
    tokenStatus: () => android.tokenStatus(),
    setToken: options => android.setToken(options),
    clearToken: () => android.clearToken(),
    novelRequest: options => android.novelRequest(options),
    async saveFile({ name, mime, data }) {
      const result = await android.beginFile({ name, mime })
      if (!result.saved) return result
      await writeAndroidFile(data)
      return result
    },
  }
}

const safeName = (name: string) => name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')

export async function saveImage(name: string, blob: Blob): Promise<boolean> {
  if (!hasGallery()) return saveOutput(name, blob)
  const bytes = new Uint8Array(await blob.arrayBuffer())
  await android.beginGalleryImage({ name: safeName(name), mime: blob.type })
  await writeAndroidFile(bytes)
  return true
}

export async function saveOutput(name: string, blob: Blob): Promise<boolean> {
  const filename = safeName(name)
  const native = nativeBridge()
  if (native) return (await native.saveFile({ name: filename, mime: blob.type, data: new Uint8Array(await blob.arrayBuffer()) })).saved
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
  return true
}
