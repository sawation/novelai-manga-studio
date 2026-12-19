// Build the normal unsigned NSIS package without launching Windows code.
// Electron Builder already uses this extractor for its macOS NSIS path.
const { createRequire } = require('node:module')
const { resolve, dirname, basename } = require('node:path')
const { stat } = require('node:fs/promises')
const { build, Arch, Platform } = require('electron-builder')
const { version } = require('../package.json')

if (process.platform !== 'linux') throw new Error('On Windows, use pnpm build:windows instead')
const projectDir = resolve(__dirname, '..')
const winDir = resolve(projectDir, 'release', 'windows-' + version)
const expected = resolve(winDir, 'NovelAI-Manga-Studio-' + version + '-Windows-x64-Setup.exe')
const internal = createRequire(require.resolve('electron-builder'))
const { WineVmManager } = internal('app-builder-lib/out/vm/WineVm.js')
const { UninstallerReader } = internal('app-builder-lib/out/targets/nsis/nsisUtil.js')
const original = WineVmManager.prototype.exec

// The installer template's only Wine use here is to materialize the embedded
// uninstaller. Reject any other command rather than treating it as a build step.
WineVmManager.prototype.exec = async function (file, args) {
  if (resolve(file) !== expected || args?.length) throw new Error('Unexpected Windows executable in NSIS build')
  const uninstaller = resolve(dirname(file), basename(file, 'exe') + '__uninstaller.exe')
  await UninstallerReader.exec(file, uninstaller)
  if ((await stat(uninstaller)).size < 10240) throw new Error('NSIS uninstaller extraction failed')
  return ''
}

build({
  projectDir,
  targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64),
  publish: 'never',
}).then(async files => {
  if (!files.some(file => resolve(file) === expected) || (await stat(expected)).size < 1024 * 1024) throw new Error('Expected Windows installer was not built')
  console.log(expected)
}).catch(error => {
  console.error(error)
  process.exit(1)
}).finally(() => {
  WineVmManager.prototype.exec = original
})
