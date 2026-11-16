/**
 * A reader for the Lua table literals in Lightroom Classic's old `.lrtemplate` presets:
 *   s = { title = ZSTR "$$$/Key=Name", value = { settings = { Exposure2012 = 0.5, … } } }
 * Tables become objects when they have keys and arrays when they only have items.
 * Only literals are read (strings, numbers, booleans, nil, tables, ZSTR "…"); no code runs.
 */

export type LuaValue = string | number | boolean | null | LuaValue[] | { [key: string]: LuaValue }

export function parseLua(src: string): LuaValue {
  let i = 0

  const fail = (what: string): never => {
    throw new Error(`${what} at ${i}`)
  }

  const skip = (): void => {
    for (;;) {
      while (i < src.length && /\s/.test(src[i])) i++
      if (src.startsWith('--', i)) {
        // Long comment --[[ … ]] or one line
        if (src.startsWith('--[[', i)) {
          const end = src.indexOf(']]', i + 4)
          i = end < 0 ? src.length : end + 2
        } else {
          const end = src.indexOf('\n', i)
          i = end < 0 ? src.length : end + 1
        }
        continue
      }
      return
    }
  }

  const string = (): string => {
    const q = src[i]
    if (q === '[') {
      // Long string [[ … ]] or [==[ … ]==]
      const m = /^\[(=*)\[/.exec(src.slice(i, i + 20))
      if (!m) fail('Bad long string')
      const close = `]${m![1]}]`
      const end = src.indexOf(close, i + m![0].length)
      if (end < 0) fail('Unclosed long string')
      const s = src.slice(i + m![0].length, end).replace(/^\r?\n/, '')
      i = end + close.length
      return s
    }
    i++
    let out = ''
    while (i < src.length && src[i] !== q) {
      if (src[i] === '\\') {
        const c = src[i + 1]
        const map: Record<string, string> = { n: '\n', t: '\t', r: '\r', '\\': '\\', '"': '"', "'": "'", '\n': '\n' }
        if (/\d/.test(c)) {
          const m = /^\d{1,3}/.exec(src.slice(i + 1))!
          out += String.fromCharCode(Number(m[0]))
          i += 1 + m[0].length
          continue
        }
        out += map[c] ?? c
        i += 2
      } else out += src[i++]
    }
    if (src[i] !== q) fail('Unclosed string')
    i++
    return out
  }

  const value = (): LuaValue => {
    skip()
    const c = src[i]
    if (c === '{') return table()
    if (c === '"' || c === "'" || (c === '[' && /^\[=*\[/.test(src.slice(i, i + 20)))) return string()
    const num = /^-?(0x[0-9a-f]+|(\d+\.?\d*|\.\d+)(e[+-]?\d+)?)/i.exec(src.slice(i, i + 64))
    if (num) {
      i += num[0].length
      return Number(num[0])
    }
    const word = /^[A-Za-z_]\w*/.exec(src.slice(i, i + 64))
    if (word) {
      i += word[0].length
      if (word[0] === 'true') return true
      if (word[0] === 'false') return false
      if (word[0] === 'nil') return null
      if (word[0] === 'ZSTR' || word[0] === 'LOC') {
        // A localised string: "$$$/Some/Key=Shown text" → the shown text
        skip()
        const s = src[i] === '(' ? (i++, skip(), string()) : string()
        skip()
        if (src[i] === ')') i++
        return s.replace(/^\$\$\$\/[^=]*=/, '')
      }
    }
    return fail('Unexpected value')
  }

  const table = (): LuaValue => {
    i++ // {
    const obj: Record<string, LuaValue> = {}
    const arr: LuaValue[] = []
    for (;;) {
      skip()
      if (src[i] === '}') {
        i++
        break
      }
      let key: string | null = null
      if (src[i] === '[' && !/^\[=*\[/.test(src.slice(i, i + 20))) {
        i++
        const k = value()
        skip()
        if (src[i] !== ']') fail('Expected ]')
        i++
        key = String(k)
        skip()
        if (src[i] !== '=') fail('Expected =')
        i++
      } else {
        const m = /^([A-Za-z_]\w*)\s*=(?!=)/.exec(src.slice(i, i + 200))
        if (m) {
          key = m[1]
          i += m[0].length
        }
      }
      const v = value()
      if (key === null) arr.push(v)
      else obj[key] = v
      skip()
      if (src[i] === ',' || src[i] === ';') i++
      else if (src[i] !== '}') fail('Expected , or }')
    }
    if (!Object.keys(obj).length && arr.length) return arr
    // Keys and items mixed: items keep their Lua index as key
    arr.forEach((v, n) => (obj[String(n + 1)] = v))
    return obj
  }

  skip()
  // "s = { … }" or "return { … }" or a bare table
  const head = /^(?:local\s+)?(?:[A-Za-z_]\w*\s*=|return\b)/.exec(src.slice(i, i + 100))
  if (head) i += head[0].length
  return value()
}
