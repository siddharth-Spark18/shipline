/**
 * The page widths, in one place: pages use these names instead of hard-coding `max-w-*`. Each is a ceiling, so a small
 * window and a phone look the same as before. Chat text stays at a readable line length; code, diffs, tables and tool
 * output (marked `data-wide` in the message list) keep the same column and scroll sideways when they are wider.
 */

/** The overview (All projects). */
export const pageWide = 'max-w-[1600px]';
/** Usage and Live review: pages with a list and a detail. */
export const pageDetail = 'max-w-[1400px]';
/** Setup and its forms. */
export const pageForm = 'max-w-[1100px]';
/** The chat's text column. */
export const chatText = 'max-w-[min(960px,100%)]';
