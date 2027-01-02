import type { ConfigExtension } from 'tailwind-merge'

// App-owned. List the class names of your own --app-* tokens here (text sizes, shadows, tracking, leading, radius,
// animate, container and spacing names, extra class groups) so cn() doesn't drop them next to a base class. Installed
// once, never updated.
// Inhouse's names from src/index.css, minus the ones ui-base's lib/utils.ts already registers.
export const appMergeConfig: ConfigExtension<string, string> = {
  extend: {
    theme: {
      text: ['hero', 'plugin-lead', 'routine-when', 'routine-gone', 'parent', 'window-title', 'chip', 'stack-count', 'scene-row', 'scene-figure', 'scene-alert', 'today-display', 'today-heading', 'today-lead', 'note', 'caps', 'notice', 'approval-title', 'approval-meta', 'approval-row', 'approval-run-title', 'approval-small', 'approval-hero', 'plugin-mark', 'doc-heading', 'spend'],
      shadow: ['composer-focus', 'selected', 'picked', 'sheet', 'sheet-lift', 'slab', 'slab-lift', 'ring-front', 'answer', 'plugin-lift', 'plugin-thumb', 'plugin-ring'],
      tracking: ['card', 'section', 'stat', 'heading', 'display', 'caps', 'today', 'band', 'label-wide', 'ask', 'pick', 'approval-title', 'doc-title'],
      leading: ['figure', 'hero', 'title', 'heading', 'icon', 'card', 'note', 'menu', 'prose', 'reading', 'ring-title', 'body', 'today', 'pick', 'doc'],
      radius: ['bar', 'composer-pill', 'composer-open', 'composer-chip', 'slab', 'ring-note', 'pick', 'ghost', 'scene-tile', 'approval-open', 'plugin-card', 'plugin-control', 'plugin-tile', 'plugin-small'],
      animate: ['mark-1', 'mark-2', 'mark-3', 'step-in', 'edge-light', 'spark', 'plugin-rise', 'plugin-fade'],
      // --container-* (w-, max-w-, columns-) and --spacing-* (min-h-, max-h-, inset, margins) names.
      container: ['sidebar', 'sidebar-rail', 'settings-nav', 'today-column', 'chat-column', 'composer', 'page-narrow', 'page-settings', 'page-default', 'page-wide', 'detail-rail', 'reading-measure',
        'screen-gutter', 'screen-gutter-sm', 'menu-message', 'menu-attach', 'menu-tools', 'menu-mode', 'menu-mode-phone', 'menu-account', 'popover-notifications', 'select-menu', 'problem-panel', 'run-panel-wide', 'activity-panel', 'approval-panel',
        'window-sm', 'window-md', 'window-lg', 'window-file', 'window-xl', 'toast', /* PR 5 */ 'prose-measure', 'bubble-measure', 'answer-measure'],
      spacing: ['select-height', 'notifications-height', 'below-topbar', 'playhead', 'playhead-offset', 'bar-tick', 'today-top',
        'viewer-image', 'card-meta', 'toast', 'toast-right', 'trace-label', 'safe-bottom', 'composer-input', 'window', 'window-sm', 'window-lg',
        'window-max', 'window-max-lg', 'window-file-height', 'window-wide', 'window-center', 'window-max-wide', 'list-cap',
        'selection-room', 'approval-card'],
      // Documentation only: tailwind-merge v3 already reads any text-, bg- or border- name as a colour.
      color: ['done', 'destructive-solid', 'on-destructive', 'stop', 'stop-hover', 'on-stop', 'switch-off', 'window-surface', 'draft-sheet', 'draft-kind', 'success', 'success-tint', 'success-text', 'toast-error', /* PR 5 */ 'bubble', 'side-hover', 'count', 'mark', 'mark-house', 'plus', 'tile', 'tile-hover', 'paper', 'paper-head', 'paper-rule', 'ring-dock', 'ring-well', 'today-wall', 'answer-tint'],
    },
    // Groups whose names aren't theme scales in tailwind-merge. Without these, bg-hatch-wait reads as a color and
    // border-hairline as a border color, and cn() drops one of two classes that don't conflict.
    classGroups: {
      'bg-image': [{ bg: ['topbar-fade', 'hatch-wait', 'hatch-approval', 'sheet-fade', 'slab', 'pick-floor', 'pick-brand', 'pick-warning'] }],
      // The opening composer's morphs (index.css): each sets `transition`, so it replaces a component's own transition-*.
      transition: ['composer-morph', 'composer-morph-box'],
      'border-w': [{ border: ['hairline'] }],
      'grid-cols': [{ 'grid-cols': ['cards-sm', 'cards', 'cards-lg', 'plugin-cards', 'library-list', 'usage-totals', 'trace-stats', 'trace', 'scene-clear', 'scene-stop', 'asks', 'models-narrow', 'models', 'image-models', 'theme'] }],
      // The stacking layers (--app-z-*): z has no theme scale in tailwind-merge.
      z: [{ z: ['raised', 'sidebar', 'composer', 'panel', 'window-scrim', 'window', 'bar', 'trace-scrim', 'trace', 'sheet-scrim', 'sheet', 'viewer-scrim', 'viewer', 'confirm-scrim', 'confirm', 'toast', 'dev'] }],
    },
  },
}
