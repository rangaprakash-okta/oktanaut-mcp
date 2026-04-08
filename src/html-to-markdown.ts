import TurndownService from 'turndown';

// Shared TurndownService instance — stateless, safe to reuse.
const turndown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
  bulletListMarker: '-',
  emDelimiter: '*',
});

// Strip <script>, <style>, <nav>, <header>, <footer> tags (page chrome)
turndown.remove(['script', 'style', 'nav', 'header', 'footer']);

// Convert bare <pre> (without <code>) to fenced code blocks.
// Turndown only handles <pre><code>...</code></pre> by default.
turndown.addRule('barePre', {
  filter: (node: HTMLElement) =>
    node.nodeName === 'PRE' && !node.querySelector('code'),
  replacement: (_content: string, node: unknown) => {
    const text = (node as { textContent?: string })?.textContent ?? '';
    return `\n\n\`\`\`\n${text}\n\`\`\`\n\n`;
  },
});

/**
 * Convert HTML to Markdown using turndown.
 * Replaces the custom regex-based converters in crawler.ts and fetch-article.ts.
 */
export function htmlToMarkdown(html: string): string {
  if (typeof html !== 'string' || html === '') return '';
  return turndown.turndown(html);
}
