import {
    TERMINAL_PANEL_STYLE,
    TERMINAL_PANEL_TEMPLATE,
    TerminalPanelController,
} from './terminal-panel-core';

declare const Editor: any;

const panelDef = {
    template: TERMINAL_PANEL_TEMPLATE,
    style: TERMINAL_PANEL_STYLE,
    $: {
        root: '#panel-root',
    },
    ready(this: any): void {
        const root = (this.$root
            || this.$?.root
            || this.shadowRoot?.querySelector?.('#panel-root')
            || this.$el?.querySelector?.('#panel-root')) as HTMLElement | null;
        if (!root) {
            return;
        }
        const controller = new TerminalPanelController(root);
        this._controller = controller;
        void controller.init().catch((err) => {
            console.error('[pts-terminal] panel init failed:', err);
        });
    },
    close(this: any): void {
        this._controller?.destroy?.();
        this._controller = null;
    },
};

const exportedPanel = typeof Editor !== 'undefined' && typeof Editor?.Panel?.extend === 'function'
    ? Editor.Panel.extend(panelDef)
    : typeof Editor !== 'undefined' && typeof Editor?.Panel?.define === 'function'
      ? Editor.Panel.define(panelDef)
      : panelDef;

export = exportedPanel;
