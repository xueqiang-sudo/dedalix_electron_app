/**
 * ERP WebView Preload Script
 *
 * Exposes window.electronAPI for Frappe/ERPNext client scripts
 * that interact with hardware (electronic scale, label printer).
 * Compatible with optibot-erp-desktop's preload API.
 */

import {contextBridge, ipcRenderer} from 'electron';

// ─── Scale event callbacks ──────────────────────────────────────────
const weightCallbacks: Array<(data: any) => void> = [];
const scaleStatusCallbacks: Array<(data: any) => void> = [];
const scaleErrorCallbacks: Array<(msg: string) => void> = [];
const printerStatusCallbacks: Array<(data: any) => void> = [];
const printerErrorCallbacks: Array<(msg: string) => void> = [];
const menuActionCallbacks: Array<(action: string) => void> = [];

ipcRenderer.on('scale:weight', (_e, data) => weightCallbacks.forEach((cb) => cb(data)));
ipcRenderer.on('scale:status', (_e, data) => scaleStatusCallbacks.forEach((cb) => cb(data)));
ipcRenderer.on('scale:error', (_e, msg) => scaleErrorCallbacks.forEach((cb) => cb(msg)));
ipcRenderer.on('printer:status', (_e, data) => printerStatusCallbacks.forEach((cb) => cb(data)));
ipcRenderer.on('printer:error', (_e, msg) => printerErrorCallbacks.forEach((cb) => cb(msg)));
ipcRenderer.on('menu:action', (_e, action) => menuActionCallbacks.forEach((cb) => cb(action)));

contextBridge.exposeInMainWorld('electronAPI', {
    serial: {
        listPorts: () => ipcRenderer.invoke('serial:list-ports'),
    },
    scale: {
        listPorts: () => ipcRenderer.invoke('scale:list-ports'),
        connect: (port: string, options?: any) => ipcRenderer.invoke('scale:connect', port, options),
        disconnect: () => ipcRenderer.invoke('scale:disconnect'),
        onWeight: (callback: (data: any) => void) => {
            weightCallbacks.push(callback);
        },
        onStatus: (callback: (data: any) => void) => {
            scaleStatusCallbacks.push(callback);
        },
        onError: (callback: (msg: string) => void) => {
            scaleErrorCallbacks.push(callback);
        },
        getStatus: () => ipcRenderer.invoke('scale:get-status'),
        resetReading: () => ipcRenderer.invoke('scale:reset-reading'),
    },
    printer: {
        listPrinters: () => ipcRenderer.invoke('printer:list'),
        printLabelConfig: (printerId: string, labelConfig: any) =>
            ipcRenderer.invoke('printer:print-label', printerId, labelConfig),
        getStatus: () => ipcRenderer.invoke('printer:get-status'),
        onStatus: (callback: (data: any) => void) => {
            printerStatusCallbacks.push(callback);
        },
        onError: (callback: (msg: string) => void) => {
            printerErrorCallbacks.push(callback);
        },
        // ─── Paper Size Management (Windows Custom Forms) ───
        paperSize: {
            /**
             * List all paper sizes (forms) for a printer
             * @returns Array<{name: string, width_mm: number, height_mm: number, isCustom: boolean}>
             */
            list: (printerName: string) => ipcRenderer.invoke('paper-size:list', printerName),
            /**
             * Add a custom paper size (form) to a printer
             * @param formName - Custom paper name (e.g., '40x30标签')
             * @param widthMm - Width in millimeters
             * @param heightMm - Height in millimeters
             */
            add: (printerName: string, formName: string, widthMm: number, heightMm: number) =>
                ipcRenderer.invoke('paper-size:add', printerName, formName, widthMm, heightMm),
            /**
             * Remove a custom paper size (form) from a printer
             */
            remove: (printerName: string, formName: string) =>
                ipcRenderer.invoke('paper-size:delete', printerName, formName),
        },
    },
    device: {
        getInfo: () => ipcRenderer.invoke('device:get-info'),
    },
    app: {
        getVersion: () => ipcRenderer.invoke('app:get-version'),
        getConfig: () => ipcRenderer.invoke('app:get-config'),
        setConfig: (key: string, value: any) => ipcRenderer.invoke('app:set-config', key, value),
        onMenuAction: (callback: (action: string) => void) => {
            menuActionCallbacks.push(callback);
        },
        isDesktop: true,
    },
});
