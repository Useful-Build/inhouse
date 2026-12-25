/** The files' scroller (`data-files-scroll`), or null for the window, where the page itself scrolls. */
export const filesScroller = (el: HTMLElement) => el.closest('[data-files-scroll]')
