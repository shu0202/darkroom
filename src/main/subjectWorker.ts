import { InferenceSession, Tensor } from 'onnxruntime-node'

// Runs BiRefNet lite (https://github.com/ZhengPeng7/BiRefNet, MIT) for src/main/subject.ts, in a
// utility process: one photo, then the main process ends it.

export interface SubjectRequest {
  model: string
  /** Width and height of the square input */
  edge: number
  /** 8-bit sRGB */
  rgb: Uint8Array
}

/** One byte per pixel, at the size of the input */
export type SubjectReply = { mask: Uint8Array } | { error: string }

/** The model's input normalization (ImageNet) */
const MEAN = [0.485, 0.456, 0.406]
const STD = [0.229, 0.224, 0.225]

async function run({ model, edge, rgb }: SubjectRequest): Promise<Uint8Array> {
  const n = edge * edge
  const input = new Float32Array(3 * n)
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) input[c * n + i] = (rgb[i * 3 + c] / 255 - MEAN[c]) / STD[c]
  // The CPU only: the same result on every computer (CoreML did not finish loading this model)
  const session = await InferenceSession.create(model, {
    executionProviders: ['cpu'],
    logSeverityLevel: 3,
    // Both off: they reserve memory in blocks larger than Electron's allocator allows (the process crashes)
    enableCpuMemArena: false,
    enableMemPattern: false
  })
  const result = await session.run({ [session.inputNames[0]]: new Tensor('float32', input, [1, 3, edge, edge]) })
  const logits = result[session.outputNames[0]].data as Float32Array
  return Uint8Array.from(logits, (v) => Math.round(255 / (1 + Math.exp(-v))))
}

process.parentPort.once('message', ({ data }: { data: SubjectRequest }) => {
  run(data).then(
    (mask) => process.parentPort.postMessage({ mask } satisfies SubjectReply),
    (err: unknown) => process.parentPort.postMessage({ error: err instanceof Error ? err.message : String(err) } satisfies SubjectReply)
  )
})
