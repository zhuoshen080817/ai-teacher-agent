import fs from 'node:fs'
import path from 'node:path'

const SRC_ROOT = path.resolve(process.cwd(), 'src')
const TARGET_EXTS = new Set(['.ts', '.tsx', '.css'])
const HEX_WHITELIST = new Set(['styles/tokens.css', 'styles/tokens.ts'])

const RULES = [
  {
    name: '任意字号 text-[Npx]',
    regex: /text-\[\d+(?:\.\d+)?px\]/g,
  },
  {
    name: '任意圆角/阴影/层级',
    regex: /(?:rounded|shadow|z)-\[/g,
  },
  {
    name: '硬编码 6 位十六进制色',
    regex: /#[0-9a-fA-F]{6}\b/g,
    skipIf: (relPath) => HEX_WHITELIST.has(relPath),
  },
  {
    name: 'Tailwind 原生色板',
    regex:
      /\b(?:bg|text|border|ring|from|to|via|divide|decoration|outline)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-/g,
  },
  {
    name: '廉价循环动画',
    regex: /\banimate-(?:ping|pulse|bounce)\b/g,
  },
  {
    name: '毛玻璃 backdrop-blur',
    regex: /\bbackdrop-blur(?:-|\b)/g,
  },
  {
    name: '半透明白叠加',
    regex: /(?:bg|border)-white\/\[/g,
  },
  {
    name: '超范围字重 font-bold',
    regex: /\bfont-bold\b/g,
  },
]

function walk(dir) {
  const results = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...walk(full))
    } else if (TARGET_EXTS.has(path.extname(entry.name))) {
      results.push(full)
    }
  }
  return results
}

const files = walk(SRC_ROOT)
const violations = []

for (const file of files) {
  const relPath = path.relative(SRC_ROOT, file).replace(/\\/g, '/')
  const content = fs.readFileSync(file, 'utf8')
  const lines = content.split(/\r?\n/)

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    for (const rule of RULES) {
      if (rule.skipIf?.(relPath)) continue
      rule.regex.lastIndex = 0
      const match = rule.regex.exec(line)
      if (match) {
        violations.push(`${relPath}:${i + 1}: [${rule.name}] ${match[0]}`)
      }
    }
  }
}

if (violations.length > 0) {
  console.error(`Design token lint failed (${violations.length} violations):`)
  for (const item of violations) {
    console.error(`  ${item}`)
  }
  process.exit(1)
}

console.log(`Design token lint passed (${files.length} files scanned, 0 violations).`)
