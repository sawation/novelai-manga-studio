const { app, BrowserWindow, dialog, ipcMain, net, protocol, safeStorage } = require('electron')
const { unlink, writeFile, readFile, rename } = require('node:fs/promises')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const origin = 'mangastudio://app'
const root = path.resolve(__dirname, '../dist')
protocol.registerSchemesAsPrivileged([{
  scheme: 'mangastudio', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
}])
const csp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'"
const secretFile = () => path.join(app.getPath('userData'), 'novelai-token.dpapi')

async function tokenBytes() {
  try { return await readFile(secretFile()) } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('无法读取本机凭据')
    return null
  }
}

function bridge(method, action) {
  ipcMain.handle('studio:' + method, async (event, args) => {
    if (!event.senderFrame?.url.startsWith(origin + '/') || event.senderFrame.parent) throw new Error('无法访问原生功能')
    return action(args, event)
  })
}

function registerBridge() {
  bridge('tokenStatus', async () => ({ saved: Boolean(await tokenBytes()) }))
  bridge('setToken', async ({ token }) => {
    if (typeof token !== 'string' || !/^[!-~]{12,4096}$/.test(token)) throw new Error('Token 格式无效')
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows 凭据加密不可用')
    const file = secretFile()
    try {
      await writeFile(file + '.pending', safeStorage.encryptString(token))
      await rename(file + '.pending', file)
    } catch {
      throw new Error('无法保存加密凭据')
    }
  })
  bridge('clearToken', async () => {
    try { await unlink(secretFile()) } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('无法清除本机凭据')
    }
  })
  bridge('novelRequest', async ({ operation, payload }) => {
    const generate = operation === 'generate'
    const account = operation === 'account'
    if (!generate && !account && operation !== 'test') throw new Error('不支持的操作')
    if (generate) {
      const action = payload?.action
      const params = payload?.parameters
      const inpaint = action === 'infill'
      const model = inpaint ? /^nai-diffusion-5-(full|curated|full-medium)-inpainting$/ : /^nai-diffusion-5-(full|curated|full-medium)$/
      if (!['generate', 'img2img', 'infill'].includes(action) || !model.test(payload?.model)
        || ![1, 2, 3, 4].includes(params?.n_samples)
        || (action !== 'generate' && typeof params.image !== 'string') || (inpaint && typeof params.mask !== 'string')) {
        throw new Error('仅支持 V5 生图、图生图或局部重绘，每次请求 1–4 张')
      }
    }
    const encrypted = await tokenBytes()
    if (!encrypted) throw new Error('请先保存自己的 Persistent API Token')
    let token
    try { token = safeStorage.decryptString(encrypted) } catch { throw new Error('无法解密 Token，请重新保存') }
    const path = generate ? '/ai/generate-image' : account ? '/user/subscription' : '/user/information'
    try {
      const response = await net.fetch('https://image.novelai.net' + path, {
        method: generate ? 'POST' : 'GET', headers: {
          Authorization: 'Bearer ' + token,
          Accept: generate ? 'application/zip' : 'application/json',
          'Content-Type': 'application/json',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(180_000),
        body: generate ? JSON.stringify(payload) : undefined,
      })
      return {
        status: response.status,
        contentType: response.headers.get('content-type') ?? '',
        base64: generate || account || !response.ok ? Buffer.from(await response.arrayBuffer()).toString('base64') : '',
      }
    } catch { throw new Error('无法连接 NovelAI，请检查网络后重试') }
  })
  bridge('saveFile', async ({ name, mime, data }, event) => {
    if (!(data instanceof Uint8Array) || typeof name !== 'string' || data.length > 224 * 1024 * 1024) {
      throw new Error('文件格式或大小不受支持')
    }
    const type = mime === 'image/png' ? { name: 'PNG', extensions: ['png'] } : { name: 'ZIP', extensions: ['zip'] }
    const owner = BrowserWindow.fromWebContents(event.sender)
    const result = await dialog.showSaveDialog(owner, { defaultPath: path.basename(name), filters: [type] })
    if (result.canceled || !result.filePath) return { saved: false }
    try { await writeFile(result.filePath, data) } catch { throw new Error('无法写入所选位置') }
    return { saved: true }
  })
}

function openWindow() {
  const window = new BrowserWindow({
    title: 'NovelAI Manga Studio',
    width: 1450, height: 940, minWidth: 760, minHeight: 590,
    backgroundColor: '#ecebf0', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true },
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  void window.loadURL(origin + '/')
}

// Multiple project tabs share one local database and online generation queue.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const window = BrowserWindow.getAllWindows()[0]
    if (!window) return
    if (window.isMinimized()) window.restore()
    window.focus()
  })
  app.whenReady().then(initialize)
}

function initialize() {
  protocol.handle('mangastudio', async request => {
    const url = new URL(request.url)
    if (url.hostname !== 'app') return new Response(null, { status: 404 })
    const file = path.resolve(root, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname))
    if (!file.startsWith(root + path.sep)) return new Response(null, { status: 404 })
    try {
      const result = await net.fetch(pathToFileURL(file).href)
      const headers = new Headers(result.headers)
      headers.set('Content-Security-Policy', csp)
      return new Response(result.body, { status: result.status, headers })
    } catch { return new Response(null, { status: 404 }) }
  })
  registerBridge()
  openWindow()
}
app.on('window-all-closed', () => app.quit())
