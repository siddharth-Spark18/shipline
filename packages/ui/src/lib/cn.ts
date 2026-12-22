import { createCn } from 'cn/config';

// `cn` that knows the type-scale utilities from index.css (`text-page-title`, `text-section-title`, `text-body`,
// `text-meta`) are font sizes. Without this, merging one with a colour class (`text-muted-foreground`) drops it.
export const cn = createCn({
  extend: {
    classGroups: { 'font-size': [{ text: ['page-title', 'section-title', 'body', 'meta'] }] },
  },
});
