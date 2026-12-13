// Renderer is the same-origin SPA; no Node surface is exposed.
const { contextBridge } = require('electron');
contextBridge.exposeInMainWorld('astameshDesktop', { platform: process.platform });
