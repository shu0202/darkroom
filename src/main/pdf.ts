// A one-page PDF that holds one JPEG photo (sharp cannot write PDF). The JPEG goes into the PDF
// as it is (DCTDecode), so it is not compressed again, with the sRGB profile as its color space,
// so print and PDF viewers show the same colors as the export.

export interface PdfInfo {
  title: string
  author?: string
  /** Pixels per inch for the page size: 300 = print size */
  ppi?: number
}

/** A PDF text string; UTF-16 (hex) when it has characters outside plain ASCII */
function pdfText(s: string): string {
  if (/^[\x20-\x7e]*$/.test(s)) return `(${s.replace(/[\\()]/g, (c) => `\\${c}`)})`
  let hex = 'FEFF'
  for (let i = 0; i < s.length; i++) hex += s.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase()
  return `<${hex}>`
}

function pdfDate(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `D:${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`
}

export function jpegToPdf(jpeg: Buffer, width: number, height: number, icc: Buffer | null, info: PdfInfo): Buffer {
  const ppi = info.ppi ?? 300
  const w = +((width * 72) / ppi).toFixed(2)
  const h = +((height * 72) / ppi).toFixed(2)
  const content = Buffer.from(`q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`, 'latin1')

  const objects: Buffer[] = []
  const obj = (body: Buffer | string): number => {
    objects.push(typeof body === 'string' ? Buffer.from(body, 'latin1') : body)
    return objects.length
  }
  const stream = (dict: string, data: Buffer): Buffer =>
    Buffer.concat([Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`, 'latin1'), data, Buffer.from('\nendstream', 'latin1')])

  // Fixed object numbers: 1 catalog, 2 pages, 3 page, 4 image, 5 content, 6 info, 7 profile
  obj('<< /Type /Catalog /Pages 2 0 R >>')
  obj('<< /Type /Pages /Kids [3 0 R] /Count 1 >>')
  obj(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`)
  const colorSpace = icc ? '[/ICCBased 7 0 R]' : '/DeviceRGB'
  obj(stream(`/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace ${colorSpace} /BitsPerComponent 8 /Filter /DCTDecode`, jpeg))
  obj(stream('', content))
  const now = pdfDate(new Date())
  obj(
    `<< /Title ${pdfText(info.title)}${info.author ? ` /Author ${pdfText(info.author)}` : ''} /Producer (Darkroom) /Creator (Darkroom) /CreationDate (${now}) /ModDate (${now}) >>`
  )
  if (icc) obj(stream('/N 3 /Alternate /DeviceRGB', icc))

  // Body with a cross-reference table of byte offsets
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')]
  let offset = parts[0].length
  const offsets: number[] = []
  objects.forEach((body, i) => {
    offsets.push(offset)
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, 'latin1'), body, Buffer.from('\nendobj\n', 'latin1')])
    parts.push(b)
    offset += b.length
  })
  const xref =
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('') +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${offset}\n%%EOF\n`
  parts.push(Buffer.from(xref, 'latin1'))
  return Buffer.concat(parts)
}
