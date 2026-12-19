import type { ConfigExtension } from 'tailwind-merge'

// App-owned. List the class names of your own --app-* tokens here (text sizes, shadows, tracking, leading, radius,
// animate, container and spacing names, extra class groups) so cn() doesn't drop them next to a base class. Installed
// once, never updated.
// Inhouse's names from src/index.css, minus the ones ui-base's lib/utils.ts already registers.
export const appMergeConfig: ConfigExtension<string, string> = {
  extend: {
    theme: {
      text: ['hero', 'parent', 'window-title', 'chip', 'stack-count', 'scene-row', 'scene-figure', 'scene-alert', 'scene-tag', 'today-display', 'today-heading', 'today-lead', 'note', 'caps', 'notice', 'approval-title', 'approval-meta', 'approval-row', 'approval-run-title', 'approval-small'],
      shadow: ['page-xs', 'page-sm', 'page-md', 'page-lg', 'page-xl', 'composer-focus', 'selected', 'sheet', 'sheet-lift', 'composer-glow', 'slab', 'slab-lift', 'ring-front', 'answer'],
      tracking: ['card', 'section', 'stat', 'heading', 'display', 'caps', 'today', 'band', 'label-wide', 'ask', 'pick', 'approval-title'],
      leading: ['figure', 'hero', 'title', 'heading', 'icon', 'card', 'note', 'menu', 'prose', 'reading', 'ring-title', 'body', 'today', 'pick'],
      radius: ['bar', 'composer-pill', 'composer-open', 'composer-chip', 'slab', 'ring-note', 'pick', 'ghost', 'scene-tile', 'approval-open'],
      ease: ['drawer', 'in-out-strong', 'spring'],
      animate: ['ih-wind', 'mark-1', 'mark-2', 'mark-3', 'step-in', 'edge-light', 'spark'],
      // --container-* (w-, max-w-, columns-) and --spacing-* (min-h-, max-h-, inset, margins) names.
      container: ['sidebar', 'sidebar-rail', 'settings-nav', 'library-nav', 'today-column', 'chat-column', 'composer', 'page-narrow', 'page-default', 'page-wide', 'page-detail', 'detail-rail', 'reading-measure',
        'screen-gutter', 'screen-gutter-sm', 'menu-message', 'menu-attach', 'menu-tools', 'menu-mode', 'menu-mode-phone', 'menu-account', 'popover-notifications', 'select-menu', 'problem-panel', 'run-panel-wide', 'activity-panel',
        'window-sm', 'window-md', 'window-lg', 'window-xl', 'toast', /* PR 5 */ 'prose-measure', 'bubble-measure', 'answer-measure'],
      spacing: ['select-height', 'notifications-height', 'below-topbar', 'playhead', 'playhead-offset', 'bar-tick', 'today-top', 'chat-empty-top',
        'viewer-image', 'card-name', 'card-meta', 'toast', 'toast-right', 'trace-label', 'safe-bottom', 'composer-input', 'window', 'window-sm', 'window-lg',
        'window-max', 'window-max-lg', 'window-wide', 'window-center', 'window-max-wide', 'window-steps', 'list-cap',
        /* PR 5 */ 'selection-room'],
      // Documentation only: tailwind-merge v3 already reads any text-, bg- or border- name as a colour.
      color: ['done', 'destructive-solid', 'on-destructive', 'stop', 'stop-hover', 'on-stop', 'switch-off', 'window-surface', 'tag-edge-strong', 'draft-sheet', 'draft-kind', 'success', 'success-tint', 'success-text', 'toast-error', /* PR 5 */ 'bubble', 'side-hover', 'count', 'tile', 'tile-hover', 'paper', 'paper-head', 'paper-rule', 'ring-dock', 'ring-well', 'today-wall', 'primary-hover', 'answer-tint',
        /* chart data colours (index.css) */ 'chart-brand-1', 'chart-brand-2', 'chart-brand-3', 'chart-brand-4', 'chart-brand-5', 'chart-brand-6', 'chart-brand-7', 'chart-brand-8',
        'chart-vivid-1', 'chart-vivid-2', 'chart-vivid-3', 'chart-vivid-4', 'chart-vivid-5', 'chart-vivid-6', 'chart-vivid-7', 'chart-vivid-8',
        'chart-soft-1', 'chart-soft-2', 'chart-soft-3', 'chart-soft-4', 'chart-soft-5', 'chart-soft-6',
        'chart-warm-1', 'chart-warm-2', 'chart-warm-3', 'chart-warm-4', 'chart-warm-5', 'chart-warm-6',
        'chart-cool-1', 'chart-cool-2', 'chart-cool-3', 'chart-cool-4', 'chart-cool-5', 'chart-cool-6',
        'chart-mono-1', 'chart-mono-2', 'chart-mono-3', 'chart-mono-4', 'chart-mono-5', 'chart-mono-6',
        'chart-blue', 'chart-indigo', 'chart-sky', 'chart-teal', 'chart-green', 'chart-lime', 'chart-yellow', 'chart-amber', 'chart-orange', 'chart-coral', 'chart-red', 'chart-pink', 'chart-magenta', 'chart-violet', 'chart-brown', 'chart-grey',
        'chart-seq-1', 'chart-seq-2', 'chart-seq-3', 'chart-seq-4', 'chart-seq-5', 'chart-seq-6', 'chart-seq-7',
        'chart-div-negative', 'chart-div-mid', 'chart-div-positive'],
    },
    // Groups whose names aren't theme scales in tailwind-merge. Without these, bg-dot-grid reads as a color and
    // border-hairline as a border color, and cn() drops one of two classes that don't conflict.
    classGroups: {
      'bg-image': [{ bg: ['topbar-fade', 'hatch-wait', 'hatch-approval', 'dot-grid', 'dot-grid-live', 'dot-grid-tool', 'sheet-fade', 'slab', 'pick-floor', 'pick-brand', 'pick-warning'] }],
      // The opening composer's morphs (index.css): each sets `transition`, so it replaces a component's own transition-*.
      transition: ['composer-morph', 'composer-morph-box'],
      'border-w': [{ border: ['hairline'] }],
      'grid-cols': [{ 'grid-cols': ['cards-sm', 'cards', 'cards-lg', 'library-list', 'usage-totals', 'trace-stats', 'trace', 'scene-clear', 'scene-stop'] }],
      // The stacking layers (--app-z-*): z has no theme scale in tailwind-merge.
      z: [{ z: ['raised', 'sidebar', 'composer', 'panel', 'window-scrim', 'window', 'bar', 'trace-scrim', 'trace', 'sheet-scrim', 'sheet', 'viewer-scrim', 'viewer', 'confirm-scrim', 'confirm', 'toast', 'dev'] }],
    },
  },
}
