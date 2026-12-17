'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (ch, ...a) => ipcRenderer.invoke(ch, ...a);
const on = (ch, fn) => {
  const h = (_e, payload) => fn(payload);
  ipcRenderer.on(ch, h);
  return () => ipcRenderer.removeListener(ch, h);
};

contextBridge.exposeInMainWorld('duet', {
  settings: {
    get: () => invoke('settings:get'),
    save: (patch) => invoke('settings:save', patch),
    setKey: (name, value) => invoke('keys:set', { name, value }),
    models: (side) => invoke('models:list', side),
    labels: () => invoke('route:labels'),
    checkCli: () => invoke('cli:check'),
  },
  debate: {
    run: (req) => invoke('debate:run', req),
    stop: (chatId) => invoke('debate:stop', chatId),
    onEvent: (fn) => on('debate:event', fn),
  },
  task: {
    create: (opts) => invoke('task:create', opts),
    get: (id) => invoke('task:get', id),
    action: (id, action, payload) => invoke('task:action', { id, action, payload }),
    onState: (fn) => on('task:state', fn),
    onLog: (fn) => on('task:log', fn),
  },
  history: {
    list: () => invoke('history:list'),
    load: (id) => invoke('history:load', id),
    remove: (id) => invoke('history:delete', id),
    rename: (id, title) => invoke('history:rename', { id, title }),
  },
  boot: () => invoke('app:boot'),
  security: {
    status: () => invoke('security:status'),
    unlock: (code) => invoke('security:unlock', code),
    lock: () => invoke('security:lock'),
    setPasscode: (current, next) => invoke('security:setPasscode', { current, next }),
    removePasscode: (current) => invoke('security:removePasscode', current),
    setAutoLock: (min) => invoke('security:autoLock', min),
    onState: (fn) => on('security:state', fn),
  },
  secrets: { scan: (text) => invoke('secrets:scan', text) },
  usage: {
    summary: (days) => invoke('usage:summary', days),
    clear: () => invoke('usage:clear'),
  },
  pickFolder: () => invoke('dialog:folder'),
  openPath: (p) => invoke('shell:openPath', p),
  openExternal: (u) => invoke('shell:openExternal', u),
});
