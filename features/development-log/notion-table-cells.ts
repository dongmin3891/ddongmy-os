import type { ElementContent, Root } from 'hast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { toHast } from 'mdast-util-to-hast'
import type { Plugin } from 'unified'
import { visit } from 'unist-util-visit'

const inlineSyntax = /\*\*|`|\]\(|\\~/

function parseCellText(child: ElementContent): ElementContent[] {
  if (child.type !== 'text' || !inlineSyntax.test(child.value)) return [child]

  const value = child.value.trim()
  const { children } = fromMarkdown(value)
  if (children.length !== 1 || children[0].type !== 'paragraph') return [child]

  // The HTML parser already decoded entities. Keep escaped tag examples as text.
  const paragraph = toHast(children[0], {
    handlers: { html: (_, node) => ({ type: 'text', value: node.value }) },
  })
  if (paragraph.type !== 'element') return [child]

  const result = paragraph.children
  const start = child.value.indexOf(value)
  const end = start + value.length
  if (start) result.unshift({ type: 'text', value: child.value.slice(0, start) })
  if (end < child.value.length) result.push({ type: 'text', value: child.value.slice(end) })
  return result
}

// Notion emits HTML tables with Markdown inside cells. GFM tables are already parsed.
export const rehypeNotionTableCells: Plugin<[], Root> = () => (tree, file) => {
  const source = String(file)
  visit(tree, 'element', (node) => {
    if (node.tagName !== 'td' && node.tagName !== 'th') return
    const start = node.position?.start.offset
    if (start === undefined || source[start] !== '<') return
    node.children = node.children.flatMap(parseCellText)
  })
}
