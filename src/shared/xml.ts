/**
 * A small XML reader, enough for XMP files (Lightroom presets): elements, attributes, text,
 * comments, CDATA, processing instructions and the five standard entities plus numeric ones.
 * No namespaces are resolved: names keep their prefix ("crs:Exposure2012").
 */

export interface XmlNode {
  name: string
  attrs: Record<string, string>
  children: XmlNode[]
  text: string
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all
    }
    return ENTITIES[e] ?? all
  })
}

/** The document's root element; throws when the text is not well-formed enough to read */
export function parseXml(src: string): XmlNode {
  const root: XmlNode = { name: '#document', attrs: {}, children: [], text: '' }
  const stack: XmlNode[] = [root]
  let i = 0
  while (i < src.length) {
    const lt = src.indexOf('<', i)
    if (lt < 0) break
    if (lt > i) stack[stack.length - 1].text += decodeEntities(src.slice(i, lt))
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4)
      i = end < 0 ? src.length : end + 3
    } else if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt + 9)
      if (end < 0) throw new Error('Unclosed CDATA')
      stack[stack.length - 1].text += src.slice(lt + 9, end)
      i = end + 3
    } else if (src.startsWith('<?', lt) || src.startsWith('<!', lt)) {
      const end = src.indexOf('>', lt)
      i = end < 0 ? src.length : end + 1
    } else if (src[lt + 1] === '/') {
      const end = src.indexOf('>', lt)
      if (end < 0) throw new Error('Unclosed end tag')
      const name = src.slice(lt + 2, end).trim()
      if (stack.length < 2 || stack[stack.length - 1].name !== name) throw new Error(`Unexpected </${name}>`)
      stack.pop()
      i = end + 1
    } else {
      // Start tag: the name, then attributes until > or />; quoted values may hold '>'
      const m = /^<([^\s/>]+)/.exec(src.slice(lt, lt + 200))
      if (!m) throw new Error('Bad tag')
      const node: XmlNode = { name: m[1], attrs: {}, children: [], text: '' }
      let j = lt + m[0].length
      const attr = /\s*([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')|\s*(\/?>)/y
      let closed = false
      for (;;) {
        attr.lastIndex = j
        const a = attr.exec(src)
        if (!a) throw new Error(`Bad attributes in <${node.name}>`)
        j = attr.lastIndex
        if (a[5]) {
          closed = a[5] === '/>'
          break
        }
        node.attrs[a[1]] = decodeEntities(a[3] ?? a[4] ?? '')
      }
      stack[stack.length - 1].children.push(node)
      if (!closed) stack.push(node)
      i = j
    }
  }
  if (stack.length > 1) throw new Error(`Unclosed <${stack[stack.length - 1].name}>`)
  return root
}

/** Every element with this name, depth first */
export function findAll(node: XmlNode, name: string, out: XmlNode[] = []): XmlNode[] {
  for (const c of node.children) {
    if (c.name === name) out.push(c)
    findAll(c, name, out)
  }
  return out
}
