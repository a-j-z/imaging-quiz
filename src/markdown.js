// Explanations are written in Markdown (HTML and images work too) and cleaned before they are shown.
import { marked } from 'marked';
import DOMPurify from 'dompurify';

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') { node.setAttribute('target', '_blank'); node.setAttribute('rel', 'noopener noreferrer'); }
  if (node.tagName === 'IMG') { node.setAttribute('loading', 'lazy'); }
});

export function renderMarkdown(source) {
  return DOMPurify.sanitize(marked.parse(String(source), { gfm: true }));
}