import { AiFoundationError, type AiCitation } from '@herta/plugin-catalog/ai-service';

// Reserve room for the answer and never truncate a Markdown link.
export function discordCitationFooter(citations?: readonly AiCitation[], limit = 1200): string {
  if (!citations?.length) return '';
  const links: string[] = [];
  let footer = '';
  for (const { title, url } of citations) {
    const label = Array.from(title.replace(/\s+/g, ' '))
      .slice(0, 120)
      .join('')
      .replace(/[\\[\]*_`~|<>]/g, '\\$&');
    const link = `[${label}](${url.replaceAll('(', '%28').replaceAll(')', '%29')})`;
    const next = links.length
      ? '\n\n出典:\n- ' + [...links, link].join('\n- ')
      : '\n\n出典: ' + link;
    if (next.length > limit) continue;
    links.push(link);
    footer = next;
  }
  if (!footer) throw new AiFoundationError('malformed_response', { webSearchFailed: true });
  return footer;
}
