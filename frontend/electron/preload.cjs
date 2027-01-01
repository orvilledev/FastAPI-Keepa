const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('desktop', {
  platform: process.platform,
  isElectron: true,
  getVersion: () => ipcRenderer.invoke('app:getVersion'),
  checkForUpdates: () => ipcRenderer.invoke('app:checkForUpdates'),
  getUpdateStatus: () => ipcRenderer.invoke('app:getUpdateStatus'),
  installUpdate: () => ipcRenderer.invoke('app:installUpdate'),
  onUpdateStatus: (callback) => {
    const handler = (_event, payload) => callback(payload)
    ipcRenderer.on('app:update-status', handler)
    return () => ipcRenderer.removeListener('app:update-status', handler)
  },
  listPrinters: () => ipcRenderer.invoke('printer:list'),
  getPrinterDpi: (payload) => ipcRenderer.invoke('printer:getDpi', payload),
  printZpl: (payload) => ipcRenderer.invoke('printer:printZpl', payload),
  showCapybaraReminder: (payload) => ipcRenderer.invoke('capybara:show', payload),
  onCapybaraDismissed: (callback) => {
    const handler = () => callback()
    ipcRenderer.on('capybara:dismissed', handler)
    return () => ipcRenderer.removeListener('capybara:dismissed', handler)
  },
  onCapybaraSnoozed: (callback) => {
    const handler = (_event, minutes) => callback(minutes)
    ipcRenderer.on('capybara:snoozed', handler)
    return () => ipcRenderer.removeListener('capybara:snoozed', handler)
  },
  openTeamChatWindow: (payload) => ipcRenderer.invoke('chat:open', payload),
  focusTeamChatWindow: (payload) => ipcRenderer.invoke('chat:focus', payload),
  minimizeTeamChatWindow: () => ipcRenderer.invoke('chat:minimize'),
  closeTeamChatWindow: () => ipcRenderer.invoke('chat:close'),
  dockTeamChatWindow: (payload) => ipcRenderer.invoke('chat:dock', payload),
  onTeamChatWindowClosed: (callback) => {
    const handler = () => callback()
    ipcRenderer.on('chat:closed', handler)
    return () => ipcRenderer.removeListener('chat:closed', handler)
  },
  onTeamChatDockRequest: (callback) => {
    const handler = (_event, payload) => callback(payload || {})
    ipcRenderer.on('chat:dock-request', handler)
    return () => ipcRenderer.removeListener('chat:dock-request', handler)
  },
  onTeamChatFocusConversation: (callback) => {
    const handler = (_event, conversationId) => callback(conversationId)
    ipcRenderer.on('chat:focus-conversation', handler)
    return () => ipcRenderer.removeListener('chat:focus-conversation', handler)
  },
})
