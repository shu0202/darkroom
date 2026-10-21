// Vite 7 and Electron 44 tooling need Node 22.12+; fail early with a clear message
const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 22 || (major === 22 && minor < 12)) {
  console.error(
    `\nDarkroom needs Node 22.12 or newer. You run Node ${process.versions.node}.\n` +
      'Run "nvm use" in this folder (it reads .nvmrc), then try again.\n'
  )
  process.exit(1)
}
