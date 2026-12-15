import { fromMarkdown } from 'mdast-util-from-markdown'
import { visit } from 'unist-util-visit'

const calloutPattern = /<callout\b[^>]*>([\s\S]*?)<\/callout>/gi
const lineBreakPattern = /<br\s*\/?>/gi
const tableOfContentsPattern = /<table_of_contents\s*\/>/gi
const tableFollowedByMarkdownPattern = /<\/table>[ \t]*\r?\n(?=\S)/gi

function toBlockquote(content: string) {
  return content
    .replace(lineBreakPattern, '\n')
    .trim()
    .split('\n')
    .map((line) => `> ${line.trim()}`)
    .join('\n')
}

function hasUnpairedStrongMarker(text: string) {
  return (text.match(/(?<!\\)\*\*/g)?.length ?? 0) % 2 === 1
}

// Notion wraps each rich-text run in its own ** pair. Merge only actual code
// boundaries so a literal example in a fenced block or code span is left alone.
function normalizeNotionEmphasis(markdown: string) {
  if (!/\*{4}| \*\*\[\*\*|”\*\*[가-힣]/.test(markdown)) return markdown

  const edits = new Map<number, { end: number; value: string }>()
  visit(fromMarkdown(markdown), (node) => {
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (start === undefined || end === undefined) return

    if (node.type === 'inlineCode') {
      for (const offset of [start - 4, end]) {
        if (offset < 2 || !markdown.startsWith('****', offset)) continue
        if (markdown[offset - 1] === '*' || markdown[offset + 4] === '*') continue
        const before = markdown.slice(markdown.lastIndexOf('\n', offset) + 1, offset)
        const nextLine = markdown.indexOf('\n', offset)
        const after = markdown.slice(offset + 4, nextLine === -1 ? undefined : nextLine)
        if (hasUnpairedStrongMarker(before) && hasUnpairedStrongMarker(after)) {
          edits.set(offset, { end: offset + 4, value: '' })
        }
      }
    }

    if (node.type === 'text') {
      // Put the space outside the closing marker before a bold link.
      const text = markdown.slice(start, end)
      if (/\*\*[^*\n]+ \*\*$/.test(text) && markdown.startsWith('[**', end)) {
        edits.set(end - 3, { end, value: '** ' })
      }

      // CommonMark cannot close emphasis between a closing quote and a Korean suffix.
      const quoted = /(?<![\\*])\*\*(“[^*“”\n]+”)\*\*(?=[가-힣])/g
      for (const match of text.matchAll(quoted)) {
        const offset = start + match.index
        edits.set(offset, { end: offset + match[0].length, value: '<strong>' + match[1] + '</strong>' })
      }
    }
  })

  let result = ''
  let cursor = 0
  for (const [offset, edit] of [...edits].sort(([a], [b]) => a - b)) {
    result += markdown.slice(cursor, offset) + edit.value
    cursor = edit.end
  }
  return result + markdown.slice(cursor)
}

export function normalizeNotionMarkdown(markdown: string) {
  const normalized = markdown
    .replace(calloutPattern, (_, content: string) => `${toBlockquote(content)}\n`)
    .replace(tableOfContentsPattern, '')
    .replace(tableFollowedByMarkdownPattern, '</table>\n\n')
    .replace(lineBreakPattern, '  \n')

  return normalizeNotionEmphasis(normalized)
}
