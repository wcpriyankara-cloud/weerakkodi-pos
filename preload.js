// preload.js
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  // Master Single JSON System
  saveMasterJson: (dataString) => ipcRenderer.invoke('save-master-json', dataString),
  loadMasterJson: () => ipcRenderer.invoke('load-master-json'),

  // Individual backups & Local data
  saveLocalData: (args) => ipcRenderer.invoke('save-local-data', args),
  loadLocalData: (args) => ipcRenderer.invoke('load-local-data', args),
  saveBackupInvoice: (invoiceData) => ipcRenderer.invoke('save-backup-invoice', invoiceData),

  // Folders & System
  openBackupFolder: (args) => ipcRenderer.invoke('open-backup-folder', args),
  selectBackupFolder: () => ipcRenderer.invoke('select-backup-folder'),
  getBackupPath: () => ipcRenderer.invoke('get-backup-path'),
  isOnline: () => ipcRenderer.invoke('is-online'),
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),

  // Thermal Printing
  getPrinters: () => ipcRenderer.invoke('get-printers'),
  printSilent: (args) => ipcRenderer.invoke('print-silent', args),

  // Network listener
  onNetworkStatus: (callback) => {
    ipcRenderer.on('network-status', (_event, status) => callback(status));
  }
});