// Gets the two subject detectors ready in resources/ (see src/main/subject.ts):
//   bin/subject-vision           Apple Vision helper, compiled here (macOS only)
//   models/birefnet-lite.onnx    BiRefNet lite, downloaded once (115 MB, MIT licence)
// The model is used on Windows, and on a Mac where Vision is not available. "--model" gets it on a
// Mac too: the installers always include it.
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const MODEL_URL = 'https://huggingface.co/onnx-community/BiRefNet_lite-ONNX/resolve/main/onnx/model_fp16.onnx'
const MODEL_SHA256 = 'd39b897ceb16ae654c1731f3dba0cf9b368d9cae74b5a57459b455cc8bfec402'

function buildVision() {
  const source = path.join(root, 'native/subject-vision.swift')
  const out = path.join(root, 'resources/bin/subject-vision')
  if (fs.existsSync(out) && fs.statSync(out).mtimeMs >= fs.statSync(source).mtimeMs) return
  fs.mkdirSync(path.dirname(out), { recursive: true })
  const arch = process.arch === 'x64' ? 'x86_64' : 'arm64'
  // The helper starts on older systems too, and says there that it cannot work
  execFileSync('xcrun', ['swiftc', '-O', '-target', `${arch}-apple-macos12.0`, source, '-o', out], { stdio: 'inherit' })
  console.log('Built resources/bin/subject-vision')
}

async function getModel() {
  const out = path.join(root, 'resources/models/birefnet-lite.onnx')
  if (fs.existsSync(out)) return
  console.log('Downloading the BiRefNet lite model (115 MB)…')
  const res = await fetch(MODEL_URL)
  if (!res.ok) throw new Error(`The model download failed (${res.status})`)
  const data = Buffer.from(await res.arrayBuffer())
  const sum = createHash('sha256').update(data).digest('hex')
  if (sum !== MODEL_SHA256) throw new Error(`The model file is not the expected one (SHA-256 ${sum})`)
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(`${out}.tmp`, data)
  fs.renameSync(`${out}.tmp`, out)
  console.log('Saved resources/models/birefnet-lite.onnx')
}

async function main() {
  const wantModel = process.argv.includes('--model')
  const mac = process.platform === 'darwin'
  try {
    if (mac) buildVision()
    if (!mac || wantModel) await getModel()
  } catch (err) {
    // An installer must have both; in development the app still works without the Subject mask
    console.error(`Subject detection is not ready: ${err.message}`)
    if (wantModel) process.exit(1)
  }
}
void main()
