import remend from 'remend'
import type { Token } from '../blocks/mobile-markdown-code-nodes'
import { mathClosed } from '../math/mobile-markdown-math-nodes'

/** The text with the markup its last top-level block leaves open closed, as desktop closes it.
 *  Only that block: a lone `*` earlier in the reply is no opener, and remend would close it. */
export function withLastBlockClosed(
  source: string,
  tokens: readonly Token[],
  chatMath: boolean
): string {
  let last: Token | undefined
  for (let i = tokens.length - 1; i >= 0; i -= 1) {
    const token = tokens[i]!
    if (token.level === 0 && token.map) {
      last = token
      break
    }
  }
  const lastBlock = last?.map?.[0] ?? 0
  const lines = source.split('\n')
  const tail = lines.slice(lastBlock).join('\n')
  // Like desktop, unfinished math stays as typed: remend would rewrite TeX as Markdown.
  const tailTokens = last ? tokens.slice(tokens.indexOf(last)) : []
  if (tailTokens.some((token) => !mathClosed(token)) || (chatMath && /\\[[(]/.test(tail))) {
    return source
  }
  const closed = remend(tail, { linkMode: 'text-only', katex: false })
  return closed === tail ? source : [...lines.slice(0, lastBlock), closed].join('\n')
}
