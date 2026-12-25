'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  if (typeof callback !== 'function') return () => {};
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('fncalAPI', {
  getState: () => ipcRenderer.invoke('state:get'),
  syncNow: (range) => ipcRenderer.invoke('sync:now', range),
  viewRange: (range) => ipcRenderer.invoke('calendar:view', range),
  mutate: (input) => ipcRenderer.invoke('item:mutate', input),
  testConnection: (input) => ipcRenderer.invoke('config:test', input),
  saveConfig: (input) => ipcRenderer.invoke('config:save', input),
  setPinned: (value) => ipcRenderer.invoke('window:setPinned', Boolean(value)),
  setLocked: (value) => ipcRenderer.invoke('window:setLocked', Boolean(value)),
  setLaunchAtStartup: (value) => ipcRenderer.invoke('window:setLaunchAtStartup', Boolean(value)),
  setAppearance: (input) => ipcRenderer.invoke('appearance:set', input),
  setPreferences: (input) => ipcRenderer.invoke('preferences:set', input),
  beginResize: (direction) => ipcRenderer.send('window:resize-start', direction),
  updateResize: () => ipcRenderer.send('window:resize-update'),
  endResize: () => ipcRenderer.send('window:resize-end'),
  hideWindow: () => ipcRenderer.send('window:hide'),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  onStateChanged: (callback) => subscribe('state:changed', callback),
  onOpenSettings: (callback) => subscribe('ui:open-settings', callback),
  onToast: (callback) => subscribe('ui:toast', callback),
});
